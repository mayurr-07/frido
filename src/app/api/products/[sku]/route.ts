/**
 * GET /api/products/[sku]
 *
 * Returns full master product details including rawData for a given SKU.
 * Used by sticker candidate resolution and field comparison.
 */
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { masterProducts } from "@/db/schema";
import { apiErrorResponse, ApiError, requireUser } from "@/server/auth";

export const dynamic = "force-dynamic";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ sku: string }> }
) {
  try {
    await requireUser();
    const { sku: rawSku } = await params;
    const sku = decodeURIComponent(rawSku).trim().toUpperCase();

    if (!sku) {
      throw new ApiError(400, "Missing SKU");
    }

    const rows = await db
      .select()
      .from(masterProducts)
      .where(eq(masterProducts.productCode, sku))
      .limit(1);

    if (rows.length === 0) {
      return NextResponse.json({ error: "Product not found" }, { status: 404 });
    }

    const row = rows[0];
    return NextResponse.json({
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
      lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
