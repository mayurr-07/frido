import { NextRequest } from "next/server";
import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  auditEvents,
  stickerDocuments,
  stickerReferences,
  vendorCmlRecords,
} from "@/db/schema";
import { apiErrorResponse, ApiError, requireAdmin } from "@/server/auth";
import type { ExtractedStickerVariant } from "@/server/docx/extract";
import {
  linkVendorToSticker,
  serializeVendorCmlRecord,
  type VendorCmlEntryInput,
} from "@/lib/vendorCml";
import { deriveFamilyKey } from "@/server/matching/engine";

export const dynamic = "force-dynamic";

interface SpecialImportConfirmBody {
  filename: string;
  contentHash: string;
  fileSize: number;
  pagesProcessed: number;
  duplicateCopiesDetected: number;
  vendors: VendorCmlEntryInput[];
  variants: ExtractedStickerVariant[];
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireAdmin();
    const body = (await request.json().catch(() => null)) as SpecialImportConfirmBody | null;

    if (!body || !body.filename || !Array.isArray(body.variants) || body.variants.length === 0) {
      throw new ApiError(422, "Missing filename or extracted variants for special sticker import.");
    }

    const seenIdentifiers = new Set<string>();
    for (const variant of body.variants) {
      const idNorm = (variant.stickerIdentifier ?? "").trim().toUpperCase();
      if (!idNorm) {
        throw new ApiError(422, `Variant #${variant.sequence} is missing a Sticker Identifier.`);
      }
      if (seenIdentifiers.has(idNorm)) {
        throw new ApiError(
          422,
          `Duplicate Sticker Identifier "${idNorm}" within the import batch. Each variant must have a unique identifier.`
        );
      }
      seenIdentifiers.add(idNorm);
      if (!variant.productName?.trim()) {
        throw new ApiError(422, `Variant ${idNorm} is missing Product Name.`);
      }
    }

    const now = new Date();
    const vendorEntries = Array.isArray(body.vendors) ? body.vendors : [];

    const txResult = await db.transaction(async (tx) => {
      // 1. Upsert verified vendor CML records cleanly in S.R. order
      const savedVendors: Array<typeof vendorCmlRecords.$inferSelect> = [];
      for (const entry of vendorEntries) {
        const vendorName = String(entry.vendorName ?? "").trim();
        if (!vendorName || !Number.isInteger(entry.serialNo)) continue;

        const [row] = await tx
          .insert(vendorCmlRecords)
          .values({
            serialNo: entry.serialNo,
            vendorName,
            cmlNumber: entry.cmlNumber ?? null,
            complianceType: entry.complianceType ?? null,
            isStandard: entry.isStandard ?? null,
            complianceYear: entry.complianceYear ?? null,
            complianceCategory: entry.complianceCategory ?? null,
            sourceLabel: "vendor_cml_table",
            verificationStatus: entry.verificationStatus ?? "verified",
            verificationNote: entry.verificationNote ?? null,
            rawRow: {
              serialNo: String(entry.serialNo),
              vendorName,
              cmlNumber: entry.cmlNumber ?? "",
              type: entry.complianceType ?? "",
              is: entry.isStandard ?? "",
              year: entry.complianceYear ?? "",
              category: entry.complianceCategory ?? "",
            },
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [vendorCmlRecords.sourceLabel, vendorCmlRecords.serialNo],
            set: {
              vendorName,
              cmlNumber: entry.cmlNumber ?? null,
              complianceType: entry.complianceType ?? null,
              isStandard: entry.isStandard ?? null,
              complianceYear: entry.complianceYear ?? null,
              complianceCategory: entry.complianceCategory ?? null,
              verificationStatus: entry.verificationStatus ?? "verified",
              verificationNote: entry.verificationNote ?? null,
              updatedAt: now,
            },
          })
          .returning();
        savedVendors.push(row);
      }

      const vendorPool =
        savedVendors.length > 0
          ? savedVendors
          : await tx.select().from(vendorCmlRecords).orderBy(asc(vendorCmlRecords.serialNo));

      // 2. Idempotent sticker_documents lookup by contentHash (falls back to filename match only if hash absent)
      const existingDocs = body.contentHash
        ? await tx
            .select()
            .from(stickerDocuments)
            .where(eq(stickerDocuments.contentHash, body.contentHash))
            .limit(1)
        : [];

      const hasAttention = body.variants.some((v) => v.extractionStatus !== "extracted");
      const docStatus = hasAttention ? "needs_attention" : "extracted";
      const docNote = `Special multi-variant DOCX: ${body.variants.length} unique variant(s) across ${body.pagesProcessed} page(s), ${body.duplicateCopiesDetected} duplicate copy(ies) deduplicated.`;

      let document = existingDocs[0];
      if (document) {
        const [updatedDoc] = await tx
          .update(stickerDocuments)
          .set({
            filename: body.filename,
            fileSize: body.fileSize,
            version: document.version + 1,
            extractionStatus: docStatus,
            extractionNote: docNote,
            extractedAt: now,
          })
          .where(eq(stickerDocuments.id, document.id))
          .returning();
        document = updatedDoc;
      } else {
        const [insertedDoc] = await tx
          .insert(stickerDocuments)
          .values({
            filename: body.filename,
            source: "uploaded",
            contentHash: body.contentHash || null,
            fileSize: body.fileSize || null,
            uploadedBy: user.id,
            extractionStatus: docStatus,
            extractionNote: docNote,
            extractedAt: now,
          })
          .returning();
        document = insertedDoc;
      }

      let createdCount = 0;
      let updatedCount = 0;
      const savedReferences: Array<typeof stickerReferences.$inferSelect> = [];

      // 3. Upsert each variant idempotently without duplicating records or touching unrelated documents
      for (const variant of body.variants) {
        const normalizedId = variant.stickerIdentifier.trim().toUpperCase();
        const computedFamily =
          variant.familyKey ??
          deriveFamilyKey(variant.manufacturingReferenceCode ?? normalizedId) ??
          null;

        const vendorLink = linkVendorToSticker({
          manufacturerName: variant.manufacturerName,
          cmlNumber: variant.cmlNumber,
          isStandard: variant.isStandardDocText ?? variant.isStandard,
          vendors: vendorPool.map((v) => ({
            id: v.id,
            serialNo: v.serialNo,
            vendorName: v.vendorName,
            cmlNumber: v.cmlNumber,
            complianceType: v.complianceType,
            isStandard: v.isStandard,
            complianceYear: v.complianceYear,
            complianceCategory: v.complianceCategory,
          })),
        });

        const resolvedVendorId =
          vendorLink.status === "linked" && vendorLink.vendor?.id
            ? vendorLink.vendor.id
            : null;

        const resolvedType =
          variant.complianceType ??
          (vendorLink.status === "linked" ? vendorLink.vendor?.complianceType ?? null : null);
        const resolvedYear =
          variant.complianceYear ??
          (vendorLink.status === "linked" ? vendorLink.vendor?.complianceYear ?? null : null);
        const resolvedCategory =
          variant.complianceCategory ??
          (vendorLink.status === "linked" ? vendorLink.vendor?.complianceCategory ?? null : null);

        const extendedMetadata: Record<string, unknown> = {
          ...(variant.ukSize ? { ukSize: variant.ukSize } : {}),
          ...(variant.euSize ? { euSize: variant.euSize } : {}),
          ...(variant.lengthCm ? { lengthCm: variant.lengthCm } : {}),
          ...(variant.manufacturingReferenceCode
            ? { manufacturingReferenceCode: variant.manufacturingReferenceCode }
            : {}),
          ...(variant.packagedAndMarketedByName
            ? { packagedAndMarketedByName: variant.packagedAndMarketedByName }
            : {}),
          ...(variant.packagedAndMarketedByAddress
            ? { packagedAndMarketedByAddress: variant.packagedAndMarketedByAddress }
            : {}),
          ...(variant.customerCareIntro ? { customerCareIntro: variant.customerCareIntro } : {}),
          ...(variant.customerCareAddress ? { customerCareAddress: variant.customerCareAddress } : {}),
          ...(variant.helpline ? { helpline: variant.helpline } : {}),
          ...(variant.email ? { email: variant.email } : {}),
          ...(variant.mrpRawText ? { mrpRawText: variant.mrpRawText } : {}),
          ...(variant.isStandardDocText ? { isStandardDocText: variant.isStandardDocText } : {}),
          ...(variant.cmlDocText ? { cmlDocText: variant.cmlDocText } : {}),
          ...(variant.isiLogoDataUrl ? { isiLogoDataUrl: variant.isiLogoDataUrl } : {}),
          sourcePages: variant.sourcePages,
          sourceTableIndices: variant.sourceTableIndices,
          vendorLinkStatus: vendorLink.status,
          vendorSerialNo: vendorLink.vendor?.serialNo ?? variant.vendorSerialNo ?? null,
        };

        const originalExtractedSnapshot: Record<string, string | number | null> = {
          stickerIdentifier: normalizedId,
          productName: variant.productName.trim(),
          commonName: variant.commonName ?? null,
          netQuantity: variant.netQuantity ?? null,
          dimensions: variant.dimensions ?? null,
          colorVariant: variant.colorVariant ?? null,
          sizeVariant: variant.sizeVariant ?? null,
          manufacturerName: variant.manufacturerName ?? null,
          manufacturingMonthYear: variant.manufacturingMonthYear ?? null,
          packagedBy: variant.packagedBy ?? null,
          marketedBy: variant.marketedBy ?? null,
          countryOfOrigin: variant.countryOfOrigin ?? null,
          bisCertificationUrl: variant.bisCertificationUrl ?? null,
          mrp: variant.mrp ?? null,
          customerCareDetails: variant.customerCare ?? null,
          cmlNumber: variant.cmlNumber ?? null,
          isStandard: variant.isStandard ?? variant.isStandardDocText ?? null,
          complianceType: resolvedType,
          complianceYear: resolvedYear,
          complianceCategory: resolvedCategory,
        };

        // Check existing reference with same identifier on same document OR anywhere to ensure idempotency
        const existingSameDoc = await tx
          .select()
          .from(stickerReferences)
          .where(
            and(
              eq(stickerReferences.documentId, document.id),
              sql`upper(${stickerReferences.stickerIdentifier}) = ${normalizedId}`
            )
          )
          .limit(1);

        const existingOther =
          existingSameDoc.length === 0
            ? await tx
                .select()
                .from(stickerReferences)
                .where(sql`upper(${stickerReferences.stickerIdentifier}) = ${normalizedId}`)
                .limit(1)
            : [];

        const existingTarget = existingSameDoc[0] ?? null;

        if (existingTarget) {
          const [updatedRef] = await tx
            .update(stickerReferences)
            .set({
              productName: variant.productName.trim(),
              commonName: variant.commonName ?? null,
              netQuantity: variant.netQuantity ?? null,
              dimensions: variant.dimensions ?? null,
              manufacturingMonthYear: variant.manufacturingMonthYear ?? null,
              batchNumber: variant.batchNumber ?? null,
              packagedBy: variant.packagedBy ?? null,
              marketedBy: variant.marketedBy ?? null,
              manufacturerName: variant.manufacturerName ?? null,
              countryOfOrigin: variant.countryOfOrigin ?? null,
              mrp: variant.mrp !== null && variant.mrp !== undefined ? String(variant.mrp) : null,
              customerCare: variant.customerCare ?? null,
              colorVariant: variant.colorVariant ?? null,
              sizeVariant: variant.sizeVariant ?? null,
              category: resolvedCategory ?? computedFamily,
              cmlNumber: variant.cmlNumber ?? null,
              isStandard: variant.isStandard ?? variant.isStandardDocText ?? null,
              bisCertificationUrl: variant.bisCertificationUrl ?? null,
              complianceType: resolvedType,
              complianceYear: resolvedYear,
              complianceCategory: resolvedCategory,
              sourcePage: variant.sourcePage,
              extractionSequence: variant.sequence,
              defaultPrintCopies: Math.max(1, Math.min(20, variant.defaultPrintCopies || 2)),
              duplicateCopiesDetected: Math.max(1, variant.copiesDetected || 1),
              vendorRecordId: resolvedVendorId,
              extendedMetadata,
              originalExtracted: existingTarget.originalExtracted ?? originalExtractedSnapshot,
              missingFields: variant.missingFields ?? [],
              extractionStatus:
                variant.extractionStatus === "conflicted" ? "conflicted" : "extracted",
              extractionNote: variant.extractionNote ?? null,
              familyKey: computedFamily,
              updatedAt: now,
            })
            .where(eq(stickerReferences.id, existingTarget.id))
            .returning();
          savedReferences.push(updatedRef);
          updatedCount += 1;
        } else {
          // If an unrelated document already holds this identifier, flag conflicted rather than overwriting silently
          const statusForInsert =
            existingOther.length > 0
              ? ("conflicted" as const)
              : variant.extractionStatus;
          const noteForInsert =
            existingOther.length > 0
              ? `Identifier ${normalizedId} already exists on another reference document. Resolve collision manually.`
              : variant.extractionNote ?? null;

          const [insertedRef] = await tx
            .insert(stickerReferences)
            .values({
              documentId: document.id,
              stickerIdentifier: normalizedId,
              productName: variant.productName.trim(),
              commonName: variant.commonName ?? null,
              netQuantity: variant.netQuantity ?? null,
              dimensions: variant.dimensions ?? null,
              manufacturingMonthYear: variant.manufacturingMonthYear ?? null,
              batchNumber: variant.batchNumber ?? null,
              packagedBy: variant.packagedBy ?? null,
              marketedBy: variant.marketedBy ?? null,
              manufacturerName: variant.manufacturerName ?? null,
              countryOfOrigin: variant.countryOfOrigin ?? null,
              mrp: variant.mrp !== null && variant.mrp !== undefined ? String(variant.mrp) : null,
              customerCare: variant.customerCare ?? null,
              colorVariant: variant.colorVariant ?? null,
              sizeVariant: variant.sizeVariant ?? null,
              category: resolvedCategory ?? computedFamily,
              cmlNumber: variant.cmlNumber ?? null,
              isStandard: variant.isStandard ?? variant.isStandardDocText ?? null,
              bisCertificationUrl: variant.bisCertificationUrl ?? null,
              complianceType: resolvedType,
              complianceYear: resolvedYear,
              complianceCategory: resolvedCategory,
              sourcePage: variant.sourcePage,
              extractionSequence: variant.sequence,
              defaultPrintCopies: Math.max(1, Math.min(20, variant.defaultPrintCopies || 2)),
              duplicateCopiesDetected: Math.max(1, variant.copiesDetected || 1),
              vendorRecordId: resolvedVendorId,
              extendedMetadata,
              originalExtracted: originalExtractedSnapshot,
              missingFields: variant.missingFields ?? [],
              extractionStatus: statusForInsert,
              extractionNote: noteForInsert,
              familyKey: computedFamily,
            })
            .returning();
          savedReferences.push(insertedRef);
          createdCount += 1;
        }
      }

      await tx.insert(auditEvents).values({
        actorId: user.id,
        actorName: user.displayName,
        type: "special_sticker_import_completed",
        title: `Special CML sticker import: ${body.filename}`,
        description: `Processed ${body.pagesProcessed} page(s); ${body.variants.length} unique variant(s) (${createdCount} created, ${updatedCount} updated), ${body.duplicateCopiesDetected} duplicate copy(ies) handled, ${savedVendors.length} vendor record(s) saved.`,
      });

      return {
        document,
        createdCount,
        updatedCount,
        savedVendorsCount: savedVendors.length,
        savedVendors: savedVendors.map(serializeVendorCmlRecord),
        savedCount: savedReferences.length,
      };
    });

    return Response.json({
      ok: true,
      summary: {
        pagesProcessed: body.pagesProcessed,
        uniqueVariantsDetected: body.variants.length,
        duplicateCopiesDetected: body.duplicateCopiesDetected,
        vendorEntriesExtracted: vendorEntries.length,
        vendorEntriesSaved: txResult.savedVendorsCount,
        recordsRequiringReview: body.variants.filter((v) => v.extractionStatus !== "extracted").length,
        recordsSaved: txResult.savedCount,
        createdCount: txResult.createdCount,
        updatedCount: txResult.updatedCount,
      },
      vendors: txResult.savedVendors,
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
