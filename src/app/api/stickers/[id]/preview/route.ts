/**
 * GET /api/stickers/[id]/preview?productCode=FR-UCCP-W1
 *
 * Returns full sticker fields and, when productCode is supplied, the
 * master product summary and deterministic field-by-field comparison.
 */
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { masterProducts, stickerDocuments, stickerReferences } from "@/db/schema";
import { apiErrorResponse, requireUser } from "@/server/auth";
import { assertValidUuid } from "@/server/dbLocks";
import { compareProductWithSticker } from "@/server/matching/fieldComparator";

export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireUser();
    const { id: rawId } = await params;
    const id = assertValidUuid(rawId, "sticker ID");
    const productCode = request.nextUrl.searchParams.get("productCode")?.trim().toUpperCase();

    const stickerRows = await db
      .select({
        sticker: stickerReferences,
        documentName: stickerDocuments.filename,
        documentSource: stickerDocuments.source,
      })
      .from(stickerReferences)
      .leftJoin(stickerDocuments, eq(stickerReferences.documentId, stickerDocuments.id))
      .where(eq(stickerReferences.id, id))
      .limit(1);

    if (stickerRows.length === 0) {
      return NextResponse.json({ error: "Sticker reference not found" }, { status: 404 });
    }

    const row = stickerRows[0];
    const sr = row.sticker;

    let comparison = null;
    let productSummary = null;

    if (productCode) {
      const pRows = await db
        .select()
        .from(masterProducts)
        .where(eq(masterProducts.productCode, productCode))
        .limit(1);

      if (pRows.length > 0) {
        const p = pRows[0];
        productSummary = {
          productCode: p.productCode,
          name: p.name ?? "",
          mrp: p.mrp ? Number(p.mrp) : null,
          color: p.color,
          size: p.size,
          scanIdentifier: p.scanIdentifier,
          cmlNumber: p.cmlNumber,
          isStandard: p.isStandard,
          complianceType: p.complianceType,
          complianceYear: p.complianceYear,
          complianceCategory: p.complianceCategory,
        };
        comparison = compareProductWithSticker(
          {
            productCode: p.productCode,
            name: p.name,
            scanIdentifier: p.scanIdentifier,
            categoryCode: p.categoryCode,
            brand: p.brand,
            color: p.color,
            size: p.size,
            lengthMm: p.lengthMm,
            widthMm: p.widthMm,
            heightMm: p.heightMm,
            weightG: p.weightG,
            mrp: p.mrp,
            type: p.type,
            catalogCategory: p.catalogCategory,
            cmlNumber: p.cmlNumber,
            isStandard: p.isStandard,
            complianceType: p.complianceType,
            complianceYear: p.complianceYear,
            complianceCategory: p.complianceCategory,
            rawData: p.rawData,
          },
          {
            ...sr,
            mrp: sr.mrp ? Number(sr.mrp) : null,
          }
        );
      }
    }

    return NextResponse.json({
      sticker: {
        id: sr.id,
        documentId: sr.documentId,
        documentName: row.documentName ?? "",
        documentSource: row.documentSource ?? "uploaded",
        stickerIdentifier: sr.stickerIdentifier,
        productName: sr.productName,
        commonName: sr.commonName ?? undefined,
        netQuantity: sr.netQuantity ?? undefined,
        dimensions: sr.dimensions ?? undefined,
        manufacturingMonthYear: sr.manufacturingMonthYear ?? undefined,
        batchNumber: sr.batchNumber ?? undefined,
        packagedBy: sr.packagedBy ?? undefined,
        marketedBy: sr.marketedBy ?? undefined,
        countryOfOrigin: sr.countryOfOrigin ?? undefined,
        mrp: sr.mrp ? Number(sr.mrp) : undefined,
        customerCareDetails: sr.customerCare ?? undefined,
        colorVariant: sr.colorVariant ?? undefined,
        sizeVariant: sr.sizeVariant ?? undefined,
        category: sr.category ?? undefined,
        cmlNumber: sr.cmlNumber ?? undefined,
        isStandard: sr.isStandard ?? undefined,
        complianceType: sr.complianceType ?? undefined,
        complianceYear: sr.complianceYear ?? undefined,
        complianceCategory: sr.complianceCategory ?? undefined,
        originalExtracted: sr.originalExtracted ?? undefined,
        familyKey: sr.familyKey ?? undefined,
        missingFields: sr.missingFields ?? [],
        extractionStatus: sr.extractionStatus,
        extractionNote: sr.extractionNote ?? undefined,
        status: sr.status === "archived" ? "archived" : "active",
        archivedReason: sr.archivedReason ?? undefined,
        archivedAt: sr.archivedAt ? sr.archivedAt.toISOString() : undefined,
        lastUpdated: sr.updatedAt.toISOString(),
      },
      product: productSummary,
      comparison,
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
