import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db as defaultDb } from "@/db";
import {
  attributeEditHistory,
  auditEvents,
  csvBatches,
  importedProducts,
  masterProducts,
  matchResults,
  reviewDecisions,
  stickerDocuments,
  stickerReferences,
  vendorCmlRecords,
} from "@/db/schema";
import {
  classifyCanonicalProductCategory,
  cleanCmlValue,
  computeProductDataStatus,
  extractRawCmlList,
} from "@/lib/productCategories";
import { decodeSkuParam, ApiError } from "@/server/errors";

export interface FieldProvenanceRow {
  field: string;
  label: string;
  currentValue: string | null;
  sourceValue: string | null;
  isManuallyEdited: boolean;
  differsFromSource: boolean;
  lastEditedBy: string | null;
  lastEditedAt: string | null;
}

function readRawField(
  raw: Record<string, string> | null | undefined,
  keys: string[]
): string | null {
  if (!raw || typeof raw !== "object") return null;
  const normalized = new Map<string, string>();
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== "string") continue;
    normalized.set(k.trim().toLowerCase().replace(/[^a-z0-9]+/g, ""), v.trim());
  }
  for (const key of keys) {
    const val = normalized.get(key.toLowerCase().replace(/[^a-z0-9]+/g, ""));
    if (val) return val;
  }
  return null;
}

export function buildProductFieldProvenance(
  product: typeof masterProducts.$inferSelect,
  editHistory: Array<typeof attributeEditHistory.$inferSelect>
): FieldProvenanceRow[] {
  const manualSet = new Set(product.manualEditedFields ?? []);
  const raw = product.rawData ?? {};
  const latestEditByField = new Map<string, typeof attributeEditHistory.$inferSelect>();
  for (const entry of editHistory) {
    if (!latestEditByField.has(entry.fieldName)) {
      latestEditByField.set(entry.fieldName, entry);
    }
  }

  const specs: Array<{
    field: string;
    label: string;
    currentValue: string | null;
    rawKeys: string[];
  }> = [
    { field: "name", label: "Product Name", currentValue: product.name ?? null, rawKeys: ["Name", "Item Name", "Product Name"] },
    { field: "scanIdentifier", label: "Barcode / Scan ID", currentValue: product.scanIdentifier ?? null, rawKeys: ["Scan Identifier", "Barcode", "EAN"] },
    { field: "color", label: "Colour", currentValue: product.color ?? null, rawKeys: ["Color", "Colour"] },
    { field: "size", label: "Size", currentValue: product.size ?? null, rawKeys: ["Size"] },
    { field: "mrp", label: "MRP (₹)", currentValue: product.mrp ? String(Number(product.mrp)) : null, rawKeys: ["MRP", "Price"] },
    { field: "catalogCategory", label: "Catalog Category", currentValue: product.catalogCategory ?? null, rawKeys: ["Sub Category", "Catalog Category Full Name", "Product Category"] },
    { field: "cmlNumber", label: "CM/L Number", currentValue: product.cmlNumber ?? null, rawKeys: ["CM/L", "CML Number", "CM/L 1"] },
    { field: "isStandard", label: "IS Standard", currentValue: product.isStandard ?? null, rawKeys: ["IS Standard", "IS CODE"] },
    { field: "complianceType", label: "Compliance Type", currentValue: product.complianceType ?? null, rawKeys: ["Compliance Type"] },
    { field: "complianceYear", label: "Compliance Year", currentValue: product.complianceYear ?? null, rawKeys: ["Year", "Compliance Year"] },
    { field: "complianceCategory", label: "Compliance Category", currentValue: product.complianceCategory ?? null, rawKeys: ["Category", "Compliance Category"] },
  ];

  return specs.map((spec) => {
    const sourceVal = readRawField(raw, spec.rawKeys);
    const edit = latestEditByField.get(spec.field);
    const currentNorm = spec.currentValue?.trim() ?? null;
    const sourceNorm = sourceVal?.trim() ?? null;
    const differs = Boolean(
      currentNorm !== sourceNorm && !(currentNorm === null && sourceNorm === null)
    );
    return {
      field: spec.field,
      label: spec.label,
      currentValue: currentNorm,
      sourceValue: sourceNorm,
      isManuallyEdited: manualSet.has(spec.field) || edit?.source === "manual_edit",
      differsFromSource: differs,
      lastEditedBy: edit?.editedByName ?? null,
      lastEditedAt: edit?.editedAt ? edit.editedAt.toISOString() : null,
    };
  });
}

export async function getProductFullDetail(
  rawSku: string,
  dbInstance: typeof defaultDb = defaultDb
) {
  const sku = decodeSkuParam(rawSku);
  const rows = await dbInstance
    .select()
    .from(masterProducts)
    .where(eq(masterProducts.productCode, sku))
    .limit(1);

  if (rows.length === 0) {
    throw new ApiError(404, "Product not found");
  }

  const row = rows[0];
  const categoryClassification = classifyCanonicalProductCategory({
    catalogCategory: row.catalogCategory,
    complianceCategory: row.complianceCategory,
    categoryCode: row.categoryCode,
    type: row.type,
    rawData: row.rawData,
  });
  const statusSummary = computeProductDataStatus({
    isValid: row.isValid,
    validationIssues: row.validationIssues,
    mrp: row.mrp,
    cmlNumber: row.cmlNumber,
    isStandard: row.isStandard,
    catalogCategory: row.catalogCategory,
    complianceCategory: row.complianceCategory,
    categoryCode: row.categoryCode,
    type: row.type,
    rawData: row.rawData,
  });

  const [sourceBatchRows, importRows, editRows, directStickerRows, allVendorRows] =
    await Promise.all([
      row.importedFromBatchId
        ? dbInstance
            .select({
              id: csvBatches.id,
              batchCode: csvBatches.batchCode,
              filename: csvBatches.filename,
              uploadedAt: csvBatches.uploadedAt,
              batchType: csvBatches.batchType,
            })
            .from(csvBatches)
            .where(eq(csvBatches.id, row.importedFromBatchId))
            .limit(1)
        : Promise.resolve([]),
      dbInstance
        .select({
          id: importedProducts.id,
          batchId: importedProducts.batchId,
          rowNumber: importedProducts.rowNumber,
          name: importedProducts.name,
          mrp: importedProducts.mrp,
          isValid: importedProducts.isValid,
          validationIssues: importedProducts.validationIssues,
          rawData: importedProducts.rawData,
          rowKind: importedProducts.rowKind,
          batchCode: csvBatches.batchCode,
          filename: csvBatches.filename,
          uploadedAt: csvBatches.uploadedAt,
        })
        .from(importedProducts)
        .innerJoin(csvBatches, eq(importedProducts.batchId, csvBatches.id))
        .where(eq(importedProducts.productCode, sku))
        .orderBy(desc(csvBatches.uploadedAt))
        .limit(20),
      dbInstance
        .select()
        .from(attributeEditHistory)
        .where(
          and(
            eq(attributeEditHistory.entityType, "master_product"),
            eq(attributeEditHistory.entityKey, sku)
          )
        )
        .orderBy(desc(attributeEditHistory.editedAt))
        .limit(50),
      dbInstance
        .select({
          id: stickerReferences.id,
          stickerIdentifier: stickerReferences.stickerIdentifier,
          productName: stickerReferences.productName,
          commonName: stickerReferences.commonName,
          mrp: stickerReferences.mrp,
          manufacturerName: stickerReferences.manufacturerName,
          cmlNumber: stickerReferences.cmlNumber,
          isStandard: stickerReferences.isStandard,
          complianceType: stickerReferences.complianceType,
          complianceYear: stickerReferences.complianceYear,
          complianceCategory: stickerReferences.complianceCategory,
          status: stickerReferences.status,
          extractionStatus: stickerReferences.extractionStatus,
          missingFields: stickerReferences.missingFields,
          sourcePage: stickerReferences.sourcePage,
          documentName: stickerDocuments.filename,
          vendorRecordId: stickerReferences.vendorRecordId,
          vendorName: vendorCmlRecords.vendorName,
          vendorVerificationStatus: vendorCmlRecords.verificationStatus,
        })
        .from(stickerReferences)
        .innerJoin(stickerDocuments, eq(stickerReferences.documentId, stickerDocuments.id))
        .leftJoin(vendorCmlRecords, eq(stickerReferences.vendorRecordId, vendorCmlRecords.id))
        .where(eq(stickerReferences.stickerIdentifier, sku))
        .orderBy(desc(stickerReferences.updatedAt)),
      dbInstance.select().from(vendorCmlRecords),
    ]);

  const importedIds = importRows.map((r) => r.id);
  const matchRows =
    importedIds.length > 0
      ? await dbInstance
          .select({
            id: matchResults.id,
            batchId: matchResults.batchId,
            batchCode: csvBatches.batchCode,
            stickerId: matchResults.stickerId,
            stickerIdentifier: stickerReferences.stickerIdentifier,
            status: matchResults.status,
            matchType: matchResults.matchType,
            ruleApplied: matchResults.ruleApplied,
            reviewState: matchResults.reviewState,
            reviewReason: matchResults.reviewReason,
            lastUpdated: matchResults.lastUpdated,
          })
          .from(matchResults)
          .innerJoin(csvBatches, eq(matchResults.batchId, csvBatches.id))
          .leftJoin(stickerReferences, eq(matchResults.stickerId, stickerReferences.id))
          .where(inArray(matchResults.productId, importedIds))
          .orderBy(desc(matchResults.lastUpdated))
          .limit(20)
      : [];

  const matchIds = matchRows.map((m) => m.id);
  const decisionRows =
    matchIds.length > 0
      ? await dbInstance
          .select({
            id: reviewDecisions.id,
            matchId: reviewDecisions.matchId,
            action: reviewDecisions.action,
            actorName: reviewDecisions.reviewerName,
            note: reviewDecisions.note,
            previousStatus: reviewDecisions.previousStatus,
            newStatus: reviewDecisions.newStatus,
            createdAt: reviewDecisions.createdAt,
          })
          .from(reviewDecisions)
          .where(inArray(reviewDecisions.matchId, matchIds))
          .orderBy(desc(reviewDecisions.createdAt))
          .limit(30)
      : [];

  // Label & audit activity tied to SKU / its batches
  const batchIds = Array.from(new Set(importRows.map((r) => r.batchId)));
  const activityRows = await dbInstance
    .select()
    .from(auditEvents)
    .where(
      batchIds.length > 0
        ? sql`(${auditEvents.batchId} IN (${sql.join(batchIds.map((id) => sql`${id}`), sql`, `)}) OR ${auditEvents.description} ILIKE ${`%${sku}%`} OR ${auditEvents.title} ILIKE ${`%${sku}%`})`
        : sql`(${auditEvents.description} ILIKE ${`%${sku}%`} OR ${auditEvents.title} ILIKE ${`%${sku}%`})`
    )
    .orderBy(desc(auditEvents.createdAt))
    .limit(30);

  const rawCmls = extractRawCmlList(row.rawData);
  const cleanedOwnCml = cleanCmlValue(row.cmlNumber);
  const cmlPool = Array.from(new Set([...(cleanedOwnCml ? [cleanedOwnCml] : []), ...rawCmls]));
  const matchingVendors = allVendorRows.filter(
    (v) =>
      (v.cmlNumber && cmlPool.includes(cleanCmlValue(v.cmlNumber) ?? "")) ||
      directStickerRows.some((s) => s.vendorRecordId === v.id)
  );

  return {
    id: row.id,
    productCode: row.productCode,
    name: row.name ?? "",
    scanIdentifier: row.scanIdentifier ?? null,
    categoryCode: row.categoryCode ?? null,
    brand: row.brand ?? null,
    color: row.color ?? null,
    size: row.size ?? null,
    mrp: row.mrp ? Number(row.mrp) : null,
    basePrice: row.basePrice ? Number(row.basePrice) : null,
    costPrice: row.costPrice ? Number(row.costPrice) : null,
    lengthMm: row.lengthMm ?? null,
    widthMm: row.widthMm ?? null,
    heightMm: row.heightMm ?? null,
    weightG: row.weightG ?? null,
    type: row.type ?? null,
    catalogCategory: row.catalogCategory ?? null,
    cmlNumber: row.cmlNumber ?? null,
    isStandard: row.isStandard ?? null,
    complianceType: row.complianceType ?? null,
    complianceYear: row.complianceYear ?? null,
    complianceCategory: row.complianceCategory ?? null,
    manualEditedFields: row.manualEditedFields ?? [],
    rawData: row.rawData,
    isValid: row.isValid,
    validationIssues: row.validationIssues ?? [],
    rowVersion: row.rowVersion,
    lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
    updatedAt: row.updatedAt?.toISOString() ?? null,
    categoryClassification,
    statusSummary,
    rawCmlCandidates: rawCmls,
    sourceBatch: sourceBatchRows[0]
      ? {
          id: sourceBatchRows[0].id,
          batchCode: sourceBatchRows[0].batchCode,
          filename: sourceBatchRows[0].filename,
          uploadedAt: sourceBatchRows[0].uploadedAt.toISOString(),
          batchType: sourceBatchRows[0].batchType,
        }
      : null,
    importHistory: importRows.map((r) => ({
      id: r.id,
      batchId: r.batchId,
      batchCode: r.batchCode,
      filename: r.filename,
      rowNumber: r.rowNumber,
      name: r.name,
      mrp: r.mrp ? Number(r.mrp) : null,
      isValid: r.isValid,
      validationIssues: r.validationIssues,
      rowKind: r.rowKind,
      uploadedAt: r.uploadedAt.toISOString(),
    })),
    linkedStickers: directStickerRows.map((s) => ({
      ...s,
      mrp: s.mrp ? Number(s.mrp) : null,
    })),
    vendorLinks: matchingVendors.map((v) => ({
      id: v.id,
      serialNo: v.serialNo,
      vendorName: v.vendorName,
      cmlNumber: v.cmlNumber,
      isStandard: v.isStandard,
      complianceType: v.complianceType,
      complianceYear: v.complianceYear,
      sourceLabel: v.sourceLabel,
      verificationStatus: v.verificationStatus,
      verificationNote: v.verificationNote,
    })),
    matchHistory: matchRows.map((m) => ({
      ...m,
      lastUpdated: m.lastUpdated.toISOString(),
    })),
    reviewDecisions: decisionRows.map((d) => ({
      ...d,
      createdAt: d.createdAt.toISOString(),
    })),
    editHistory: editRows.map((e) => ({
      id: e.id,
      fieldName: e.fieldName,
      oldValue: e.oldValue,
      newValue: e.newValue,
      source: e.source,
      editedByName: e.editedByName,
      editedAt: e.editedAt.toISOString(),
    })),
    fieldProvenance: buildProductFieldProvenance(row, editRows),
    labelActivity: activityRows.map((a) => ({
      id: a.id,
      type: a.type,
      title: a.title,
      description: a.description,
      actorName: a.actorName,
      createdAt: a.createdAt.toISOString(),
    })),
  };
}
