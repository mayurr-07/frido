"use client";

import React, { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, FileText, Info, Pencil, X } from "lucide-react";
import type { StickerReference } from "@/types/frido";
import { ExtractionStatusBadge } from "@/components/shared/StatusBadge";
import { FridoLogo } from "@/components/shared/FridoLogo";
import { ComplianceEditModal } from "@/components/shared/ComplianceEditModal";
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

  useEffect(() => {
    if (!sticker) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !editOpen) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sticker, editOpen, onClose]);

  const extractedFields: Array<{ key: string; label: string; value?: string }> = sticker
    ? [
        { key: "stickerIdentifier", label: "Sticker Identifier", value: sticker.stickerIdentifier },
        { key: "productName", label: "Product Name", value: sticker.productName },
        { key: "commonName", label: "Common Name", value: sticker.commonName ?? "Not set" },
        { key: "netQuantity", label: "Net Quantity", value: sticker.netQuantity ?? "Not set" },
        ...(sticker.colorVariant ? [{ key: "colorVariant", label: "Color Variant", value: sticker.colorVariant }] : []),
        ...(sticker.sizeVariant ? [{ key: "sizeVariant", label: "Size Variant", value: sticker.sizeVariant }] : []),
        { key: "dimensions", label: "Dimensions", value: sticker.dimensions ?? "Not set" },
        {
          key: "mrp",
          label: "MRP (Incl. of all taxes)",
          value: sticker.mrp !== undefined ? formatCurrency(sticker.mrp) : "Not set",
        },
        ...(sticker.marketedBy ? [{ key: "marketedBy", label: "Manufactured & Marketed By", value: sticker.marketedBy }] : []),
        { key: "customerCareDetails", label: "Customer Care", value: sticker.customerCareDetails ?? "Not set" },
        { key: "cmlNumber", label: "CML Number", value: sticker.cmlNumber ?? "Not set" },
        { key: "isStandard", label: "IS Standard", value: sticker.isStandard ?? "Not set" },
        { key: "complianceType", label: "Type", value: sticker.complianceType ?? "Not set" },
        { key: "complianceYear", label: "Year", value: sticker.complianceYear ?? "Not set" },
        { key: "complianceCategory", label: "Category", value: sticker.complianceCategory ?? "Not set" },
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
              className="relative z-10 flex h-full w-full max-w-xl flex-col border-l border-[#EAEAE7] bg-white shadow-2xl"
            >
              {/* Header */}
              <div className="flex items-start justify-between gap-3 border-b border-[#EAEAE7] bg-[#FAFAF8] px-5 py-4 sm:px-6">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-[#171717]">
                      {sticker.stickerIdentifier}
                    </span>
                    <ExtractionStatusBadge status={sticker.extractionStatus} />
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
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close sticker drawer"
                  className="rounded-lg p-1.5 text-[#666666] hover:bg-[#EAEAE7] hover:text-[#171717]"
                >
                  <X className="h-4.5 w-4.5" />
                </button>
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

                {/* Simulated Word Document Prize-Sticker Preview */}
                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="text-xs font-semibold tracking-wide text-[#666666] uppercase">
                      Prize Sticker Reference Preview (.docx)
                    </h3>
                    <span className="text-[11px] text-[#929292]">
                      DOCX Layout Preview
                    </span>
                  </div>

                  <div className="rounded-2xl border-2 border-[#171717] bg-white p-5 shadow-xs">
                    <div className="flex items-center justify-between border-b border-[#EAEAE7] pb-3">
                      <div className="flex h-8 w-11 items-center justify-center rounded-lg bg-[#FCD10C] px-1.5">
                        <FridoLogo variant="wordmark" height={14} />
                      </div>
                      <span className="font-mono text-[11px] font-semibold text-[#171717]">
                        REF: {sticker.stickerIdentifier}
                      </span>
                    </div>

                    <div className="mt-4 space-y-2 text-xs">
                      <p className="text-sm font-bold text-[#171717]">
                        {sticker.productName}
                      </p>
                      {sticker.commonName && (
                        <p className="text-[#666666]">
                          Common / Generic Name:{" "}
                          <strong className="font-medium text-[#171717]">
                            {sticker.commonName}
                          </strong>
                        </p>
                      )}
                      <div className="grid grid-cols-2 gap-2 border-y border-[#EAEAE7] py-2.5">
                        {sticker.netQuantity && (
                          <div>
                            <span className="text-[10.5px] text-[#929292]">Net Quantity</span>
                            <p className="font-semibold text-[#171717]">
                              {sticker.netQuantity}
                            </p>
                          </div>
                        )}
                        <div>
                          <span className="text-[10.5px] text-[#929292]">
                            MRP (Incl. of all taxes)
                          </span>
                          <p className="font-bold text-[#171717] tabular-nums">
                            {sticker.mrp !== undefined
                              ? formatCurrency(sticker.mrp)
                              : "MISSING IN DOCX"}
                          </p>
                        </div>
                      </div>
                      {sticker.dimensions && (
                        <p className="text-[11px] text-[#666666]">
                          Dimensions:{" "}
                          <span className="font-medium text-[#171717]">
                            {sticker.dimensions}
                          </span>
                        </p>
                      )}
                      {sticker.marketedBy && (
                        <p className="text-[11px] leading-relaxed text-[#666666]">
                          Mfg &amp; Mktd By: {sticker.marketedBy}
                        </p>
                      )}
                      {sticker.customerCareDetails && (
                        <p className="whitespace-pre-line text-[11px] text-[#666666]">
                          {sticker.customerCareDetails}
                        </p>
                      )}
                    </div>
                  </div>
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
                        Edit Metadata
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
                            field.key === "customerCareDetails" ? "whitespace-pre-line" : "",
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
                    Last indexed {formatDateTime(sticker.lastUpdated)}. Permanent Word
                    documents are stored centrally; metadata updates never modify the original `.docx` file.
                  </span>
                </div>
              </div>

              {/* Footer */}
              <div className="flex items-center justify-between border-t border-[#EAEAE7] bg-[#FAFAF8] px-5 py-3.5 sm:px-6">
                <span className="inline-flex items-center gap-1.5 text-xs text-[#666666]">
                  <FileText className="h-3.5 w-3.5" />
                  Permanent Reference Document
                </span>
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-[9px] bg-[#171717] px-4 py-2 text-xs font-semibold text-white hover:bg-[#080808]"
                >
                  Done
                </button>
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
          }}
          onSaved={(updated) => {
            onUpdated?.(updated as unknown as StickerReference);
          }}
        />
      )}
    </>
  );
}
