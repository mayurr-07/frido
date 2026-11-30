"use client";

import React, { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, FileText, Info, Pencil, Printer, X } from "lucide-react";
import type { StickerReference } from "@/types/frido";
import { ExtractionStatusBadge } from "@/components/shared/StatusBadge";
import { ComplianceEditModal } from "@/components/shared/ComplianceEditModal";
import { OfficialStickerCard } from "./OfficialStickerCard";
import { StickerPrintModal } from "./StickerPrintModal";
import { useFridoStore } from "@/context/FridoStoreContext";
import { formatCurrency, formatDateTime } from "@/lib/utils";

interface StickerDetailDrawerProps {
  sticker: StickerReference | null;
  onClose: () => void;
  onUpdated?: (updated: StickerReference) => void;
}

export function StickerDetailDrawer({ sticker, onClose, onUpdated }: StickerDetailDrawerProps) {
  const { user } = useFridoStore();
  const isAdmin = user?.role === "super_admin";
  const [editOpen, setEditOpen] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const [previewMode, setPreviewMode] = useState<"updated" | "original">("updated");

  useEffect(() => {
    if (!sticker) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !editOpen && !printOpen) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sticker, editOpen, printOpen, onClose]);

  const hasOriginalSnapshot = Boolean(sticker?.originalExtracted);

  const extractedFields: Array<{ key: string; label: string; value?: string }> = sticker
    ? [
        { key: "stickerIdentifier", label: "Sticker Identifier", value: sticker.stickerIdentifier },
        { key: "productName", label: "Product Name", value: sticker.productName },
        { key: "commonName", label: "Common Name", value: sticker.commonName ?? "Not set" },
        { key: "netQuantity", label: "Net Quantity", value: sticker.netQuantity ?? "Not set" },
        { key: "colorVariant", label: "Colour", value: sticker.colorVariant ?? "Not set" },
        { key: "sizeVariant", label: "Size Variant", value: sticker.sizeVariant ?? "Not set" },
        { key: "dimensions", label: "Size / Dimensions", value: sticker.dimensions ?? "Not set" },
        {
          key: "manufacturerName",
          label: "Name of the Manufacturer",
          value: sticker.manufacturerName ?? "Not set",
        },
        {
          key: "manufacturingMonthYear",
          label: "Month / Year of Manufacturing",
          value: sticker.manufacturingMonthYear ?? "Not set",
        },
        {
          key: "mrp",
          label: "MRP (Incl. of all taxes)",
          value: sticker.mrp !== undefined ? formatCurrency(sticker.mrp) : "Not set",
        },
        {
          key: "packagedBy",
          label: "Packaged & Marketed By",
          value: sticker.packagedBy ?? sticker.marketedBy ?? "Not set",
        },
        {
          key: "countryOfOrigin",
          label: "Country of Origin",
          value: sticker.countryOfOrigin ?? "Not set",
        },
        {
          key: "customerCareDetails",
          label: "Customer Care",
          value: sticker.customerCareDetails ?? "Not set",
        },
        { key: "cmlNumber", label: "CML Number", value: sticker.cmlNumber ?? "Not set" },
        { key: "isStandard", label: "IS Standard", value: sticker.isStandard ?? "Not set" },
        {
          key: "bisCertificationUrl",
          label: "BIS Certification Website",
          value: sticker.bisCertificationUrl ?? "Not set",
        },
        { key: "complianceType", label: "Type", value: sticker.complianceType ?? "Not set" },
        { key: "complianceYear", label: "Year", value: sticker.complianceYear ?? "Not set" },
        { key: "complianceCategory", label: "Category", value: sticker.complianceCategory ?? "Not set" },
        ...(sticker.sourcePage !== undefined
          ? [
              {
                key: "sourceTrace",
                label: "Source Traceability",
                value: `Page ${sticker.sourcePage} · Seq #${sticker.extractionSequence ?? 1} · ${sticker.duplicateCopiesDetected ?? 1} copy/page extracted (default print: ${sticker.defaultPrintCopies ?? 2})`,
              },
            ]
          : []),
      ]
    : [];

  return (
    <>
      <AnimatePresence>
        {sticker ? (
          <div
            key={`sticker-drawer-${sticker.id}`}
            className="fixed inset-0 z-50 flex justify-end print:hidden"
            role="dialog"
            aria-modal="true"
            aria-labelledby="sticker-drawer-title"
          >
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={onClose}
              className="fixed inset-0 bg-[#080808]/40 backdrop-blur-[1px]"
            />

            <motion.aside
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              className="relative z-10 flex h-full w-full max-w-2xl flex-col border-l border-[#EAEAE7] bg-white shadow-2xl"
            >
              {/* Header */}
              <div className="flex items-start justify-between gap-3 border-b border-[#EAEAE7] bg-[#FAFAF8] px-5 py-4 sm:px-6">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-[#171717]">
                      {sticker.stickerIdentifier}
                    </span>
                    <ExtractionStatusBadge status={sticker.extractionStatus} />
                    {sticker.sourcePage !== undefined && (
                      <span className="rounded-full border border-[#EAEAE7] bg-white px-2 py-0.5 text-[10.5px] font-medium text-[#525252]">
                        Page {sticker.sourcePage} · Seq {sticker.extractionSequence ?? 1}
                      </span>
                    )}
                  </div>
                  <h2
                    id="sticker-drawer-title"
                    className="mt-1.5 text-base font-semibold text-[#171717]"
                  >
                    {sticker.productName}
                  </h2>
                  <p className="mt-0.5 truncate font-mono text-[11px] text-[#666666]">
                    {sticker.documentName}
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPrintOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-[9px] bg-[#171717] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#080808]"
                  >
                    <Printer className="h-3.5 w-3.5 text-[#FCD10C]" />
                    Print Copies
                  </button>
                  <button
                    type="button"
                    onClick={onClose}
                    aria-label="Close sticker drawer"
                    className="rounded-lg p-1.5 text-[#666666] hover:bg-[#EAEAE7] hover:text-[#171717]"
                  >
                    <X className="h-4.5 w-4.5" />
                  </button>
                </div>
              </div>

              {/* Content */}
              <div className="flex-1 space-y-6 overflow-y-auto px-5 py-5 sm:px-6">
                {sticker.extractionNote && (
                  <div className="flex items-start gap-2.5 rounded-xl border border-[#F3DFAB] bg-[#FFF6DF] p-3.5 text-xs text-[#7D5606]">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#D99A16]" />
                    <div>
                      <p className="font-semibold">Extraction Attention Required</p>
                      <p className="mt-0.5">{sticker.extractionNote}</p>
                    </div>
                  </div>
                )}

                {/* Authentic Word Document Sticker Preview with Original vs Updated toggle */}
                <div>
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold tracking-wide text-[#666666] uppercase">
                      Official Sticker Layout Preview
                    </h3>
                    {hasOriginalSnapshot && (
                      <div className="inline-flex rounded-lg border border-[#EAEAE7] bg-[#FAFAF8] p-0.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setPreviewMode("updated")}
                          className={[
                            "rounded-md px-2.5 py-1 font-medium transition-colors",
                            previewMode === "updated"
                              ? "bg-white text-[#171717] shadow-2xs"
                              : "text-[#666666] hover:text-[#171717]",
                          ].join(" ")}
                        >
                          Updated Sticker
                        </button>
                        <button
                          type="button"
                          onClick={() => setPreviewMode("original")}
                          className={[
                            "rounded-md px-2.5 py-1 font-medium transition-colors",
                            previewMode === "original"
                              ? "bg-white text-[#171717] shadow-2xs"
                              : "text-[#666666] hover:text-[#171717]",
                          ].join(" ")}
                        >
                          Original Extracted
                        </button>
                      </div>
                    )}
                  </div>

                  <OfficialStickerCard
                    sticker={sticker}
                    useOriginal={previewMode === "original" && hasOriginalSnapshot}
                  />
                </div>

                {/* Extracted Field Viewer */}
                <div>
                  <div className="mb-2.5 flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold tracking-wide text-[#666666] uppercase">
                      Extracted Reference &amp; Compliance Fields
                    </h3>
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={() => setEditOpen(true)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#DCDCD7] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#171717] hover:bg-[#F5F5F2]"
                      >
                        <Pencil className="h-3 w-3" />
                        Edit Sticker Metadata
                      </button>
                    )}
                  </div>
                  <div className="divide-y divide-[#EAEAE7] overflow-hidden rounded-xl border border-[#EAEAE7] bg-[#FAFAF8]">
                    {extractedFields.map((field) => (
                      <div
                        key={field.key}
                        className="grid grid-cols-1 gap-1 px-4 py-2.5 text-xs sm:grid-cols-3 sm:gap-3"
                      >
                        <span className="font-medium text-[#666666]">{field.label}</span>
                        <span
                          className={[
                            "font-medium sm:col-span-2",
                            field.value === "Not set" ? "text-[#929292]" : "text-[#171717]",
                            field.key === "stickerIdentifier" || field.key === "cmlNumber" || field.key === "isStandard"
                              ? "font-mono"
                              : "",
                            field.key === "customerCareDetails" || field.key === "packagedBy"
                              ? "whitespace-pre-line"
                              : "",
                          ]
                            .filter(Boolean)
                            .join(" ")}
                        >
                          {field.value}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="flex items-start gap-2 rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] p-3 text-[11px] text-[#666666]">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#929292]" />
                  <span>
                    Last indexed {formatDateTime(sticker.lastUpdated)}. Edits update only this specific variant ({sticker.stickerIdentifier}) and preserve original extracted values.
                  </span>
                </div>
              </div>

              {/* Footer */}
              <div className="flex items-center justify-between border-t border-[#EAEAE7] bg-[#FAFAF8] px-5 py-3.5 sm:px-6">
                <span className="inline-flex items-center gap-1.5 text-xs text-[#666666]">
                  <FileText className="h-3.5 w-3.5" />
                  Permanent Reference Document
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPrintOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-[9px] border border-[#DCDCD7] bg-white px-3.5 py-2 text-xs font-semibold text-[#171717] hover:bg-[#F5F5F2]"
                  >
                    <Printer className="h-3.5 w-3.5" />
                    Print
                  </button>
                  <button
                    type="button"
                    onClick={onClose}
                    className="rounded-[9px] bg-[#171717] px-4 py-2 text-xs font-semibold text-white hover:bg-[#080808]"
                  >
                    Done
                  </button>
                </div>
              </div>
            </motion.aside>
          </div>
        ) : null}
      </AnimatePresence>

      {sticker && (
        <ComplianceEditModal
          open={editOpen}
          onClose={() => setEditOpen(false)}
          entityType="sticker_reference"
          entityId={sticker.id}
          entityTitle={sticker.productName}
          identifierLabel={sticker.stickerIdentifier}
          initialValues={{
            stickerIdentifier: sticker.stickerIdentifier,
            productName: sticker.productName,
            commonName: sticker.commonName ?? null,
            netQuantity: sticker.netQuantity ?? null,
            dimensions: sticker.dimensions ?? null,
            mrp: sticker.mrp ?? null,
            customerCareDetails: sticker.customerCareDetails ?? null,
            cmlNumber: sticker.cmlNumber ?? null,
            isStandard: sticker.isStandard ?? null,
            complianceType: sticker.complianceType ?? null,
            complianceYear: sticker.complianceYear ?? null,
            complianceCategory: sticker.complianceCategory ?? null,
            colorVariant: sticker.colorVariant ?? null,
            sizeVariant: sticker.sizeVariant ?? null,
            manufacturerName: sticker.manufacturerName ?? null,
            manufacturingMonthYear: sticker.manufacturingMonthYear ?? null,
            packagedBy: sticker.packagedBy ?? sticker.marketedBy ?? null,
            countryOfOrigin: sticker.countryOfOrigin ?? null,
            bisCertificationUrl: sticker.bisCertificationUrl ?? null,
            defaultPrintCopies: sticker.defaultPrintCopies ?? 2,
          }}
          onSaved={(updated) => {
            onUpdated?.(updated as unknown as StickerReference);
          }}
        />
      )}

      {sticker && (
        <StickerPrintModal
          open={printOpen}
          onClose={() => setPrintOpen(false)}
          items={[{ sticker, copies: sticker.defaultPrintCopies ?? 2 }]}
          title={`Print ${sticker.stickerIdentifier}`}
        />
      )}
    </>
  );
}
