import { and, desc, eq, sql } from "drizzle-orm";
import { attributeEditHistory, auditEvents, masterProducts } from "@/db/schema";
import {
  COMPLIANCE_FIELD_KEYS,
  type ComplianceFieldKey,
  validateCompliancePatch,
} from "@/lib/compliance";
import type { SessionUser } from "@/server/auth";
import {
  lockMasterProductsForUpdate,
  withAppTransaction,
  type DbLike,
} from "@/server/dbLocks";
import { ApiError, decodeSkuParam } from "@/server/errors";

export function serializeMasterProduct(row: typeof masterProducts.$inferSelect) {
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
    rowVersion: row.rowVersion,
    updatedAt: row.updatedAt?.toISOString() ?? null,
    lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
  };
}

export async function updateMasterProductAttributes(options: {
  sku: string;
  user: SessionUser;
  rawBody: Record<string, unknown>;
  dbInstance?: DbLike;
}) {
  const sku = decodeSkuParam(options.sku);

  if (!options.rawBody || typeof options.rawBody !== "object") {
    throw new ApiError(400, "Invalid JSON payload");
  }

  const validation = validateCompliancePatch(options.rawBody);
  if (!validation.ok) {
    throw new ApiError(422, validation.formError ?? "Validation failed", {
      fieldErrors: validation.errors,
    });
  }

  const rawVersion = options.rawBody.rowVersion;
  if (rawVersion === undefined || rawVersion === null) {
    throw new ApiError(422, "Missing required rowVersion for optimistic concurrency", {
      code: "ROW_VERSION_REQUIRED",
      fieldErrors: { rowVersion: "rowVersion is required" },
    });
  }
  if (typeof rawVersion !== "number" || !Number.isInteger(rawVersion) || rawVersion < 1) {
    throw new ApiError(422, "Invalid rowVersion; expected a positive integer", {
      code: "INVALID_ROW_VERSION",
      fieldErrors: { rowVersion: "rowVersion must be a positive integer" },
    });
  }
  const expectedRowVersion = rawVersion;

  return withAppTransaction(
    { op: "master_product_patch", dbInstance: options.dbInstance },
    async (tx) => {
      const lockedRows = await lockMasterProductsForUpdate(tx, [sku]);
      const existing = lockedRows[0];
      if (!existing) {
        throw new ApiError(404, `SKU "${sku}" not found in master_products`);
      }

      if (existing.rowVersion !== expectedRowVersion) {
        throw new ApiError(
          409,
          "Product attributes were updated concurrently. Refresh to load the latest version before saving.",
          {
            code: "STALE_PRODUCT_VERSION",
            sku,
            expectedRowVersion,
            currentRowVersion: existing.rowVersion,
          }
        );
      }

      const now = new Date();
      const existingManual = existing.manualEditedFields ?? [];
      const nextManualFields = new Set(existingManual);
      const historyInserts: Array<typeof attributeEditHistory.$inferInsert> = [];
      const changedSummary: string[] = [];

      const updateSet: Partial<typeof masterProducts.$inferInsert> = {
        updatedBy: options.user.id,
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
            editedBy: options.user.id,
            editedByName: options.user.displayName,
            editedAt: now,
          });
        }
      }

      const mergedManualFields = Array.from(nextManualFields);
      const manualFieldsAdded = mergedManualFields.length > existingManual.length;

      let updated = existing;
      if (historyInserts.length > 0 || manualFieldsAdded) {
        updateSet.manualEditedFields = mergedManualFields;

        const [updatedRow] = await tx
          .update(masterProducts)
          .set({
            ...updateSet,
            rowVersion: sql`${masterProducts.rowVersion} + 1`,
          })
          .where(
            and(
              eq(masterProducts.productCode, sku),
              eq(masterProducts.rowVersion, expectedRowVersion)
            )
          )
          .returning();

        if (!updatedRow) {
          throw new ApiError(
            409,
            "Product attributes were updated concurrently. Refresh to load the latest version before saving.",
            {
              code: "STALE_PRODUCT_VERSION",
              sku,
              expectedRowVersion,
            }
          );
        }

        updated = updatedRow;

        if (historyInserts.length > 0) {
          await tx.insert(attributeEditHistory).values(historyInserts);
          await tx.insert(auditEvents).values({
            actorId: options.user.id,
            actorName: options.user.displayName,
            type: "master_product_compliance_updated",
            title: `Updated compliance attributes for ${sku}`,
            description: changedSummary.join("; "),
          });
        }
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
    }
  );
}
