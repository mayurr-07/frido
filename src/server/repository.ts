import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  auditEvents,
  csvBatches,
  importedProducts,
  masterProducts,
  matchResults,
  processingRuns,
  productFamilyMappings,
  reports,
  reviewDecisions,
  stickerDocuments,
  stickerReferences,
  users,
  vendorCmlRecords,
} from "@/db/schema";
import { serializeVendorCmlRecord } from "@/lib/vendorCml";
import type { SessionUser } from "@/server/auth";
import {
  acquireDocHashLock19403,
  acquireStickerIdentifierLocks19402,
  assertValidUuid,
  extractPgError,
  lockCsvBatchesForUpdate,
  lockMatchResultsForUpdate,
  lockStickerDocumentsForUpdate,
  lockStickerReferencesForUpdate,
  MAX_LOCK_ATTEMPTS,
  RetryableLockCoverageError,
  runWithBoundedLockRetry,
  withAppTransaction,
  type DbLike,
} from "@/server/dbLocks";
import { ApiError } from "@/server/errors";
import { ENGINE_VERSION, matchBatch, type EngineMapping, type EngineProduct, type EngineSticker } from "@/server/matching/engine";
import { extractStickerFromDocx } from "@/server/docx/extract";
import { syncMasterProductsFromCsv } from "@/server/masterProductSync";
import type { ParsedCsv } from "@/lib/csv";
import type { DashboardTotals } from "@/lib/dashboardMetrics";
import type {
  ActivityEvent,
  ItemMasterBatch,
  MatchResult,
  MatchType,
  Report,
  ReportType,
  ReviewAction,
  SessionProfile,
  StickerReference,
} from "@/types/frido";

/* ------------------------------------------------------------------ helpers */
const num = (value: string | null | undefined): number | undefined => {
  if (value === null || value === undefined || value === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

const iso = (date: Date | null | undefined): string => (date ? date.toISOString() : new Date().toISOString());

const DIMENSION_AND_WEIGHT_RAW_KEYS = new Set([
  "length",
  "lengthmm",
  "lengthcm",
  "width",
  "widthmm",
  "widthcm",
  "height",
  "heightmm",
  "heightcm",
  "dimensions",
  "dimension",
  "productdimensions",
  "weight",
  "weightg",
  "weightgms",
  "weightkg",
  "netweight",
]);

const normalizeRawHeaderKey = (key: string): string =>
  key.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Project full imported rawData down to only non-empty dimension and weight
 * attributes needed by Review Matches, preserving original header names and values
 * without modifying the underlying database record.
 */
export function projectDimensionAndWeightRawData(
  rawData: Record<string, string> | null | undefined
): Record<string, string> | undefined {
  if (!rawData) return undefined;
  const projected: Record<string, string> = {};
  let count = 0;
  for (const [key, value] of Object.entries(rawData)) {
    if (value === undefined || value === null) continue;
    const trimmed = String(value).trim();
    if (!trimmed) continue;
    if (DIMENSION_AND_WEIGHT_RAW_KEYS.has(normalizeRawHeaderKey(key))) {
      projected[key] = trimmed;
      count++;
    }
  }
  return count > 0 ? projected : undefined;
}

export function extractLegacyRawWeight(
  rawData: Record<string, string> | null | undefined
): string | undefined {
  if (!rawData) return undefined;
  for (const [key, value] of Object.entries(rawData)) {
    if (value === undefined || value === null) continue;
    const trimmed = String(value).trim();
    if (!trimmed) continue;
    const norm = normalizeRawHeaderKey(key);
    if (norm === "weightgms" || norm === "weightg" || norm === "weight" || norm === "weightkg" || norm === "netweight") {
      return trimmed;
    }
  }
  return undefined;
}

export function extractLegacyRawDimensions(
  rawData: Record<string, string> | null | undefined
): string | undefined {
  if (!rawData) return undefined;
  const pick = (...keys: string[]) => {
    const wanted = new Set(keys.map(normalizeRawHeaderKey));
    for (const [k, val] of Object.entries(rawData)) {
      if (val !== undefined && val !== null && String(val).trim() !== "" && wanted.has(normalizeRawHeaderKey(k))) {
        return String(val).trim();
      }
    }
    return null;
  };
  const lMm = pick("Length (mm)", "length_mm", "lengthMm");
  const wMm = pick("Width (mm)", "width_mm", "widthMm");
  const hMm = pick("Height (mm)", "height_mm", "heightMm");
  const mmParts = [lMm, wMm, hMm].filter(Boolean);
  if (mmParts.length >= 2) return `${mmParts.join(" × ")} mm`;

  const lCm = pick("Length (cm)", "Length", "length_cm", "lengthCm");
  const wCm = pick("Width (cm)", "Width", "width_cm", "widthCm");
  const hCm = pick("Height (cm)", "Height", "height_cm", "heightCm");
  const cmParts = [lCm, wCm, hCm].filter(Boolean);
  if (cmParts.length >= 2) return `${cmParts.join(" × ")} cm`;

  return pick("Dimensions", "Dimension", "Product Dimensions", "dimensions") ?? undefined;
}

function batchStatus(row: {
  processingStatus: "queued" | "processing" | "completed" | "failed";
  needsReviewCount: number;
  conflictCount: number;
}): ItemMasterBatch["status"] {
  if (row.processingStatus === "failed") return "failed";
  if (row.processingStatus !== "completed") return "processing";
  return row.needsReviewCount + row.conflictCount > 0 ? "in_review" : "completed";
}

export const batchColumns = {
  id: csvBatches.id,
  batchCode: csvBatches.batchCode,
  filename: csvBatches.filename,
  fileSize: csvBatches.fileSize,
  uploadedBy: csvBatches.uploadedBy,
  uploadedAt: csvBatches.uploadedAt,
  processingStatus: csvBatches.processingStatus,
  batchType: csvBatches.batchType,
  engineVersion: csvBatches.engineVersion,
  totalRows: csvBatches.totalRows,
  validRows: csvBatches.validRows,
  invalidRows: csvBatches.invalidRows,
  confirmedCount: csvBatches.confirmedCount,
  needsReviewCount: csvBatches.needsReviewCount,
  conflictCount: csvBatches.conflictCount,
  unmatchedCount: csvBatches.unmatchedCount,
  notes: csvBatches.notes,
  errorMessage: csvBatches.errorMessage,
  createdAt: csvBatches.createdAt,
};

export type BatchRowSummary = {
  id: string;
  batchCode: string;
  filename: string;
  fileSize: number | null;
  uploadedBy: string | null;
  uploadedAt: Date;
  processingStatus: "queued" | "processing" | "completed" | "failed";
  batchType?: string;
  engineVersion: string;
  totalRows: number;
  validRows: number;
  invalidRows: number;
  confirmedCount: number;
  needsReviewCount: number;
  conflictCount: number;
  unmatchedCount: number;
  notes: string | null;
  errorMessage: string | null;
  createdAt: Date;
};

function toBatch(row: BatchRowSummary, uploaderName: string): ItemMasterBatch {
  return {
    id: row.batchCode,
    uuid: row.id,
    csvFilename: row.filename,
    uploadDate: iso(row.uploadedAt),
    uploadedBy: uploaderName,
    totalProducts: row.totalRows,
    validRows: row.validRows,
    invalidRows: row.invalidRows,
    confirmedCount: row.confirmedCount,
    needsReviewCount: row.needsReviewCount,
    conflictCount: row.conflictCount,
    unmatchedCount: row.unmatchedCount,
    status: batchStatus(row),
    processingStatus: row.processingStatus,
    batchType: row.batchType === "sku_validation" ? "sku_validation" : "csv_import",
    engineVersion: row.engineVersion,
    errorMessage: row.errorMessage ?? undefined,
    notes: row.notes ?? undefined,
    fileSize: row.fileSize ?? undefined,
  };
}

type StickerRow = typeof stickerReferences.$inferSelect & { documentName: string; documentSource: string };

function toSticker(row: StickerRow): StickerReference {
  return {
    id: row.id,
    documentId: row.documentId,
    documentName: row.documentName,
    documentSource: row.documentSource === "seed_demo" ? "seed_demo" : "uploaded",
    stickerIdentifier: row.stickerIdentifier,
    productName: row.productName,
    commonName: row.commonName ?? undefined,
    netQuantity: row.netQuantity ?? undefined,
    dimensions: row.dimensions ?? undefined,
    manufacturingMonthYear: row.manufacturingMonthYear ?? undefined,
    batchNumber: row.batchNumber ?? undefined,
    packagedBy: row.packagedBy ?? undefined,
    marketedBy: row.marketedBy ?? undefined,
    manufacturerName: row.manufacturerName ?? undefined,
    countryOfOrigin: row.countryOfOrigin ?? undefined,
    mrp: num(row.mrp),
    customerCareDetails: row.customerCare ?? undefined,
    colorVariant: row.colorVariant ?? undefined,
    sizeVariant: row.sizeVariant ?? undefined,
    category: row.category ?? undefined,
    cmlNumber: row.cmlNumber ?? undefined,
    isStandard: row.isStandard ?? undefined,
    bisCertificationUrl: row.bisCertificationUrl ?? undefined,
    complianceType: row.complianceType ?? undefined,
    complianceYear: row.complianceYear ?? undefined,
    complianceCategory: row.complianceCategory ?? undefined,
    sourcePage: row.sourcePage ?? undefined,
    extractionSequence: row.extractionSequence ?? undefined,
    defaultPrintCopies: row.defaultPrintCopies ?? 2,
    duplicateCopiesDetected: row.duplicateCopiesDetected ?? 1,
    vendorRecordId: row.vendorRecordId ?? undefined,
    extendedMetadata: row.extendedMetadata ?? undefined,
    originalExtracted: row.originalExtracted ?? undefined,
    familyKey: row.familyKey ?? undefined,
    missingFields: row.missingFields ?? [],
    extractionStatus: row.extractionStatus,
    extractionNote: row.extractionNote ?? undefined,
    status: row.status === "archived" ? "archived" : "active",
    archivedReason: row.archivedReason ?? undefined,
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : undefined,
    lastUpdated: iso(row.updatedAt),
  };
}

export const productSelect = {
  matchId: matchResults.id,
  status: matchResults.status,
  matchType: matchResults.matchType,
  ruleId: matchResults.ruleId,
  ruleApplied: matchResults.ruleApplied,
  engineVersion: matchResults.engineVersion,
  reviewReason: matchResults.reviewReason,
  conflictWarnings: matchResults.conflictWarnings,
  evidence: matchResults.evidence,
  attributeComparisons: matchResults.attributeComparisons,
  reviewState: matchResults.reviewState,
  reviewedAt: matchResults.reviewedAt,
  lastUpdated: matchResults.lastUpdated,
  batchCode: csvBatches.batchCode,
  stickerId: matchResults.stickerId,
  candidateStickerIds: matchResults.candidateStickerIds,
  product: importedProducts,
  reviewerName: users.displayName,
  sticker: stickerReferences,
  stickerDocumentName: stickerDocuments.filename,
  stickerDocumentSource: stickerDocuments.source,
};

function getProductSelectQuery() {
  return db
    .select(productSelect)
    .from(matchResults)
    .innerJoin(csvBatches, eq(matchResults.batchId, csvBatches.id))
    .innerJoin(importedProducts, eq(matchResults.productId, importedProducts.id))
    .leftJoin(stickerReferences, eq(matchResults.stickerId, stickerReferences.id))
    .leftJoin(stickerDocuments, eq(stickerReferences.documentId, stickerDocuments.id))
    .leftJoin(users, eq(matchResults.reviewedBy, users.id));
}

export type ProductSelectRow = Awaited<ReturnType<typeof getProductSelectQuery>>[number];

async function fetchMatches(batchCodes?: string[], limit = 500): Promise<MatchResult[]> {
  const base = getProductSelectQuery();

  const rows = batchCodes && batchCodes.length > 0
    ? await base.where(inArray(csvBatches.batchCode, batchCodes)).orderBy(asc(importedProducts.rowNumber)).limit(limit)
    : await base.orderBy(desc(csvBatches.uploadedAt), asc(importedProducts.rowNumber)).limit(limit);

  return hydrateMatchRows(rows);
}

export async function fetchAllMatchesForBatch(batchId: string): Promise<MatchResult[]> {
  const CHUNK_SIZE = 1000;
  let offset = 0;
  const allRows: ProductSelectRow[] = [];

  while (true) {
    const chunk = await db
      .select(productSelect)
      .from(matchResults)
      .innerJoin(csvBatches, eq(matchResults.batchId, csvBatches.id))
      .innerJoin(importedProducts, eq(matchResults.productId, importedProducts.id))
      .leftJoin(stickerReferences, eq(matchResults.stickerId, stickerReferences.id))
      .leftJoin(stickerDocuments, eq(stickerReferences.documentId, stickerDocuments.id))
      .leftJoin(users, eq(matchResults.reviewedBy, users.id))
      .where(
        or(
          eq(csvBatches.batchCode, batchId),
          sql`${csvBatches.id}::text = ${batchId}`
        )
      )
      .orderBy(asc(importedProducts.rowNumber))
      .limit(CHUNK_SIZE)
      .offset(offset);

    allRows.push(...chunk);
    if (chunk.length < CHUNK_SIZE) {
      break;
    }
    offset += CHUNK_SIZE;
  }

  return hydrateMatchRows(allRows);
}

export async function hydrateMatchRows(
  rows: ProductSelectRow[],
  executor: typeof db = db
): Promise<MatchResult[]> {
  const matchIds = rows.map((r) => r.matchId);
  const decisions: Array<{
    decision: typeof reviewDecisions.$inferSelect;
    stickerIdentifier: string | null;
  }> = [];

  if (matchIds.length > 0) {
    for (let i = 0; i < matchIds.length; i += 500) {
      const slice = matchIds.slice(i, i + 500);
      const chunk = await executor
        .select({
          decision: reviewDecisions,
          stickerIdentifier: stickerReferences.stickerIdentifier,
        })
        .from(reviewDecisions)
        .leftJoin(stickerReferences, eq(reviewDecisions.selectedStickerId, stickerReferences.id))
        .where(inArray(reviewDecisions.matchId, slice))
        .orderBy(desc(reviewDecisions.createdAt));
      decisions.push(...chunk);
    }
  }

  const historyByMatch = new Map<string, ReviewAction[]>();
  for (const { decision, stickerIdentifier } of decisions) {
    const list = historyByMatch.get(decision.matchId) ?? [];
    list.push({
      id: decision.id,
      reviewer: decision.reviewerName,
      action:
        decision.action === "approve"
          ? "approved"
          : decision.action === "reject"
          ? "rejected"
          : decision.action === "defer"
          ? "kept_for_later"
          : decision.action === "mark_unmatched"
          ? "marked_unmatched"
          : "system_classified",
      previousStatus: decision.previousStatus,
      newStatus: decision.newStatus,
      timestamp: iso(decision.createdAt),
      note: decision.note ?? undefined,
      selectedStickerIdentifier: stickerIdentifier ?? undefined,
    });
    historyByMatch.set(decision.matchId, list);
  }

  // Collect all unique candidateStickerIds across all rows for bulk hydration
  const allCandidateIds = Array.from(
    new Set(rows.flatMap((r) => (r.candidateStickerIds as string[]) ?? []))
  );

  const candidateStickerMap = new Map<string, StickerReference>();
  if (allCandidateIds.length > 0) {
    for (let i = 0; i < allCandidateIds.length; i += 500) {
      const slice = allCandidateIds.slice(i, i + 500);
      const candidateRows = await executor
        .select({
          sticker: stickerReferences,
          documentName: stickerDocuments.filename,
          documentSource: stickerDocuments.source,
        })
        .from(stickerReferences)
        .leftJoin(stickerDocuments, eq(stickerReferences.documentId, stickerDocuments.id))
        .where(inArray(stickerReferences.id, slice));

      for (const cr of candidateRows) {
        candidateStickerMap.set(
          cr.sticker.id,
          toSticker({
            ...cr.sticker,
            documentName: cr.documentName ?? "unknown.docx",
            documentSource: cr.documentSource ?? "uploaded",
          })
        );
      }
    }
  }

  // Bulk hydrate canonical master_products compliance fields so global edits reflect immediately
  const skus = Array.from(
    new Set(rows.map((r) => r.product.productCode.trim().toUpperCase()).filter(Boolean))
  );
  const masterBySku = new Map<
    string,
    {
      cmlNumber: string | null;
      isStandard: string | null;
      complianceType: string | null;
      complianceYear: string | null;
      complianceCategory: string | null;
      manualEditedFields: string[];
    }
  >();
  if (skus.length > 0) {
    for (let i = 0; i < skus.length; i += 500) {
      const slice = skus.slice(i, i + 500);
      const mpRows = await executor
        .select({
          productCode: masterProducts.productCode,
          cmlNumber: masterProducts.cmlNumber,
          isStandard: masterProducts.isStandard,
          complianceType: masterProducts.complianceType,
          complianceYear: masterProducts.complianceYear,
          complianceCategory: masterProducts.complianceCategory,
          manualEditedFields: masterProducts.manualEditedFields,
        })
        .from(masterProducts)
        .where(inArray(masterProducts.productCode, slice));
      for (const mp of mpRows) {
        masterBySku.set(mp.productCode.trim().toUpperCase(), mp);
      }
    }
  }

  return rows.map((row) => {
    const sticker = row.sticker
      ? toSticker({
          ...row.sticker,
          documentName: row.stickerDocumentName ?? "unknown.docx",
          documentSource: row.stickerDocumentSource ?? "uploaded",
        })
      : null;
    const p = row.product;
    const master = masterBySku.get(p.productCode.trim().toUpperCase());
    const candidateIds: string[] = (row.candidateStickerIds as string[]) ?? [];
    const candidateStickers = candidateIds
      .map((id) => candidateStickerMap.get(id))
      .filter((s): s is StickerReference => s !== undefined);
    return {
      id: row.matchId,
      batchId: row.batchCode,
      product: {
        id: p.id,
        productCode: p.productCode,
        name: p.name ?? "",
        description: p.description ?? undefined,
        categoryCode: p.categoryCode ?? undefined,
        scanIdentifier: p.scanIdentifier ?? undefined,
        brand: p.brand ?? "Frido",
        color: p.color ?? undefined,
        size: p.size ?? undefined,
        dimensions:
          [p.lengthCm, p.widthCm, p.heightCm].filter(Boolean).join(" × ") ||
          extractLegacyRawDimensions(p.rawData) ||
          undefined,
        lengthCm: p.lengthCm ?? undefined,
        widthCm: p.widthCm ?? undefined,
        heightCm: p.heightCm ?? undefined,
        weightG:
          p.weightG ??
          extractLegacyRawWeight(p.rawData),
        basePrice: num(p.basePrice),
        costPrice: num(p.costPrice),
        mrp: num(p.mrp) ?? 0,
        enabled: p.enabled ?? undefined,
        type: p.type ?? undefined,
        componentProductCode: p.componentProductCode ?? undefined,
        catalogCategory: p.catalogCategory ?? undefined,
        cmlNumber: master?.cmlNumber ?? undefined,
        isStandard: master?.isStandard ?? undefined,
        complianceType: master?.complianceType ?? undefined,
        complianceYear: master?.complianceYear ?? undefined,
        complianceCategory: master?.complianceCategory ?? undefined,
        manualEditedFields: master?.manualEditedFields ?? [],
        rawData: projectDimensionAndWeightRawData(p.rawData),
      },
      matchedSticker: sticker,
      candidateStickers: candidateStickers.length > 0 ? candidateStickers : (sticker ? [sticker] : []),
      matchType: (row.matchType as MatchType) ?? "no_reference",
      status: row.status,
      matchingRuleApplied: row.ruleApplied,
      ruleId: row.ruleId,
      engineVersion: row.engineVersion,
      reviewReason: row.reviewReason ?? undefined,
      conflictWarnings: row.conflictWarnings ?? [],
      evidence: ((row.evidence as Array<{ code: string; type: string; title: string; detail: string }>) ?? []).map((item, index) => ({
        id: `${row.matchId}-ev-${index}`,
        code: item.code,
        type: item.type as "positive" | "warning" | "conflict" | "neutral",
        title: item.title,
        detail: item.detail,
      })),
      attributeComparisons: (row.attributeComparisons ?? []) as MatchResult["attributeComparisons"],
      reviewHistory: historyByMatch.get(row.matchId) ?? [
        {
          id: `${row.matchId}-system`,
          reviewer: "Matching engine",
          action: "system_classified",
          previousStatus: "new",
          newStatus: row.status,
          timestamp: iso(row.lastUpdated),
          note: `Classified by engine ${row.engineVersion} using ${row.ruleId}.`,
        },
      ],
      reviewState: (row.reviewState as MatchResult["reviewState"]) ?? "pending",
      reviewedByName: row.reviewerName ?? undefined,
      reviewedAt: row.reviewedAt ? iso(row.reviewedAt) : undefined,
      lastUpdated: iso(row.lastUpdated),
    } satisfies MatchResult;
  });
}

/* ---------------------------------------------------------------- bootstrap */
export async function getBootstrap(user: SessionUser) {
  const stickerRows = await db
    .select({
      reference: stickerReferences,
      documentName: stickerDocuments.filename,
      documentSource: stickerDocuments.source,
    })
    .from(stickerReferences)
    .innerJoin(stickerDocuments, eq(stickerReferences.documentId, stickerDocuments.id))
    .where(eq(stickerReferences.status, "active"))
    .orderBy(asc(stickerReferences.stickerIdentifier));

  const vendorRows = await db
    .select()
    .from(vendorCmlRecords)
    .where(eq(vendorCmlRecords.sourceLabel, "vendor_cml_table"))
    .orderBy(asc(vendorCmlRecords.serialNo));

  const batchRows = await db
    .select({ batch: batchColumns, uploaderName: users.displayName })
    .from(csvBatches)
    .leftJoin(users, eq(csvBatches.uploadedBy, users.id))
    .orderBy(desc(csvBatches.uploadedAt))
    .limit(200);

  const reportRows = await db
    .select({ report: reports, batchCode: csvBatches.batchCode, batch: batchColumns })
    .from(reports)
    .innerJoin(csvBatches, eq(reports.batchId, csvBatches.id))
    .orderBy(desc(reports.generatedAt))
    .limit(100);

  const activityRows = await db
    .select({ event: auditEvents, batchCode: csvBatches.batchCode })
    .from(auditEvents)
    .leftJoin(csvBatches, eq(auditEvents.batchId, csvBatches.id))
    .orderBy(desc(auditEvents.createdAt))
    .limit(40);

  const latestBatch = batchRows[0];
  const matches = await fetchMatches(latestBatch ? [latestBatch.batch.batchCode] : undefined, 300);

  const [batchStatsRow] = await db
    .select({
      totalBatches: sql<number>`count(*)::int`,
      completedBatches: sql<number>`count(*) filter (where ${csvBatches.processingStatus} = 'completed')::int`,
      processingBatches: sql<number>`count(*) filter (where ${csvBatches.processingStatus} = 'processing')::int`,
      failedBatches: sql<number>`count(*) filter (where ${csvBatches.processingStatus} = 'failed')::int`,
      totalUploadedRows: sql<number>`coalesce(sum(case when ${csvBatches.processingStatus} = 'completed' then ${csvBatches.totalRows} else 0 end), 0)::int`,
      validRows: sql<number>`coalesce(sum(case when ${csvBatches.processingStatus} = 'completed' then ${csvBatches.validRows} else 0 end), 0)::int`,
      invalidRows: sql<number>`coalesce(sum(case when ${csvBatches.processingStatus} = 'completed' then ${csvBatches.invalidRows} else 0 end), 0)::int`,
      confirmed: sql<number>`coalesce(sum(case when ${csvBatches.processingStatus} = 'completed' then ${csvBatches.confirmedCount} else 0 end), 0)::int`,
      needsReview: sql<number>`coalesce(sum(case when ${csvBatches.processingStatus} = 'completed' then ${csvBatches.needsReviewCount} else 0 end), 0)::int`,
      conflicts: sql<number>`coalesce(sum(case when ${csvBatches.processingStatus} = 'completed' then ${csvBatches.conflictCount} else 0 end), 0)::int`,
      unmatched: sql<number>`coalesce(sum(case when ${csvBatches.processingStatus} = 'completed' then ${csvBatches.unmatchedCount} else 0 end), 0)::int`,
    })
    .from(csvBatches);

  const confirmedTotal = Number(batchStatsRow?.confirmed ?? 0);
  const needsReviewTotal = Number(batchStatsRow?.needsReview ?? 0);
  const conflictsTotal = Number(batchStatsRow?.conflicts ?? 0);
  const unmatchedTotal = Number(batchStatsRow?.unmatched ?? 0);
  const dashboardTotals: DashboardTotals = {
    totalBatches: Number(batchStatsRow?.totalBatches ?? 0),
    completedBatches: Number(batchStatsRow?.completedBatches ?? 0),
    processingBatches: Number(batchStatsRow?.processingBatches ?? 0),
    failedBatches: Number(batchStatsRow?.failedBatches ?? 0),
    totalUploadedRows: Number(batchStatsRow?.totalUploadedRows ?? 0),
    validRows: Number(batchStatsRow?.validRows ?? 0),
    invalidRows: Number(batchStatsRow?.invalidRows ?? 0),
    classifiedTotal: confirmedTotal + needsReviewTotal + conflictsTotal + unmatchedTotal,
    confirmed: confirmedTotal,
    needsReview: needsReviewTotal,
    conflicts: conflictsTotal,
    unmatched: unmatchedTotal,
  };

  const pendingRows = await getProductSelectQuery()
    .where(
      and(
        eq(csvBatches.processingStatus, "completed"),
        inArray(matchResults.status, ["needs_review", "conflict"])
      )
    )
    .orderBy(desc(csvBatches.uploadedAt), asc(importedProducts.rowNumber))
    .limit(4);
  const pendingReviewMatches = await hydrateMatchRows(pendingRows);

  return {
    user: toSessionProfile(user),
    stickers: stickerRows.map((row) =>
      toSticker({
        ...row.reference,
        documentName: row.documentName,
        documentSource: row.documentSource,
      })
    ),
    vendors: vendorRows.map(serializeVendorCmlRecord),
    batches: batchRows.map((row) => toBatch(row.batch, row.uploaderName ?? "Unknown")),
    matches,
    pendingReviewMatches,
    dashboardTotals,
    reports: reportRows.map((row) => toReport(row.report, row.batchCode, row.batch)),
    activities: activityRows.map(
      (row): ActivityEvent => ({
        id: row.event.id,
        type: row.event.type,
        title: row.event.title,
        description: row.event.description ?? "",
        timestamp: iso(row.event.createdAt),
        actor: row.event.actorName,
        batchId: row.batchCode ?? undefined,
      })
    ),
    engineVersion: ENGINE_VERSION,
    fetchedAt: new Date().toISOString(),
  };
}

export function toSessionProfile(user: SessionUser): SessionProfile {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    jobTitle: user.jobTitle,
    role: user.role,
  };
}

function toReport(
  row: typeof reports.$inferSelect,
  batchCode: string,
  batch: BatchRowSummary
): Report {
  return {
    id: row.reportCode,
    uuid: row.id,
    batchId: batchCode,
    csvFilename: batch.filename,
    generatedDate: iso(row.generatedAt),
    generatedBy: row.generatedByName,
    reportType: row.reportType,
    productCount: row.productCount,
    confirmedCount: batch.confirmedCount,
    needsReviewCount: batch.needsReviewCount,
    conflictCount: batch.conflictCount,
    unmatchedCount: batch.unmatchedCount,
  };
}

/* --------------------------------------------------------------- batch write */
function isCsvBatchCodeUniqueConflict(error: unknown): boolean {
  const pgErr = extractPgError(error);
  if (pgErr?.code === "23505" && pgErr.constraint === "csv_batches_code_unique") {
    return true;
  }
  if (error instanceof ApiError && error.details && typeof error.details === "object") {
    const details = error.details as { code?: unknown; constraint?: unknown };
    return (
      details.code === "UNIQUE_VIOLATION" &&
      details.constraint === "csv_batches_code_unique"
    );
  }
  return false;
}

async function allocateBatchCodeInTx(
  tx: Pick<typeof db, "select">,
  uploadedAt: Date,
  explicitBatchCode: string | undefined,
  forceDisambiguate: boolean
): Promise<string> {
  if (explicitBatchCode) {
    if (!forceDisambiguate) {
      const existingExplicit = await tx
        .select({ id: csvBatches.id })
        .from(csvBatches)
        .where(eq(csvBatches.batchCode, explicitBatchCode))
        .limit(1);
      if (!existingExplicit.some((row) => Boolean(row.id))) {
        return explicitBatchCode;
      }
      return `${explicitBatchCode}-${Math.floor(Math.random() * 900 + 100)}`;
    }
    return explicitBatchCode;
  }

  const existing = await tx.select({ count: sql<number>`count(*)::int` }).from(csvBatches);
  const sequence = (existing[0]?.count ?? 0) + 1;
  const baseCode = `BATCH-${uploadedAt.getFullYear()}-${String(40 + sequence).padStart(3, "0")}`;

  if (!forceDisambiguate) {
    const collision = await tx
      .select({ id: csvBatches.id })
      .from(csvBatches)
      .where(eq(csvBatches.batchCode, baseCode))
      .limit(1);
    if (!collision.some((row) => Boolean(row.id))) {
      return baseCode;
    }
  }

  for (let saltTry = 0; saltTry < 5; saltTry++) {
    const suffix = Math.floor(Math.random() * 900 + 100);
    const candidate = `${baseCode}-${suffix}`;
    const suffixCollision = await tx
      .select({ id: csvBatches.id })
      .from(csvBatches)
      .where(eq(csvBatches.batchCode, candidate))
      .limit(1);
    if (!suffixCollision.some((row) => Boolean(row.id))) {
      return candidate;
    }
  }

  return `${baseCode}-${Date.now().toString(36).slice(-4).toUpperCase()}`;
}

export async function createBatchFromCsv(options: {
  parsed: ParsedCsv;
  rawCsv: string;
  fileSize: number;
  user: SessionUser;
  uploadedAt?: Date;
  notes?: string;
  batchCode?: string;
  skipAudit?: boolean;
  dbInstance?: typeof db;
}): Promise<{ batchCode: string; matchCount: number }> {
  const { parsed, rawCsv, fileSize, user, uploadedAt = new Date(), notes, dbInstance = db } = options;

  let attemptsUsed = 0;
  let forceDisambiguate = false;

  while (attemptsUsed < MAX_LOCK_ATTEMPTS) {
    try {
      return await runWithBoundedLockRetry(
        {
          op: "csv_batch_import",
          statementTimeoutMs: 15000,
          lockTimeoutMs: 10000,
          maxAttempts: MAX_LOCK_ATTEMPTS - attemptsUsed,
          dbInstance,
        },
        async (tx) => {
          attemptsUsed += 1;

          const batchCode = await allocateBatchCodeInTx(
            tx,
            uploadedAt,
            options.batchCode,
            forceDisambiguate
          );

          // Reload active stickers and mappings inside every transaction attempt so retries
          // and matching always reflect fresh committed state without adding Tier 0-5 locks.
          const stickers = await fetchEngineStickers(tx);
          const mappings = await fetchEngineMappings(tx);

          const [batch] = await tx
            .insert(csvBatches)
            .values({
              batchCode,
              filename: parsed.filename,
              fileSize,
              rawCsv,
              uploadedBy: user.id,
              uploadedAt,
              processingStatus: "processing",
              batchType: "csv_import",
              engineVersion: ENGINE_VERSION,
              totalRows: parsed.totalRows,
              validRows: parsed.validRows,
              invalidRows: parsed.invalidRows,
              notes: notes ?? null,
              createdAt: uploadedAt,
            })
            .returning();

          const CHUNK_SIZE = 500;
          const insertedMap = new Map<number, string>();
          if (parsed.rows.length > 0) {
            for (let i = 0; i < parsed.rows.length; i += CHUNK_SIZE) {
              const slice = parsed.rows.slice(i, i + CHUNK_SIZE);
              const insertedRows = await tx
                .insert(importedProducts)
                .values(
                  slice.map((row) => ({
                    batchId: batch.id,
                    rowNumber: row.rowNumber,
                    categoryCode: row.data.categoryCode,
                    productCode: row.data.productCode || `UNKNOWN-ROW-${row.rowNumber}`,
                    name: row.data.name,
                    description: row.data.description,
                    scanIdentifier: row.data.scanIdentifier,
                    brand: row.data.brand,
                    color: row.data.color,
                    size: row.data.size,
                    lengthCm: row.data.lengthCm,
                    widthCm: row.data.widthCm,
                    heightCm: row.data.heightCm,
                    weightG: row.data.weightG,
                    basePrice: row.data.basePrice !== null ? String(row.data.basePrice) : null,
                    costPrice: row.data.costPrice !== null ? String(row.data.costPrice) : null,
                    mrp: row.data.mrp !== null ? String(row.data.mrp) : null,
                    enabled: row.data.enabled,
                    type: row.data.type,
                    componentProductCode: row.data.componentProductCode,
                    catalogCategory: row.data.catalogCategory,
                    rawData: row.raw,
                    isValid: row.isValid,
                    validationIssues: row.issues,
                  }))
                )
                .returning({ id: importedProducts.id, rowNumber: importedProducts.rowNumber });

              for (const r of insertedRows) {
                insertedMap.set(r.rowNumber, r.id);
              }
            }
          }

          const validRows = parsed.rows.filter((row) => row.isValid);
          const engineProducts: EngineProduct[] = validRows.map((row) => ({
            id: insertedMap.get(row.rowNumber) ?? "",
            rowNumber: row.rowNumber,
            categoryCode: row.data.categoryCode,
            productCode: row.data.productCode,
            name: row.data.name,
            description: row.data.description,
            scanIdentifier: row.data.scanIdentifier,
            brand: row.data.brand,
            color: row.data.color,
            size: row.data.size,
            lengthCm: row.data.lengthCm,
            widthCm: row.data.widthCm,
            heightCm: row.data.heightCm,
            weightG: row.data.weightG,
            mrp: row.data.mrp,
            type: row.data.type,
            catalogCategory: row.data.catalogCategory,
            cmlNumber: row.data.cmlNumber,
            isStandard: row.data.isStandard,
            complianceType: row.data.complianceType,
            complianceYear: row.data.complianceYear,
            complianceCategory: row.data.complianceCategory,
          }));

          await syncMasterProductsFromCsv({
            executor: tx,
            parsed,
            batchId: batch.id,
            user,
            syncedAt: uploadedAt,
          });

          const results = matchBatch(engineProducts, stickers, mappings);

          if (results.length > 0) {
            for (let i = 0; i < results.length; i += CHUNK_SIZE) {
              const slice = results.slice(i, i + CHUNK_SIZE);
              await tx.insert(matchResults).values(
                slice.map((result) => ({
                  batchId: batch.id,
                  productId: result.productId,
                  stickerId: result.stickerId,
                  candidateStickerIds: result.candidateStickerIds,
                  status: result.status,
                  matchType: result.matchType,
                  ruleId: result.ruleId,
                  ruleApplied: result.ruleApplied,
                  engineVersion: ENGINE_VERSION,
                  reviewReason: result.reviewReason,
                  conflictWarnings: result.conflictWarnings,
                  evidence: result.evidence,
                  attributeComparisons: result.attributeComparisons,
                  reviewState: "pending",
                  lastUpdated: uploadedAt,
                }))
              );
            }
          }

          const counts = {
            confirmedCount: results.filter((r) => r.status === "confirmed").length,
            needsReviewCount: results.filter((r) => r.status === "needs_review").length,
            conflictCount: results.filter((r) => r.status === "conflict").length,
            unmatchedCount: results.filter((r) => r.status === "unmatched").length,
          };

          await tx
            .update(csvBatches)
            .set({ ...counts, processingStatus: "completed" })
            .where(eq(csvBatches.id, batch.id));

          await tx.insert(processingRuns).values({
            batchId: batch.id,
            engineVersion: ENGINE_VERSION,
            startedAt: uploadedAt,
            finishedAt: new Date(),
            status: "completed",
            stats: { ...counts, invalidRows: parsed.invalidRows },
          });

          if (!options.skipAudit) {
            await tx.insert(auditEvents).values([
              {
                actorId: user.id,
                actorName: user.displayName,
                type: "csv_uploaded",
                title: "Item Master CSV uploaded",
                description: `${parsed.filename} imported as ${batchCode} (${parsed.totalRows} rows).`,
                batchId: batch.id,
                createdAt: uploadedAt,
              },
              {
                actorId: user.id,
                actorName: user.displayName,
                type: "matching_completed",
                title: `Matching completed for ${batchCode}`,
                description: `${results.length} valid rows classified with engine ${ENGINE_VERSION}; ${counts.confirmedCount} confirmed, ${counts.needsReviewCount} needs review, ${counts.conflictCount} conflicts, ${counts.unmatchedCount} unmatched.`,
                batchId: batch.id,
                createdAt: uploadedAt,
              },
            ]);
          }

          return { batchCode, matchCount: results.length };
        }
      );
    } catch (error) {
      if (!options.batchCode && isCsvBatchCodeUniqueConflict(error) && attemptsUsed < MAX_LOCK_ATTEMPTS) {
        forceDisambiguate = true;
        const jitterMs = 15 + Math.floor(Math.random() * 36);
        await new Promise<void>((resolve) => setTimeout(resolve, jitterMs));
        continue;
      }
      throw error;
    }
  }

  throw new ApiError(409, "Unable to allocate a unique CSV batch code after retries");
}

export async function fetchEngineStickers(
  executor: Pick<typeof db, "select"> = db
): Promise<EngineSticker[]> {
  const rows = await executor
    .select({ sticker: stickerReferences })
    .from(stickerReferences)
    .where(eq(stickerReferences.status, "active"));
  return rows.map(({ sticker }) => ({
    id: sticker.id,
    stickerIdentifier: sticker.stickerIdentifier,
    productName: sticker.productName,
    commonName: sticker.commonName,
    colorVariant: sticker.colorVariant,
    sizeVariant: sticker.sizeVariant,
    mrp: num(sticker.mrp) ?? null,
    dimensions: sticker.dimensions,
    netQuantity: sticker.netQuantity,
    cmlNumber: sticker.cmlNumber,
    isStandard: sticker.isStandard,
    complianceType: sticker.complianceType,
    complianceYear: sticker.complianceYear,
    complianceCategory: sticker.complianceCategory,
    extractionStatus: sticker.extractionStatus,
    extractionNote: sticker.extractionNote,
    familyKey: sticker.familyKey,
  }));
}

export async function fetchEngineMappings(
  executor: Pick<typeof db, "select"> = db
): Promise<EngineMapping[]> {
  const rows = await executor.select().from(productFamilyMappings);
  return rows.map((row) => ({
    id: row.id,
    familyKey: row.familyKey,
    stickerIdentifier: row.stickerIdentifier,
    csvPattern: row.csvPattern,
    matchField: row.matchField === "scan_identifier" ? "scan_identifier" : "product_code",
    isActive: row.isActive,
    note: row.note,
  }));
}

/* ------------------------------------------------------------- batch detail */
export async function resolveBatch(codeOrId: string) {
  const rows = await db
    .select({ batch: csvBatches, uploaderName: users.displayName })
    .from(csvBatches)
    .leftJoin(users, eq(csvBatches.uploadedBy, users.id))
    .where(
      or(
        eq(csvBatches.batchCode, codeOrId),
        sql`${csvBatches.id}::text = ${codeOrId}`
      )
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function getBatchDetail(codeOrId: string) {
  const resolved = await resolveBatch(codeOrId);
  if (!resolved) throw new ApiError(404, "Batch not found");
  const matches = await fetchAllMatchesForBatch(resolved.batch.batchCode);
  const products = await db
    .select()
    .from(importedProducts)
    .where(eq(importedProducts.batchId, resolved.batch.id))
    .orderBy(asc(importedProducts.rowNumber));
  return {
    batch: toBatch(resolved.batch, resolved.uploaderName ?? "Unknown"),
    rawCsv: resolved.batch.rawCsv ?? "",
    products: products.map((p) => ({
      id: p.id,
      rowNumber: p.rowNumber,
      productCode: p.productCode,
      name: p.name,
      mrp: num(p.mrp) ?? null,
      isValid: p.isValid,
      issues: p.validationIssues,
      raw: p.rawData,
    })),
    matches,
  };
}

export async function getBatchInvalidProducts(codeOrId: string) {
  const resolved = await resolveBatch(codeOrId);
  if (!resolved) throw new ApiError(404, "Batch not found");

  const products = await db
    .select({
      id: importedProducts.id,
      rowNumber: importedProducts.rowNumber,
      productCode: importedProducts.productCode,
      name: importedProducts.name,
      mrp: importedProducts.mrp,
      isValid: importedProducts.isValid,
      issues: importedProducts.validationIssues,
      raw: importedProducts.rawData,
    })
    .from(importedProducts)
    .where(
      and(
        eq(importedProducts.batchId, resolved.batch.id),
        eq(importedProducts.isValid, false)
      )
    )
    .orderBy(asc(importedProducts.rowNumber));

  return {
    batch: toBatch(resolved.batch, resolved.uploaderName ?? "Unknown"),
    invalidProducts: products,
  };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* ---------------------------------------------------------- review decisions */
export async function recordReviewDecision(options: {
  matchId: string;
  user: SessionUser;
  action: "approve" | "reject" | "defer" | "mark_unmatched";
  stickerId?: string | null;
  note?: string;
  dbInstance?: DbLike;
}) {
  const { user, action, note, dbInstance = db } = options;
  const matchUuid = assertValidUuid(options.matchId, "match ID");
  const requestedStickerRaw = options.stickerId?.trim() || null;

  return runWithBoundedLockRetry(
    { op: "record_review_decision", dbInstance },
    async (tx) => {
      let lockedMatch: Awaited<ReturnType<typeof lockMatchResultsForUpdate>>[number];
      let targetSticker: Awaited<ReturnType<typeof lockStickerReferencesForUpdate>>[number] | null = null;

      if (action === "approve") {
        if (requestedStickerRaw) {
          if (UUID_PATTERN.test(requestedStickerRaw)) {
            const lockedStickers = await lockStickerReferencesForUpdate(tx, {
              ids: [requestedStickerRaw],
            });
            if (lockedStickers.length === 0) {
              throw new ApiError(422, "Selected sticker reference does not exist");
            }
            const lockedMatches = await lockMatchResultsForUpdate(tx, [matchUuid]);
            if (lockedMatches.length === 0) {
              throw new ApiError(404, "Match result not found");
            }
            targetSticker = lockedStickers[0];
            lockedMatch = lockedMatches[0];
          } else {
            const normalizedRequested = requestedStickerRaw.toUpperCase();
            await acquireStickerIdentifierLocks19402(tx, [normalizedRequested]);
            const lockedStickers = await lockStickerReferencesForUpdate(tx, {
              identifiers: [normalizedRequested],
            });
            if (lockedStickers.length === 0) {
              throw new ApiError(422, "Selected sticker reference does not exist");
            }
            const lockedMatches = await lockMatchResultsForUpdate(tx, [matchUuid]);
            if (lockedMatches.length === 0) {
              throw new ApiError(404, "Match result not found");
            }
            const activeMatches = lockedStickers.filter((s) => s.status === "active");
            if (activeMatches.length === 0) {
              throw new ApiError(
                409,
                "Cannot approve match: selected sticker reference is archived",
                { code: "ARCHIVED_STICKER_CANNOT_APPROVE" }
              );
            }
            if (activeMatches.length > 1) {
              throw new ApiError(
                409,
                "Multiple active sticker references share this identifier; resolve duplicates before approving.",
                { code: "DUPLICATE_ACTIVE_STICKER_IDENTIFIER" }
              );
            }
            targetSticker = activeMatches[0];
            lockedMatch = lockedMatches[0];
          }
        } else {
          const observedRows = await tx
            .select({ id: matchResults.id, stickerId: matchResults.stickerId })
            .from(matchResults)
            .where(eq(matchResults.id, matchUuid))
            .limit(1);

          const observed = observedRows[0];
          if (!observed) {
            throw new ApiError(404, "Match result not found");
          }
          if (!observed.stickerId) {
            throw new ApiError(422, "Approval requires a selected sticker reference");
          }

          const lockedStickers = await lockStickerReferencesForUpdate(tx, {
            ids: [observed.stickerId],
          });
          const lockedMatches = await lockMatchResultsForUpdate(tx, [matchUuid]);
          if (lockedMatches.length === 0) {
            throw new ApiError(404, "Match result not found");
          }
          lockedMatch = lockedMatches[0];
          if (lockedMatch.stickerId !== observed.stickerId) {
            throw new RetryableLockCoverageError(
              "Selected sticker reference changed while acquiring locks; retrying.",
              {
                requiredKeys: lockedMatch.stickerId ? [lockedMatch.stickerId] : [],
                lockedKeys: [observed.stickerId],
              }
            );
          }
          if (lockedStickers.length === 0) {
            throw new ApiError(422, "Selected sticker reference does not exist");
          }
          targetSticker = lockedStickers[0];
        }

        if (targetSticker.status !== "active") {
          throw new ApiError(
            409,
            "Cannot approve match: selected sticker reference is archived",
            {
              code: "ARCHIVED_STICKER_CANNOT_APPROVE",
              stickerId: targetSticker.id,
            }
          );
        }
      } else {
        const lockedMatches = await lockMatchResultsForUpdate(tx, [matchUuid]);
        if (lockedMatches.length === 0) {
          throw new ApiError(404, "Match result not found");
        }
        lockedMatch = lockedMatches[0];
      }

      const [batch] = await lockCsvBatchesForUpdate(tx, [lockedMatch.batchId]);
      if (!batch) {
        throw new ApiError(404, "Batch not found");
      }

      const [product] = await tx
        .select()
        .from(importedProducts)
        .where(eq(importedProducts.id, lockedMatch.productId))
        .limit(1);
      if (!product) {
        throw new ApiError(404, "Imported product not found");
      }

      const previousStatus = lockedMatch.status;
      let newStatus: "confirmed" | "needs_review" | "conflict" | "unmatched" = previousStatus;
      let reviewState: "pending" | "approved" | "rejected" | "deferred" = "pending";
      let stickerId = lockedMatch.stickerId;
      let selectedStickerId = lockedMatch.stickerId;

      if (action === "approve" && targetSticker) {
        if (product.isValid === false) {
          const originLabel =
            product.rowKind === "sku_validation_row" || batch.batchType === "sku_validation"
              ? "SKU validation row"
              : "CSV import row";
          throw new ApiError(
            422,
            `Cannot approve match: ${originLabel} for "${product.productCode}" failed validation.`,
            {
              code: "INVALID_PRODUCT_CANNOT_APPROVE",
              productCode: product.productCode,
              rowKind: product.rowKind ?? null,
              batchType: batch.batchType ?? null,
              validationIssues: product.validationIssues ?? [],
            }
          );
        }

        const candidateIds: string[] = (lockedMatch.candidateStickerIds as string[]) ?? [];
        let isCandidate = candidateIds.includes(targetSticker.id);

        if (!isCandidate) {
          const normalizedTargetIdentifier = targetSticker.stickerIdentifier.trim().toUpperCase();
          const activeMappings = await tx
            .select()
            .from(productFamilyMappings)
            .where(
              and(
                eq(productFamilyMappings.isActive, true),
                sql`upper(pg_catalog.btrim(${productFamilyMappings.stickerIdentifier})) = ${normalizedTargetIdentifier}`
              )
            );
          const code = (product.productCode ?? "").trim().toUpperCase();
          const scan = (product.scanIdentifier ?? "").trim().toUpperCase();
          isCandidate = activeMappings.some((m) => {
            const source = m.matchField === "scan_identifier" ? scan : code;
            if (!source) return false;
            const pat = m.csvPattern.trim().toUpperCase();
            if (pat.endsWith("*")) {
              return source.startsWith(pat.slice(0, -1));
            }
            return pat === source;
          });
        }

        if (!isCandidate) {
          throw new ApiError(422, "Selected sticker is not a valid candidate for this match");
        }

        if (previousStatus === "conflict" && (!note || note.trim() === "")) {
          throw new ApiError(422, "Conflict overrides require a reviewer justification note");
        }

        stickerId = targetSticker.id;
        selectedStickerId = targetSticker.id;
        newStatus = "confirmed";
        reviewState = "approved";
      } else if (action === "reject" || action === "mark_unmatched") {
        newStatus = "unmatched";
        reviewState = "rejected";
        stickerId = null;
      } else {
        reviewState = "deferred";
      }

      const now = new Date();
      const [updatedMatch] = await tx
        .update(matchResults)
        .set({
          status: newStatus,
          stickerId,
          reviewState,
          reviewedBy: user.id,
          reviewedAt: now,
          lastUpdated: now,
          reviewReason:
            action === "approve"
              ? note ?? "Manually approved after reviewer verification."
              : action === "reject" || action === "mark_unmatched"
              ? note ?? "Candidate reference rejected; product requires a new reference."
              : lockedMatch.reviewReason,
        })
        .where(eq(matchResults.id, lockedMatch.id))
        .returning();

      await tx.insert(reviewDecisions).values({
        matchId: lockedMatch.id,
        reviewerId: user.id,
        reviewerName: user.displayName,
        action,
        previousStatus,
        newStatus,
        selectedStickerId,
        note: note ?? null,
      });

      const totals = await tx
        .select({
          confirmed: sql<number>`count(*) filter (where ${matchResults.status} = 'confirmed')::int`,
          needsReview: sql<number>`count(*) filter (where ${matchResults.status} = 'needs_review')::int`,
          conflicts: sql<number>`count(*) filter (where ${matchResults.status} = 'conflict')::int`,
          unmatched: sql<number>`count(*) filter (where ${matchResults.status} = 'unmatched')::int`,
        })
        .from(matchResults)
        .where(eq(matchResults.batchId, lockedMatch.batchId));

      await tx
        .update(csvBatches)
        .set({
          confirmedCount: totals[0]?.confirmed ?? 0,
          needsReviewCount: totals[0]?.needsReview ?? 0,
          conflictCount: totals[0]?.conflicts ?? 0,
          unmatchedCount: totals[0]?.unmatched ?? 0,
        })
        .where(eq(csvBatches.id, lockedMatch.batchId));

      await tx.insert(auditEvents).values({
        actorId: user.id,
        actorName: user.displayName,
        type:
          action === "approve"
            ? "match_approved"
            : action === "defer"
            ? "match_deferred"
            : "match_rejected",
        title:
          action === "approve"
            ? `Match approved for ${product.productCode}`
            : action === "defer"
            ? `Match kept for later: ${product.productCode}`
            : `Match rejected for ${product.productCode}`,
        description: note ?? `Decision recorded in ${batch.batchCode}.`,
        batchId: lockedMatch.batchId,
      });

      return {
        matchId: updatedMatch.id,
        status: updatedMatch.status,
        reviewState: updatedMatch.reviewState,
        batchId: batch.batchCode,
      };
    }
  );
}

export async function bulkApproveMatches(
  matchIds: string[],
  user: SessionUser,
  dbInstance: typeof db = db
) {
  const validatedIds = matchIds.map((id) => assertValidUuid(id, "match ID"));
  const results: Array<{ matchId: string; approved: boolean; reason?: string }> = [];

  for (const matchId of validatedIds) {
    const rows = await dbInstance
      .select({
        match: matchResults,
        productIsValid: importedProducts.isValid,
        productRowKind: importedProducts.rowKind,
      })
      .from(matchResults)
      .leftJoin(importedProducts, eq(matchResults.productId, importedProducts.id))
      .where(eq(matchResults.id, matchId))
      .limit(1);

    const record = rows[0];
    if (!record) {
      results.push({ matchId, approved: false, reason: "Match result not found" });
      continue;
    }

    if (record.productIsValid === false) {
      const originLabel =
        record.productRowKind === "sku_validation_row" ? "SKU validation row" : "imported row";
      results.push({
        matchId,
        approved: false,
        reason: `Invalid ${originLabel} failed validation — bulk approval skipped`,
      });
      continue;
    }

    // Conflict matches require individual review
    if (record.match.status === "conflict") {
      results.push({
        matchId,
        approved: false,
        reason: "Conflict matches require individual review — bulk approval skipped",
      });
      continue;
    }

    // No sticker reference means approval cannot proceed
    if (record.match.stickerId === null) {
      results.push({
        matchId,
        approved: false,
        reason: "No verified sticker reference — approval requires a sticker selection",
      });
      continue;
    }

    try {
      const result = await recordReviewDecision({
        matchId,
        user,
        action: "approve",
        note: "Bulk approval from Matching Results (verified reference required).",
        dbInstance,
      });
      results.push({ matchId, approved: result.status === "confirmed" });
    } catch (error) {
      results.push({
        matchId,
        approved: false,
        reason: error instanceof ApiError ? error.message : "Approval failed",
      });
    }
  }
  return { approved: results.filter((r) => r.approved).length, results };
}

/* ----------------------------------------------------------------- stickers */
export async function addStickerDocx(options: {
  buffer: Buffer;
  filename: string;
  fileSize: number;
  user: SessionUser;
  dbInstance?: DbLike;
}) {
  const dbInstance = options.dbInstance ?? db;
  const contentHash = createHash("sha256").update(options.buffer).digest("hex");
  const extracted = await extractStickerFromDocx(options.buffer, options.filename);
  if (!extracted.stickerIdentifier || extracted.stickerIdentifier.trim() === "") {
    throw new ApiError(
      422,
      "No sticker identifier could be extracted from this document. Add an explicit identifier label and retry.",
      { missingFields: extracted.missingFields }
    );
  }

  const normalizedIdentifier = extracted.stickerIdentifier.trim().toUpperCase();
  const extractionStatus = extracted.extractionStatus;

  const result = await withAppTransaction(
    { op: "sticker_upload_docx", dbInstance },
    async (tx) => {
      await acquireDocHashLock19403(tx, contentHash);
      await acquireStickerIdentifierLocks19402(tx, [normalizedIdentifier]);

      const existingDocs = await lockStickerDocumentsForUpdate(tx, contentHash);
      if (existingDocs.length > 0) {
        throw new ApiError(
          409,
          `Duplicate document upload: "${existingDocs[0].filename}" has an identical content hash.`,
          {
            code: "DUPLICATE_DOCUMENT_HASH",
            existingDocumentId: existingDocs[0].id,
            existingFilename: existingDocs[0].filename,
          }
        );
      }

      const existingStickers = await lockStickerReferencesForUpdate(tx, {
        identifiers: [normalizedIdentifier],
      });
      const activeCollisions = existingStickers.filter((s) => s.status === "active");
      if (activeCollisions.length > 0) {
        throw new ApiError(
          409,
          `Active sticker reference "${normalizedIdentifier}" already exists in the library. Archive or edit the existing reference instead of creating a duplicate.`,
          {
            code: "DUPLICATE_ACTIVE_STICKER_IDENTIFIER",
            existingStickerId: activeCollisions[0].id,
            stickerIdentifier: normalizedIdentifier,
          }
        );
      }

      const [document] = await tx
        .insert(stickerDocuments)
        .values({
          filename: options.filename,
          source: "uploaded",
          fileSize: options.fileSize,
          contentHash,
          uploadedBy: options.user.id,
          extractionStatus,
          extractionNote: extracted.extractionNote,
          extractedAt: new Date(),
        })
        .returning();

      const [reference] = await tx
        .insert(stickerReferences)
        .values({
          documentId: document.id,
          stickerIdentifier: normalizedIdentifier,
          productName: extracted.productName ?? "Unidentified product (verify DOCX)",
          commonName: extracted.commonName,
          netQuantity: extracted.netQuantity,
          dimensions: extracted.dimensions,
          manufacturingMonthYear: extracted.manufacturingMonthYear,
          batchNumber: extracted.batchNumber,
          packagedBy: extracted.packagedBy,
          marketedBy: extracted.marketedBy,
          countryOfOrigin: extracted.countryOfOrigin,
          mrp: extracted.mrp !== null ? String(extracted.mrp) : null,
          customerCare: extracted.customerCare,
          colorVariant: extracted.colorVariant,
          sizeVariant: extracted.sizeVariant,
          category: extracted.familyKey,
          cmlNumber: extracted.cmlNumber,
          isStandard: extracted.isStandard,
          complianceType: extracted.complianceType,
          complianceYear: extracted.complianceYear,
          complianceCategory: extracted.complianceCategory,
          originalExtracted: {
            cmlNumber: extracted.cmlNumber,
            isStandard: extracted.isStandard,
            complianceType: extracted.complianceType,
            complianceYear: extracted.complianceYear,
            complianceCategory: extracted.complianceCategory,
          },
          missingFields: extracted.missingFields,
          extractionStatus,
          extractionNote: extracted.extractionNote,
          familyKey: extracted.familyKey,
          status: "active",
        })
        .returning();

      await tx.insert(auditEvents).values({
        actorId: options.user.id,
        actorName: options.user.displayName,
        type: "sticker_document_imported",
        title: `Sticker reference imported: ${normalizedIdentifier}`,
        description: `${options.filename} extracted with mammoth (${extracted.missingFields.length} missing field(s)).`,
      });

      return { document, reference };
    }
  );

  return {
    documentId: result.document.id,
    stickerId: result.reference.id,
    stickerIdentifier: normalizedIdentifier,
    extractionStatus,
    missingFields: extracted.missingFields,
  };
}

export async function addFamilyMapping(options: {
  user: SessionUser;
  familyKey: string;
  stickerIdentifier: string;
  csvPattern: string;
  matchField: "product_code" | "scan_identifier";
  note?: string;
  dbInstance?: DbLike;
}) {
  const dbInstance = options.dbInstance ?? db;
  const normalizedIdentifier = options.stickerIdentifier.trim().toUpperCase();
  if (!normalizedIdentifier) {
    throw new ApiError(422, "Sticker identifier is required");
  }

  return withAppTransaction(
    { op: "add_family_mapping", dbInstance },
    async (tx) => {
      await acquireStickerIdentifierLocks19402(tx, [normalizedIdentifier]);
      const lockedStickers = await lockStickerReferencesForUpdate(tx, {
        identifiers: [normalizedIdentifier],
      });

      if (lockedStickers.length === 0) {
        throw new ApiError(422, "Sticker identifier not found in the library");
      }

      const activeStickers = lockedStickers.filter((s) => s.status === "active");
      if (activeStickers.length === 0) {
        throw new ApiError(
          409,
          `Cannot add mapping: sticker "${normalizedIdentifier}" is archived.`,
          { code: "ARCHIVED_STICKER_CANNOT_MAP" }
        );
      }
      if (activeStickers.length > 1) {
        throw new ApiError(
          409,
          `Multiple active sticker references share "${normalizedIdentifier}"; resolve duplicates before mapping.`,
          { code: "DUPLICATE_ACTIVE_STICKER_IDENTIFIER" }
        );
      }

      const canonicalIdentifier = activeStickers[0].stickerIdentifier.trim().toUpperCase();
      const [mapping] = await tx
        .insert(productFamilyMappings)
        .values({
          familyKey: options.familyKey.trim(),
          stickerIdentifier: canonicalIdentifier,
          csvPattern: options.csvPattern.trim(),
          matchField: options.matchField,
          note: options.note ?? null,
          approvedBy: options.user.id,
        })
        .returning();

      await tx.insert(auditEvents).values({
        actorId: options.user.id,
        actorName: options.user.displayName,
        type: "mapping_approved",
        title: `Mapping approved: ${options.csvPattern.trim()} → ${canonicalIdentifier}`,
        description: options.note ?? "Explicit family mapping added by administrator.",
      });

      return mapping;
    }
  );
}

/* ------------------------------------------------------------------ reports */
export async function countScopedMatchesForBatch(
  batchId: string,
  reportType: ReportType
): Promise<number> {
  const scope = reportTypeScope(reportType);
  const conditions = [eq(matchResults.batchId, batchId)];

  if (scope === "confirmed") {
    conditions.push(eq(matchResults.status, "confirmed"));
  } else if (scope === "conflict") {
    conditions.push(eq(matchResults.status, "conflict"));
  } else if (scope === "reviewed") {
    conditions.push(
      or(
        sql`coalesce(${matchResults.reviewState}, '') != 'pending'`,
        eq(matchResults.status, "needs_review"),
        eq(matchResults.status, "conflict")
      )!
    );
  }

  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(matchResults)
    .where(and(...conditions));

  return row?.count ?? 0;
}

export async function createReport(options: {
  batchCodeOrId: string;
  reportType: ReportType;
  user: SessionUser;
}) {
  const resolved = await resolveBatch(options.batchCodeOrId);
  if (!resolved) throw new ApiError(404, "Batch not found");

  const productCount = await countScopedMatchesForBatch(resolved.batch.id, options.reportType);
  const sequence = await db.select({ count: sql<number>`count(*)::int` }).from(reports);
  const reportCode = `RPT-${new Date().getFullYear()}-${String(110 + (sequence[0]?.count ?? 0)).padStart(3, "0")}`;

  const [inserted] = await db
    .insert(reports)
    .values({
      reportCode,
      batchId: resolved.batch.id,
      reportType: options.reportType,
      generatedBy: options.user.id,
      generatedByName: options.user.displayName,
      productCount,
    })
    .returning();

  await db.insert(auditEvents).values({
    actorId: options.user.id,
    actorName: options.user.displayName,
    type: "report_generated",
    title: `PDF report generated: ${reportCode}`,
    description: `${options.reportType} report for ${resolved.batch.batchCode} (${productCount} products).`,
    batchId: resolved.batch.id,
  });

  return toReport(inserted, resolved.batch.batchCode, resolved.batch);
}

export function reportTypeScope(type: ReportType): string {
  switch (type) {
    case "approved_only":
      return "confirmed";
    case "conflict_report":
      return "conflict";
    case "review_report":
      return "reviewed";
    case "batch_summary":
      return "all";
    default:
      return "all";
  }
}

export async function getReportPdfData(codeOrId: string) {
  const rows = await db
    .select({ report: reports, batch: csvBatches, uploaderName: users.displayName })
    .from(reports)
    .innerJoin(csvBatches, eq(reports.batchId, csvBatches.id))
    .leftJoin(users, eq(csvBatches.uploadedBy, users.id))
    .where(or(eq(reports.reportCode, codeOrId), sql`${reports.id}::text = ${codeOrId}`))
    .limit(1);

  const record = rows[0];
  if (!record) throw new ApiError(404, "Report not found");

  const matches = await fetchAllMatchesForBatch(record.batch.batchCode);
  const scoped = scopeMatches(reportTypeScope(record.report.reportType), matches);

  return {
    report: record.report,
    batch: record.batch,
    uploaderName: record.uploaderName ?? "Unknown",
    matches: scoped,
  };
}

function scopeMatches(scope: string, matches: MatchResult[]): MatchResult[] {
  if (scope === "confirmed") return matches.filter((m) => m.status === "confirmed");
  if (scope === "conflict") return matches.filter((m) => m.status === "conflict");
  if (scope === "reviewed") {
    return matches.filter((m) => m.reviewState !== "pending" || m.status === "needs_review" || m.status === "conflict");
  }
  return matches;
}

/* -------------------------------------------------------------- preferences */
export async function updateUserPreferences(user: SessionUser, preferences: Record<string, unknown>) {
  const merged = { ...user.preferences, ...preferences };
  await db.update(users).set({ preferences: merged }).where(eq(users.id, user.id));
  return merged;
}

export async function listUsers() {
  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      displayName: users.displayName,
      jobTitle: users.jobTitle,
      role: users.role,
      isActive: users.isActive,
      createdAt: users.createdAt,
    })
    .from(users)
    .orderBy(asc(users.displayName));
  return rows.map((row) => ({ ...row, createdAt: iso(row.createdAt) }));
}

export async function getSystemHealth() {
  const [counts] = await db
    .select({
      batches: sql<number>`(select count(*) from ${csvBatches})::int`,
      products: sql<number>`(select count(*) from ${importedProducts})::int`,
      matches: sql<number>`(select count(*) from ${matchResults})::int`,
      stickers: sql<number>`(select count(*) from ${stickerReferences})::int`,
      documents: sql<number>`(select count(*) from ${stickerDocuments})::int`,
      conflicts: sql<number>`(select count(*) from ${matchResults} where status = 'conflict')::int`,
      decisions: sql<number>`(select count(*) from ${reviewDecisions})::int`,
      reports: sql<number>`(select count(*) from ${reports})::int`,
    })
    .from(csvBatches)
    .limit(1);

  const lastSync = await db.select({ uploadedAt: csvBatches.uploadedAt }).from(csvBatches).orderBy(desc(csvBatches.uploadedAt)).limit(1);

  return {
    database: "connected",
    engineVersion: ENGINE_VERSION,
    counts: counts ?? {
      batches: 0,
      products: 0,
      matches: 0,
      stickers: 0,
      documents: 0,
      conflicts: 0,
      decisions: 0,
      reports: 0,
    },
    lastBatchAt: lastSync[0] ? iso(lastSync[0].uploadedAt) : null,
  };
}
