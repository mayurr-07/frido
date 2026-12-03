/**
 * GET /api/stickers/candidates?productCode=FR-UCCP-W1
 *
 * Returns ranked sticker candidates for a given SKU / product code,
 * together with deterministic field-by-field comparison results.
 */
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import {
  masterProducts,
  productFamilyMappings,
  stickerDocuments,
  stickerReferences,
} from "@/db/schema";
import { apiErrorResponse, ApiError, requireUser } from "@/server/auth";
import { resolveStickerCandidates } from "@/server/matching/candidateResolver";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    await requireUser();
    const productCode = request.nextUrl.searchParams.get("productCode")?.trim().toUpperCase();

    if (!productCode) {
      throw new ApiError(400, "Missing productCode");
    }

    const [productRows, mappingRows, allStickers] = await Promise.all([
      db
        .select()
        .from(masterProducts)
        .where(eq(masterProducts.productCode, productCode))
        .limit(1),
      db
        .select()
        .from(productFamilyMappings)
        .where(eq(productFamilyMappings.isActive, true)),
      db
        .select({
          id: stickerReferences.id,
          stickerIdentifier: stickerReferences.stickerIdentifier,
          productName: stickerReferences.productName,
          commonName: stickerReferences.commonName,
          colorVariant: stickerReferences.colorVariant,
          sizeVariant: stickerReferences.sizeVariant,
          mrp: stickerReferences.mrp,
          dimensions: stickerReferences.dimensions,
          netQuantity: stickerReferences.netQuantity,
          manufacturingMonthYear: stickerReferences.manufacturingMonthYear,
          batchNumber: stickerReferences.batchNumber,
          packagedBy: stickerReferences.packagedBy,
          marketedBy: stickerReferences.marketedBy,
          countryOfOrigin: stickerReferences.countryOfOrigin,
          customerCare: stickerReferences.customerCare,
          manufacturerName: stickerReferences.manufacturerName,
          bisCertificationUrl: stickerReferences.bisCertificationUrl,
          defaultPrintCopies: stickerReferences.defaultPrintCopies,
          extendedMetadata: stickerReferences.extendedMetadata,
          category: stickerReferences.category,
          cmlNumber: stickerReferences.cmlNumber,
          isStandard: stickerReferences.isStandard,
          complianceType: stickerReferences.complianceType,
          complianceYear: stickerReferences.complianceYear,
          complianceCategory: stickerReferences.complianceCategory,
          extractionStatus: stickerReferences.extractionStatus,
          extractionNote: stickerReferences.extractionNote,
          familyKey: stickerReferences.familyKey,
          missingFields: stickerReferences.missingFields,
          documentId: stickerReferences.documentId,
          documentName: stickerDocuments.filename,
        })
        .from(stickerReferences)
        .leftJoin(stickerDocuments, eq(stickerReferences.documentId, stickerDocuments.id))
        .where(eq(stickerReferences.status, "active")),
    ]);

    const productRow = productRows[0];
    if (!productRow) {
      return NextResponse.json(
        { error: `SKU "${productCode}" not found in master catalogue` },
        { status: 404 }
      );
    }

    const masterInput = {
      productCode: productRow.productCode,
      name: productRow.name,
      scanIdentifier: productRow.scanIdentifier,
      categoryCode: productRow.categoryCode,
      brand: productRow.brand,
      color: productRow.color,
      size: productRow.size,
      lengthMm: productRow.lengthMm,
      widthMm: productRow.widthMm,
      heightMm: productRow.heightMm,
      weightG: productRow.weightG,
      mrp: productRow.mrp,
      basePrice: productRow.basePrice,
      costPrice: productRow.costPrice,
      type: productRow.type,
      catalogCategory: productRow.catalogCategory,
      cmlNumber: productRow.cmlNumber,
      isStandard: productRow.isStandard,
      complianceType: productRow.complianceType,
      complianceYear: productRow.complianceYear,
      complianceCategory: productRow.complianceCategory,
      rawData: productRow.rawData,
    };

    const docNameByStickerId = new Map<string, string | null>();
    const extractionNoteByStickerId = new Map<string, string | null>();
    const extraStickerMetaById = new Map<
      string,
      {
        manufacturerName: string | null;
        bisCertificationUrl: string | null;
        defaultPrintCopies: number;
        extendedMetadata: Record<string, unknown>;
      }
    >();
    for (const s of allStickers) {
      docNameByStickerId.set(s.id, s.documentName ?? null);
      extractionNoteByStickerId.set(s.id, s.extractionNote ?? null);
      extraStickerMetaById.set(s.id, {
        manufacturerName: s.manufacturerName ?? null,
        bisCertificationUrl: s.bisCertificationUrl ?? null,
        defaultPrintCopies: s.defaultPrintCopies ?? 2,
        extendedMetadata: s.extendedMetadata ?? {},
      });
    }

    const resolved = resolveStickerCandidates(
      masterInput,
      allStickers.map((s) => ({
        ...s,
        mrp: s.mrp ? Number(s.mrp) : null,
      })),
      mappingRows
    );

    return NextResponse.json({
      productCode: productRow.productCode,
      scanIdentifier: productRow.scanIdentifier,
      candidateCount: resolved.length,
      candidates: resolved.map((c) => ({
        id: c.sticker.id,
        stickerIdentifier: c.sticker.stickerIdentifier,
        productName: c.sticker.productName,
        commonName: c.sticker.commonName ?? null,
        colorVariant: c.sticker.colorVariant ?? null,
        sizeVariant: c.sticker.sizeVariant ?? null,
        mrp: c.sticker.mrp !== null && c.sticker.mrp !== undefined ? Number(c.sticker.mrp) : null,
        dimensions: c.sticker.dimensions ?? null,
        netQuantity: c.sticker.netQuantity ?? null,
        manufacturingMonthYear: c.sticker.manufacturingMonthYear ?? null,
        batchNumber: c.sticker.batchNumber ?? null,
        packagedBy: c.sticker.packagedBy ?? null,
        marketedBy: c.sticker.marketedBy ?? null,
        countryOfOrigin: c.sticker.countryOfOrigin ?? null,
        customerCare: c.sticker.customerCare ?? null,
        cmlNumber: c.sticker.cmlNumber ?? null,
        isStandard: c.sticker.isStandard ?? null,
        complianceType: c.sticker.complianceType ?? null,
        complianceYear: c.sticker.complianceYear ?? null,
        complianceCategory: c.sticker.complianceCategory ?? null,
        manufacturerName: extraStickerMetaById.get(c.sticker.id)?.manufacturerName ?? null,
        bisCertificationUrl: extraStickerMetaById.get(c.sticker.id)?.bisCertificationUrl ?? null,
        defaultPrintCopies: extraStickerMetaById.get(c.sticker.id)?.defaultPrintCopies ?? 2,
        extendedMetadata: extraStickerMetaById.get(c.sticker.id)?.extendedMetadata ?? {},
        extractionStatus: c.sticker.extractionStatus ?? "extracted",
        extractionNote: extractionNoteByStickerId.get(c.sticker.id) ?? null,
        familyKey: c.sticker.familyKey ?? null,
        missingFields: c.sticker.missingFields ?? [],
        documentName: docNameByStickerId.get(c.sticker.id) ?? null,
        matchReason: c.matchReason,
        ruleTier: c.ruleTier,
        score: c.score,
        duplicateIdentifierCount: c.duplicateIdentifierCount,
        comparison: c.comparison,
      })),
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
