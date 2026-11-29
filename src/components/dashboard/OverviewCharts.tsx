"use client";

import React, { useMemo } from "react";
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
import type { ItemMasterBatch } from "@/types/frido";
import { formatShortDate } from "@/lib/utils";

interface OverviewChartsProps {
  batches: ItemMasterBatch[];
  totals: {
    confirmed: number;
    needsReview: number;
    conflicts: number;
    unmatched: number;
  };
}

const STATUS = [
  { key: "confirmed", name: "Confirmed", color: "#16A36A" },
  { key: "needsReview", name: "Needs review", color: "#E5A323" },
  { key: "conflicts", name: "Conflicts", color: "#E45B62" },
  { key: "unmatched", name: "Unmatched", color: "#8993A4" },
] as const;

const numberFormat = new Intl.NumberFormat("en-IN");

function ChartTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: Array<{ name?: string; value?: number; color?: string }>;
  label?: string;
}) {
  if (!active || !payload?.length) return null;

  return (
    <div className="min-w-[160px] rounded-xl border border-[#E8EAF0] bg-white px-3.5 py-3 shadow-[0_12px_35px_rgba(20,28,45,0.12)]">
      <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-[#8992A3]">
        {label}
      </p>
      <div className="space-y-1.5">
        {payload.map((item) => (
          <div key={item.name} className="flex items-center justify-between gap-5 text-xs">
            <span className="flex items-center gap-2 text-[#596273]">
              <span className="h-2 w-2 rounded-full" style={{ background: item.color }} />
              {item.name}
            </span>
            <span className="font-semibold tabular-nums text-[#182230]">
              {numberFormat.format(item.value ?? 0)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function OverviewCharts({ batches, totals }: OverviewChartsProps) {
  const trendData = useMemo(
    () =>
      [...batches]
        .sort(
          (a, b) =>
            new Date(a.uploadDate).getTime() - new Date(b.uploadDate).getTime()
        )
        .slice(-8)
        .map((batch) => ({
          label: formatShortDate(batch.uploadDate),
          batch: batch.id,
          confirmed: batch.confirmedCount ?? 0,
          needsReview: batch.needsReviewCount ?? 0,
          conflicts: batch.conflictCount ?? 0,
          unmatched: batch.unmatchedCount ?? 0,
        })),
    [batches]
  );

  const distributionData = STATUS.map((status) => ({
    name: status.name,
    value: Math.max(0, totals[status.key] ?? 0),
    color: status.color,
  }));
  const classifiedTotal = distributionData.reduce((sum, item) => sum + item.value, 0);
  const hasDistribution = classifiedTotal > 0;

  return (
    <section className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.7fr)_minmax(320px,1fr)]">
      <div className="overflow-hidden rounded-[22px] border border-[#E9ECF2] bg-white shadow-[0_3px_16px_rgba(24,34,48,0.035)]">
        <div className="flex flex-wrap items-start justify-between gap-3 px-5 pb-2 pt-5 sm:px-6">
          <div>
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-[#16A36A]" />
              <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-[#8992A3]">
                Performance
              </p>
            </div>
            <h2 className="mt-1.5 text-[17px] font-semibold tracking-[-0.025em] text-[#182230]">
              Matching trends
            </h2>
            <p className="mt-1 text-xs text-[#8992A3]">
              Classification results across your latest imports
            </p>
          </div>
          <span className="rounded-full border border-[#E9ECF2] bg-[#F8F9FB] px-3 py-1.5 text-[11px] font-semibold text-[#687386]">
            Last {trendData.length} batches
          </span>
        </div>

        {trendData.length === 0 ? (
          <div className="mx-5 mb-5 mt-4 flex h-[270px] items-center justify-center rounded-2xl border border-dashed border-[#DDE2EA] bg-[#FAFBFC] px-6 text-center text-xs text-[#8992A3] sm:mx-6">
            Your matching trends will appear here after the first Item Master import.
          </div>
        ) : (
          <>
            <div className="h-[285px] w-full px-2 pb-1 pt-3 sm:px-4">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={trendData} margin={{ top: 8, right: 12, left: -18, bottom: 2 }}>
                  <defs>
                    <linearGradient id="confirmedFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#16A36A" stopOpacity={0.18} />
                      <stop offset="95%" stopColor="#16A36A" stopOpacity={0.005} />
                    </linearGradient>
                    <linearGradient id="reviewFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#E5A323" stopOpacity={0.13} />
                      <stop offset="95%" stopColor="#E5A323" stopOpacity={0.005} />
                    </linearGradient>
                    <linearGradient id="conflictFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#E45B62" stopOpacity={0.12} />
                      <stop offset="95%" stopColor="#E45B62" stopOpacity={0.005} />
                    </linearGradient>
                    <linearGradient id="unmatchedFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#8993A4" stopOpacity={0.11} />
                      <stop offset="95%" stopColor="#8993A4" stopOpacity={0.005} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke="#EEF0F4" strokeDasharray="3 5" vertical={false} />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 10, fill: "#8992A3" }}
                    tickLine={false}
                    axisLine={false}
                    dy={10}
                    minTickGap={18}
                  />
                  <YAxis
                    tick={{ fontSize: 10, fill: "#8992A3" }}
                    tickLine={false}
                    axisLine={false}
                    allowDecimals={false}
                    width={42}
                  />
                  <Tooltip content={<ChartTooltip />} />
                  <Area type="monotone" dataKey="confirmed" name="Confirmed" stroke="#16A36A" strokeWidth={2.5} fill="url(#confirmedFill)" activeDot={{ r: 5, strokeWidth: 0 }} />
                  <Area type="monotone" dataKey="needsReview" name="Needs review" stroke="#E5A323" strokeWidth={2.2} fill="url(#reviewFill)" activeDot={{ r: 4, strokeWidth: 0 }} />
                  <Area type="monotone" dataKey="conflicts" name="Conflicts" stroke="#E45B62" strokeWidth={2.2} fill="url(#conflictFill)" activeDot={{ r: 4, strokeWidth: 0 }} />
                  <Area type="monotone" dataKey="unmatched" name="Unmatched" stroke="#8993A4" strokeWidth={2.2} fill="url(#unmatchedFill)" activeDot={{ r: 4, strokeWidth: 0 }} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-[#F0F1F4] px-5 py-3.5 sm:px-6">
              {STATUS.map((status) => (
                <span key={status.key} className="inline-flex items-center gap-2 text-[11px] font-medium text-[#687386]">
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: status.color }} />
                  {status.name}
                </span>
              ))}
            </div>
          </>
        )}
      </div>

      <div className="rounded-[22px] border border-[#E9ECF2] bg-white p-5 shadow-[0_3px_16px_rgba(24,34,48,0.035)] sm:p-6">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-[#8992A3]">
              Overview
            </p>
            <h2 className="mt-1.5 text-[17px] font-semibold tracking-[-0.025em] text-[#182230]">
              Status breakdown
            </h2>
            <p className="mt-1 text-xs text-[#8992A3]">All loaded batch classifications</p>
          </div>
          <span className="rounded-full bg-[#F2F7F5] px-2.5 py-1 text-[10px] font-semibold text-[#16865B]">
            Live data
          </span>
        </div>

        {hasDistribution ? (
          <>
            <div className="relative mx-auto mt-4 h-[218px] w-full max-w-[270px]">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={distributionData.filter((item) => item.value > 0)}
                    dataKey="value"
                    nameKey="name"
                    innerRadius={70}
                    outerRadius={96}
                    paddingAngle={3}
                    cornerRadius={5}
                    stroke="none"
                    startAngle={90}
                    endAngle={-270}
                  >
                    {distributionData
                      .filter((item) => item.value > 0)
                      .map((item) => (
                        <Cell key={item.name} fill={item.color} />
                      ))}
                  </Pie>
                  <Tooltip
                    formatter={(value) => numberFormat.format(Number(value))}
                    contentStyle={{
                      border: "1px solid #E9ECF2",
                      borderRadius: "12px",
                      fontSize: "12px",
                      boxShadow: "0 12px 35px rgba(20,28,45,0.12)",
                    }}
                  />
                </PieChart>
              </ResponsiveContainer>
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                <span className="text-[27px] font-semibold tracking-[-0.05em] text-[#182230]">
                  {numberFormat.format(classifiedTotal)}
                </span>
                <span className="mt-0.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-[#8992A3]">
                  Classified
                </span>
              </div>
            </div>
            <div className="mt-2 space-y-3">
              {distributionData.map((item) => {
                const percentage = classifiedTotal ? (item.value / classifiedTotal) * 100 : 0;
                return (
                  <div key={item.name}>
                    <div className="mb-1.5 flex items-center justify-between gap-3 text-xs">
                      <span className="flex items-center gap-2 text-[#687386]">
                        <span className="h-2 w-2 rounded-full" style={{ backgroundColor: item.color }} />
                        {item.name}
                      </span>
                      <span className="font-semibold tabular-nums text-[#182230]">
                        {numberFormat.format(item.value)}
                        <span className="ml-1.5 font-medium text-[#A0A8B5]">{percentage.toFixed(1)}%</span>
                      </span>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-[#F0F2F5]">
                      <div
                        className="h-full rounded-full transition-[width] duration-500"
                        style={{ width: `${percentage}%`, backgroundColor: item.color }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <div className="mt-5 flex h-[300px] items-center justify-center rounded-2xl border border-dashed border-[#DDE2EA] bg-[#FAFBFC] px-6 text-center text-xs text-[#8992A3]">
            Status distribution will appear when products have been classified.
          </div>
        )}
      </div>
    </section>
  );
}
