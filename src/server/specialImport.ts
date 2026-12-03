import { asc, eq } from "drizzle-orm";
import {
  auditEvents,
  stickerDocuments,
  stickerReferences,
  vendorCmlRecords,
} from "@/db/schema";
import {
  linkVendorToSticker,
  serializeVendorCmlRecord,
  type VendorCmlEntryInput,
} from "@/lib/vendorCml";
import type { SessionUser } from "@/server/auth";
import {
  acquireDocHashLock19403,
  acquireStickerIdentifierLocks19402,
  lockStickerDocumentsForUpdate,
  lockStickerReferencesForUpdate,
  normalizeIdentifierKeys,
  withAppTransaction,
  type DbLike,
} from "@/server/dbLocks";
import type { ExtractedStickerVariant } from "@/server/docx/extract";
import { ApiError } from "@/server/errors";
import { deriveFamilyKey } from "@/server/matching/engine";

export interface SpecialImportConfirmBody {
  filename: string;
  contentHash: string;
  fileSize: number;
  pagesProcessed: number;
  duplicateCopiesDetected: number;
  vendors: VendorCmlEntryInput[];
  variants: ExtractedStickerVariant[];
}

export async function confirmSpecialStickerImport(options: {
  body: SpecialImportConfirmBody;
  user: SessionUser;
  dbInstance?: DbLike;
}) {
  const { body, user } = options;

  if (!body || !body.filename?.trim() || !Array.isArray(body.variants) || body.variants.length === 0) {
    throw new ApiError(422, "Missing filename or extracted variants for special sticker import.");
  }

  const normalizedHash = (body.contentHash ?? "").trim().toLowerCase();
  if (!normalizedHash || !/^[a-f0-9]{16,128}$/.test(normalizedHash)) {
    throw new ApiError(422, "Missing or invalid document contentHash for special sticker import.");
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

  const sortedVariantIds = normalizeIdentifierKeys(seenIdentifiers);
  const now = new Date();
  const vendorEntries = Array.isArray(body.vendors) ? body.vendors : [];

  return withAppTransaction(
    { op: "special_import_confirm", dbInstance: options.dbInstance },
    async (tx) => {
      // Tier 0: Document content hash advisory lock (19403)
      await acquireDocHashLock19403(tx, normalizedHash);

      // Tier 1: All sticker identifier advisory locks sorted upfront (19402)
      await acquireStickerIdentifierLocks19402(tx, sortedVariantIds);

      // Tier 2: Lock active (unsuperseded) sticker_documents matching contentHash
      const existingDocs = await lockStickerDocumentsForUpdate(tx, normalizedHash);
      if (existingDocs.length > 1) {
        throw new ApiError(
          409,
          "Multiple unsuperseded sticker documents share this content hash; resolve duplicates first.",
          { code: "DUPLICATE_CONTENT_HASH" }
        );
      }
      const existingDoc = existingDocs[0] ?? null;

      // Tier 3: Lock all candidate sticker_references rows in deterministic UUID order
      const lockedRefs = await lockStickerReferencesForUpdate(tx, {
        documentId: existingDoc?.id,
        identifiers: sortedVariantIds,
      });

      // Validate ALL variants against locked active references BEFORE performing any write
      for (const idNorm of sortedVariantIds) {
        const activeConflict = lockedRefs.find(
          (r) =>
            (!existingDoc || r.documentId !== existingDoc.id) &&
            r.status === "active" &&
            (r.stickerIdentifier ?? "").trim().toUpperCase() === idNorm
        );
        if (activeConflict) {
          throw new ApiError(
            409,
            `Sticker Identifier "${idNorm}" already exists on an active reference in another document. Archive or resolve the existing reference before importing.`,
            {
              code: "DUPLICATE_ACTIVE_STICKER_IDENTIFIER",
              stickerIdentifier: idNorm,
              conflictingStickerId: activeConflict.id,
            }
          );
        }

        if (existingDoc) {
          const archivedSameDoc = lockedRefs.find(
            (r) =>
              r.documentId === existingDoc.id &&
              r.status === "archived" &&
              (r.stickerIdentifier ?? "").trim().toUpperCase() === idNorm
          );
          if (archivedSameDoc) {
            throw new ApiError(
              409,
              `Sticker Identifier "${idNorm}" on this document is archived. Restore it or supersede the document before re-importing.`,
              { code: "ARCHIVED_STICKER_IMMUTABLE", stickerIdentifier: idNorm }
            );
          }
        }
      }

      // Upsert verified vendor CML records cleanly in S.R. order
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

      const hasAttention = body.variants.some((v) => v.extractionStatus !== "extracted");
      const docStatus = hasAttention ? "needs_attention" : "extracted";
      const docNote = `Special multi-variant DOCX: ${body.variants.length} unique variant(s) across ${body.pagesProcessed} page(s), ${body.duplicateCopiesDetected} duplicate copy(ies) deduplicated.`;

      let document = existingDoc;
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
            contentHash: normalizedHash,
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

        const existingSameDoc = existingDoc
          ? lockedRefs.find(
              (r) =>
                r.documentId === existingDoc.id &&
                r.status === "active" &&
                (r.stickerIdentifier ?? "").trim().toUpperCase() === normalizedId
            ) ?? null
          : null;

        const cleanExtractionStatus =
          variant.extractionStatus === "needs_attention" ? ("needs_attention" as const) : ("extracted" as const);

        if (existingSameDoc) {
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
              originalExtracted: existingSameDoc.originalExtracted ?? originalExtractedSnapshot,
              missingFields: variant.missingFields ?? [],
              extractionStatus: cleanExtractionStatus,
              extractionNote: variant.extractionNote ?? null,
              familyKey: computedFamily,
              updatedAt: now,
            })
            .where(eq(stickerReferences.id, existingSameDoc.id))
            .returning();
          savedReferences.push(updatedRef);
          updatedCount += 1;
        } else {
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
              extractionStatus: cleanExtractionStatus,
              extractionNote: variant.extractionNote ?? null,
              familyKey: computedFamily,
              status: "active",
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
    }
  );
}
