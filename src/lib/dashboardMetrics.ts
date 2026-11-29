import type { ItemMasterBatch } from "@/types/frido";
import { formatShortDate } from "@/lib/utils";

export const STATUS_COLORS = {
  confirmed: {
    stroke: "#16834A",
    fillTop: "rgba(22, 131, 74, 0.14)",
    fillBottom: "rgba(22, 131, 74, 0.01)",
    badgeBg: "#EAF5EE",
    badgeBorder: "#CBE7D5",
    text: "#16834A",
  },
  needsReview: {
    stroke: "#D99A16",
    fillTop: "rgba(217, 154, 22, 0.14)",
    fillBottom: "rgba(217, 154, 22, 0.01)",
    badgeBg: "#FFF6DF",
    badgeBorder: "#F3DFAB",
    text: "#B67C0A",
  },
  conflicts: {
    stroke: "#DC4545",
    fillTop: "rgba(220, 69, 69, 0.12)",
    fillBottom: "rgba(220, 69, 69, 0.01)",
    badgeBg: "#FDECEC",
    badgeBorder: "#F6C8C8",
    text: "#DC4545",
  },
  unmatched: {
    stroke: "#52525B",
    fillTop: "rgba(82, 82, 91, 0.07)",
    fillBottom: "rgba(82, 82, 91, 0.00)",
    badgeBg: "#F5F5F2",
    badgeBorder: "#DCDCD7",
    text: "#3F3F46",
  },
} as const;

export type TrendScaleMode = "log" | "linear" | "percent";

export interface DashboardTotals {
  totalBatches: number;
  completedBatches: number;
  processingBatches: number;
  failedBatches: number;
  totalUploadedRows: number;
  validRows: number;
  invalidRows: number;
  classifiedTotal: number;
  confirmed: number;
  needsReview: number;
  conflicts: number;
  unmatched: number;
}

export interface MatchingTrendPoint {
  key: string;
  xLabel: string;
  shortBatchId: string;
  shortDateNoYear: string;
  batchId: string;
  filename: string;
  uploadDate: string;
  fullDate: string;
  totalClassified: number;
  confirmed: number;
  needsReview: number;
  conflicts: number;
  unmatched: number;
}

export interface StatusBreakdownItem {
  key: "confirmed" | "needsReview" | "conflicts" | "unmatched";
  name: string;
  value: number;
  percent: number;
  formattedPercent: string;
  color: string;
  href: string;
}

export function toSafeCount(value: unknown): number {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 0;
  }
  return 0;
}

export function formatShortBatchId(batchId: string): string {
  const numericSuffix = batchId.match(/^BATCH-\d{4}-(\d+)$/i);
  if (numericSuffix) {
    return `#${numericSuffix[1]}`;
  }
  if (batchId.toUpperCase().startsWith("SKU-VAL")) {
    return "SKU-VAL";
  }
  return batchId.length > 10 ? `${batchId.slice(0, 9)}…` : batchId;
}

export function formatCompactDate(isoDate: string): string {
  const full = formatShortDate(isoDate);
  // "17 Nov 2026" -> "17 Nov" when space is tight
  const parts = full.split(" ");
  return parts.length >= 2 ? `${parts[0]} ${parts[1]}` : full;
}

export function sortBatchesByUploadDate(
  batches: ItemMasterBatch[],
  direction: "asc" | "desc" = "desc"
): ItemMasterBatch[] {
  return [...batches].sort((a, b) => {
    const tA = new Date(a.uploadDate).getTime();
    const tB = new Date(b.uploadDate).getTime();
    const safeA = Number.isFinite(tA) ? tA : 0;
    const safeB = Number.isFinite(tB) ? tB : 0;
    if (safeA !== safeB) {
      return direction === "asc" ? safeA - safeB : safeB - safeA;
    }
    return direction === "asc" ? a.id.localeCompare(b.id) : b.id.localeCompare(a.id);
  });
}

/**
 * Computes authoritative dashboard metrics exclusively from completed persisted batches
 * (or pre-aggregated server totals across all completed batches). Never truncates to
 * a small match sample and excludes failed/in-progress batches from completed metrics.
 */
export function computeDashboardMetrics(
  batches: ItemMasterBatch[],
  serverTotals?: DashboardTotals | null
): DashboardTotals {
  if (serverTotals) {
    const confirmed = toSafeCount(serverTotals.confirmed);
    const needsReview = toSafeCount(serverTotals.needsReview);
    const conflicts = toSafeCount(serverTotals.conflicts);
    const unmatched = toSafeCount(serverTotals.unmatched);
    return {
      totalBatches: toSafeCount(serverTotals.totalBatches),
      completedBatches: toSafeCount(serverTotals.completedBatches),
      processingBatches: toSafeCount(serverTotals.processingBatches),
      failedBatches: toSafeCount(serverTotals.failedBatches),
      totalUploadedRows: toSafeCount(serverTotals.totalUploadedRows),
      validRows: toSafeCount(serverTotals.validRows),
      invalidRows: toSafeCount(serverTotals.invalidRows),
      classifiedTotal: confirmed + needsReview + conflicts + unmatched,
      confirmed,
      needsReview,
      conflicts,
      unmatched,
    };
  }

  let completedBatches = 0;
  let processingBatches = 0;
  let failedBatches = 0;
  let totalUploadedRows = 0;
  let validRows = 0;
  let invalidRows = 0;
  let confirmed = 0;
  let needsReview = 0;
  let conflicts = 0;
  let unmatched = 0;

  for (const batch of batches) {
    if (batch.processingStatus === "completed") {
      completedBatches += 1;
      totalUploadedRows += toSafeCount(batch.totalProducts);
      validRows += toSafeCount(batch.validRows);
      invalidRows += toSafeCount(batch.invalidRows);
      confirmed += toSafeCount(batch.confirmedCount);
      needsReview += toSafeCount(batch.needsReviewCount);
      conflicts += toSafeCount(batch.conflictCount);
      unmatched += toSafeCount(batch.unmatchedCount);
    } else if (batch.processingStatus === "failed") {
      failedBatches += 1;
    } else {
      processingBatches += 1;
    }
  }

  const classifiedTotal = confirmed + needsReview + conflicts + unmatched;

  return {
    totalBatches: batches.length,
    completedBatches,
    processingBatches,
    failedBatches,
    totalUploadedRows,
    validRows,
    invalidRows,
    classifiedTotal,
    confirmed,
    needsReview,
    conflicts,
    unmatched,
  };
}

/**
 * Verifies internal and cross-source consistency across KPI totals, breakdown sums, and batch rows.
 */
export function validateDashboardTotalsConsistency(
  totals: DashboardTotals,
  batches?: ItemMasterBatch[]
): { valid: boolean; issues: string[] } {
  const issues: string[] = [];
  const statusSum = totals.confirmed + totals.needsReview + totals.conflicts + totals.unmatched;
  if (statusSum !== totals.classifiedTotal) {
    issues.push(
      `classifiedTotal (${totals.classifiedTotal}) does not equal status sum (${statusSum})`
    );
  }
  if (totals.validRows > 0 && totals.validRows !== statusSum) {
    issues.push(`validRows (${totals.validRows}) differs from status sum (${statusSum})`);
  }
  if (batches && batches.length > 0 && totals.totalBatches <= batches.length) {
    const computed = computeDashboardMetrics(batches);
    if (computed.classifiedTotal !== totals.classifiedTotal) {
      issues.push(
        `serverTotals.classifiedTotal (${totals.classifiedTotal}) differs from batch sum (${computed.classifiedTotal})`
      );
    }
    if (computed.unmatched !== totals.unmatched) {
      issues.push(
        `serverTotals.unmatched (${totals.unmatched}) differs from batch sum (${computed.unmatched})`
      );
    }
  }
  return { valid: issues.length === 0, issues };
}

/**
 * Builds the chronological Matching Trends dataset from the most recent completed batches.
 * Excludes failed/processing batches, sorts oldest -> newest, and attaches unique batch IDs
 * alongside dates so every batch is unmistakably identifiable even on shared upload dates.
 */
export function buildMatchingTrendsSeries(
  batches: ItemMasterBatch[],
  maxPoints = 10
): MatchingTrendPoint[] {
  const completed = batches.filter((b) => b.processingStatus === "completed");
  const recentChronological = sortBatchesByUploadDate(completed, "desc")
    .slice(0, maxPoints)
    .reverse();

  const seenXLabels = new Map<string, number>();

  return recentChronological.map((batch) => {
    const fullDate = formatShortDate(batch.uploadDate);
    const shortDateNoYear = formatCompactDate(batch.uploadDate);
    const shortBatchId = formatShortBatchId(batch.id);
    const baseLabel = `${shortBatchId} · ${shortDateNoYear}`;
    const dupCount = seenXLabels.get(baseLabel) ?? 0;
    seenXLabels.set(baseLabel, dupCount + 1);
    const xLabel = dupCount > 0 ? `${baseLabel} (${batch.id})` : baseLabel;

    const confirmed = toSafeCount(batch.confirmedCount);
    const needsReview = toSafeCount(batch.needsReviewCount);
    const conflicts = toSafeCount(batch.conflictCount);
    const unmatched = toSafeCount(batch.unmatchedCount);

    return {
      key: batch.id,
      xLabel,
      shortBatchId,
      shortDateNoYear,
      batchId: batch.id,
      filename: batch.csvFilename,
      uploadDate: batch.uploadDate,
      fullDate,
      totalClassified: confirmed + needsReview + conflicts + unmatched,
      confirmed,
      needsReview,
      conflicts,
      unmatched,
    };
  });
}

export function transformTrendValue(
  count: number,
  totalClassified: number,
  mode: TrendScaleMode
): number {
  const safeCount = toSafeCount(count);
  if (mode === "linear") return safeCount;
  if (mode === "percent") {
    if (totalClassified <= 0 || safeCount <= 0) return 0;
    return Number(((safeCount / totalClassified) * 100).toFixed(2));
  }
  return safeCount > 0 ? Math.log10(safeCount + 1) : 0;
}

export function getLogScaleTicks(maxCount: number): number[] {
  const ticks = [0, Math.log10(11), Math.log10(101), Math.log10(1001)];
  if (maxCount > 1000) ticks.push(Math.log10(10001));
  if (maxCount > 10000) ticks.push(Math.log10(25001));
  if (maxCount > 25000) ticks.push(Math.log10(100001));
  return ticks;
}

export function formatTrendAxisTick(value: number, mode: TrendScaleMode): string {
  if (mode === "percent") {
    return `${Math.round(value)}%`;
  }
  if (mode === "log") {
    if (value <= 0.05) return "0";
    const approx = Math.round(Math.pow(10, value) - 1);
    if (approx <= 15) return "10";
    if (approx <= 150) return "100";
    if (approx <= 1500) return "1k";
    if (approx <= 15000) return "10k";
    if (approx <= 35000) return "25k";
    return "100k";
  }
  return value >= 1000 ? `${(value / 1000).toFixed(value % 1000 === 0 ? 0 : 1)}k` : String(value);
}

export function shouldPreferLogScale(series: MatchingTrendPoint[]): boolean {
  const nonZeroTotals = series.map((p) => p.totalClassified).filter((n) => n > 0);
  if (nonZeroTotals.length >= 2) {
    const maxBatch = Math.max(...nonZeroTotals);
    const minBatch = Math.min(...nonZeroTotals);
    if (maxBatch / minBatch >= 20) return true;
  }
  const nonZeroValues = series
    .flatMap((p) => [p.confirmed, p.needsReview, p.conflicts, p.unmatched])
    .filter((n) => n > 0);
  if (nonZeroValues.length >= 2) {
    const maxVal = Math.max(...nonZeroValues);
    const minVal = Math.min(...nonZeroValues);
    if (maxVal / minVal >= 50) return true;
  }
  return false;
}

export function formatDashboardCount(value: number): string {
  return Math.max(0, Math.round(value)).toLocaleString("en-IN");
}

export function formatSharePercent(part: number, total: number): string {
  if (total <= 0 || part <= 0) return "0%";
  const pct = (part / total) * 100;
  if (pct < 0.1) return "<0.1%";
  if (pct >= 99.95) return "100%";
  return `${pct.toFixed(1)}%`;
}

export function buildStatusBreakdown(totals: Pick<
  DashboardTotals,
  "confirmed" | "needsReview" | "conflicts" | "unmatched"
>): { total: number; items: StatusBreakdownItem[] } {
  const confirmed = toSafeCount(totals.confirmed);
  const needsReview = toSafeCount(totals.needsReview);
  const conflicts = toSafeCount(totals.conflicts);
  const unmatched = toSafeCount(totals.unmatched);
  const total = confirmed + needsReview + conflicts + unmatched;

  const pctNum = (n: number) => (total > 0 ? (n / total) * 100 : 0);

  const items: StatusBreakdownItem[] = [
    {
      key: "confirmed",
      name: "Confirmed",
      value: confirmed,
      percent: pctNum(confirmed),
      formattedPercent: formatSharePercent(confirmed, total),
      color: STATUS_COLORS.confirmed.stroke,
      href: "/matching-results?status=confirmed",
    },
    {
      key: "needsReview",
      name: "Needs Review",
      value: needsReview,
      percent: pctNum(needsReview),
      formattedPercent: formatSharePercent(needsReview, total),
      color: STATUS_COLORS.needsReview.stroke,
      href: "/review-matches",
    },
    {
      key: "conflicts",
      name: "Conflicts",
      value: conflicts,
      percent: pctNum(conflicts),
      formattedPercent: formatSharePercent(conflicts, total),
      color: STATUS_COLORS.conflicts.stroke,
      href: "/matching-results?status=conflict",
    },
    {
      key: "unmatched",
      name: "Unmatched",
      value: unmatched,
      percent: pctNum(unmatched),
      formattedPercent: formatSharePercent(unmatched, total),
      color: STATUS_COLORS.unmatched.stroke,
      href: "/matching-results?status=unmatched",
    },
  ];

  return { total, items };
}
