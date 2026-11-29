import type { ItemMasterBatch } from "@/types/frido";
import { formatShortDate } from "@/lib/utils";

export const STATUS_COLORS = {
  confirmed: {
    stroke: "#16834A",
    fillTop: "rgba(22, 131, 74, 0.24)",
    fillBottom: "rgba(22, 131, 74, 0.01)",
    badgeBg: "#EAF5EE",
    badgeBorder: "#CBE7D5",
    text: "#16834A",
  },
  needsReview: {
    stroke: "#D99A16",
    fillTop: "rgba(217, 154, 22, 0.24)",
    fillBottom: "rgba(217, 154, 22, 0.01)",
    badgeBg: "#FFF6DF",
    badgeBorder: "#F3DFAB",
    text: "#B67C0A",
  },
  conflicts: {
    stroke: "#DC4545",
    fillTop: "rgba(220, 69, 69, 0.22)",
    fillBottom: "rgba(220, 69, 69, 0.01)",
    badgeBg: "#FDECEC",
    badgeBorder: "#F6C8C8",
    text: "#DC4545",
  },
  unmatched: {
    stroke: "#737373",
    fillTop: "rgba(115, 115, 115, 0.20)",
    fillBottom: "rgba(115, 115, 115, 0.01)",
    badgeBg: "#F5F5F2",
    badgeBorder: "#DCDCD7",
    text: "#525252",
  },
} as const;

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
    return { ...serverTotals };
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
      totalUploadedRows += Math.max(0, batch.totalProducts ?? 0);
      validRows += Math.max(0, batch.validRows ?? 0);
      invalidRows += Math.max(0, batch.invalidRows ?? 0);
      confirmed += Math.max(0, batch.confirmedCount ?? 0);
      needsReview += Math.max(0, batch.needsReviewCount ?? 0);
      conflicts += Math.max(0, batch.conflictCount ?? 0);
      unmatched += Math.max(0, batch.unmatchedCount ?? 0);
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
 * Builds the chronological Matching Trends dataset from the most recent completed batches.
 * Excludes failed/processing batches, sorts oldest -> newest, and disambiguates duplicate
 * same-day X-axis labels so Recharts tooltips always hover the exact batch cleanly.
 */
export function buildMatchingTrendsSeries(
  batches: ItemMasterBatch[],
  maxPoints = 10
): MatchingTrendPoint[] {
  const completed = batches.filter((b) => b.processingStatus === "completed");
  const recentChronological = sortBatchesByUploadDate(completed, "desc")
    .slice(0, maxPoints)
    .reverse();

  const dateCounts = new Map<string, number>();
  for (const b of recentChronological) {
    const d = formatShortDate(b.uploadDate);
    dateCounts.set(d, (dateCounts.get(d) ?? 0) + 1);
  }

  return recentChronological.map((batch) => {
    const shortDate = formatShortDate(batch.uploadDate);
    const hasDuplicateDate = (dateCounts.get(shortDate) ?? 0) > 1;
    const shortSuffix = batch.id.includes("-")
      ? batch.id.split("-").slice(-1)[0]
      : batch.id.slice(0, 6);
    const xLabel = hasDuplicateDate ? `${shortDate} (${shortSuffix})` : shortDate;

    const confirmed = Math.max(0, batch.confirmedCount ?? 0);
    const needsReview = Math.max(0, batch.needsReviewCount ?? 0);
    const conflicts = Math.max(0, batch.conflictCount ?? 0);
    const unmatched = Math.max(0, batch.unmatchedCount ?? 0);

    return {
      key: batch.id,
      xLabel,
      batchId: batch.id,
      filename: batch.csvFilename,
      uploadDate: batch.uploadDate,
      fullDate: shortDate,
      totalClassified: confirmed + needsReview + conflicts + unmatched,
      confirmed,
      needsReview,
      conflicts,
      unmatched,
    };
  });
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
  const confirmed = Math.max(0, totals.confirmed);
  const needsReview = Math.max(0, totals.needsReview);
  const conflicts = Math.max(0, totals.conflicts);
  const unmatched = Math.max(0, totals.unmatched);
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
