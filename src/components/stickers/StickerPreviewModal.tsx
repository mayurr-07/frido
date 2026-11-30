"use client";

/**
 * StickerPreviewModal — renders an authentic bordered Price Sticker preview
 * (with Original vs Updated toggle and configurable copy printing) plus
 * optional live field-by-field comparison against a Master Product SKU.
 */

import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  HelpCircle,
  Loader2,
  Minus,
  Printer,
  X,
  XCircle,
} from "lucide-react";
import type { StickerReference } from "@/types/frido";
import type {
  FieldComparisonRow,
  FieldComparisonStatus,
  ProductStickerComparisonSummary,
} from "@/server/matching/fieldComparator";
import { OfficialStickerCard } from "./OfficialStickerCard";
import { StickerPrintModal } from "./StickerPrintModal";
import { formatCurrency } from "@/lib/utils";

interface StickerPreviewModalProps {
  sticker: StickerReference;
  productCode?: string;
  precomputedComparison?: ProductStickerComparisonSummary | null;
  trigger?: React.ReactNode;
}

const STATUS_BADGE: Record<
  FieldComparisonStatus,
  { label: string; className: string }
> = {
  MATCH: { label: "Match", className: "bg-[#EAF5EE] text-[#16834A] border-[#CBE7D5]" },
  MISMATCH: { label: "Mismatch", className: "bg-[#FDECEC] text-[#B93838] border-[#F6C8C8]" },
  MISSING_IN_MASTER: {
    label: "Missing in Master",
    className: "bg-[#F0F0ED] text-[#666666] border-[#DCDCD7]",
  },
  MISSING_IN_STICKER: {
    label: "Missing on Sticker",
    className: "bg-[#FEF9EC] text-[#926200] border-[#F3DFAB]",
  },
  UNMAPPED: { label: "Unmapped", className: "bg-[#F0F0ED] text-[#666666] border-[#DCDCD7]" },
  UNREADABLE: { label: "Unreadable", className: "bg-[#FEF9EC] text-[#926200] border-[#F3DFAB]" },
  NOT_APPLICABLE: { label: "Reference Only", className: "bg-[#FAFAF8] text-[#888888] border-[#EAEAE7]" },
};

export function StickerPreviewModal({
  sticker,
  productCode,
  precomputedComparison,
  trigger,
}: StickerPreviewModalProps) {
  const [open, setOpen] = useState(false);
  const [printModalOpen, setPrintModalOpen] = useState(false);
  const [previewMode, setPreviewMode] = useState<"updated" | "original">("updated");
  const [fetchedComparison, setFetchedComparison] =
    useState<ProductStickerComparisonSummary | null>(null);
  const [fetchDone, setFetchDone] = useState(false);

  const comparison = precomputedComparison ?? fetchedComparison;
  const loading = Boolean(open && productCode && !precomputedComparison && !fetchDone);

  useEffect(() => {
    if (!open || !productCode || precomputedComparison) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(
          `/api/stickers/${encodeURIComponent(sticker.id)}/preview?productCode=${encodeURIComponent(
            productCode
          )}`
        );
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as {
          comparison?: ProductStickerComparisonSummary | null;
        };
        if (!cancelled) setFetchedComparison(data.comparison ?? null);
      } finally {
        if (!cancelled) setFetchDone(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, productCode, sticker.id, precomputedComparison]);

  const fields: Array<{ key: string; label: string; value?: string }> = [
    { key: "stickerIdentifier", label: "Sticker Identifier", value: sticker.stickerIdentifier },
    { key: "productName", label: "Product Name", value: sticker.productName },
    { key: "commonName", label: "Common Name", value: sticker.commonName },
    {
      key: "mrp",
      label: "MRP (Incl. of all taxes)",
      value: sticker.mrp !== undefined ? formatCurrency(sticker.mrp) : undefined,
    },
    { key: "colorVariant", label: "Colour", value: sticker.colorVariant },
    { key: "sizeVariant", label: "Size Variant", value: sticker.sizeVariant },
    { key: "dimensions", label: "Size / Dimensions", value: sticker.dimensions },
    { key: "netQuantity", label: "Net Quantity", value: sticker.netQuantity },
    { key: "manufacturerName", label: "Name of the Manufacturer", value: sticker.manufacturerName },
    { key: "manufacturingMonthYear", label: "Month / Year of Manufacturing", value: sticker.manufacturingMonthYear },
    { key: "batchNumber", label: "Batch Number", value: sticker.batchNumber },
    { key: "packagedBy", label: "Packaged & Marketed By", value: sticker.packagedBy ?? sticker.marketedBy },
    { key: "countryOfOrigin", label: "Country of Origin", value: sticker.countryOfOrigin },
    { key: "customerCareDetails", label: "Customer Care", value: sticker.customerCareDetails },
    { key: "cmlNumber", label: "CML Number", value: sticker.cmlNumber },
    { key: "isStandard", label: "IS Standard", value: sticker.isStandard },
    { key: "bisCertificationUrl", label: "BIS Certification Website", value: sticker.bisCertificationUrl },
    { key: "complianceType", label: "Type", value: sticker.complianceType },
    { key: "complianceYear", label: "Year", value: sticker.complianceYear },
    { key: "complianceCategory", label: "Category", value: sticker.complianceCategory },
  ].filter((f) => f.value !== undefined && f.value !== "");

  const statusColor = {
    extracted: "text-[#16834A] bg-[#EAF5EE]",
    needs_attention: "text-[#926200] bg-[#FEF9EC]",
    conflicted: "text-[#B93838] bg-[#FDECEC]",
  }[sticker.extractionStatus];

  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen(true);
        }}
        className="inline-flex items-center gap-1 rounded-lg border border-[#EAEAE7] bg-white px-2.5 py-1 text-xs font-medium text-[#171717] transition-colors hover:border-[#171717] hover:bg-[#F5F5F2]"
        title="Preview price sticker"
        aria-label={`Preview sticker ${sticker.stickerIdentifier}`}
      >
        {trigger ?? (
          <>
            <Eye className="h-3.5 w-3.5" />
            <span>Preview</span>
          </>
        )}
      </button>

      {open && !printModalOpen && (
        <>
          <div
            className="fixed inset-0 z-40 bg-black/40 backdrop-blur-sm print:hidden"
            onClick={() => setOpen(false)}
            aria-hidden="true"
          />

          <div
            className="fixed inset-x-4 top-[5vh] z-50 mx-auto flex max-h-[90vh] max-w-3xl flex-col overflow-hidden rounded-2xl border border-[#EAEAE7] bg-white shadow-2xl print:hidden"
            role="dialog"
            aria-modal="true"
            aria-label="Price sticker preview"
          >
            {/* Header */}
            <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[#EAEAE7] bg-[#FAFAF8] px-5 py-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm font-semibold text-[#171717]">
                    {sticker.stickerIdentifier}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${statusColor}`}
                  >
                    {sticker.extractionStatus.replace("_", " ")}
                  </span>
                  {productCode && (
                    <span className="rounded-full border border-[#EAEAE7] bg-white px-2 py-0.5 font-mono text-[11px] font-medium text-[#444]">
                      SKU: {productCode}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-xs text-[#666666]">{sticker.documentName}</p>
              </div>
              <div className="flex items-center gap-1.5">
                {sticker.originalExtracted && (
                  <div className="inline-flex rounded-lg border border-[#EAEAE7] bg-white p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setPreviewMode("updated")}
                      className={[
                        "rounded-md px-2 py-1 font-medium",
                        previewMode === "updated" ? "bg-[#171717] text-white" : "text-[#666666]",
                      ].join(" ")}
                    >
                      Updated
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviewMode("original")}
                      className={[
                        "rounded-md px-2 py-1 font-medium",
                        previewMode === "original" ? "bg-[#171717] text-white" : "text-[#666666]",
                      ].join(" ")}
                    >
                      Original
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => setPrintModalOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-[9px] bg-[#171717] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#080808]"
                >
                  <Printer className="h-3.5 w-3.5 text-[#FCD10C]" />
                  Print / Copies
                </button>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="rounded-lg p-1.5 text-[#666666] hover:bg-[#F5F5F2]"
                  aria-label="Close sticker preview"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 space-y-5 overflow-y-auto p-5">
              {/* Visual Official Price Sticker */}
              <div className="mx-auto max-w-lg">
                <OfficialStickerCard
                  sticker={sticker}
                  useOriginal={previewMode === "original" && Boolean(sticker.originalExtracted)}
                />
              </div>

              {/* Field-by-Field Comparison against Master SKU */}
              {productCode && (
                <div className="overflow-hidden rounded-xl border border-[#EAEAE7]">
                  <div className="flex items-center justify-between border-b border-[#EAEAE7] bg-[#FAFAF8] px-4 py-2.5">
                    <h3 className="text-xs font-semibold text-[#171717]">
                      Field-by-Field Comparison ({productCode})
                    </h3>
                    {comparison && (
                      <span className="text-[11px] text-[#666666]">
                        {comparison.matchCount} match · {comparison.mismatchCount} mismatch ·{" "}
                        {comparison.missingCount} missing
                      </span>
                    )}
                  </div>
                  {loading ? (
                    <div className="flex items-center justify-center p-6">
                      <Loader2 className="h-4 w-4 animate-spin text-[#888888]" />
                    </div>
                  ) : comparison ? (
                    <table className="w-full border-collapse text-xs">
                      <thead className="border-b border-[#EAEAE7] bg-[#FAFAF8]/60 text-[11px] text-[#666666]">
                        <tr>
                          <th className="px-4 py-2 text-left font-medium">Field</th>
                          <th className="px-3 py-2 text-left font-medium">Master CSV</th>
                          <th className="px-3 py-2 text-left font-medium">Sticker</th>
                          <th className="px-4 py-2 text-right font-medium">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EAEAE7]">
                        {comparison.rows.map((row: FieldComparisonRow) => {
                          const badge = STATUS_BADGE[row.status];
                          return (
                            <tr key={row.canonicalKey} className="hover:bg-[#FAFAF8]">
                              <td className="px-4 py-2 font-medium text-[#171717]">{row.label}</td>
                              <td className="px-3 py-2 text-[#444]">
                                {row.masterValue ?? <span className="text-[#AAAAAA]">—</span>}
                              </td>
                              <td className="px-3 py-2 text-[#444]">
                                {row.stickerValue ?? <span className="text-[#AAAAAA]">—</span>}
                              </td>
                              <td className="px-4 py-2 text-right whitespace-nowrap">
                                <span
                                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${badge.className}`}
                                  title={row.reason}
                                >
                                  {row.status === "MATCH" && <CheckCircle2 className="h-3 w-3" />}
                                  {row.status === "MISMATCH" && <XCircle className="h-3 w-3" />}
                                  {(row.status === "MISSING_IN_STICKER" || row.status === "UNREADABLE") && (
                                    <AlertTriangle className="h-3 w-3" />
                                  )}
                                  {row.status === "MISSING_IN_MASTER" && <HelpCircle className="h-3 w-3" />}
                                  {row.status === "NOT_APPLICABLE" && <Minus className="h-3 w-3" />}
                                  {badge.label}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  ) : null}
                </div>
              )}

              {/* Raw extracted attributes table */}
              <div className="overflow-hidden rounded-xl border border-[#EAEAE7]">
                <div className="border-b border-[#EAEAE7] bg-[#FAFAF8] px-4 py-2.5">
                  <h3 className="text-xs font-semibold text-[#171717]">All Extracted Sticker Fields</h3>
                </div>
                <table className="w-full border-collapse text-xs">
                  <tbody className="divide-y divide-[#EAEAE7]">
                    {fields.map((f) => (
                      <tr key={f.key} className="hover:bg-[#FAFAF8]">
                        <td className="w-48 px-4 py-2 font-medium text-[#666666]">{f.label}</td>
                        <td className="whitespace-pre-line px-4 py-2 font-medium text-[#171717]">{f.value}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </>
      )}

      <StickerPrintModal
        open={printModalOpen}
        onClose={() => setPrintModalOpen(false)}
        items={[{ sticker, copies: sticker.defaultPrintCopies ?? 2 }]}
        title={`Print ${sticker.stickerIdentifier}`}
      />
    </>
  );
}
