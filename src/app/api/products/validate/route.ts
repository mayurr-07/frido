/**
 * GET /api/products/validate?sku=MK-ULTP-S-G
 *
 * Returns the canonical master product for the given SKU (product_code).
 * Used by the Upload page SKU-input step for instant client-side validation.
 */
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { masterProducts } from "@/db/schema";
import { apiErrorResponse, requireUser } from "@/server/auth";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    await requireUser();
    const sku = request.nextUrl.searchParams.get("sku")?.trim().toUpperCase();

    if (!sku || sku.length < 2) {
      return NextResponse.json({ valid: false, product: null }, { status: 200 });
    }

    const rows = await db
      .select({
        id: masterProducts.id,
        productCode: masterProducts.productCode,
        name: masterProducts.name,
        scanIdentifier: masterProducts.scanIdentifier,
        categoryCode: masterProducts.categoryCode,
        brand: masterProducts.brand,
        color: masterProducts.color,
        size: masterProducts.size,
        mrp: masterProducts.mrp,
        lengthMm: masterProducts.lengthMm,
        widthMm: masterProducts.widthMm,
        heightMm: masterProducts.heightMm,
        weightG: masterProducts.weightG,
        type: masterProducts.type,
        catalogCategory: masterProducts.catalogCategory,
        cmlNumber: masterProducts.cmlNumber,
        isStandard: masterProducts.isStandard,
        complianceType: masterProducts.complianceType,
        complianceYear: masterProducts.complianceYear,
        complianceCategory: masterProducts.complianceCategory,
        manualEditedFields: masterProducts.manualEditedFields,
        rawData: masterProducts.rawData,
        isValid: masterProducts.isValid,
        validationIssues: masterProducts.validationIssues,
        rowVersion: masterProducts.rowVersion,
        lastSyncedAt: masterProducts.lastSyncedAt,
      })
      .from(masterProducts)
      .where(eq(masterProducts.productCode, sku))
      .limit(1);

    if (rows.length === 0) {
      return NextResponse.json({ valid: false, product: null }, { status: 200 });
    }

    const row = rows[0];
    return NextResponse.json({
      valid: true,
      product: {
        id: row.id,
        productCode: row.productCode,
        name: row.name ?? "",
        scanIdentifier: row.scanIdentifier ?? undefined,
        categoryCode: row.categoryCode ?? undefined,
        brand: row.brand ?? undefined,
        color: row.color ?? undefined,
        size: row.size ?? undefined,
        mrp: row.mrp ? Number(row.mrp) : undefined,
        lengthMm: row.lengthMm ?? undefined,
        widthMm: row.widthMm ?? undefined,
        heightMm: row.heightMm ?? undefined,
        weightG: row.weightG ?? undefined,
        type: row.type ?? undefined,
        catalogCategory: row.catalogCategory ?? undefined,
        cmlNumber: row.cmlNumber ?? undefined,
        isStandard: row.isStandard ?? undefined,
        complianceType: row.complianceType ?? undefined,
        complianceYear: row.complianceYear ?? undefined,
        complianceCategory: row.complianceCategory ?? undefined,
        manualEditedFields: row.manualEditedFields ?? [],
        rawData: row.rawData,
        isValid: row.isValid,
        validationIssues: row.validationIssues ?? [],
        rowVersion: row.rowVersion,
        lastSyncedAt: row.lastSyncedAt?.toISOString(),
      },
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
