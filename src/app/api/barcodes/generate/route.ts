/**
 * POST /api/barcodes/generate
 *
 * Validates SKU against master_products and returns barcode data.
 * Actual SVG rendering happens client-side via JsBarcode.
 *
 * Body: { sku: string; quantity: number }
 * Response: { sku, productName, mrp, quantity, barcodeValue, format }
 */
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { masterProducts } from "@/db/schema";
import { resolveBarcodeValue, validateBarcodeQuantity } from "@/lib/barcode";
import { apiErrorResponse, ApiError, requireUser } from "@/server/auth";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    await requireUser();

    let body: { sku?: string; quantity?: number };
    try {
      body = (await request.json()) as { sku?: string; quantity?: number };
    } catch {
      throw new ApiError(400, "Invalid JSON body");
    }

    const sku = (body.sku ?? "").trim().toUpperCase();
    if (!sku) {
      throw new ApiError(400, "Missing sku");
    }

    let quantity: number;
    try {
      quantity = validateBarcodeQuantity(body.quantity);
    } catch (err) {
      throw new ApiError(400, err instanceof Error ? err.message : "Invalid quantity");
    }

    const rows = await db
      .select({
        productCode: masterProducts.productCode,
        name: masterProducts.name,
        mrp: masterProducts.mrp,
        scanIdentifier: masterProducts.scanIdentifier,
      })
      .from(masterProducts)
      .where(eq(masterProducts.productCode, sku))
      .limit(1);

    if (rows.length === 0) {
      return NextResponse.json({ error: `SKU "${sku}" not found in master catalogue` }, { status: 404 });
    }

    const product = rows[0];
    // Prefer scanIdentifier (EAN/UPC-compatible) for barcode value; fall back to productCode.
    const barcodeValue = resolveBarcodeValue(product.productCode, product.scanIdentifier);

    return NextResponse.json({
      sku: product.productCode,
      productName: product.name ?? product.productCode,
      mrp: product.mrp ? Number(product.mrp) : null,
      quantity,
      barcodeValue,
      format: "CODE128",
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
