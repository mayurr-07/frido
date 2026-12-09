import { inArray, sql } from "drizzle-orm";
import { attributeEditHistory, masterProducts } from "@/db/schema";
import { COMPLIANCE_FIELD_KEYS, type ComplianceFieldKey } from "@/lib/compliance";
import type { ParsedCsv, ParsedProductData } from "@/lib/csv";
import type { SessionUser } from "@/server/auth";
import {
  lockMasterProductsForUpdate,
  normalizeIdentifierKeys,
  type TxExecutor,
} from "@/server/dbLocks";
import { ApiError } from "@/server/errors";

export interface ExistingMasterSnapshot {
  productCode: string;
  cmlNumber: string | null;
  isStandard: string | null;
  complianceType: string | null;
  complianceYear: string | null;
  complianceCategory: string | null;
  manualEditedFields: string[];
}

export interface MergedComplianceResult {
  values: Record<ComplianceFieldKey, string | null>;
  auditLogs: Array<{
    fieldName: ComplianceFieldKey;
    oldValue: string | null;
    newValue: string | null;
    source: "csv_import" | "csv_reimport_skipped";
  }>;
}

const COMPLIANCE_CSV_LABEL: Record<ComplianceFieldKey, string> = {
  cmlNumber: "CML Number",
  isStandard: "IS Standard",
  complianceType: "Compliance Type",
  complianceYear: "Year",
  complianceCategory: "Category",
};

/**
 * Computes field-level merge precedence between an incoming Item Master CSV row
 * and an existing canonical `master_products` row.
 *
 * Rules:
 * - Fields listed in `existing.manualEditedFields` are never overwritten by CSV reimports.
 * - If a CSV brings a different non-empty value for a manually edited field, we log
 *   a `csv_reimport_skipped` entry for full traceability while preserving the manual edit.
 * - If the uploaded CSV does not contain a given compliance column at all, existing stored
 *   compliance values are preserved untouched.
 */
export function computeMergedComplianceFields(
  existing: ExistingMasterSnapshot | null | undefined,
  incoming: ParsedProductData,
  detectedFieldLabels: Set<string>
): MergedComplianceResult {
  const manualSet = new Set(existing?.manualEditedFields ?? []);
  const values = {} as Record<ComplianceFieldKey, string | null>;
  const auditLogs: MergedComplianceResult["auditLogs"] = [];

  for (const key of COMPLIANCE_FIELD_KEYS) {
    const label = COMPLIANCE_CSV_LABEL[key];
    const hasColumn =
      detectedFieldLabels.has(label) ||
      (key === "complianceType" && incoming.complianceType !== null);
    const existingVal = existing?.[key] ?? null;
    const incomingVal = incoming[key] ?? null;

    if (manualSet.has(key)) {
      values[key] = existingVal;
      if (hasColumn && incomingVal !== null && incomingVal !== existingVal) {
        auditLogs.push({
          fieldName: key,
          oldValue: existingVal,
          newValue: incomingVal,
          source: "csv_reimport_skipped",
        });
      }
      continue;
    }

    if (hasColumn) {
      values[key] = incomingVal;
      if (existing && (existingVal ?? null) !== (incomingVal ?? null)) {
        auditLogs.push({
          fieldName: key,
          oldValue: existingVal,
          newValue: incomingVal,
          source: "csv_import",
        });
      }
    } else {
      values[key] = existingVal;
    }
  }

  return { values, auditLogs };
}

export function buildMasterUpsertRow(
  row: ParsedCsv["rows"][number],
  mergedValues: Record<ComplianceFieldKey, string | null>,
  batchId: string,
  syncedAt: Date,
  manualEditedFields: string[],
  rowVersion: number
) {
  return {
    categoryCode: row.data.categoryCode,
    productCode: row.data.productCode,
    name: row.data.name,
    scanIdentifier: row.data.scanIdentifier,
    brand: row.data.brand,
    color: row.data.color,
    size: row.data.size,
    lengthMm: row.data.lengthCm,
    widthMm: row.data.widthCm,
    heightMm: row.data.heightCm,
    weightG: row.data.weightG,
    basePrice: row.data.basePrice !== null ? String(row.data.basePrice) : null,
    costPrice: row.data.costPrice !== null ? String(row.data.costPrice) : null,
    mrp: row.data.mrp !== null ? String(row.data.mrp) : null,
    enabled: row.data.enabled,
    type: row.data.type,
    catalogCategory: row.data.catalogCategory,
    cmlNumber: mergedValues.cmlNumber,
    isStandard: mergedValues.isStandard,
    complianceType: mergedValues.complianceType,
    complianceYear: mergedValues.complianceYear,
    complianceCategory: mergedValues.complianceCategory,
    manualEditedFields,
    rawData: row.raw,
    isValid: row.isValid,
    validationIssues: row.issues,
    importedFromBatchId: batchId,
    lastSyncedAt: syncedAt,
    rowVersion,
  };
}

/**
 * Synchronizes unique valid SKUs from a parsed Item Master CSV into `master_products`.
 *
 * Requires an active transaction executor (`TxExecutor`) — no bare-DB fallback is allowed.
 * Preserves a single globally deterministic acquisition order across chunks:
 * 1. Discover & insert missing SKUs in globally sorted chunks (`ON CONFLICT DO NOTHING`)
 *    before acquiring any `FOR UPDATE` locks (prevents chunk-boundary `FOR UPDATE` -> `INSERT` inversions).
 * 2. Lock and snapshot all target SKUs (existing, newly inserted, and concurrently raced)
 *    via Tier 6 (`lockMasterProductsForUpdate`) in globally sorted ascending chunks.
 * 3. Merge compliance fields against the locked authoritative snapshot, enforce
 *    optimistic `row_version` updates (`+ 1`), and write `attribute_edit_history` atomically.
 */
export async function syncMasterProductsFromCsv(options: {
  executor: TxExecutor;
  parsed: ParsedCsv;
  batchId: string;
  user: SessionUser;
  syncedAt?: Date;
}): Promise<{ insertedOrUpdated: number; skippedManualOverrides: number; skippedStaleRows: number }> {
  const exec = options.executor;
  if (
    !exec ||
    typeof exec.select !== "function" ||
    typeof exec.insert !== "function"
  ) {
    throw new ApiError(500, "syncMasterProductsFromCsv requires an active transaction executor");
  }

  const syncedAt = options.syncedAt ?? new Date();
  const detectedSet = new Set(options.parsed.detectedFields);

  const uniqueRowsBySku = new Map<string, (typeof options.parsed.rows)[number]>();
  for (const row of options.parsed.rows) {
    if (!row.isValid) continue;
    const normalizedSku = row.data.productCode.trim().toUpperCase();
    if (!normalizedSku) continue;
    uniqueRowsBySku.set(normalizedSku, {
      ...row,
      data: { ...row.data, productCode: normalizedSku },
    });
  }

  const sortedSkus = normalizeIdentifierKeys(uniqueRowsBySku.keys());
  const dedupedRows = sortedSkus.map((sku) => uniqueRowsBySku.get(sku)!);
  if (dedupedRows.length === 0) {
    return { insertedOrUpdated: 0, skippedManualOverrides: 0, skippedStaleRows: 0 };
  }

  const CHUNK_SIZE = 400;
  let insertedOrUpdated = 0;
  let skippedManualOverrides = 0;
  let skippedStaleRows = 0;
  const historyRows: Array<typeof attributeEditHistory.$inferInsert> = [];

  // Pass 1a: Unlocked existence discovery across globally sorted chunks (no FOR UPDATE held).
  const discoveredExistingSkus = new Set<string>();
  for (let i = 0; i < sortedSkus.length; i += CHUNK_SIZE) {
    const chunkSkus = sortedSkus.slice(i, i + CHUNK_SIZE);
    const existingCodeRows = await exec
      .select({ productCode: masterProducts.productCode })
      .from(masterProducts)
      .where(inArray(masterProducts.productCode, chunkSkus));
    for (const r of existingCodeRows) {
      discoveredExistingSkus.add(r.productCode);
    }
  }

  // Pass 1b: Insert missing SKUs in strictly ascending global product_code chunks.
  const insertedByThisTx = new Set<string>();
  const globalMissingRows = dedupedRows.filter(
    (r) => !discoveredExistingSkus.has(r.data.productCode)
  );
  for (let i = 0; i < globalMissingRows.length; i += CHUNK_SIZE) {
    const missingSlice = globalMissingRows.slice(i, i + CHUNK_SIZE);
    const insertValues = missingSlice.map((row) => {
      const merged = computeMergedComplianceFields(null, row.data, detectedSet);
      return buildMasterUpsertRow(row, merged.values, options.batchId, syncedAt, [], 1);
    });

    const inserted = await exec
      .insert(masterProducts)
      .values(insertValues)
      .onConflictDoNothing({ target: masterProducts.productCode })
      .returning({ productCode: masterProducts.productCode });

    for (const r of inserted) {
      insertedByThisTx.add(r.productCode);
    }
    insertedOrUpdated += inserted.length;
  }

  // Pass 2: Acquire Tier 6 FOR UPDATE locks across ALL target SKUs in one global
  // ascending product_code order (locks existing, newly inserted, and any concurrently raced SKUs).
  const lockedSnapshotBySku = new Map<string, typeof masterProducts.$inferSelect>();
  for (let i = 0; i < sortedSkus.length; i += CHUNK_SIZE) {
    const chunkSkus = sortedSkus.slice(i, i + CHUNK_SIZE);
    const lockedChunk = await lockMasterProductsForUpdate(exec, chunkSkus);
    for (const row of lockedChunk) {
      lockedSnapshotBySku.set(row.productCode, row);
    }
  }

  // Pass 3: After all locks are held and authoritative snapshots are read, merge and update
  // pre-existing / concurrently raced rows in globally sorted chunks.
  const allUpdateValues: Array<ReturnType<typeof buildMasterUpsertRow>> = [];
  for (const row of dedupedRows) {
    if (insertedByThisTx.has(row.data.productCode)) {
      continue;
    }

    const existing = lockedSnapshotBySku.get(row.data.productCode);
    if (!existing) continue;

    if (existing.lastSyncedAt && syncedAt.getTime() < existing.lastSyncedAt.getTime()) {
      skippedStaleRows++;
      continue;
    }

    const merged = computeMergedComplianceFields(existing, row.data, detectedSet);

    for (const log of merged.auditLogs) {
      if (log.source === "csv_reimport_skipped") skippedManualOverrides++;
      historyRows.push({
        entityType: "master_product",
        entityKey: row.data.productCode,
        fieldName: log.fieldName,
        oldValue: log.oldValue,
        newValue: log.newValue,
        source: log.source,
        editedBy: options.user.id,
        editedByName: options.user.displayName,
        editedAt: syncedAt,
      });
    }

    allUpdateValues.push(
      buildMasterUpsertRow(
        row,
        merged.values,
        options.batchId,
        syncedAt,
        existing.manualEditedFields ?? [],
        existing.rowVersion
      )
    );
  }

  for (let i = 0; i < allUpdateValues.length; i += CHUNK_SIZE) {
    const updateSlice = allUpdateValues.slice(i, i + CHUNK_SIZE);
    const updatedRows = await exec
      .insert(masterProducts)
      .values(updateSlice)
      .onConflictDoUpdate({
        target: masterProducts.productCode,
        setWhere: sql`${masterProducts.rowVersion} = excluded.row_version`,
        set: {
          categoryCode: sql`excluded.category_code`,
          name: sql`excluded.name`,
          scanIdentifier: sql`excluded.scan_identifier`,
          brand: sql`excluded.brand`,
          color: sql`excluded.color`,
          size: sql`excluded.size`,
          lengthMm: sql`excluded.length_mm`,
          widthMm: sql`excluded.width_mm`,
          heightMm: sql`excluded.height_mm`,
          weightG: sql`excluded.weight_g`,
          basePrice: sql`excluded.base_price`,
          costPrice: sql`excluded.cost_price`,
          mrp: sql`excluded.mrp`,
          enabled: sql`excluded.enabled`,
          type: sql`excluded.type`,
          catalogCategory: sql`excluded.catalog_category`,
          cmlNumber: sql`excluded.cml_number`,
          isStandard: sql`excluded.is_standard`,
          complianceType: sql`excluded.compliance_type`,
          complianceYear: sql`excluded.compliance_year`,
          complianceCategory: sql`excluded.compliance_category`,
          rawData: sql`excluded.raw_data`,
          isValid: sql`excluded.is_valid`,
          validationIssues: sql`excluded.validation_issues`,
          importedFromBatchId: sql`excluded.imported_from_batch_id`,
          lastSyncedAt: sql`excluded.last_synced_at`,
          rowVersion: sql`${masterProducts.rowVersion} + 1`,
        },
      })
      .returning({ productCode: masterProducts.productCode });

    if (updatedRows.length !== updateSlice.length) {
      throw new ApiError(
        409,
        "Concurrent modification detected during master product CSV synchronization. Retry the upload.",
        {
          code: "STALE_PRODUCT_VERSION",
          expectedCount: updateSlice.length,
          actualUpdatedCount: updatedRows.length,
        }
      );
    }

    insertedOrUpdated += updatedRows.length;
  }

  for (let i = 0; i < historyRows.length; i += CHUNK_SIZE) {
    await exec.insert(attributeEditHistory).values(historyRows.slice(i, i + CHUNK_SIZE));
  }

  return {
    insertedOrUpdated,
    skippedManualOverrides,
    skippedStaleRows,
  };
}
