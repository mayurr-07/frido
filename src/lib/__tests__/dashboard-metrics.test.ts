import { describe, expect, it } from "vitest";
import type { ItemMasterBatch } from "@/types/frido";
import {
  buildMatchingTrendsSeries,
  buildStatusBreakdown,
  computeDashboardMetrics,
  formatDashboardCount,
  formatSharePercent,
  formatShortBatchId,
  formatTrendAxisTick,
  getLogScaleTicks,
  shouldPreferLogScale,
  sortBatchesByUploadDate,
  toSafeCount,
  transformTrendValue,
  validateDashboardTotalsConsistency,
  type DashboardTotals,
} from "../dashboardMetrics";

function makeBatch(
  overrides: Partial<ItemMasterBatch> & Pick<ItemMasterBatch, "id" | "uploadDate">
): ItemMasterBatch {
  return {
    uuid: `uuid-${overrides.id}`,
    csvFilename: `${overrides.id.toLowerCase()}.csv`,
    uploadedBy: "Mayur",
    totalProducts: 100,
    validRows: 100,
    invalidRows: 0,
    confirmedCount: 0,
    needsReviewCount: 0,
    conflictCount: 0,
    unmatchedCount: 0,
    status: "completed",
    processingStatus: "completed",
    engineVersion: "2.0.0",
    ...overrides,
  };
}

describe("dashboardMetrics", () => {
  it("handles empty batch lists cleanly without NaN or division errors", () => {
    const totals = computeDashboardMetrics([]);
    expect(totals).toEqual({
      totalBatches: 0,
      completedBatches: 0,
      processingBatches: 0,
      failedBatches: 0,
      totalUploadedRows: 0,
      validRows: 0,
      invalidRows: 0,
      classifiedTotal: 0,
      confirmed: 0,
      needsReview: 0,
      conflicts: 0,
      unmatched: 0,
    });

    expect(buildMatchingTrendsSeries([])).toEqual([]);
    expect(shouldPreferLogScale([])).toBe(false);

    const breakdown = buildStatusBreakdown(totals);
    expect(breakdown.total).toBe(0);
    expect(
      breakdown.items.every(
        (item) => item.value === 0 && item.percent === 0 && item.formattedPercent === "0%"
      )
    ).toBe(true);
    expect(validateDashboardTotalsConsistency(totals, []).valid).toBe(true);
  });

  it("safely coerces malformed/string numeric values and rejects NaN or negatives", () => {
    expect(toSafeCount(42)).toBe(42);
    expect(toSafeCount("150")).toBe(150);
    expect(toSafeCount(-10)).toBe(0);
    expect(toSafeCount(Number.NaN)).toBe(0);
    expect(toSafeCount(undefined)).toBe(0);
    expect(toSafeCount("not-a-number")).toBe(0);
  });

  it("handles a single batch accurately across all four statuses", () => {
    const single = makeBatch({
      id: "BATCH-2026-001",
      uploadDate: "2026-11-25T10:00:00.000Z",
      totalProducts: 50,
      validRows: 48,
      invalidRows: 2,
      confirmedCount: 10,
      needsReviewCount: 5,
      conflictCount: 3,
      unmatchedCount: 30,
    });

    const totals = computeDashboardMetrics([single]);
    expect(totals.completedBatches).toBe(1);
    expect(totals.totalUploadedRows).toBe(50);
    expect(totals.invalidRows).toBe(2);
    expect(totals.classifiedTotal).toBe(48);
    expect(totals.confirmed).toBe(10);
    expect(totals.needsReview).toBe(5);
    expect(totals.conflicts).toBe(3);
    expect(totals.unmatched).toBe(30);
    expect(validateDashboardTotalsConsistency(totals, [single]).valid).toBe(true);

    const breakdown = buildStatusBreakdown(totals);
    expect(breakdown.items.map((i) => i.key)).toEqual([
      "confirmed",
      "needsReview",
      "conflicts",
      "unmatched",
    ]);
    expect(breakdown.items.reduce((acc, item) => acc + item.value, 0)).toBe(48);

    const series = buildMatchingTrendsSeries([single]);
    expect(series).toHaveLength(1);
    expect(series[0]?.batchId).toBe("BATCH-2026-001");
    expect(series[0]?.shortBatchId).toBe("#001");
    expect(series[0]?.totalClassified).toBe(48);
  });

  it("excludes failed and in-progress batches from completed KPIs and trend lines", () => {
    const batches: ItemMasterBatch[] = [
      makeBatch({
        id: "BATCH-2026-010",
        uploadDate: "2026-11-20T10:00:00.000Z",
        totalProducts: 20,
        validRows: 20,
        confirmedCount: 5,
        needsReviewCount: 2,
        conflictCount: 0,
        unmatchedCount: 13,
      }),
      makeBatch({
        id: "BATCH-FAILED",
        uploadDate: "2026-11-21T10:00:00.000Z",
        processingStatus: "failed",
        status: "failed",
        totalProducts: 999,
        validRows: 999,
        confirmedCount: 500,
        unmatchedCount: 499,
      }),
      makeBatch({
        id: "BATCH-RUNNING",
        uploadDate: "2026-11-22T10:00:00.000Z",
        processingStatus: "processing",
        status: "processing",
        totalProducts: 200,
        validRows: 200,
        unmatchedCount: 200,
      }),
    ];

    const totals = computeDashboardMetrics(batches);
    expect(totals.totalBatches).toBe(3);
    expect(totals.completedBatches).toBe(1);
    expect(totals.failedBatches).toBe(1);
    expect(totals.processingBatches).toBe(1);
    expect(totals.classifiedTotal).toBe(20);
    expect(totals.confirmed).toBe(5);
    expect(totals.conflicts).toBe(0);

    const trend = buildMatchingTrendsSeries(batches);
    expect(trend).toHaveLength(1);
    expect(trend[0]?.batchId).toBe("BATCH-2026-010");
  });

  it("assigns every batch a clear ID alongside date and keeps chronological order across same-day batches", () => {
    expect(formatShortBatchId("BATCH-2026-041")).toBe("#041");
    expect(formatShortBatchId("SKU-VAL-2026")).toBe("SKU-VAL");

    const batches: ItemMasterBatch[] = [
      makeBatch({
        id: "BATCH-2026-043",
        uploadDate: "2026-11-17T19:25:00.000Z",
        confirmedCount: 0,
        needsReviewCount: 0,
        conflictCount: 3826,
        unmatchedCount: 12206,
      }),
      makeBatch({
        id: "BATCH-2026-041",
        uploadDate: "2026-11-17T15:22:00.000Z",
        confirmedCount: 1,
        needsReviewCount: 12,
        conflictCount: 3812,
        unmatchedCount: 12207,
      }),
      makeBatch({
        id: "BATCH-2026-042",
        uploadDate: "2026-11-17T15:50:00.000Z",
        confirmedCount: 0,
        needsReviewCount: 0,
        conflictCount: 0,
        unmatchedCount: 24,
      }),
      makeBatch({
        id: "SKU-VAL-2026",
        uploadDate: "2026-11-29T06:47:00.000Z",
        confirmedCount: 0,
        needsReviewCount: 0,
        conflictCount: 0,
        unmatchedCount: 3,
      }),
    ];

    const desc = sortBatchesByUploadDate(batches, "desc");
    expect(desc.map((b) => b.id)).toEqual([
      "SKU-VAL-2026",
      "BATCH-2026-043",
      "BATCH-2026-042",
      "BATCH-2026-041",
    ]);

    const trend = buildMatchingTrendsSeries(batches);
    expect(trend.map((p) => p.batchId)).toEqual([
      "BATCH-2026-041",
      "BATCH-2026-042",
      "BATCH-2026-043",
      "SKU-VAL-2026",
    ]);
    expect(new Set(trend.map((p) => p.xLabel)).size).toBe(trend.length);
    expect(trend[0]?.shortBatchId).toBe("#041");
    expect(trend[1]?.shortBatchId).toBe("#042");
    expect(trend[2]?.shortBatchId).toBe("#043");
    expect(trend[3]?.shortBatchId).toBe("SKU-VAL");
  });

  it("reconciles all 6 production batches, detects skewed dominance, and preserves exact small percentages", () => {
    const prodBatches: ItemMasterBatch[] = [
      makeBatch({
        id: "BATCH-2026-041",
        uploadDate: "2026-11-17T15:22:54.316Z",
        totalProducts: 20153,
        validRows: 16032,
        invalidRows: 4121,
        confirmedCount: 1,
        needsReviewCount: 12,
        conflictCount: 3812,
        unmatchedCount: 12207,
      }),
      makeBatch({
        id: "BATCH-2026-042",
        uploadDate: "2026-11-17T15:50:49.038Z",
        totalProducts: 24,
        validRows: 24,
        invalidRows: 0,
        confirmedCount: 0,
        needsReviewCount: 0,
        conflictCount: 0,
        unmatchedCount: 24,
      }),
      makeBatch({
        id: "BATCH-2026-043",
        uploadDate: "2026-11-17T19:25:23.735Z",
        totalProducts: 20153,
        validRows: 16032,
        invalidRows: 4121,
        confirmedCount: 0,
        needsReviewCount: 0,
        conflictCount: 3826,
        unmatchedCount: 12206,
      }),
      makeBatch({
        id: "BATCH-2026-044",
        uploadDate: "2026-11-25T14:17:48.184Z",
        totalProducts: 6,
        validRows: 6,
        invalidRows: 0,
        confirmedCount: 0,
        needsReviewCount: 0,
        conflictCount: 3,
        unmatchedCount: 3,
      }),
      makeBatch({
        id: "BATCH-2026-045",
        uploadDate: "2026-11-25T15:24:28.254Z",
        totalProducts: 6,
        validRows: 6,
        invalidRows: 0,
        confirmedCount: 0,
        needsReviewCount: 0,
        conflictCount: 3,
        unmatchedCount: 3,
      }),
      makeBatch({
        id: "SKU-VAL-2026",
        uploadDate: "2026-11-29T06:47:33.591Z",
        totalProducts: 3,
        validRows: 3,
        invalidRows: 0,
        confirmedCount: 0,
        needsReviewCount: 0,
        conflictCount: 0,
        unmatchedCount: 3,
      }),
    ];

    const totals = computeDashboardMetrics(prodBatches);
    expect(totals.classifiedTotal).toBe(32103);
    expect(totals.totalUploadedRows).toBe(40345);
    expect(totals.invalidRows).toBe(8242);
    expect(totals.confirmed).toBe(1);
    expect(totals.needsReview).toBe(12);
    expect(totals.conflicts).toBe(7644);
    expect(totals.unmatched).toBe(24446);
    expect(validateDashboardTotalsConsistency(totals, prodBatches).valid).toBe(true);

    const trend = buildMatchingTrendsSeries(prodBatches);
    expect(trend).toHaveLength(6);
    expect(shouldPreferLogScale(trend)).toBe(true);

    // Log scale separates small counts cleanly above zero
    expect(transformTrendValue(0, 16032, "log")).toBe(0);
    expect(transformTrendValue(1, 16032, "log")).toBeGreaterThan(0.25);
    expect(transformTrendValue(12, 16032, "log")).toBeGreaterThan(1);
    expect(transformTrendValue(3, 6, "percent")).toBe(50);

    const ticks = getLogScaleTicks(12207);
    expect(ticks.map((t) => formatTrendAxisTick(t, "log"))).toEqual([
      "0",
      "10",
      "100",
      "1k",
      "10k",
      "25k",
    ]);

    const breakdown = buildStatusBreakdown(totals);
    expect(breakdown.total).toBe(32103);
    expect(breakdown.items.reduce((acc, item) => acc + item.value, 0)).toBe(32103);

    expect(formatSharePercent(1, 32103)).toBe("<0.1%");
    expect(formatSharePercent(12, 32103)).toBe("<0.1%");
    expect(formatSharePercent(7644, 32103)).toBe("23.8%");
    expect(formatSharePercent(24446, 32103)).toBe("76.1%");
    expect(formatSharePercent(0, 32103)).toBe("0%");
    expect(formatSharePercent(100, 100)).toBe("100%");
    expect(formatDashboardCount(32103)).toBe("32,103");
  });

  it("detects API vs batch count mismatches via validateDashboardTotalsConsistency", () => {
    const batch = makeBatch({
      id: "BATCH-2026-041",
      uploadDate: "2026-11-17T15:22:54.316Z",
      totalProducts: 100,
      validRows: 100,
      confirmedCount: 40,
      needsReviewCount: 10,
      conflictCount: 20,
      unmatchedCount: 30,
    });

    const badServerTotals: DashboardTotals = {
      totalBatches: 1,
      completedBatches: 1,
      processingBatches: 0,
      failedBatches: 0,
      totalUploadedRows: 100,
      validRows: 100,
      invalidRows: 0,
      classifiedTotal: 3, // Stale sample bug simulation!
      confirmed: 0,
      needsReview: 0,
      conflicts: 0,
      unmatched: 3,
    };

    const check = validateDashboardTotalsConsistency(badServerTotals, [batch]);
    expect(check.valid).toBe(false);
    expect(check.issues.length).toBeGreaterThan(0);
  });

  it("prefers authoritative serverTotals when batch list is truncated past 200 items", () => {
    const serverTotals: DashboardTotals = {
      totalBatches: 250,
      completedBatches: 248,
      processingBatches: 1,
      failedBatches: 1,
      totalUploadedRows: 50000,
      validRows: 49500,
      invalidRows: 500,
      classifiedTotal: 49500,
      confirmed: 30000,
      needsReview: 500,
      conflicts: 4000,
      unmatched: 15000,
    };

    const result = computeDashboardMetrics([], serverTotals);
    expect(result).toEqual(serverTotals);
    expect(validateDashboardTotalsConsistency(result).valid).toBe(true);
  });
});
