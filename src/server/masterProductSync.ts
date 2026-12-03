import { sql } from "drizzle-orm";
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

function buildMasterUpsertRow(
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
 * Locks existing rows deterministically via Tier 6 (`lockMasterProductsForUpdate`) before
 * evaluating `manualEditedFields` / `lastSyncedAt` / `row_version`, inserts missing rows
 * with `ON CONFLICT DO NOTHING` (+ re-locking any concurrently inserted SKUs), and
 * increments `row_version` atomically for updated products.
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

  for (let i = 0; i < dedupedRows.length; i += CHUNK_SIZE) {
    const slice = dedupedRows.slice(i, i + CHUNK_SIZE);
    const skus = slice.map((r) => r.data.productCode);

    // 1. Lock all currently existing SKUs in canonical ascending product_code order.
    const lockedExisting = await lockMasterProductsForUpdate(exec, skus);
    const existingBySku = new Map(lockedExisting.map((row) => [row.productCode, row]));

    // 2. Insert missing SKUs safely; re-lock any SKUs concurrently inserted by a peer tx.
    const missingRows = slice.filter((r) => !existingBySku.has(r.data.productCode));
    if (missingRows.length > 0) {
      const insertValues = missingRows.map((row) => {
        const merged = computeMergedComplianceFields(null, row.data, detectedSet);
        return buildMasterUpsertRow(row, merged.values, options.batchId, syncedAt, [], 1);
      });

      const inserted = await exec
        .insert(masterProducts)
        .values(insertValues)
        .onConflictDoNothing({ target: masterProducts.productCode })
        .returning({ productCode: masterProducts.productCode });

      const insertedSkuSet = new Set(inserted.map((r) => r.productCode));
      insertedOrUpdated += insertedSkuSet.size;

      const racedSkus = missingRows
        .map((r) => r.data.productCode)
        .filter((sku) => !insertedSkuSet.has(sku));

      if (racedSkus.length > 0) {
        const racedLocked = await lockMasterProductsForUpdate(exec, racedSkus);
        for (const row of racedLocked) {
          existingBySku.set(row.productCode, row);
        }
      }
    }

    // 3. Merge compliance fields & update existing locked rows using their current locked snapshot.
    const updateValues: Array<ReturnType<typeof buildMasterUpsertRow>> = [];
    for (const row of slice) {
      const existing = existingBySku.get(row.data.productCode);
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

      updateValues.push(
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

    if (updateValues.length > 0) {
      const updatedRows = await exec
        .insert(masterProducts)
        .values(updateValues)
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

      if (updatedRows.length !== updateValues.length) {
        throw new ApiError(
          409,
          "Concurrent modification detected during master product CSV synchronization. Retry the upload.",
          {
            code: "STALE_PRODUCT_VERSION",
            expectedCount: updateValues.length,
            actualUpdatedCount: updatedRows.length,
          }
        );
      }

      insertedOrUpdated += updatedRows.length;
    }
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
