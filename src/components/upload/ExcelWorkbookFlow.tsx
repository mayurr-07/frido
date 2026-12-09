"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Loader2,
  RefreshCw,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import type {
  ReconciledWorkbookRow,
  ReconciliationGroup,
  ReconciliationSummary,
  VendorSheetRow,
  WorkbookSheetSummary,
} from "@/lib/xlsxImport";
import { buildWorkbookReconciliationCsv } from "@/lib/xlsxImport";

export interface ExcelPreviewPayload {
  sessionId: string;
  resumedFromSessionId: string | null;
  fileHash: string;
  filename: string;
  status: string;
  sheets: WorkbookSheetSummary[];
  productSheetName: string;
  vendorSheetName: string | null;
  columnMappings: Record<string, string>;
  unknownColumns: string[];
  summary: ReconciliationSummary;
  rows: ReconciledWorkbookRow[];
  vendorRows: VendorSheetRow[];
  resolutions: Record<string, "skip" | "use_incoming">;
  processedSkus: string[];
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  errorCount: number;
}

const GROUP_TABS: Array<{ key: ReconciliationGroup; label: string }> = [
  { key: "new", label: "New Products" },
  { key: "conflict", label: "Conflicts" },
  { key: "invalid_incomplete", label: "Invalid / Incomplete" },
  { key: "unchanged", label: "Unchanged" },
  { key: "exact_duplicate", label: "Exact Duplicates" },
];

export function ExcelWorkbookFlow({
  preview,
  onReset,
  onCompleted,
}: {
  preview: ExcelPreviewPayload;
  onReset: () => void;
  onCompleted?: (batchCode: string | null) => void;
}) {
  const [activeGroup, setActiveGroup] = useState<ReconciliationGroup>(() => {
    if (preview.summary.conflictCount > 0) return "conflict";
    if (preview.summary.newCount > 0) return "new";
    if (preview.summary.invalidIncompleteCount > 0) return "invalid_incomplete";
    return "unchanged";
  });
  const [resolutions, setResolutions] = useState<Record<string, "skip" | "use_incoming">>(
    preview.resolutions ?? {}
  );
  const [importing, setImporting] = useState(false);
  const [status, setStatus] = useState(preview.status);
  const [processedSkus, setProcessedSkus] = useState<string[]>(preview.processedSkus ?? []);
  const [counts, setCounts] = useState({
    importedCount: preview.importedCount,
    updatedCount: preview.updatedCount,
    skippedCount: preview.skippedCount,
    errorCount: preview.errorCount,
  });
  const [batchCode, setBatchCode] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  const countForGroup = (group: ReconciliationGroup) => {
    switch (group) {
      case "new":
        return preview.summary.newCount;
      case "conflict":
        return preview.summary.conflictCount;
      case "invalid_incomplete":
        return preview.summary.invalidIncompleteCount;
      case "unchanged":
        return preview.summary.unchangedCount;
      case "exact_duplicate":
        return preview.summary.exactDuplicateCount;
    }
  };

  const filteredRows = useMemo(
    () => preview.rows.filter((row) => row.group === activeGroup),
    [preview.rows, activeGroup]
  );

  const processedSet = useMemo(() => new Set(processedSkus), [processedSkus]);

  const plannedWriteCount = useMemo(() => {
    return preview.rows.filter((row) => {
      if (!row.productCode || processedSet.has(row.productCode)) return false;
      if (row.group === "new") return true;
      if (row.group === "conflict" && row.conflictSource === "existing_database") {
        return resolutions[row.productCode] === "use_incoming";
      }
      return false;
    }).length;
  }, [preview.rows, processedSet, resolutions]);

  const downloadReport = () => {
    const csv = buildWorkbookReconciliationCsv(preview.rows, resolutions);
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${preview.filename.replace(/\.xlsx?$/i, "")}-reconciliation-report.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const runChunkedSave = async () => {
    setImporting(true);
    setImportError(null);
    try {
      let remaining = plannedWriteCount;
      let loops = 0;
      do {
        loops++;
        const response = await fetch("/api/imports/excel/confirm", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sessionId: preview.sessionId,
            resolutions,
            chunkSize: 120,
          }),
        });
        const payload = (await response.json()) as {
          ok?: boolean;
          status?: string;
          batchCode?: string | null;
          remainingCount?: number;
          processedCount?: number;
          importedCount?: number;
          updatedCount?: number;
          skippedCount?: number;
          errorCount?: number;
          error?: string;
        };
        if (!response.ok) {
          throw new Error(payload.error ?? "Chunked Excel import failed");
        }
        setStatus(payload.status ?? "in_progress");
        setCounts({
          importedCount: payload.importedCount ?? 0,
          updatedCount: payload.updatedCount ?? 0,
          skippedCount: payload.skippedCount ?? 0,
          errorCount: payload.errorCount ?? 0,
        });
        if (payload.batchCode) setBatchCode(payload.batchCode);
        remaining = payload.remainingCount ?? 0;

        // Refresh processed SKUs cleanly from session endpoint on completion or progress
        const sessRes = await fetch(`/api/imports/excel/${preview.sessionId}`, { cache: "no-store" });
        if (sessRes.ok) {
          const sessData = (await sessRes.json()) as { processedSkus?: string[] };
          if (sessData.processedSkus) setProcessedSkus(sessData.processedSkus);
        }

        if (payload.status === "completed") {
          onCompleted?.(payload.batchCode ?? null);
          break;
        }
      } while (remaining > 0 && loops < 100);
    } catch (error) {
      setStatus("failed");
      setImportError(
        error instanceof Error
          ? error.message
          : "Workbook chunk failed and rolled back cleanly. You can resume safely."
      );
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header & Workbook Structure */}
      <div className="rounded-2xl border border-[#EAEAE7] bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#FCD10C]/25 text-[#171717]">
              <FileSpreadsheet className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-[#171717]">{preview.filename}</h2>
                {preview.resumedFromSessionId && (
                  <span className="rounded-full border border-[#CFE0FB] bg-[#EDF4FE] px-2.5 py-0.5 text-[11px] font-medium text-[#2B5FA8]">
                    Resumed session · {processedSkus.length} SKUs checkpointed
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-[#666666]">
                Product sheet: <strong className="text-[#171717]">{preview.productSheetName}</strong>
                {preview.vendorSheetName && (
                  <>
                    {" · "}Vendor sheet:{" "}
                    <strong className="text-[#171717]">
                      {preview.vendorSheetName} ({preview.vendorRows.length} rows)
                    </strong>
                  </>
                )}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={downloadReport}
              className="inline-flex items-center gap-1.5 rounded-[9px] border border-[#DCDCD7] bg-white px-3 py-2 text-xs font-medium text-[#171717] hover:bg-[#FAFAF8]"
            >
              <Download className="h-3.5 w-3.5" />
              Reconciliation report (CSV)
            </button>
            <button
              type="button"
              onClick={onReset}
              disabled={importing}
              className="rounded-[9px] border border-[#DCDCD7] bg-white px-3 py-2 text-xs font-medium text-[#666666] hover:bg-[#F5F5F2] disabled:opacity-50"
            >
              Choose another file
            </button>
          </div>
        </div>

        {/* Explicit column mappings + preserved unknown columns */}
        <div className="mt-4 grid gap-3 lg:grid-cols-2">
          <div className="rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] p-3 text-xs">
            <p className="font-semibold text-[#171717]">
              Explicitly mapped columns ({Object.keys(preview.columnMappings).length})
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {Object.entries(preview.columnMappings).map(([header, target]) => (
                <span
                  key={header}
                  className="rounded-md border border-[#CBE7D5] bg-[#EAF5EE] px-2 py-0.5 text-[11px] text-[#16834A]"
                >
                  {header} → <strong>{target}</strong>
                </span>
              ))}
            </div>
          </div>
          <div className="rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] p-3 text-xs">
            <p className="font-semibold text-[#171717]">
              Preserved unrecognized columns ({preview.unknownColumns.length})
            </p>
            {preview.unknownColumns.length === 0 ? (
              <p className="mt-2 text-[11px] text-[#666666]">All sheet columns mapped cleanly.</p>
            ) : (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {preview.unknownColumns.map((col) => (
                  <span
                    key={col}
                    className="rounded-md border border-[#CFE0FB] bg-[#EDF4FE] px-2 py-0.5 text-[11px] text-[#2B5FA8]"
                  >
                    {col} (stored in rawData)
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Summary metrics */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <div className="rounded-xl border border-[#CBE7D5] bg-white p-3.5">
          <span className="text-xs text-[#666666]">New Products</span>
          <p className="mt-1 text-xl font-semibold text-[#16834A] tabular-nums">
            {preview.summary.newCount}
          </p>
        </div>
        <div className="rounded-xl border border-[#F3DFAB] bg-white p-3.5">
          <span className="text-xs text-[#666666]">Conflicts (Review)</span>
          <p className="mt-1 text-xl font-semibold text-[#B67C0A] tabular-nums">
            {preview.summary.conflictCount}
          </p>
        </div>
        <div className="rounded-xl border border-[#F6C8C8] bg-white p-3.5">
          <span className="text-xs text-[#666666]">Invalid / Incomplete</span>
          <p className="mt-1 text-xl font-semibold text-[#DC4545] tabular-nums">
            {preview.summary.invalidIncompleteCount}
          </p>
        </div>
        <div className="rounded-xl border border-[#EAEAE7] bg-white p-3.5">
          <span className="text-xs text-[#666666]">Unchanged (Skip)</span>
          <p className="mt-1 text-xl font-semibold text-[#171717] tabular-nums">
            {preview.summary.unchangedCount}
          </p>
        </div>
        <div className="rounded-xl border border-[#EAEAE7] bg-white p-3.5">
          <span className="text-xs text-[#666666]">Exact Duplicates</span>
          <p className="mt-1 text-xl font-semibold text-[#666666] tabular-nums">
            {preview.summary.exactDuplicateCount}
          </p>
        </div>
      </div>

      {/* Group Tabs + Reconciliation Preview Table */}
      <div className="overflow-hidden rounded-2xl border border-[#EAEAE7] bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EAEAE7] px-5 py-3.5">
          <div className="flex flex-wrap gap-1.5">
            {GROUP_TABS.map((tab) => {
              const cnt = countForGroup(tab.key);
              const active = activeGroup === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setActiveGroup(tab.key)}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${
                    active
                      ? "border-[#171717] bg-[#171717] text-white"
                      : "border-[#EAEAE7] bg-[#FAFAF8] text-[#171717]"
                  }`}
                >
                  <span>{tab.label}</span>
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] tabular-nums ${
                      active ? "bg-[#FCD10C] text-[#080808]" : "bg-white text-[#666666]"
                    }`}
                  >
                    {cnt}
                  </span>
                </button>
              );
            })}
          </div>

          {activeGroup === "conflict" && filteredRows.length > 0 && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const next = { ...resolutions };
                  for (const row of filteredRows) next[row.productCode] = "skip";
                  setResolutions(next);
                }}
                className="rounded-md border border-[#DCDCD7] bg-white px-2.5 py-1 text-xs font-medium text-[#171717]"
              >
                Skip all conflicts
              </button>
            </div>
          )}
        </div>

        {filteredRows.length === 0 ? (
          <div className="px-6 py-10 text-center text-xs text-[#666666]">
            No rows in this reconciliation group.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="border-b border-[#EAEAE7] bg-[#FAFAF8] text-[#666666]">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Row</th>
                  <th className="px-4 py-2.5 font-semibold">SKU &amp; Name</th>
                  <th className="px-4 py-2.5 font-semibold">Category</th>
                  <th className="px-4 py-2.5 font-semibold">Issues / Uncertainty / Diffs</th>
                  {activeGroup === "conflict" && (
                    <th className="px-4 py-2.5 text-right font-semibold">Conflict Decision</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EAEAE7]">
                {filteredRows.slice(0, 100).map((row) => {
                  const choice = resolutions[row.productCode] ?? "skip";
                  const alreadyProcessed = processedSet.has(row.productCode);
                  return (
                    <tr key={`${row.rowNumber}-${row.productCode}`} className="hover:bg-[#FAFAF8]">
                      <td className="px-4 py-2.5 text-[#929292] tabular-nums">
                        {row.rowNumber}
                        {alreadyProcessed && (
                          <span className="ml-1.5 rounded bg-[#EAF5EE] px-1.5 py-0.5 text-[10px] font-medium text-[#16834A]">
                            Saved
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-mono font-semibold text-[#171717]">
                          {row.productCode || "—"}
                        </div>
                        <div className="max-w-[260px] truncate text-[#666666]">
                          {row.name || "—"}
                        </div>
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${
                            row.isUncategorized
                              ? "border-[#F3DFAB] bg-[#FFF6DF] text-[#9C6908]"
                              : "border-[#EAEAE7] bg-[#FAFAF8] text-[#171717]"
                          }`}
                        >
                          {row.canonicalCategory ?? "Uncategorized"}
                        </span>
                      </td>
                      <td className="px-4 py-2.5">
                        {row.hardIssues.map((issue) => (
                          <p key={issue} className="text-[#DC4545]">
                            • {issue}
                          </p>
                        ))}
                        {row.uncertainFlags.map((flag) => (
                          <p key={flag} className="text-[#B67C0A]">
                            • {flag}
                          </p>
                        ))}
                        {row.diffs.length > 0 && (
                          <div className="mt-1 space-y-1">
                            {row.diffs.map((diff) => (
                              <div
                                key={diff.field}
                                className="rounded border border-[#EAEAE7] bg-[#FAFAF8] px-2 py-1 text-[11px]"
                              >
                                <span className="font-semibold text-[#171717]">{diff.label}:</span>{" "}
                                <span className="text-[#666666]">
                                  existing &ldquo;{diff.existingValue ?? "empty"}&rdquo;
                                </span>{" "}
                                →{" "}
                                <span className="font-medium text-[#B67C0A]">
                                  incoming &ldquo;{diff.incomingValue ?? "empty"}&rdquo;
                                </span>
                                {diff.isManualProtected && (
                                  <span className="ml-1.5 rounded bg-[#FDECEC] px-1 text-[10px] text-[#DC4545]">
                                    Manually edited
                                  </span>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                        {row.hardIssues.length === 0 &&
                          row.uncertainFlags.length === 0 &&
                          row.diffs.length === 0 && (
                            <span className="inline-flex items-center gap-1 text-[#16834A]">
                              <CheckCircle2 className="h-3.5 w-3.5" /> Clean
                            </span>
                          )}
                      </td>
                      {activeGroup === "conflict" && (
                        <td className="px-4 py-2.5 text-right">
                          {row.conflictSource === "within_workbook" ? (
                            <span className="rounded border border-[#F6C8C8] bg-[#FDECEC] px-2 py-1 text-[11px] font-medium text-[#DC4545]">
                              Duplicate conflict inside sheet (skip)
                            </span>
                          ) : (
                            <select
                              aria-label={`Resolution for ${row.productCode}`}
                              value={choice}
                              onChange={(event) =>
                                setResolutions((prev) => ({
                                  ...prev,
                                  [row.productCode]: event.target.value as "skip" | "use_incoming",
                                }))
                              }
                              className="rounded-lg border border-[#DCDCD7] bg-white px-2.5 py-1 text-xs font-medium text-[#171717]"
                            >
                              <option value="skip">Keep existing (Skip)</option>
                              <option value="use_incoming">Apply Excel value</option>
                            </select>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {filteredRows.length > 100 && (
              <p className="border-t border-[#EAEAE7] bg-[#FAFAF8] px-4 py-2 text-[11px] text-[#666666]">
                Showing first 100 of {filteredRows.length} rows in this tab. Download the
                reconciliation CSV for the full row-level ledger.
              </p>
            )}
          </div>
        )}
      </div>

      {/* Execution & Resumable Progress Card */}
      {importError && (
        <div className="rounded-2xl border border-[#F6C8C8] bg-[#FDECEC] p-4 text-xs text-[#B93838]">
          <div className="flex items-start gap-2">
            <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-semibold">Batch paused — safe to resume</p>
              <p className="mt-0.5">{importError}</p>
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-col justify-between gap-4 rounded-2xl border border-[#EAEAE7] bg-white p-5 sm:flex-row sm:items-center">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#EAF5EE] text-[#16834A]">
            {status === "completed" ? (
              <CheckCircle2 className="h-5 w-5" />
            ) : status === "failed" ? (
              <ShieldAlert className="h-5 w-5 text-[#DC4545]" />
            ) : (
              <AlertTriangle className="h-5 w-5 text-[#B67C0A]" />
            )}
          </div>
          <div>
            <h3 className="text-sm font-semibold text-[#171717]">
              {status === "completed"
                ? `Workbook import completed${batchCode ? ` (${batchCode})` : ""}`
                : status === "failed"
                  ? "Workbook import paused with checkpoint preserved"
                  : `Ready to save ${plannedWriteCount} unambiguous product row(s)`}
            </h3>
            <p className="mt-0.5 text-xs text-[#666666]">
              Inserted: <strong className="text-[#171717]">{counts.importedCount}</strong> ·
              Conflict-updated: <strong className="text-[#171717]">{counts.updatedCount}</strong> ·
              Skipped duplicates/unchanged:{" "}
              <strong className="text-[#171717]">{counts.skippedCount}</strong> ·
              Invalid/incomplete excluded:{" "}
              <strong className="text-[#DC4545]">{preview.summary.invalidIncompleteCount}</strong>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {status === "completed" && batchCode ? (
            <Link
              href={`/matching-results?batch=${encodeURIComponent(batchCode)}`}
              className="inline-flex items-center gap-2 rounded-[9px] bg-[#171717] px-4 py-2.5 text-sm font-semibold text-white"
            >
              Open matching results
              <ArrowRight className="h-4 w-4 text-[#FCD10C]" />
            </Link>
          ) : (
            <button
              type="button"
              disabled={importing || (plannedWriteCount === 0 && status === "completed")}
              onClick={() => void runChunkedSave()}
              className="inline-flex items-center gap-2 rounded-[9px] bg-[#171717] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#080808] disabled:opacity-50"
            >
              {importing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Saving transactional batches…
                </>
              ) : status === "failed" || processedSkus.length > 0 ? (
                <>
                  <RefreshCw className="h-4 w-4 text-[#FCD10C]" />
                  Resume safe import ({plannedWriteCount} remaining)
                </>
              ) : (
                <>
                  Save &amp; Reconcile ({plannedWriteCount} writes)
                  <ArrowRight className="h-4 w-4 text-[#FCD10C]" />
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
