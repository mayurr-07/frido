/**
 * POST /api/sku-matches
 *
 * Persists a single-SKU validation & sticker match into a dedicated
 * "SKU Validation" batch in PostgreSQL so it integrates seamlessly with
 * the existing Review Matches workflow and audit trail.
 */
import { NextRequest, NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  auditEvents,
  csvBatches,
  importedProducts,
  masterProducts,
  matchResults,
  productFamilyMappings,
  stickerReferences,
} from "@/db/schema";
import { apiErrorResponse, ApiError, requireUser } from "@/server/auth";
import {
  lockCsvBatchesForUpdate,
  lockMasterProductsForUpdate,
  lockStickerReferencesForUpdate,
  withAppTransaction,
} from "@/server/dbLocks";
import { ENGINE_VERSION } from "@/server/matching/engine";
import {
  evaluateSkuMatchDecision,
  resolveStickerCandidates,
} from "@/server/matching/candidateResolver";

export const dynamic = "force-dynamic";

const ALIGNMENT_MAP: Record<string, "match" | "differs" | "missing" | "conflict"> = {
  MATCH: "match",
  MISMATCH: "differs",
  MISSING_IN_MASTER: "missing",
  MISSING_IN_STICKER: "missing",
  UNMAPPED: "missing",
  UNREADABLE: "missing",
  NOT_APPLICABLE: "missing",
};

function evaluateSkuMatching(
  product: typeof masterProducts.$inferSelect,
  stickers: Array<typeof stickerReferences.$inferSelect>,
  mappingRows: Array<typeof productFamilyMappings.$inferSelect>,
  requestedStickerId?: string | null
) {
  const masterInput = {
    productCode: product.productCode,
    name: product.name,
    scanIdentifier: product.scanIdentifier,
    categoryCode: product.categoryCode,
    brand: product.brand,
    color: product.color,
    size: product.size,
    lengthMm: product.lengthMm,
    widthMm: product.widthMm,
    heightMm: product.heightMm,
    weightG: product.weightG,
    mrp: product.mrp,
    basePrice: product.basePrice,
    costPrice: product.costPrice,
    type: product.type,
    catalogCategory: product.catalogCategory,
    cmlNumber: product.cmlNumber,
    isStandard: product.isStandard,
    complianceType: product.complianceType,
    complianceYear: product.complianceYear,
    complianceCategory: product.complianceCategory,
    rawData: product.rawData,
  };

  const candidates = resolveStickerCandidates(
    masterInput,
    stickers.map((s) => ({ ...s, mrp: s.mrp ? Number(s.mrp) : null })),
    mappingRows
  );

  const {
    selectedCandidate,
    status,
    conflictWarnings,
    reviewReason,
  } = evaluateSkuMatchDecision(candidates, requestedStickerId);

  const matchType = !selectedCandidate
    ? ("no_reference" as const)
    : selectedCandidate.ruleTier === "approved_mapping"
    ? ("exact_approved_mapping" as const)
    : selectedCandidate.ruleTier === "exact_identifier"
    ? ("exact_identifier" as const)
    : ("attribute_candidate" as const);

  const ruleId = !selectedCandidate
    ? "R5_NO_CANDIDATE"
    : selectedCandidate.ruleTier === "approved_mapping"
    ? "R1_EXACT_APPROVED_MAPPING"
    : selectedCandidate.ruleTier === "exact_identifier"
    ? "R2_EXACT_IDENTIFIER"
    : "R4_ATTRIBUTE_CANDIDATE";

  const attributeComparisons = selectedCandidate
    ? selectedCandidate.comparison.rows
        .filter((r) => r.status !== "NOT_APPLICABLE")
        .map((r) => ({
          attribute: r.label,
          csvValue: r.masterValue ?? null,
          stickerValue: r.stickerValue ?? null,
          alignment:
            r.canonicalKey === "mrp" && r.status === "MISMATCH"
              ? ("conflict" as const)
              : ALIGNMENT_MAP[r.status] ?? ("missing" as const),
        }))
    : [];

  const evidence = selectedCandidate
    ? [
        {
          code: `SKU-${selectedCandidate.ruleTier.toUpperCase()}`,
          type: (status === "confirmed" ? "positive" : status === "conflict" ? "conflict" : "warning") as
            | "positive"
            | "conflict"
            | "warning",
          title: selectedCandidate.matchReason,
          detail: `${selectedCandidate.comparison.matchCount} field(s) match, ${selectedCandidate.comparison.mismatchCount} mismatch, ${selectedCandidate.comparison.missingCount} missing.${
            selectedCandidate.comparison.blockingReasons.length > 0
              ? ` ${selectedCandidate.comparison.blockingReasons.join(" ")}`
              : ""
          }`,
        },
      ]
    : [
        {
          code: "N-NO-CANDIDATE",
          type: "neutral" as const,
          title: "No matching reference found",
          detail: `No sticker reference matched SKU ${product.productCode}.`,
        },
      ];

  return {
    candidates,
    selectedCandidate,
    status,
    conflictWarnings,
    reviewReason,
    matchType,
    ruleId,
    attributeComparisons,
    evidence,
  };
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireUser();
    let body: { productCode?: string; stickerId?: string; quantity?: number };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      throw new ApiError(400, "Invalid JSON body");
    }

    const productCode = (body.productCode ?? "").trim().toUpperCase();
    if (!productCode) {
      throw new ApiError(400, "productCode is required");
    }

    // Fast unlocked pre-check & candidate discovery optimization (not authoritative).
    const preCheckRows = await db
      .select()
      .from(masterProducts)
      .where(eq(masterProducts.productCode, productCode))
      .limit(1);

    const preCheckProduct = preCheckRows[0];
    if (!preCheckProduct) {
      throw new ApiError(404, `SKU "${productCode}" not found in master catalogue`);
    }

    if (preCheckProduct.isValid === false) {
      throw new ApiError(
        422,
        `SKU "${preCheckProduct.productCode}" failed master validation and cannot enter matching.`,
        {
          code: "INVALID_PRODUCT_CANNOT_MATCH",
          productCode: preCheckProduct.productCode,
          validationIssues: preCheckProduct.validationIssues ?? [],
        }
      );
    }

    const [mappingRows, allStickers] = await Promise.all([
      db.select().from(productFamilyMappings).where(eq(productFamilyMappings.isActive, true)),
      db.select().from(stickerReferences).where(eq(stickerReferences.status, "active")),
    ]);

    const preTxEvaluation = evaluateSkuMatching(
      preCheckProduct,
      allStickers,
      mappingRows,
      body.stickerId
    );
    const preTxSelectedStickerId = preTxEvaluation.selectedCandidate?.sticker.id ?? null;

    const now = new Date();
    const skuBatchCode = `SKU-VAL-${now.getFullYear()}`;

    const saved = await withAppTransaction({ op: "sku_validation_match" }, async (tx) => {
      // Lock order: Tier 3 (sticker_references) -> Tier 5 (csv_batches) -> Tier 6 (master_products)
      let effectiveStickers = allStickers;
      if (preTxSelectedStickerId) {
        const lockedStickers = await lockStickerReferencesForUpdate(tx, {
          ids: [preTxSelectedStickerId],
        });
        const activeSticker = lockedStickers.find((row) => row.status === "active");
        if (!activeSticker) {
          throw new ApiError(
            409,
            "Selected sticker reference is no longer active; refresh candidates and retry.",
            { code: "ARCHIVED_STICKER_CANNOT_MATCH", stickerId: preTxSelectedStickerId }
          );
        }
        effectiveStickers = allStickers.map((row) =>
          row.id === activeSticker.id ? activeSticker : row
        );
      }

      // Ensure the dedicated SKU Validation batch exists, then lock it under Tier 5
      await tx
        .insert(csvBatches)
        .values({
          batchCode: skuBatchCode,
          filename: "SKU_Validation_Queue",
          fileSize: 0,
          uploadedBy: user.id,
          uploadedAt: now,
          processingStatus: "completed",
          batchType: "sku_validation",
          engineVersion: ENGINE_VERSION,
          totalRows: 0,
          validRows: 0,
          invalidRows: 0,
          notes: "Individual SKU validation and sticker matching queue",
        })
        .onConflictDoNothing({ target: csvBatches.batchCode });

      const existingBatches = await tx
        .select({ id: csvBatches.id })
        .from(csvBatches)
        .where(eq(csvBatches.batchCode, skuBatchCode))
        .limit(1);

      const batchRef = existingBatches[0];
      if (!batchRef) {
        throw new ApiError(500, "Failed to initialize SKU validation batch");
      }

      const [batch] = await lockCsvBatchesForUpdate(tx, [batchRef.id]);

      // Tier 6: Lock and re-read authoritative master_products row inside the transaction
      const lockedProducts = await lockMasterProductsForUpdate(tx, [productCode]);
      const product = lockedProducts[0];
      if (!product) {
        throw new ApiError(404, `SKU "${productCode}" not found in master catalogue`);
      }

      if (product.isValid === false) {
        throw new ApiError(
          422,
          `SKU "${product.productCode}" failed master validation and cannot enter matching.`,
          {
            code: "INVALID_PRODUCT_CANNOT_MATCH",
            productCode: product.productCode,
            validationIssues: product.validationIssues ?? [],
          }
        );
      }

      // Recompute matching against the authoritative locked product (never rely on stale pre-tx snapshot)
      const {
        candidates,
        selectedCandidate,
        status,
        conflictWarnings,
        reviewReason,
        matchType,
        ruleId,
        attributeComparisons,
        evidence,
      } = evaluateSkuMatching(product, effectiveStickers, mappingRows, body.stickerId);

      const currentSelectedStickerId = selectedCandidate?.sticker.id ?? null;
      if (currentSelectedStickerId !== preTxSelectedStickerId) {
        throw new ApiError(
          409,
          "Product or sticker candidates changed concurrently; refresh and retry matching.",
          {
            code: "CONCURRENT_PRODUCT_CHANGE",
            productCode: product.productCode,
            previousStickerId: preTxSelectedStickerId,
            currentStickerId: currentSelectedStickerId,
          }
        );
      }

      const [maxRow] = await tx
        .select({ maxRowNumber: sql<number>`coalesce(max(${importedProducts.rowNumber}), 0)::int` })
        .from(importedProducts)
        .where(eq(importedProducts.batchId, batch.id));

      const nextRowNumber = (maxRow?.maxRowNumber ?? 0) + 1;

      const [insertedProduct] = await tx
        .insert(importedProducts)
        .values({
          batchId: batch.id,
          rowNumber: nextRowNumber,
          rowKind: "sku_validation_row",
          categoryCode: product.categoryCode,
          productCode: product.productCode,
          name: product.name,
          scanIdentifier: product.scanIdentifier,
          brand: product.brand,
          color: product.color,
          size: product.size,
          lengthCm: product.lengthMm,
          widthCm: product.widthMm,
          heightCm: product.heightMm,
          weightG: product.weightG,
          basePrice: product.basePrice,
          costPrice: product.costPrice,
          mrp: product.mrp,
          enabled: product.enabled,
          type: product.type,
          catalogCategory: product.catalogCategory,
          rawData: product.rawData,
          isValid: product.isValid,
          validationIssues: product.validationIssues,
        })
        .returning();

      const [insertedMatch] = await tx
        .insert(matchResults)
        .values({
          batchId: batch.id,
          productId: insertedProduct.id,
          stickerId: selectedCandidate ? selectedCandidate.sticker.id : null,
          candidateStickerIds: candidates.map((c) => c.sticker.id),
          status,
          matchType,
          ruleId,
          ruleApplied: selectedCandidate
            ? `SKU Validation · ${selectedCandidate.matchReason}`
            : "R5 · No matching reference found",
          engineVersion: ENGINE_VERSION,
          reviewReason,
          conflictWarnings,
          evidence,
          attributeComparisons,
          reviewState: "pending",
          lastUpdated: now,
        })
        .returning();

      const [productTotals] = await tx
        .select({
          total: sql<number>`count(*)::int`,
          valid: sql<number>`count(*) filter (where ${importedProducts.isValid} = true)::int`,
          invalid: sql<number>`count(*) filter (where ${importedProducts.isValid} = false)::int`,
        })
        .from(importedProducts)
        .where(eq(importedProducts.batchId, batch.id));

      const totals = await tx
        .select({
          total: sql<number>`count(*)::int`,
          confirmed: sql<number>`count(*) filter (where ${matchResults.status} = 'confirmed')::int`,
          needsReview: sql<number>`count(*) filter (where ${matchResults.status} = 'needs_review')::int`,
          conflicts: sql<number>`count(*) filter (where ${matchResults.status} = 'conflict')::int`,
          unmatched: sql<number>`count(*) filter (where ${matchResults.status} = 'unmatched')::int`,
        })
        .from(matchResults)
        .where(eq(matchResults.batchId, batch.id));

      const t = totals[0];
      await tx
        .update(csvBatches)
        .set({
          totalRows: productTotals?.total ?? t.total,
          validRows: productTotals?.valid ?? t.total,
          invalidRows: productTotals?.invalid ?? 0,
          confirmedCount: t.confirmed,
          needsReviewCount: t.needsReview,
          conflictCount: t.conflicts,
          unmatchedCount: t.unmatched,
          uploadedAt: now,
        })
        .where(eq(csvBatches.id, batch.id));

      await tx.insert(auditEvents).values({
        actorId: user.id,
        actorName: user.displayName,
        type: "sku_validated",
        title: `SKU ${product.productCode} validated`,
        description: `Quantity: ${body.quantity ?? 1}. Matched candidate: ${
          selectedCandidate ? selectedCandidate.sticker.stickerIdentifier : "None"
        } (${status}).`,
        batchId: batch.id,
      });

      return { matchId: insertedMatch.id, batchCode: batch.batchCode, status };
    });

    return NextResponse.json(saved, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
