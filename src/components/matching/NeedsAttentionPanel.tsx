"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Loader2,
  RotateCcw,
  Search,
} from "lucide-react";
import type {
  AttentionIssueType,
  AttentionQueueItem,
  AttentionQueueResponse,
  AttentionResolutionStatus,
} from "@/server/attentionQueue";

const ISSUE_TYPE_LABELS: Array<{ key: "all" | AttentionIssueType; label: string }> = [
  { key: "all", label: "All open issues" },
  { key: "uncategorized_product", label: "Uncategorized products" },
  { key: "missing_required_fields", label: "Missing required fields" },
  { key: "conflicting_sku_values", label: "Conflicting SKU values" },
  { key: "duplicate_sticker_identifier", label: "Duplicate stickers" },
  { key: "unresolved_vendor_cml_conflict", label: "Vendor CM/L conflicts" },
];

export function NeedsAttentionPanel() {
  const [items, setItems] = useState<AttentionQueueItem[]>([]);
  const [counts, setCounts] = useState<AttentionQueueResponse["counts"] | null>(null);
  const [issueFilter, setIssueFilter] = useState<"all" | AttentionIssueType>("all");
  const [statusFilter, setStatusFilter] = useState<"all" | AttentionResolutionStatus>("open");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [updatingKey, setUpdatingKey] = useState<string | null>(null);

  const loadQueue = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        issueType: issueFilter,
        status: statusFilter,
      });
      if (query.trim()) params.set("q", query.trim());
      const res = await fetch(`/api/attention-queue?${params.toString()}`, { cache: "no-store" });
      const data = (await res.json()) as AttentionQueueResponse & { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Could not load needs attention queue");
      setItems(data.items ?? []);
      setCounts(data.counts ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load queue");
    } finally {
      setLoading(false);
    }
  }, [issueFilter, query, statusFilter]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadQueue();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [loadQueue]);

  const updateItemStatus = async (
    item: AttentionQueueItem,
    nextStatus: AttentionResolutionStatus
  ) => {
    setUpdatingKey(item.issueKey);
    setError(null);
    try {
      const res = await fetch("/api/attention-queue", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          issueKey: item.issueKey,
          issueType: item.issueType,
          entityType: item.entityType,
          entityKey: item.entityKey,
          status: nextStatus,
        }),
      });
      const payload = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(payload.error ?? "Failed to update issue status");
      await loadQueue();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update status");
    } finally {
      setUpdatingKey(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Category filter pills */}
      <div className="rounded-2xl border border-[#EAEAE7] bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#171717]">Data &amp; Compliance Work Queue</h2>
            <p className="text-xs text-[#666666]">
              Uncategorized SKUs, missing required fields, conflicting workbook values, duplicate
              stickers, and unresolved vendor CM/L conflicts. Conflicting records are never
              auto-resolved.
            </p>
          </div>
          <span className="rounded-full border border-[#F3DFAB] bg-[#FFF6DF] px-3 py-1 text-xs font-semibold text-[#B67C0A] tabular-nums">
            {counts?.allOpen ?? items.length} open
          </span>
        </div>

        <div className="mt-3 flex flex-wrap gap-2">
          {ISSUE_TYPE_LABELS.map((tab) => {
            const countVal =
              tab.key === "all"
                ? counts?.allOpen ?? 0
                : counts?.[tab.key] ?? 0;
            const active = issueFilter === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setIssueFilter(tab.key)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold ${
                  active
                    ? "border-[#171717] bg-[#171717] text-white"
                    : "border-[#DCDCD7] bg-[#FAFAF8] text-[#171717] hover:bg-white"
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] tabular-nums ${
                    active ? "bg-[#FCD10C] text-[#080808]" : "bg-white text-[#666666]"
                  }`}
                >
                  {countVal}
                </span>
              </button>
            );
          })}
        </div>

        <div className="mt-3 grid gap-2.5 sm:grid-cols-[1fr_200px]">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#929292]" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search SKU, sticker identifier, vendor, or reason…"
              className="w-full rounded-lg border border-[#DCDCD7] bg-white py-2 pr-3 pl-9 text-sm text-[#171717] outline-none focus:border-[#171717]"
            />
          </div>
          <select
            aria-label="Queue review status filter"
            value={statusFilter}
            onChange={(event) =>
              setStatusFilter(event.target.value as "all" | AttentionResolutionStatus)
            }
            className="rounded-lg border border-[#DCDCD7] bg-white px-3 py-2 text-sm text-[#171717]"
          >
            <option value="open">Open ({counts?.allOpen ?? 0})</option>
            <option value="deferred">Marked for later ({counts?.deferred ?? 0})</option>
            <option value="resolved">Resolved ({counts?.resolved ?? 0})</option>
            <option value="all">All statuses</option>
          </select>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-[#F6C8C8] bg-[#FDECEC] p-3.5 text-xs text-[#B93838]">
          {error}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center gap-2 rounded-2xl border border-[#EAEAE7] bg-white p-10 text-xs text-[#666666]">
          <Loader2 className="h-4 w-4 animate-spin" />
          Scanning catalog, stickers, vendors, and import sessions…
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-[#CBE7D5] bg-[#EAF5EE]/50 p-10 text-center">
          <CheckCircle2 className="mx-auto h-6 w-6 text-[#16834A]" />
          <p className="mt-2 text-sm font-semibold text-[#171717]">
            No items match this queue view
          </p>
          <p className="mt-1 text-xs text-[#666666]">
            Switch filters or check the Match Review tab for pending SKU-to-sticker decisions.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item) => {
            const busy = updatingKey === item.issueKey;
            return (
              <div
                key={item.issueKey}
                className="rounded-2xl border border-[#EAEAE7] bg-white p-4 shadow-xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                          item.severity === "high"
                            ? "border-[#F6C8C8] bg-[#FDECEC] text-[#DC4545]"
                            : "border-[#F3DFAB] bg-[#FFF6DF] text-[#B67C0A]"
                        }`}
                      >
                        <AlertTriangle className="h-3 w-3" />
                        {item.issueType.replace(/_/g, " ")}
                      </span>
                      <span className="rounded-full border border-[#EAEAE7] bg-[#FAFAF8] px-2.5 py-0.5 text-[11px] text-[#666666]">
                        Source: <strong className="text-[#171717]">{item.source}</strong>
                      </span>
                      {item.resolutionStatus !== "open" && (
                        <span className="rounded-full border border-[#CFE0FB] bg-[#EDF4FE] px-2.5 py-0.5 text-[11px] font-medium text-[#2B5FA8]">
                          {item.resolutionStatus === "deferred" ? "Marked for later" : "Resolved"}
                          {item.resolvedByName ? ` · ${item.resolvedByName}` : ""}
                        </span>
                      )}
                    </div>
                    <h3 className="text-sm font-semibold text-[#171717]">{item.title}</h3>
                    <p className="text-xs text-[#DC4545]">{item.reason}</p>
                    <div className="flex flex-wrap gap-2 pt-1">
                      {item.details.map((d) => (
                        <span
                          key={d}
                          className="rounded border border-[#EAEAE7] bg-[#FAFAF8] px-2 py-0.5 text-[11px] text-[#666666]"
                        >
                          {d}
                        </span>
                      ))}
                    </div>
                    <p className="pt-1 text-[11px] text-[#666666]">
                      Next step: <span className="text-[#171717]">{item.recommendedAction}</span>
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href={item.linkHref}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#171717] bg-[#171717] px-3 py-1.5 text-xs font-semibold text-white"
                    >
                      {item.linkLabel}
                      <ExternalLink className="h-3 w-3 text-[#FCD10C]" />
                    </Link>

                    {item.resolutionStatus === "open" ? (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void updateItemStatus(item, "deferred")}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#DCDCD7] bg-white px-2.5 py-1.5 text-xs font-medium text-[#666666] hover:text-[#171717]"
                        >
                          <Clock className="h-3.5 w-3.5" />
                          Mark for later
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void updateItemStatus(item, "resolved")}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#CBE7D5] bg-[#EAF5EE] px-2.5 py-1.5 text-xs font-semibold text-[#16834A]"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Resolve
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void updateItemStatus(item, "open")}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#DCDCD7] bg-white px-2.5 py-1.5 text-xs font-medium text-[#171717]"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Reopen
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
