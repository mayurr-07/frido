"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Activity, PieChart as PieIcon } from "lucide-react";
import type { ItemMasterBatch } from "@/types/frido";
import {
  buildMatchingTrendsSeries,
  buildStatusBreakdown,
  formatDashboardCount,
  formatSharePercent,
  formatTrendAxisTick,
  getLogScaleTicks,
  shouldPreferLogScale,
  STATUS_COLORS,
  transformTrendValue,
  type DashboardTotals,
  type MatchingTrendPoint,
  type TrendScaleMode,
} from "@/lib/dashboardMetrics";

interface OverviewChartsProps {
  batches: ItemMasterBatch[];
  totals: Pick<
    DashboardTotals,
    | "confirmed"
    | "needsReview"
    | "conflicts"
    | "unmatched"
    | "completedBatches"
    | "failedBatches"
    | "processingBatches"
    | "totalUploadedRows"
    | "invalidRows"
  >;
}

type SeriesKey = "confirmed" | "needsReview" | "conflicts" | "unmatched";

type PlottedTrendDatum = MatchingTrendPoint & {
  yConfirmed: number;
  yNeedsReview: number;
  yConflicts: number;
  yUnmatched: number;
};

const SERIES_META: Array<{
  key: SeriesKey;
  plotKey: keyof Pick<
    PlottedTrendDatum,
    "yConfirmed" | "yNeedsReview" | "yConflicts" | "yUnmatched"
  >;
  label: string;
  color: string;
  gradientId: string;
}> = [
  {
    key: "confirmed",
    plotKey: "yConfirmed",
    label: "Confirmed",
    color: STATUS_COLORS.confirmed.stroke,
    gradientId: "gradConfirmed",
  },
  {
    key: "needsReview",
    plotKey: "yNeedsReview",
    label: "Needs Review",
    color: STATUS_COLORS.needsReview.stroke,
    gradientId: "gradNeedsReview",
  },
  {
    key: "conflicts",
    plotKey: "yConflicts",
    label: "Conflicts",
    color: STATUS_COLORS.conflicts.stroke,
    gradientId: "gradConflicts",
  },
  {
    key: "unmatched",
    plotKey: "yUnmatched",
    label: "Unmatched",
    color: STATUS_COLORS.unmatched.stroke,
    gradientId: "gradUnmatched",
  },
];

const SCALE_OPTIONS: Array<{ mode: TrendScaleMode; label: string; hint: string }> = [
  {
    mode: "log",
    label: "Balanced (Log)",
    hint: "Logarithmic scale surfaces smaller batches & rare statuses alongside 10k+ imports",
  },
  {
    mode: "linear",
    label: "Volume",
    hint: "Exact linear product counts per CSV batch",
  },
  {
    mode: "percent",
    label: "% Share",
    hint: "Normalized 0–100% status composition within each batch",
  },
];

function BatchXAxisTick({
  x = 0,
  y = 0,
  payload,
  points,
}: {
  x?: number | string;
  y?: number | string;
  payload?: { value?: string };
  points: MatchingTrendPoint[];
}) {
  const numX = typeof x === "number" ? x : Number(x) || 0;
  const numY = typeof y === "number" ? y : Number(y) || 0;
  const point = points.find((p) => p.xLabel === payload?.value);
  const batchLine = point?.shortBatchId ?? payload?.value ?? "";
  const dateLine = point?.shortDateNoYear ?? "";

  return (
    <g transform={`translate(${numX},${numY})`}>
      <text
        x={0}
        y={10}
        textAnchor="middle"
        fill="#171717"
        fontSize={10.5}
        fontWeight={600}
        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
      >
        {batchLine}
      </text>
      {dateLine && (
        <text
          x={0}
          y={23}
          textAnchor="middle"
          fill="#737373"
          fontSize={10}
          fontWeight={400}
        >
          {dateLine}
        </text>
      )}
    </g>
  );
}

interface CustomTooltipPayloadItem {
  dataKey?: string;
  name?: string;
  value?: number;
  color?: string;
  payload?: PlottedTrendDatum;
}

function MatchingTrendTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: CustomTooltipPayloadItem[];
}) {
  if (!active || !payload || payload.length === 0) return null;
  const point = payload[0]?.payload;
  if (!point) return null;

  return (
    <div className="min-w-[240px] rounded-xl border border-[#EAEAE7] bg-white p-3.5 shadow-[0_14px_34px_rgba(8,8,8,0.10)]">
      <div className="border-b border-[#EAEAE7] pb-2">
        <div className="flex items-center justify-between gap-3">
          <span className="font-mono text-xs font-semibold text-[#171717]">
            {point.batchId}
          </span>
          <span className="text-[11px] font-medium text-[#666666]">{point.fullDate}</span>
        </div>
        <p className="mt-0.5 max-w-[240px] truncate text-[11px] text-[#666666]">
          {point.filename}
        </p>
      </div>

      <div className="mt-2.5 space-y-1.5 text-xs">
        {SERIES_META.map((series) => {
          const val = point[series.key];
          return (
            <div key={series.key} className="flex items-center justify-between gap-4">
              <span className="flex items-center gap-1.5 text-[#525252]">
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: series.color }}
                />
                {series.label}
              </span>
              <span className="font-medium text-[#171717] tabular-nums">
                {formatDashboardCount(val)}{" "}
                <span className="text-[11px] font-normal text-[#888888]">
                  ({formatSharePercent(val, point.totalClassified)})
                </span>
              </span>
            </div>
          );
        })}
      </div>

      <div className="mt-2.5 flex items-center justify-between border-t border-[#EAEAE7] pt-2 text-[11px]">
        <span className="font-medium text-[#666666]">Classified Total</span>
        <span className="font-semibold text-[#171717] tabular-nums">
          {formatDashboardCount(point.totalClassified)}
        </span>
      </div>
    </div>
  );
}

function StatusDonutTooltip({
  active,
  payload,
  total,
}: {
  active?: boolean;
  payload?: Array<{
    name?: string;
    value?: number;
    payload?: { color?: string; formattedPercent?: string };
  }>;
  total: number;
}) {
  if (!active || !payload || payload.length === 0) return null;
  const item = payload[0];
  const val = typeof item.value === "number" ? item.value : 0;
  const pct = item.payload?.formattedPercent ?? formatSharePercent(val, total);

  return (
    <div className="rounded-xl border border-[#EAEAE7] bg-white px-3 py-2 text-xs shadow-[0_10px_24px_rgba(8,8,8,0.10)]">
      <div className="flex items-center gap-1.5 font-semibold text-[#171717]">
        <span
          className="h-2 w-2 rounded-full"
          style={{ backgroundColor: item.payload?.color ?? "#171717" }}
        />
        {item.name}
      </div>
      <div className="mt-1 text-[#525252] tabular-nums">
        <strong className="font-semibold text-[#171717]">{formatDashboardCount(val)}</strong>{" "}
        products ({pct})
      </div>
    </div>
  );
}

export function OverviewCharts({ batches, totals }: OverviewChartsProps) {
  const trendData = useMemo(() => buildMatchingTrendsSeries(batches, 10), [batches]);
  const preferLog = useMemo(() => shouldPreferLogScale(trendData), [trendData]);
  const [userScaleOverride, setUserScaleOverride] = useState<TrendScaleMode | null>(null);
  const scaleMode: TrendScaleMode = userScaleOverride ?? (preferLog ? "log" : "linear");

  const [visibleSeries, setVisibleSeries] = useState<Record<SeriesKey, boolean>>({
    confirmed: true,
    needsReview: true,
    conflicts: true,
    unmatched: true,
  });

  const plottedData = useMemo<PlottedTrendDatum[]>(
    () =>
      trendData.map((pt) => ({
        ...pt,
        yConfirmed: transformTrendValue(pt.confirmed, pt.totalClassified, scaleMode),
        yNeedsReview: transformTrendValue(pt.needsReview, pt.totalClassified, scaleMode),
        yConflicts: transformTrendValue(pt.conflicts, pt.totalClassified, scaleMode),
        yUnmatched: transformTrendValue(pt.unmatched, pt.totalClassified, scaleMode),
      })),
    [trendData, scaleMode]
  );

  const maxVisibleCount = useMemo(() => {
    let peak = 0;
    for (const pt of trendData) {
      if (visibleSeries.confirmed) peak = Math.max(peak, pt.confirmed);
      if (visibleSeries.needsReview) peak = Math.max(peak, pt.needsReview);
      if (visibleSeries.conflicts) peak = Math.max(peak, pt.conflicts);
      if (visibleSeries.unmatched) peak = Math.max(peak, pt.unmatched);
    }
    return peak;
  }, [trendData, visibleSeries]);

  const logTicks = useMemo(() => getLogScaleTicks(maxVisibleCount), [maxVisibleCount]);
  const breakdown = useMemo(() => buildStatusBreakdown(totals), [totals]);
  const nonZeroSlices = useMemo(
    () => breakdown.items.filter((entry) => entry.value > 0),
    [breakdown]
  );
  const hasTinySlices = useMemo(
    () => nonZeroSlices.some((entry) => entry.percent < 1),
    [nonZeroSlices]
  );

  const toggleSeries = (key: SeriesKey) => {
    setVisibleSeries((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      if (!Object.values(next).some(Boolean)) return prev;
      return next;
    });
  };

  const activeScaleMeta =
    SCALE_OPTIONS.find((opt) => opt.mode === scaleMode) ?? SCALE_OPTIONS[0];

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
      {/* A. Matching Trends */}
      <section
        aria-label="Matching Trends"
        className="flex min-w-0 flex-col rounded-2xl border border-[#EAEAE7] bg-white p-5 shadow-[0_1px_3px_rgba(8,8,8,0.02)] lg:col-span-2"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] text-[#171717]">
              <Activity className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-[15px] font-semibold tracking-tight text-[#171717]">
                Matching Trends
              </h2>
              <p className="text-xs text-[#666666]">
                Chronological status trends across completed CSV batches
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Scale Mode Switcher */}
            <div
              role="group"
              aria-label="Chart Y-axis scale"
              className="inline-flex items-center rounded-lg border border-[#EAEAE7] bg-[#FAFAF8] p-0.5"
            >
              {SCALE_OPTIONS.map((opt) => {
                const selected = scaleMode === opt.mode;
                return (
                  <button
                    key={opt.mode}
                    type="button"
                    onClick={() => setUserScaleOverride(opt.mode)}
                    aria-pressed={selected}
                    title={opt.hint}
                    className={[
                      "rounded-md px-2 py-1 text-[11px] font-medium transition-colors",
                      selected
                        ? "bg-white text-[#171717] shadow-2xs ring-1 ring-[#EAEAE7]"
                        : "text-[#666666] hover:text-[#171717]",
                    ].join(" ")}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <span className="rounded-full border border-[#EAEAE7] bg-[#FAFAF8] px-2.5 py-1 text-[11px] font-medium text-[#525252]">
              {totals.completedBatches} completed
            </span>

            {totals.failedBatches + totals.processingBatches > 0 && (
              <span className="rounded-full border border-[#F3DFAB] bg-[#FFF6DF] px-2.5 py-1 text-[11px] font-medium text-[#926200]">
                {totals.failedBatches + totals.processingBatches} incomplete excluded
              </span>
            )}
          </div>
        </div>

        {/* Interactive Series Filter Pills */}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {SERIES_META.map((series) => {
            const active = visibleSeries[series.key];
            return (
              <button
                key={series.key}
                type="button"
                onClick={() => toggleSeries(series.key)}
                aria-pressed={active}
                className={[
                  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-all",
                  active
                    ? "border-[#DCDCD7] bg-white text-[#171717] shadow-2xs"
                    : "border-[#EAEAE7] bg-[#FAFAF8] text-[#929292] opacity-65",
                ].join(" ")}
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: active ? series.color : "#C4C4BE" }}
                />
                {series.label}
              </button>
            );
          })}
        </div>

        <div className="mt-4 flex-1">
          {plottedData.length === 0 ? (
            <div className="flex h-[285px] items-center justify-center rounded-xl border border-dashed border-[#DCDCD7] bg-[#FAFAF8] px-4 text-center text-xs text-[#666666]">
              No completed batches yet. Upload an Item Master CSV to view matching trends.
            </div>
          ) : (
            <div className="h-[290px] w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={plottedData}
                  margin={{ top: 12, right: 24, left: -10, bottom: 14 }}
                >
                  <defs>
                    {SERIES_META.map((series) => (
                      <linearGradient
                        key={series.gradientId}
                        id={series.gradientId}
                        x1="0"
                        y1="0"
                        x2="0"
                        y2="1"
                      >
                        <stop offset="5%" stopColor={series.color} stopOpacity={0.14} />
                        <stop offset="95%" stopColor={series.color} stopOpacity={0.01} />
                      </linearGradient>
                    ))}
                  </defs>
                  <CartesianGrid
                    strokeDasharray="3 3"
                    stroke="#F0F0EC"
                    vertical={false}
                  />
                  <XAxis
                    dataKey="xLabel"
                    interval={0}
                    height={36}
                    axisLine={{ stroke: "#EAEAE7" }}
                    tickLine={false}
                    padding={{ left: 16, right: 16 }}
                    tick={<BatchXAxisTick points={trendData} />}
                  />
                  <YAxis
                    tick={{ fontSize: 11, fill: "#666666" }}
                    axisLine={false}
                    tickLine={false}
                    domain={
                      scaleMode === "percent"
                        ? [0, 100]
                        : scaleMode === "log"
                        ? [0, logTicks[logTicks.length - 1] ?? 4.5]
                        : [0, "auto"]
                    }
                    ticks={scaleMode === "log" ? logTicks : undefined}
                    allowDecimals={scaleMode === "log"}
                    tickFormatter={(val: number) => formatTrendAxisTick(val, scaleMode)}
                  />
                  <Tooltip
                    content={<MatchingTrendTooltip />}
                    cursor={{ stroke: "#D4D4CE", strokeWidth: 1, strokeDasharray: "3 3" }}
                  />
                  {SERIES_META.map((series) =>
                    visibleSeries[series.key] ? (
                      <Area
                        key={series.key}
                        type="monotone"
                        dataKey={series.plotKey}
                        name={series.label}
                        stroke={series.color}
                        strokeWidth={2.2}
                        fill={`url(#${series.gradientId})`}
                        fillOpacity={1}
                        dot={{
                          r: plottedData.length === 1 ? 5 : 3.5,
                          strokeWidth: 2,
                          fill: "#FFFFFF",
                          stroke: series.color,
                        }}
                        activeDot={{
                          r: 5.5,
                          strokeWidth: 2,
                          fill: series.color,
                          stroke: "#FFFFFF",
                        }}
                        isAnimationActive={true}
                        animationDuration={380}
                      />
                    ) : null
                  )}
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        {/* Clean Summary Footer Strip */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[#F0F0EC] pt-3 text-[11px] text-[#666666]">
          <span className="flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-[#FCD10C]" aria-hidden="true" />
            {activeScaleMeta.hint}
          </span>
          <span className="font-medium text-[#525252] tabular-nums">
            {formatDashboardCount(totals.totalUploadedRows)} uploaded rows
            {totals.invalidRows > 0
              ? ` · ${formatDashboardCount(totals.invalidRows)} invalid excluded`
              : ""}
          </span>
        </div>
      </section>

      {/* B. Status Breakdown */}
      <section
        aria-label="Status Breakdown"
        className="flex min-w-0 flex-col justify-between rounded-2xl border border-[#EAEAE7] bg-white p-5 shadow-[0_1px_3px_rgba(8,8,8,0.02)]"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-start gap-2.5">
            <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] text-[#171717]">
              <PieIcon className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-[15px] font-semibold tracking-tight text-[#171717]">
                Status Breakdown
              </h2>
              <p className="text-xs text-[#666666]">
                Distribution across all {totals.completedBatches} completed batches
              </p>
            </div>
          </div>
        </div>

        {breakdown.total === 0 ? (
          <div className="mt-4 flex h-[285px] items-center justify-center rounded-xl border border-dashed border-[#DCDCD7] bg-[#FAFAF8] px-4 text-center text-xs text-[#666666]">
            No classified products available yet.
          </div>
        ) : (
          <div className="mt-2 flex flex-1 flex-col justify-between">
            <div className="relative h-[200px] w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={nonZeroSlices}
                    dataKey="value"
                    nameKey="name"
                    innerRadius={60}
                    outerRadius={86}
                    minAngle={nonZeroSlices.length > 1 ? 5 : 0}
                    paddingAngle={nonZeroSlices.length > 1 ? 2.5 : 0}
                    cornerRadius={4}
                    stroke="none"
                    isAnimationActive={true}
                    animationDuration={380}
                  >
                    {nonZeroSlices.map((entry) => (
                      <Cell key={entry.key} fill={entry.color} />
                    ))}
                  </Pie>
                  <Tooltip content={<StatusDonutTooltip total={breakdown.total} />} />
                </PieChart>
              </ResponsiveContainer>

              {/* Centered Total Label */}
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
                <span className="text-[10px] font-semibold tracking-wider text-[#888888] uppercase">
                  Total Classified
                </span>
                <span className="mt-0.5 text-xl font-bold tracking-tight text-[#171717] tabular-nums">
                  {formatDashboardCount(breakdown.total)}
                </span>
              </div>
            </div>

            {/* Horizontal Proportional Breakdown */}
            <div className="mt-2 space-y-2">
              {breakdown.items.map((item) => (
                <Link
                  key={item.key}
                  href={item.href}
                  className="block rounded-xl border border-[#EAEAE7] bg-[#FAFAF8]/75 px-3 py-2 transition-colors hover:border-[#DCDCD7] hover:bg-[#FAFAF8]"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="flex items-center gap-2 font-medium text-[#3F3F46]">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: item.color }}
                      />
                      {item.name}
                    </span>
                    <span className="flex items-center gap-2 tabular-nums">
                      <span className="font-semibold text-[#171717]">
                        {formatDashboardCount(item.value)}
                      </span>
                      <span className="min-w-[44px] rounded-md border border-[#EAEAE7] bg-white px-1.5 py-0.5 text-right text-[11px] font-medium text-[#666666]">
                        {item.formattedPercent}
                      </span>
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#ECECE8]">
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{
                        width: `${item.value > 0 ? Math.max(3, Math.min(100, item.percent)) : 0}%`,
                        backgroundColor: item.color,
                      }}
                    />
                  </div>
                </Link>
              ))}
            </div>

            {hasTinySlices && (
              <p className="mt-2.5 text-[10.5px] leading-snug text-[#737373]">
                Categories below 1% use a minimum visible ring arc so all active statuses can be hovered; counts and badges show exact values.
              </p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
