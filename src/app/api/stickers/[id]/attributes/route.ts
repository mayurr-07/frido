import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  attributeEditHistory,
  auditEvents,
  stickerDocuments,
  stickerReferences,
} from "@/db/schema";
import {
  validateExtendedStickerPatch,
  validateStickerMetadataPatch,
} from "@/lib/compliance";
import { ApiError, apiErrorResponse, requireAdmin, requireUser } from "@/server/auth";

export const dynamic = "force-dynamic";

function computeMissingFieldsFromReference(sr: {
  stickerIdentifier: string | null;
  productName: string | null;
  mrp: string | null;
  netQuantity: string | null;
  dimensions: string | null;
  marketedBy: string | null;
  packagedBy: string | null;
}): string[] {
  const missing: string[] = [];
  if (!sr.stickerIdentifier) missing.push("Sticker Identifier");
  if (!sr.productName) missing.push("Product Name");
  if (!sr.mrp) missing.push("MRP");
  if (!sr.netQuantity) missing.push("Net Quantity");
  if (!sr.dimensions) missing.push("Dimensions");
  if (!sr.marketedBy && !sr.packagedBy) missing.push("Packaged & Marketed By");
  return missing;
}

function deriveFamilyKeyFromIdentifier(identifier: string): string {
  return identifier.split("-").slice(0, 3).join("-");
}

function serializeSticker(
  sr: typeof stickerReferences.$inferSelect,
  doc?: { filename: string; source: string } | null
) {
  return {
    id: sr.id,
    documentId: sr.documentId,
    documentName: doc?.filename ?? "",
    documentSource: doc?.source === "seed_demo" ? "seed_demo" : "uploaded",
    stickerIdentifier: sr.stickerIdentifier,
    productName: sr.productName,
    commonName: sr.commonName ?? undefined,
    netQuantity: sr.netQuantity ?? undefined,
    dimensions: sr.dimensions ?? undefined,
    manufacturingMonthYear: sr.manufacturingMonthYear ?? undefined,
    batchNumber: sr.batchNumber ?? undefined,
    packagedBy: sr.packagedBy ?? undefined,
    marketedBy: sr.marketedBy ?? undefined,
    manufacturerName: sr.manufacturerName ?? undefined,
    countryOfOrigin: sr.countryOfOrigin ?? undefined,
    mrp: sr.mrp ? Number(sr.mrp) : undefined,
    customerCareDetails: sr.customerCare ?? undefined,
    colorVariant: sr.colorVariant ?? undefined,
    sizeVariant: sr.sizeVariant ?? undefined,
    category: sr.category ?? undefined,
    cmlNumber: sr.cmlNumber ?? undefined,
    isStandard: sr.isStandard ?? undefined,
    bisCertificationUrl: sr.bisCertificationUrl ?? undefined,
    complianceType: sr.complianceType ?? undefined,
    complianceYear: sr.complianceYear ?? undefined,
    complianceCategory: sr.complianceCategory ?? undefined,
    sourcePage: sr.sourcePage ?? undefined,
    extractionSequence: sr.extractionSequence ?? undefined,
    defaultPrintCopies: sr.defaultPrintCopies ?? 2,
    duplicateCopiesDetected: sr.duplicateCopiesDetected ?? 1,
    vendorRecordId: sr.vendorRecordId ?? undefined,
    extendedMetadata: sr.extendedMetadata ?? undefined,
    originalExtracted: sr.originalExtracted ?? undefined,
    familyKey: sr.familyKey ?? undefined,
    missingFields: sr.missingFields ?? [],
    extractionStatus: sr.extractionStatus,
    extractionNote: sr.extractionNote ?? undefined,
    lastUpdated: sr.updatedAt.toISOString(),
  };
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireUser();
    const { id } = await params;

    const [stickerRows, historyRows] = await Promise.all([
      db
        .select({
          sticker: stickerReferences,
          filename: stickerDocuments.filename,
          source: stickerDocuments.source,
        })
        .from(stickerReferences)
        .leftJoin(stickerDocuments, eq(stickerReferences.documentId, stickerDocuments.id))
        .where(eq(stickerReferences.id, id))
        .limit(1),
      db
        .select()
        .from(attributeEditHistory)
        .where(
          and(
            eq(attributeEditHistory.entityType, "sticker_reference"),
            eq(attributeEditHistory.entityKey, id)
          )
        )
        .orderBy(desc(attributeEditHistory.editedAt))
        .limit(30),
    ]);

    if (stickerRows.length === 0) {
      return NextResponse.json({ error: "Sticker reference not found" }, { status: 404 });
    }

    const row = stickerRows[0];
    return NextResponse.json({
      ok: true,
      sticker: serializeSticker(row.sticker, {
        filename: row.filename ?? "",
        source: row.source ?? "uploaded",
      }),
      history: historyRows.map((h) => ({
        id: h.id,
        fieldName: h.fieldName,
        oldValue: h.oldValue,
        newValue: h.newValue,
        source: h.source,
        editedByName: h.editedByName,
        editedAt: h.editedAt.toISOString(),
      })),
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAdmin();
    const { id } = await params;

    const rawBody = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!rawBody || typeof rawBody !== "object") {
      throw new ApiError(400, "Invalid JSON payload");
    }

    const validation = validateStickerMetadataPatch(rawBody);
    const extValidation = validateExtendedStickerPatch(rawBody);
    if (!validation.ok || !extValidation.ok) {
      throw new ApiError(
        422,
        validation.formError ?? "Validation failed",
        { fieldErrors: { ...validation.errors, ...extValidation.errors } }
      );
    }

    const result = await db.transaction(async (tx) => {
      const existingRows = await tx
        .select({
          sticker: stickerReferences,
          filename: stickerDocuments.filename,
          source: stickerDocuments.source,
        })
        .from(stickerReferences)
        .leftJoin(stickerDocuments, eq(stickerReferences.documentId, stickerDocuments.id))
        .where(eq(stickerReferences.id, id))
        .limit(1);

      const row = existingRows[0];
      if (!row) {
        throw new ApiError(404, "Sticker reference not found");
      }

      const sr = row.sticker;
      const now = new Date();
      const historyInserts: Array<typeof attributeEditHistory.$inferInsert> = [];
      const changedSummary: string[] = [];

      // Validate Sticker Identifier uniqueness before saving when changed
      const requestedIdentifier = validation.values.stickerIdentifier;
      if (
        requestedIdentifier !== undefined &&
        requestedIdentifier !== null &&
        requestedIdentifier !== sr.stickerIdentifier
      ) {
        const duplicateCheck = await tx
          .select({ id: stickerReferences.id, productName: stickerReferences.productName })
          .from(stickerReferences)
          .where(
            and(
              ne(stickerReferences.id, id),
              sql`upper(${stickerReferences.stickerIdentifier}) = ${requestedIdentifier}`
            )
          )
          .limit(1);

        if (duplicateCheck.length > 0) {
          throw new ApiError(
            409,
            `Sticker Identifier "${requestedIdentifier}" already exists on "${duplicateCheck[0].productName}". Duplicate identifiers are not allowed.`,
            {
              fieldErrors: {
                stickerIdentifier: `Identifier "${requestedIdentifier}" is already assigned to another sticker reference.`,
              },
            }
          );
        }
      }

      // Snapshot original extracted values once before any manual edits overwrite sticker_references columns.
      // Never mutate sticker_documents rows or original Word binary artifacts.
      const originalSnapshot = sr.originalExtracted ?? {
        stickerIdentifier: sr.stickerIdentifier,
        productName: sr.productName,
        commonName: sr.commonName ?? null,
        netQuantity: sr.netQuantity ?? null,
        dimensions: sr.dimensions ?? null,
        colorVariant: sr.colorVariant ?? null,
        sizeVariant: sr.sizeVariant ?? null,
        manufacturerName: sr.manufacturerName ?? null,
        manufacturingMonthYear: sr.manufacturingMonthYear ?? null,
        packagedBy: sr.packagedBy ?? null,
        marketedBy: sr.marketedBy ?? null,
        countryOfOrigin: sr.countryOfOrigin ?? null,
        bisCertificationUrl: sr.bisCertificationUrl ?? null,
        batchNumber: sr.batchNumber ?? null,
        mrp: sr.mrp ? Number(sr.mrp) : null,
        customerCareDetails: sr.customerCare ?? null,
        cmlNumber: sr.cmlNumber ?? null,
        isStandard: sr.isStandard ?? null,
        complianceType: sr.complianceType ?? null,
        complianceYear: sr.complianceYear ?? null,
        complianceCategory: sr.complianceCategory ?? null,
      };

      const updateSet: Partial<typeof stickerReferences.$inferInsert> = {
        originalExtracted: originalSnapshot,
        updatedAt: now,
      };

      const recordDiff = (
        fieldName: string,
        prevVal: string | null,
        nextVal: string | null
      ) => {
        if (prevVal === nextVal) return;
        changedSummary.push(`${fieldName}: "${prevVal ?? "NA"}" -> "${nextVal ?? "NA"}"`);
        historyInserts.push({
          entityType: "sticker_reference",
          entityKey: id,
          fieldName,
          oldValue: prevVal,
          newValue: nextVal,
          source: "manual_edit",
          editedBy: user.id,
          editedByName: user.displayName,
          editedAt: now,
        });
      };

      if ("stickerIdentifier" in validation.values && validation.values.stickerIdentifier) {
        const nextId = validation.values.stickerIdentifier;
        updateSet.stickerIdentifier = nextId;
        if (nextId !== sr.stickerIdentifier) {
          const nextFamily = deriveFamilyKeyFromIdentifier(nextId);
          updateSet.familyKey = nextFamily;
          if (!sr.category || sr.category === sr.familyKey || sr.category === sr.stickerIdentifier.split("-")[1]) {
            updateSet.category = nextFamily;
          }
        }
        recordDiff("stickerIdentifier", sr.stickerIdentifier, nextId);
      }

      if ("productName" in validation.values && validation.values.productName) {
        const nextName = validation.values.productName;
        updateSet.productName = nextName;
        recordDiff("productName", sr.productName, nextName);
      }

      if ("commonName" in validation.values) {
        const nextCommon = validation.values.commonName ?? null;
        updateSet.commonName = nextCommon;
        recordDiff("commonName", sr.commonName ?? null, nextCommon);
      }

      if ("netQuantity" in validation.values) {
        const nextQty = validation.values.netQuantity ?? null;
        updateSet.netQuantity = nextQty;
        recordDiff("netQuantity", sr.netQuantity ?? null, nextQty);
      }

      if ("dimensions" in validation.values) {
        const nextDims = validation.values.dimensions ?? null;
        updateSet.dimensions = nextDims;
        recordDiff("dimensions", sr.dimensions ?? null, nextDims);
      }

      if ("mrp" in validation.values) {
        const nextMrpNum = validation.values.mrp ?? null;
        const nextMrpStr = nextMrpNum !== null ? String(nextMrpNum) : null;
        const prevMrpStr = sr.mrp ? String(Number(sr.mrp)) : null;
        updateSet.mrp = nextMrpStr;
        recordDiff("mrp", prevMrpStr, nextMrpStr);
      }

      if ("customerCareDetails" in validation.values) {
        const nextCare = validation.values.customerCareDetails ?? null;
        updateSet.customerCare = nextCare;
        recordDiff("customerCareDetails", sr.customerCare ?? null, nextCare);
      }

      const complianceKeys = [
        "cmlNumber",
        "isStandard",
        "complianceType",
        "complianceYear",
        "complianceCategory",
      ] as const;
      for (const key of complianceKeys) {
        if (!(key in validation.values)) continue;
        const nextVal = validation.values[key] ?? null;
        const prevVal = sr[key] ?? null;
        updateSet[key] = nextVal;
        recordDiff(key, prevVal, nextVal);
      }

      const ext = extValidation.values;
      const extTextKeys = [
        "colorVariant",
        "sizeVariant",
        "manufacturerName",
        "manufacturingMonthYear",
        "packagedBy",
        "marketedBy",
        "countryOfOrigin",
        "bisCertificationUrl",
        "batchNumber",
      ] as const;
      for (const key of extTextKeys) {
        if (!(key in ext)) continue;
        const nextVal = ext[key] ?? null;
        const prevVal = sr[key] ?? null;
        updateSet[key] = nextVal;
        recordDiff(key, prevVal, nextVal);
      }
      if ("defaultPrintCopies" in ext && ext.defaultPrintCopies != null) {
        const prevVal = String(sr.defaultPrintCopies ?? 2);
        const nextVal = String(ext.defaultPrintCopies);
        updateSet.defaultPrintCopies = ext.defaultPrintCopies;
        recordDiff("defaultPrintCopies", prevVal, nextVal);
      }

      const effectiveSnapshot = {
        stickerIdentifier: updateSet.stickerIdentifier ?? sr.stickerIdentifier,
        productName: updateSet.productName ?? sr.productName,
        mrp: "mrp" in updateSet ? (updateSet.mrp ?? null) : sr.mrp,
        netQuantity: "netQuantity" in updateSet ? (updateSet.netQuantity ?? null) : sr.netQuantity,
        dimensions: "dimensions" in updateSet ? (updateSet.dimensions ?? null) : sr.dimensions,
        marketedBy: sr.marketedBy,
        packagedBy: sr.packagedBy,
      };
      updateSet.missingFields = computeMissingFieldsFromReference(effectiveSnapshot);

      const [updated] = await tx
        .update(stickerReferences)
        .set(updateSet)
        .where(eq(stickerReferences.id, id))
        .returning();

      if (historyInserts.length > 0) {
        await tx.insert(attributeEditHistory).values(historyInserts);
        await tx.insert(auditEvents).values({
          actorId: user.id,
          actorName: user.displayName,
          type: "sticker_reference_metadata_updated",
          title: `Updated sticker metadata: ${updated.stickerIdentifier}`,
          description: changedSummary.join("; "),
        });
      }

      const historyRows = await tx
        .select()
        .from(attributeEditHistory)
        .where(
          and(
            eq(attributeEditHistory.entityType, "sticker_reference"),
            eq(attributeEditHistory.entityKey, id)
          )
        )
        .orderBy(desc(attributeEditHistory.editedAt))
        .limit(30);

      return {
        updated,
        doc: { filename: row.filename ?? "", source: row.source ?? "uploaded" },
        historyRows,
        changedCount: historyInserts.length,
      };
    });

    return NextResponse.json({
      ok: true,
      changedCount: result.changedCount,
      sticker: serializeSticker(result.updated, result.doc),
      history: result.historyRows.map((h) => ({
        id: h.id,
        fieldName: h.fieldName,
        oldValue: h.oldValue,
        newValue: h.newValue,
        source: h.source,
        editedByName: h.editedByName,
        editedAt: h.editedAt.toISOString(),
      })),
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
