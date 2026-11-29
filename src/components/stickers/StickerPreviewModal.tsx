"use client";

/**
 * StickerPreviewModal — renders a visual Price Sticker label preview and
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
import { FridoLogo } from "@/components/shared/FridoLogo";
import { PrintPortal } from "@/components/shared/PrintPortal";
import { usePrintTrigger } from "@/lib/usePrintTrigger";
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
  const [fetchedComparison, setFetchedComparison] =
    useState<ProductStickerComparisonSummary | null>(null);
  const [fetchDone, setFetchDone] = useState(false);
  const triggerPrint = usePrintTrigger();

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
    { key: "colorVariant", label: "Colour Variant", value: sticker.colorVariant },
    { key: "sizeVariant", label: "Size Variant", value: sticker.sizeVariant },
    { key: "dimensions", label: "Dimensions", value: sticker.dimensions },
    { key: "netQuantity", label: "Net Quantity", value: sticker.netQuantity },
    { key: "batchNumber", label: "Batch Number", value: sticker.batchNumber },
    { key: "manufacturingMonthYear", label: "Mfg. Month/Year", value: sticker.manufacturingMonthYear },
    { key: "packagedBy", label: "Packaged By", value: sticker.packagedBy },
    { key: "marketedBy", label: "Marketed By", value: sticker.marketedBy },
    { key: "countryOfOrigin", label: "Country of Origin", value: sticker.countryOfOrigin },
    { key: "customerCareDetails", label: "Customer Care", value: sticker.customerCareDetails },
    { key: "cmlNumber", label: "CML Number", value: sticker.cmlNumber },
    { key: "isStandard", label: "IS Standard", value: sticker.isStandard },
    { key: "complianceType", label: "Type", value: sticker.complianceType },
    { key: "complianceYear", label: "Year", value: sticker.complianceYear },
    { key: "complianceCategory", label: "Category", value: sticker.complianceCategory },
  ].filter((f) => f.value !== undefined && f.value !== "");

  const stickerCardContent = (
    <>
      <div className="flex items-center justify-between border-b border-[#EAEAE7] pb-3">
        <FridoLogo variant="wordmark" className="scale-90 origin-left" />
        <span className="font-mono text-[11px] font-semibold text-[#171717]">
          {sticker.stickerIdentifier}
        </span>
      </div>
      <div className="mt-3 space-y-1.5">
        <p className="text-sm font-bold text-[#171717]">{sticker.productName}</p>
        {sticker.commonName && (
          <p className="text-xs text-[#666666]">Common Name: {sticker.commonName}</p>
        )}
        <div className="grid grid-cols-2 gap-x-4 gap-y-1 pt-2 text-[11px] text-[#444]">
          {sticker.netQuantity && (
            <div>
              <span className="text-[#888888]">Net Qty:</span> {sticker.netQuantity}
            </div>
          )}
          {sticker.dimensions && (
            <div className="col-span-2">
              <span className="text-[#888888]">Dimensions:</span> {sticker.dimensions}
            </div>
          )}
          {sticker.colorVariant && (
            <div>
              <span className="text-[#888888]">Colour:</span> {sticker.colorVariant}
            </div>
          )}
          {sticker.sizeVariant && (
            <div>
              <span className="text-[#888888]">Size:</span> {sticker.sizeVariant}
            </div>
          )}
          {sticker.cmlNumber && (
            <div>
              <span className="text-[#888888]">CML No.:</span> {sticker.cmlNumber}
            </div>
          )}
          {sticker.isStandard && (
            <div>
              <span className="text-[#888888]">IS Std:</span> {sticker.isStandard}
            </div>
          )}
          {sticker.complianceType && (
            <div>
              <span className="text-[#888888]">Type:</span> {sticker.complianceType}
            </div>
          )}
          {sticker.complianceYear && (
            <div>
              <span className="text-[#888888]">Year:</span> {sticker.complianceYear}
            </div>
          )}
          {sticker.complianceCategory && (
            <div className="col-span-2">
              <span className="text-[#888888]">Category:</span> {sticker.complianceCategory}
            </div>
          )}
        </div>
        {sticker.customerCareDetails && (
          <p className="pt-1 text-[10.5px] leading-snug text-[#666666]">
            {sticker.customerCareDetails}
          </p>
        )}
        <div className="mt-3 flex items-baseline justify-between border-t border-dashed border-[#DCDCD7] pt-3">
          <span className="text-[11px] text-[#666666]">
            MRP (Incl. of all taxes)
          </span>
          <span className="text-base font-extrabold text-[#171717] tabular-nums">
            {sticker.mrp !== undefined ? formatCurrency(sticker.mrp) : "Missing"}
          </span>
        </div>
      </div>
    </>
  );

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

      {open && (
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
            <div className="flex items-start justify-between border-b border-[#EAEAE7] bg-[#FAFAF8] px-5 py-4">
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
                <button
                  type="button"
                  onClick={triggerPrint}
                  className="inline-flex items-center gap-1.5 rounded-[9px] border border-[#DCDCD7] bg-white px-3 py-1.5 text-xs font-medium text-[#171717] hover:bg-[#F5F5F2]"
                >
                  <Printer className="h-3.5 w-3.5" />
                  Print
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
              {/* Visual Price Sticker Mockup */}
              <div className="mx-auto max-w-md rounded-2xl border-2 border-[#171717] bg-white p-5 shadow-xs">
                {stickerCardContent}
              </div>

              {/* Field-by-Field Comparison against Master SKU */}
              {productCode && (
                <div className="rounded-xl border border-[#EAEAE7] overflow-hidden">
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
              <div className="rounded-xl border border-[#EAEAE7] overflow-hidden">
                <div className="border-b border-[#EAEAE7] bg-[#FAFAF8] px-4 py-2.5">
                  <h3 className="text-xs font-semibold text-[#171717]">All Extracted Sticker Fields</h3>
                </div>
                <table className="w-full border-collapse text-xs">
                  <tbody className="divide-y divide-[#EAEAE7]">
                    {fields.map((f) => (
                      <tr key={f.key} className="hover:bg-[#FAFAF8]">
                        <td className="w-44 px-4 py-2 font-medium text-[#666666]">{f.label}</td>
                        <td className="px-4 py-2 font-medium text-[#171717]">{f.value}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Dedicated single-sticker print portal (only printed markup on Print) */}
          <PrintPortal>
            <div className="sticker-print-card rounded-2xl border-2 border-[#171717] bg-white p-5">
              {stickerCardContent}
            </div>
          </PrintPortal>
        </>
      )}
    </>
  );
}
