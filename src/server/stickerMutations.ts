import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db as defaultDb } from "@/db";
import {
  attributeEditHistory,
  auditEvents,
  stickerDocuments,
  stickerReferences,
} from "@/db/schema";
import {
  validateExtendedStickerPatch,
  validateStickerMetadataPatch,
} from "@/lib/compliance";
import type { SessionUser } from "@/server/auth";
import {
  acquireStickerIdentifierLocks19402,
  assertStickerLockCoverage,
  assertValidUuid,
  lockStickerReferencesForUpdate,
  normalizeIdentifierKeys,
  runWithBoundedLockRetry,
  type DbLike,
} from "@/server/dbLocks";
import { ApiError } from "@/server/errors";

export function computeMissingFieldsFromReference(sr: {
  stickerIdentifier: string | null;
  productName: string | null;
  mrp: string | null;
  netQuantity: string | null;
  dimensions: string | null;
  marketedBy: string | null;
  packagedBy: string | null;
}): string[] {
  const missing: string[] = [];
  if (!sr.stickerIdentifier) missing.push("Sticker Identifier");
  if (!sr.productName) missing.push("Product Name");
  if (!sr.mrp) missing.push("MRP");
  if (!sr.netQuantity) missing.push("Net Quantity");
  if (!sr.dimensions) missing.push("Dimensions");
  if (!sr.marketedBy && !sr.packagedBy) missing.push("Packaged & Marketed By");
  return missing;
}

export function deriveFamilyKeyFromIdentifier(identifier: string): string {
  return identifier.split("-").slice(0, 3).join("-");
}

export function serializeStickerReference(
  sr: typeof stickerReferences.$inferSelect,
  doc?: { filename: string; source: string } | null
) {
  return {
    id: sr.id,
    documentId: sr.documentId,
    documentName: doc?.filename ?? "",
    documentSource: doc?.source === "seed_demo" ? ("seed_demo" as const) : ("uploaded" as const),
    stickerIdentifier: sr.stickerIdentifier,
    productName: sr.productName,
    commonName: sr.commonName ?? undefined,
    netQuantity: sr.netQuantity ?? undefined,
    dimensions: sr.dimensions ?? undefined,
    manufacturingMonthYear: sr.manufacturingMonthYear ?? undefined,
    batchNumber: sr.batchNumber ?? undefined,
    packagedBy: sr.packagedBy ?? undefined,
    marketedBy: sr.marketedBy ?? undefined,
    manufacturerName: sr.manufacturerName ?? undefined,
    countryOfOrigin: sr.countryOfOrigin ?? undefined,
    mrp: sr.mrp ? Number(sr.mrp) : undefined,
    customerCareDetails: sr.customerCare ?? undefined,
    colorVariant: sr.colorVariant ?? undefined,
    sizeVariant: sr.sizeVariant ?? undefined,
    category: sr.category ?? undefined,
    cmlNumber: sr.cmlNumber ?? undefined,
    isStandard: sr.isStandard ?? undefined,
    bisCertificationUrl: sr.bisCertificationUrl ?? undefined,
    complianceType: sr.complianceType ?? undefined,
    complianceYear: sr.complianceYear ?? undefined,
    complianceCategory: sr.complianceCategory ?? undefined,
    sourcePage: sr.sourcePage ?? undefined,
    extractionSequence: sr.extractionSequence ?? undefined,
    defaultPrintCopies: sr.defaultPrintCopies ?? 2,
    duplicateCopiesDetected: sr.duplicateCopiesDetected ?? 1,
    vendorRecordId: sr.vendorRecordId ?? undefined,
    extendedMetadata: sr.extendedMetadata ?? undefined,
    originalExtracted: sr.originalExtracted ?? undefined,
    familyKey: sr.familyKey ?? undefined,
    missingFields: sr.missingFields ?? [],
    extractionStatus: sr.extractionStatus,
    extractionNote: sr.extractionNote ?? undefined,
    status: sr.status === "archived" ? ("archived" as const) : ("active" as const),
    archivedReason: sr.archivedReason ?? undefined,
    archivedAt: sr.archivedAt ? sr.archivedAt.toISOString() : undefined,
    lastUpdated: sr.updatedAt.toISOString(),
  };
}

export async function updateStickerAttributes(options: {
  id: string;
  user: SessionUser;
  rawBody: Record<string, unknown>;
  dbInstance?: DbLike;
}) {
  const id = assertValidUuid(options.id, "sticker ID");

  const validation = validateStickerMetadataPatch(options.rawBody);
  const extValidation = validateExtendedStickerPatch(options.rawBody);
  if (!validation.ok || !extValidation.ok) {
    throw new ApiError(422, validation.formError ?? "Validation failed", {
      fieldErrors: { ...validation.errors, ...extValidation.errors },
    });
  }

  const requestedNextId =
    validation.values.stickerIdentifier !== undefined &&
    validation.values.stickerIdentifier !== null
      ? validation.values.stickerIdentifier.trim().toUpperCase()
      : undefined;

  return runWithBoundedLockRetry(
    { op: "sticker_patch", dbInstance: options.dbInstance },
    async (tx) => {
      // Step 1: Unlocked discovery read inside fresh transaction attempt
      const discovered = await tx
        .select({
          id: stickerReferences.id,
          stickerIdentifier: stickerReferences.stickerIdentifier,
        })
        .from(stickerReferences)
        .where(eq(stickerReferences.id, id))
        .limit(1);

      if (discovered.length === 0) {
        throw new ApiError(404, "Sticker reference not found");
      }

      const observedId = (discovered[0].stickerIdentifier ?? "").trim().toUpperCase();
      const observedLockKey = observedId || `__ID__:${id}`;
      const lockedKeys = normalizeIdentifierKeys([observedLockKey, requestedNextId]);

      // Step 2: Tier 1 19402 advisory locks upfront in deterministic global sort order
      await acquireStickerIdentifierLocks19402(tx, lockedKeys);

      // Step 3: Tier 3 deterministic row locks in ascending UUID order
      const lockedRows = await lockStickerReferencesForUpdate(tx, {
        ids: [id],
        identifiers: lockedKeys.filter((k) => !k.startsWith("__ID__:")),
      });

      const sr = lockedRows.find((r) => r.id === id);
      if (!sr) {
        throw new ApiError(404, "Sticker reference not found");
      }

      // Step 4: Post-row-lock revalidation — never upgrade advisory locks after FOR UPDATE
      const actualId = (sr.stickerIdentifier ?? "").trim().toUpperCase();
      const actualLockKey = actualId || `__ID__:${id}`;
      assertStickerLockCoverage(lockedKeys, [actualLockKey, requestedNextId]);

      // Step 5: Invariant checks and dual-audited update
      if (sr.status !== "active") {
        throw new ApiError(
          409,
          "Archived sticker references cannot be edited. Restore the sticker reference first.",
          { code: "ARCHIVED_STICKER_IMMUTABLE" }
        );
      }

      if (requestedNextId && requestedNextId !== actualId) {
        const conflict = lockedRows.find(
          (r) =>
            r.id !== id &&
            r.status === "active" &&
            (r.stickerIdentifier ?? "").trim().toUpperCase() === requestedNextId
        );
        if (conflict) {
          throw new ApiError(
            409,
            `Sticker Identifier "${requestedNextId}" already exists on "${conflict.productName}". Duplicate active identifiers are not allowed.`,
            {
              code: "DUPLICATE_ACTIVE_STICKER_IDENTIFIER",
              fieldErrors: {
                stickerIdentifier: `Identifier "${requestedNextId}" is already assigned to another active sticker reference.`,
              },
            }
          );
        }
      }

      const now = new Date();
      const historyInserts: Array<typeof attributeEditHistory.$inferInsert> = [];
      const changedSummary: string[] = [];

      const originalSnapshot = sr.originalExtracted ?? {
        stickerIdentifier: sr.stickerIdentifier,
        productName: sr.productName,
        commonName: sr.commonName ?? null,
        netQuantity: sr.netQuantity ?? null,
        dimensions: sr.dimensions ?? null,
        colorVariant: sr.colorVariant ?? null,
        sizeVariant: sr.sizeVariant ?? null,
        manufacturerName: sr.manufacturerName ?? null,
        manufacturingMonthYear: sr.manufacturingMonthYear ?? null,
        packagedBy: sr.packagedBy ?? null,
        marketedBy: sr.marketedBy ?? null,
        countryOfOrigin: sr.countryOfOrigin ?? null,
        bisCertificationUrl: sr.bisCertificationUrl ?? null,
        batchNumber: sr.batchNumber ?? null,
        mrp: sr.mrp ? Number(sr.mrp) : null,
        customerCareDetails: sr.customerCare ?? null,
        cmlNumber: sr.cmlNumber ?? null,
        isStandard: sr.isStandard ?? null,
        complianceType: sr.complianceType ?? null,
        complianceYear: sr.complianceYear ?? null,
        complianceCategory: sr.complianceCategory ?? null,
      };

      const updateSet: Partial<typeof stickerReferences.$inferInsert> = {
        originalExtracted: originalSnapshot,
        updatedAt: now,
      };

      const recordDiff = (fieldName: string, prevVal: string | null, nextVal: string | null) => {
        if (prevVal === nextVal) return;
        changedSummary.push(`${fieldName}: "${prevVal ?? "NA"}" -> "${nextVal ?? "NA"}"`);
        historyInserts.push({
          entityType: "sticker_reference",
          entityKey: id,
          fieldName,
          oldValue: prevVal,
          newValue: nextVal,
          source: "manual_edit",
          editedBy: options.user.id,
          editedByName: options.user.displayName,
          editedAt: now,
        });
      };

      if (requestedNextId) {
        updateSet.stickerIdentifier = requestedNextId;
        if (requestedNextId !== actualId) {
          const nextFamily = deriveFamilyKeyFromIdentifier(requestedNextId);
          updateSet.familyKey = nextFamily;
          if (
            !sr.category ||
            sr.category === sr.familyKey ||
            sr.category === (sr.stickerIdentifier ?? "").split("-")[1]
          ) {
            updateSet.category = nextFamily;
          }
        }
        recordDiff("stickerIdentifier", sr.stickerIdentifier, requestedNextId);
      }

      if ("productName" in validation.values && validation.values.productName) {
        const nextName = validation.values.productName;
        updateSet.productName = nextName;
        recordDiff("productName", sr.productName, nextName);
      }

      if ("commonName" in validation.values) {
        const nextCommon = validation.values.commonName ?? null;
        updateSet.commonName = nextCommon;
        recordDiff("commonName", sr.commonName ?? null, nextCommon);
      }

      if ("netQuantity" in validation.values) {
        const nextQty = validation.values.netQuantity ?? null;
        updateSet.netQuantity = nextQty;
        recordDiff("netQuantity", sr.netQuantity ?? null, nextQty);
      }

      if ("dimensions" in validation.values) {
        const nextDims = validation.values.dimensions ?? null;
        updateSet.dimensions = nextDims;
        recordDiff("dimensions", sr.dimensions ?? null, nextDims);
      }

      if ("mrp" in validation.values) {
        const nextMrpNum = validation.values.mrp ?? null;
        const nextMrpStr = nextMrpNum !== null ? String(nextMrpNum) : null;
        const prevMrpStr = sr.mrp ? String(Number(sr.mrp)) : null;
        updateSet.mrp = nextMrpStr;
        recordDiff("mrp", prevMrpStr, nextMrpStr);
      }

      if ("customerCareDetails" in validation.values) {
        const nextCare = validation.values.customerCareDetails ?? null;
        updateSet.customerCare = nextCare;
        recordDiff("customerCareDetails", sr.customerCare ?? null, nextCare);
      }

      const complianceKeys = [
        "cmlNumber",
        "isStandard",
        "complianceType",
        "complianceYear",
        "complianceCategory",
      ] as const;
      for (const key of complianceKeys) {
        if (!(key in validation.values)) continue;
        const nextVal = validation.values[key] ?? null;
        const prevVal = sr[key] ?? null;
        updateSet[key] = nextVal;
        recordDiff(key, prevVal, nextVal);
      }

      const ext = extValidation.values;
      const extTextKeys = [
        "colorVariant",
        "sizeVariant",
        "manufacturerName",
        "manufacturingMonthYear",
        "packagedBy",
        "marketedBy",
        "countryOfOrigin",
        "bisCertificationUrl",
        "batchNumber",
      ] as const;
      for (const key of extTextKeys) {
        if (!(key in ext)) continue;
        const nextVal = ext[key] ?? null;
        const prevVal = sr[key] ?? null;
        updateSet[key] = nextVal;
        recordDiff(key, prevVal, nextVal);
      }
      if ("defaultPrintCopies" in ext && ext.defaultPrintCopies != null) {
        const prevVal = String(sr.defaultPrintCopies ?? 2);
        const nextVal = String(ext.defaultPrintCopies);
        updateSet.defaultPrintCopies = ext.defaultPrintCopies;
        recordDiff("defaultPrintCopies", prevVal, nextVal);
      }

      // ME-04 fix: compute missingFields from post-patch values rather than stale pre-patch fields
      const effectiveSnapshot = {
        stickerIdentifier: updateSet.stickerIdentifier ?? sr.stickerIdentifier,
        productName: updateSet.productName ?? sr.productName,
        mrp: "mrp" in updateSet ? (updateSet.mrp ?? null) : sr.mrp,
        netQuantity: "netQuantity" in updateSet ? (updateSet.netQuantity ?? null) : sr.netQuantity,
        dimensions: "dimensions" in updateSet ? (updateSet.dimensions ?? null) : sr.dimensions,
        marketedBy: "marketedBy" in updateSet ? (updateSet.marketedBy ?? null) : sr.marketedBy,
        packagedBy: "packagedBy" in updateSet ? (updateSet.packagedBy ?? null) : sr.packagedBy,
      };
      updateSet.missingFields = computeMissingFieldsFromReference(effectiveSnapshot);

      const [updated] = await tx
        .update(stickerReferences)
        .set(updateSet)
        .where(eq(stickerReferences.id, id))
        .returning();

      if (historyInserts.length > 0) {
        await tx.insert(attributeEditHistory).values(historyInserts);
        await tx.insert(auditEvents).values({
          actorId: options.user.id,
          actorName: options.user.displayName,
          type: "sticker_reference_metadata_updated",
          title: `Updated sticker metadata: ${updated.stickerIdentifier}`,
          description: changedSummary.join("; "),
        });
      }

      const [docRow] = await tx
        .select({ filename: stickerDocuments.filename, source: stickerDocuments.source })
        .from(stickerDocuments)
        .where(eq(stickerDocuments.id, updated.documentId))
        .limit(1);

      const historyRows = await tx
        .select()
        .from(attributeEditHistory)
        .where(
          and(
            eq(attributeEditHistory.entityType, "sticker_reference"),
            eq(attributeEditHistory.entityKey, id)
          )
        )
        .orderBy(desc(attributeEditHistory.editedAt))
        .limit(30);

      return {
        updated,
        doc: { filename: docRow?.filename ?? "", source: docRow?.source ?? "uploaded" },
        historyRows,
        changedCount: historyInserts.length,
      };
    }
  );
}

export const archiveRequestSchema = z
  .object({
    reason: z.string().trim().min(3, "Archive reason must be at least 3 characters").max(500).optional(),
  })
  .strict();

export async function archiveStickerReference(options: {
  id: string;
  reason?: string;
  user: SessionUser;
  dbInstance?: DbLike;
}) {
  const id = assertValidUuid(options.id, "sticker ID");
  const reason = options.reason?.trim() || "Archived by administrator";

  return runWithBoundedLockRetry(
    { op: "sticker_archive", dbInstance: options.dbInstance },
    async (tx) => {
      const discovered = await tx
        .select({
          id: stickerReferences.id,
          stickerIdentifier: stickerReferences.stickerIdentifier,
        })
        .from(stickerReferences)
        .where(eq(stickerReferences.id, id))
        .limit(1);

      if (discovered.length === 0) {
        throw new ApiError(404, "Sticker reference not found");
      }

      const observedId = (discovered[0].stickerIdentifier ?? "").trim().toUpperCase();
      const observedLockKey = observedId || `__ID__:${id}`;
      const lockedKeys = normalizeIdentifierKeys([observedLockKey]);

      await acquireStickerIdentifierLocks19402(tx, lockedKeys);

      const lockedRows = await lockStickerReferencesForUpdate(tx, {
        ids: [id],
        identifiers: lockedKeys.filter((k) => !k.startsWith("__ID__:")),
      });

      const target = lockedRows.find((r) => r.id === id);
      if (!target) {
        throw new ApiError(404, "Sticker reference not found");
      }

      const actualId = (target.stickerIdentifier ?? "").trim().toUpperCase();
      assertStickerLockCoverage(lockedKeys, [actualId || `__ID__:${id}`]);

      if (target.status !== "active") {
        throw new ApiError(409, "Sticker reference is already archived", {
          code: "ALREADY_ARCHIVED",
        });
      }

      const now = new Date();
      const [updated] = await tx
        .update(stickerReferences)
        .set({
          status: "archived",
          archivedReason: reason,
          archivedAt: now,
          archivedBy: options.user.id,
          updatedAt: now,
        })
        .where(eq(stickerReferences.id, id))
        .returning();

      await tx.insert(attributeEditHistory).values({
        entityType: "sticker_reference",
        entityKey: id,
        fieldName: "status",
        oldValue: "active",
        newValue: "archived",
        source: "manual_edit",
        editedBy: options.user.id,
        editedByName: options.user.displayName,
        editedAt: now,
      });

      await tx.insert(auditEvents).values({
        actorId: options.user.id,
        actorName: options.user.displayName,
        type: "sticker_reference_archived",
        title: `Archived sticker reference: ${updated.stickerIdentifier}`,
        description: `uuid=${id}; identifier=${updated.stickerIdentifier}; reason=${reason}`,
      });

      return serializeStickerReference(updated);
    }
  );
}

export async function restoreStickerReference(options: {
  id: string;
  user: SessionUser;
  dbInstance?: DbLike;
}) {
  const id = assertValidUuid(options.id, "sticker ID");

  return runWithBoundedLockRetry(
    { op: "sticker_restore", dbInstance: options.dbInstance },
    async (tx) => {
      const discovered = await tx
        .select({
          id: stickerReferences.id,
          stickerIdentifier: stickerReferences.stickerIdentifier,
        })
        .from(stickerReferences)
        .where(eq(stickerReferences.id, id))
        .limit(1);

      if (discovered.length === 0) {
        throw new ApiError(404, "Sticker reference not found");
      }

      const observedId = (discovered[0].stickerIdentifier ?? "").trim().toUpperCase();
      const observedLockKey = observedId || `__ID__:${id}`;
      const lockedKeys = normalizeIdentifierKeys([observedLockKey]);

      await acquireStickerIdentifierLocks19402(tx, lockedKeys);

      const lockedRows = await lockStickerReferencesForUpdate(tx, {
        ids: [id],
        identifiers: lockedKeys.filter((k) => !k.startsWith("__ID__:")),
      });

      const target = lockedRows.find((r) => r.id === id);
      if (!target) {
        throw new ApiError(404, "Sticker reference not found");
      }

      const actualId = (target.stickerIdentifier ?? "").trim().toUpperCase();
      assertStickerLockCoverage(lockedKeys, [actualId || `__ID__:${id}`]);

      if (target.status !== "archived") {
        throw new ApiError(409, "Sticker reference is already active", {
          code: "ALREADY_ACTIVE",
        });
      }

      if (!actualId) {
        throw new ApiError(422, "Cannot restore sticker reference with blank identifier");
      }

      const activeConflict = lockedRows.find(
        (r) =>
          r.id !== id &&
          r.status === "active" &&
          (r.stickerIdentifier ?? "").trim().toUpperCase() === actualId
      );
      if (activeConflict) {
        throw new ApiError(
          409,
          `Cannot restore sticker "${actualId}": an active reference (${activeConflict.id}) already holds this identifier.`,
          {
            code: "RESTORE_IDENTIFIER_CONFLICT",
            conflictingStickerId: activeConflict.id,
          }
        );
      }

      const now = new Date();
      const [updated] = await tx
        .update(stickerReferences)
        .set({
          status: "active",
          archivedReason: null,
          archivedAt: null,
          archivedBy: null,
          updatedAt: now,
        })
        .where(eq(stickerReferences.id, id))
        .returning();

      await tx.insert(attributeEditHistory).values({
        entityType: "sticker_reference",
        entityKey: id,
        fieldName: "status",
        oldValue: "archived",
        newValue: "active",
        source: "manual_edit",
        editedBy: options.user.id,
        editedByName: options.user.displayName,
        editedAt: now,
      });

      await tx.insert(auditEvents).values({
        actorId: options.user.id,
        actorName: options.user.displayName,
        type: "sticker_reference_restored",
        title: `Restored sticker reference: ${updated.stickerIdentifier}`,
        description: `uuid=${id}; identifier=${updated.stickerIdentifier}`,
      });

      return serializeStickerReference(updated);
    }
  );
}
