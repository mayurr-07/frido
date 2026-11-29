import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { attributeEditHistory, auditEvents, masterProducts } from "@/db/schema";
import {
  COMPLIANCE_FIELD_KEYS,
  type ComplianceFieldKey,
  validateCompliancePatch,
} from "@/lib/compliance";
import { ApiError, apiErrorResponse, requireAdmin, requireUser } from "@/server/auth";

export const dynamic = "force-dynamic";

function serializeProduct(row: typeof masterProducts.$inferSelect) {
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
    updatedAt: row.updatedAt?.toISOString() ?? null,
    lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
  };
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ sku: string }> }
) {
  try {
    await requireUser();
    const { sku: rawSku } = await params;
    const sku = decodeURIComponent(rawSku).trim().toUpperCase();
    if (!sku) throw new ApiError(400, "Missing SKU");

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
      product: serializeProduct(productRows[0]),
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
    const sku = decodeURIComponent(rawSku).trim().toUpperCase();
    if (!sku) throw new ApiError(400, "Missing SKU");

    const rawBody = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!rawBody || typeof rawBody !== "object") {
      throw new ApiError(400, "Invalid JSON payload");
    }

    const validation = validateCompliancePatch(rawBody);
    if (!validation.ok) {
      throw new ApiError(422, validation.formError ?? "Validation failed", {
        fieldErrors: validation.errors,
      });
    }

    const result = await db.transaction(async (tx) => {
      const existingRows = await tx
        .select()
        .from(masterProducts)
        .where(eq(masterProducts.productCode, sku))
        .limit(1);

      const existing = existingRows[0];
      if (!existing) {
        throw new ApiError(404, `SKU "${sku}" not found in master_products`);
      }

      const now = new Date();
      const nextManualFields = new Set(existing.manualEditedFields ?? []);
      const historyInserts: Array<typeof attributeEditHistory.$inferInsert> = [];
      const changedSummary: string[] = [];

      const updateSet: Partial<typeof masterProducts.$inferInsert> = {
        updatedBy: user.id,
        updatedAt: now,
      };

      for (const key of COMPLIANCE_FIELD_KEYS) {
        if (!(key in validation.values)) continue;
        const nextVal = validation.values[key] ?? null;
        const prevVal = existing[key as ComplianceFieldKey] ?? null;
        updateSet[key] = nextVal;
        nextManualFields.add(key);

        if (prevVal !== nextVal) {
          changedSummary.push(`${key}: "${prevVal ?? "NA"}" -> "${nextVal ?? "NA"}"`);
          historyInserts.push({
            entityType: "master_product",
            entityKey: sku,
            fieldName: key,
            oldValue: prevVal,
            newValue: nextVal,
            source: "manual_edit",
            editedBy: user.id,
            editedByName: user.displayName,
            editedAt: now,
          });
        }
      }

      updateSet.manualEditedFields = Array.from(nextManualFields);

      const [updated] = await tx
        .update(masterProducts)
        .set(updateSet)
        .where(eq(masterProducts.productCode, sku))
        .returning();

      if (historyInserts.length > 0) {
        await tx.insert(attributeEditHistory).values(historyInserts);
        await tx.insert(auditEvents).values({
          actorId: user.id,
          actorName: user.displayName,
          type: "master_product_compliance_updated",
          title: `Updated compliance attributes for ${sku}`,
          description: changedSummary.join("; "),
        });
      }

      const historyRows = await tx
        .select()
        .from(attributeEditHistory)
        .where(
          and(
            eq(attributeEditHistory.entityType, "master_product"),
            eq(attributeEditHistory.entityKey, sku)
          )
        )
        .orderBy(desc(attributeEditHistory.editedAt))
        .limit(30);

      return { updated, historyRows, changedCount: historyInserts.length };
    });

    return NextResponse.json({
      ok: true,
      changedCount: result.changedCount,
      product: serializeProduct(result.updated),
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
