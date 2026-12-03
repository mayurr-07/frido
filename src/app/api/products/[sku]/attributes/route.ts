import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { attributeEditHistory, masterProducts } from "@/db/schema";
import { ApiError, apiErrorResponse, requireAdmin, requireUser } from "@/server/auth";
import { decodeSkuParam } from "@/server/errors";
import { serializeMasterProduct, updateMasterProductAttributes } from "@/server/productMutations";

export const dynamic = "force-dynamic";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ sku: string }> }
) {
  try {
    await requireUser();
    const { sku: rawSku } = await params;
    const sku = decodeSkuParam(rawSku);

    const [productRows, historyRows] = await Promise.all([
      db.select().from(masterProducts).where(eq(masterProducts.productCode, sku)).limit(1),
      db
        .select()
        .from(attributeEditHistory)
        .where(
          and(
            eq(attributeEditHistory.entityType, "master_product"),
            eq(attributeEditHistory.entityKey, sku)
          )
        )
        .orderBy(desc(attributeEditHistory.editedAt))
        .limit(30),
    ]);

    if (productRows.length === 0) {
      return NextResponse.json({ error: `SKU "${sku}" not found` }, { status: 404 });
    }

    return NextResponse.json({
      ok: true,
      product: serializeMasterProduct(productRows[0]),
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
  { params }: { params: Promise<{ sku: string }> }
) {
  try {
    const user = await requireAdmin();
    const { sku: rawSku } = await params;

    const rawBody = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!rawBody || typeof rawBody !== "object") {
      throw new ApiError(400, "Invalid JSON payload");
    }

    const result = await updateMasterProductAttributes({
      sku: rawSku,
      user,
      rawBody,
    });

    return NextResponse.json({
      ok: true,
      changedCount: result.changedCount,
      product: serializeMasterProduct(result.updated),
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
