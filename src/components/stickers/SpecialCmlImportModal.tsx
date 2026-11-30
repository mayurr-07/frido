"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CopyCheck,
  FileSpreadsheet,
  FileUp,
  Loader2,
  Printer,
  ShieldCheck,
  UploadCloud,
  X,
} from "lucide-react";
import type { ExtractedStickerVariant } from "@/server/docx/extract";
import type { StickerReference, VendorCmlRecord } from "@/types/frido";
import {
  parseVendorCmlTableText,
  VENDOR_CML_ENTRIES,
  type VendorCmlEntryInput,
} from "@/lib/vendorCml";
import { useFridoStore } from "@/context/FridoStoreContext";
import { OfficialStickerCard } from "./OfficialStickerCard";

interface SpecialCmlImportModalProps {
  open: boolean;
  onClose: () => void;
  onImportedPrintAll?: (stickers: StickerReference[]) => void;
}

interface PreviewVariant extends ExtractedStickerVariant {
  alreadyExistsInLibrary?: boolean;
  existingStickerId?: string | null;
}

interface PreviewPayload {
  filename: string;
  contentHash: string;
  fileSize: number;
  pagesProcessed: number;
  totalTablesRead: number;
  uniqueVariantsDetected: number;
  duplicateCopiesDetected: number;
  recordsRequiringReview: number;
  variants: PreviewVariant[];
}

interface ConfirmSummary {
  pagesProcessed: number;
  uniqueVariantsDetected: number;
  duplicateCopiesDetected: number;
  vendorEntriesExtracted: number;
  vendorEntriesSaved: number;
  recordsRequiringReview: number;
  recordsSaved: number;
  createdCount: number;
  updatedCount: number;
}

function toVendorInputs(dbVendors: VendorCmlRecord[]): VendorCmlEntryInput[] {
  if (dbVendors.length > 0) {
    return dbVendors.map((v) => ({
      serialNo: v.serialNo,
      vendorName: v.vendorName,
      cmlNumber: v.cmlNumber,
      complianceType: v.complianceType,
      isStandard: v.isStandard,
      complianceYear: v.complianceYear,
      complianceCategory: v.complianceCategory,
      verificationStatus: v.verificationStatus,
      verificationNote: v.verificationNote ?? null,
    }));
  }
  return VENDOR_CML_ENTRIES.map((v) => ({ ...v }));
}

export function SpecialCmlImportModal({
  open,
  onClose,
  onImportedPrintAll,
}: SpecialCmlImportModalProps) {
  const { user, vendors: storedVendors, stickers, refresh, pushToast } = useFridoStore();
  const isAdmin = user?.role === "super_admin";

  const [step, setStep] = useState<"upload" | "review" | "done">("upload");
  const [vendors, setVendors] = useState<VendorCmlEntryInput[]>(() =>
    toVendorInputs(storedVendors)
  );
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [extracting, setExtracting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewPayload | null>(null);
  const [variants, setVariants] = useState<PreviewVariant[]>([]);
  const [expandedSeq, setExpandedSeq] = useState<number | null>(1);
  const [summary, setSummary] = useState<ConfirmSummary | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setStep("upload");
      setError(null);
      setPreview(null);
      setVariants([]);
      setSummary(null);
      setExpandedSeq(1);
      setVendors(toVendorInputs(storedVendors));
    }
    wasOpenRef.current = open;
  }, [open, storedVendors]);

  const reviewWarningCount = useMemo(
    () => variants.filter((v) => v.extractionStatus !== "extracted").length,
    [variants]
  );

  if (!open) return null;

  const handleParseVendorPaste = () => {
    const parsed = parseVendorCmlTableText(pasteText);
    if (parsed.length === 0) {
      setError("Could not detect vendor rows. Ensure each line has S.R No, Vendor Name, CML No., Type, IS, Year, Category.");
      return;
    }
    setError(null);
    setVendors(parsed);
    setPasteOpen(false);
  };

  const handleFileSelect = async (file: File) => {
    setError(null);
    setExtracting(true);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("vendorsJson", JSON.stringify(vendors));
      const res = await fetch("/api/stickers/special-import/preview", {
        method: "POST",
        body: form,
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        preview?: PreviewPayload;
        vendors?: VendorCmlEntryInput[];
      } | null;

      if (!res.ok || !json?.preview) {
        throw new Error(json?.error ?? "Failed to extract Word sticker variants.");
      }

      setPreview(json.preview);
      setVariants(json.preview.variants);
      if (json.vendors && json.vendors.length > 0) setVendors(json.vendors);
      setExpandedSeq(json.preview.variants[0]?.sequence ?? null);
      setStep("review");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Extraction failed");
    } finally {
      setExtracting(false);
    }
  };

  const updateVariantField = <K extends keyof PreviewVariant>(
    sequence: number,
    key: K,
    value: PreviewVariant[K]
  ) => {
    setVariants((prev) =>
      prev.map((v) => {
        if (v.sequence !== sequence) return v;
        const next = { ...v, [key]: value };
        // Re-evaluate basic missing status when operator edits uncertain fields
        if (next.productName.trim() && next.stickerIdentifier.trim() && next.mrp && next.mrp > 0) {
          if (next.extractionStatus === "needs_attention" && next.uncertainFields.length === 0) {
            next.extractionStatus = "extracted";
          }
        }
        return next;
      })
    );
  };

  const handleConfirmImport = async () => {
    if (!preview) return;
    setError(null);
    setSaving(true);
    try {
      const res = await fetch("/api/stickers/special-import/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: preview.filename,
          contentHash: preview.contentHash,
          fileSize: preview.fileSize,
          pagesProcessed: preview.pagesProcessed,
          duplicateCopiesDetected: preview.duplicateCopiesDetected,
          vendors,
          variants,
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        summary?: ConfirmSummary;
      } | null;

      if (!res.ok || !json?.summary) {
        throw new Error(json?.error ?? "Import confirmation failed");
      }

      setSummary(json.summary);
      await refresh();
      pushToast({
        title: "Special CML stickers imported",
        description: `${json.summary.recordsSaved} variant(s) and ${json.summary.vendorEntriesSaved} vendor record(s) saved.`,
        variant: "success",
      });
      setStep("done");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to save special import");
    } finally {
      setSaving(false);
    }
  };

  const variantToPreviewCard = (v: PreviewVariant): StickerReference => ({
    id: `preview-${v.sequence}`,
    documentId: "preview-doc",
    documentName: preview?.filename ?? "Uploaded DOCX",
    documentSource: "uploaded",
    stickerIdentifier: v.stickerIdentifier,
    productName: v.productName,
    commonName: v.commonName ?? undefined,
    netQuantity: v.netQuantity ?? undefined,
    dimensions: v.dimensions ?? undefined,
    colorVariant: v.colorVariant ?? undefined,
    sizeVariant: v.sizeVariant ?? undefined,
    manufacturerName: v.manufacturerName ?? undefined,
    isStandard: v.isStandardDocText ?? v.isStandard ?? undefined,
    bisCertificationUrl: v.bisCertificationUrl ?? undefined,
    cmlNumber: v.cmlNumber ?? undefined,
    manufacturingMonthYear: v.manufacturingMonthYear ?? undefined,
    packagedBy: v.packagedBy ?? undefined,
    marketedBy: v.marketedBy ?? undefined,
    countryOfOrigin: v.countryOfOrigin ?? undefined,
    mrp: v.mrp ?? undefined,
    customerCareDetails: v.customerCare ?? undefined,
    extendedMetadata: {
      ...(v.isiLogoDataUrl ? { isiLogoDataUrl: v.isiLogoDataUrl } : {}),
      ...(v.cmlDocText ? { cmlDocText: v.cmlDocText } : {}),
      ...(v.mrpRawText ? { mrpRawText: v.mrpRawText } : {}),
      ...(v.isStandardDocText ? { isStandardDocText: v.isStandardDocText } : {}),
    },
    missingFields: v.missingFields,
    extractionStatus: v.extractionStatus,
    lastUpdated: new Date().toISOString(),
  });

  const handlePrintImported = () => {
    if (!onImportedPrintAll) return;
    const importedIds = new Set(variants.map((v) => v.stickerIdentifier.toUpperCase()));
    const matched = stickers.filter((s) => importedIds.has(s.stickerIdentifier.toUpperCase()));
    onImportedPrintAll(matched);
    onClose();
  };

  return (
    <>
      <div
        className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs print:hidden"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        className="fixed inset-x-3 top-[3vh] z-50 mx-auto flex max-h-[94vh] max-w-6xl flex-col overflow-hidden rounded-2xl border border-[#EAEAE7] bg-white shadow-2xl print:hidden"
        role="dialog"
        aria-modal="true"
        aria-label="Special CML Sticker & Vendor Import"
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EAEAE7] bg-[#FAFAF8] px-6 py-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="rounded-md bg-[#FCD10C] px-2 py-0.5 text-[10px] font-bold tracking-wider text-[#171717] uppercase">
                Special Import
              </span>
              <h2 className="text-base font-semibold text-[#171717]">
                BIS / CML Multi-Variant Sticker &amp; Vendor Table Import
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-[#666666]">
              Extracts multi-page Word sticker tables, deduplicates repeated physical copies per page, links verified vendor CML rows, and lets you inspect every variant before saving.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close special import modal"
            className="rounded-lg p-1.5 text-[#666666] hover:bg-[#EAEAE7] hover:text-[#171717]"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        {/* Progress Stepper */}
        <div className="flex items-center gap-4 border-b border-[#EAEAE7] bg-white px-6 py-2.5 text-xs">
          {[
            { id: "upload", label: "1. Vendor Registry & Upload DOCX" },
            { id: "review", label: "2. Inspect Variants, Duplicates & Corrections" },
            { id: "done", label: "3. Import Summary & Printing" },
          ].map((item) => {
            const active = step === item.id;
            return (
              <span
                key={item.id}
                className={[
                  "font-medium",
                  active ? "text-[#171717] underline decoration-[#FCD10C] decoration-2 underline-offset-4" : "text-[#929292]",
                ].join(" ")}
              >
                {item.label}
              </span>
            );
          })}
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-6">
          {!isAdmin ? (
            <div className="rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] p-6 text-center text-xs text-[#666666]">
              Only <strong className="text-[#171717]">super_admin</strong> accounts may run special sticker &amp; vendor CML imports.
            </div>
          ) : step === "upload" ? (
            <div className="space-y-6">
              {error && (
                <div className="rounded-xl border border-[#F6C8C8] bg-[#FDECEC] px-4 py-3 text-xs text-[#B93838]">
                  {error}
                </div>
              )}

              {/* Upload Zone */}
              <div className="rounded-2xl border-2 border-dashed border-[#DCDCD7] bg-[#FAFAF8] p-6 text-center">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) void handleFileSelect(f);
                  }}
                />
                <UploadCloud className="mx-auto h-9 w-9 text-[#171717]" />
                <p className="mt-2 text-sm font-semibold text-[#171717]">
                  Select Special Sticker Word Document (.docx)
                </p>
                <p className="mx-auto mt-1 max-w-xl text-xs text-[#666666]">
                  Example: <span className="font-mono font-medium text-[#171717]">CCASS-CB-ALL (9609).docx</span>. Each page&apos;s duplicate copies are grouped automatically into unique size variants with default 2-copy print support.
                </p>
                <button
                  type="button"
                  disabled={extracting}
                  onClick={() => fileInputRef.current?.click()}
                  className="mt-4 inline-flex items-center gap-2 rounded-[9px] bg-[#171717] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#080808] disabled:opacity-60"
                >
                  {extracting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[#FCD10C]" />
                  ) : (
                    <FileUp className="h-3.5 w-3.5 text-[#FCD10C]" />
                  )}
                  {extracting ? "Parsing Word Pages…" : "Choose Word Document (.docx)"}
                </button>
              </div>

              {/* 14-Vendor CML Table Review */}
              <div className="rounded-2xl border border-[#EAEAE7] bg-white">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EAEAE7] bg-[#FAFAF8] px-4 py-3">
                  <div className="flex items-center gap-2">
                    <FileSpreadsheet className="h-4 w-4 text-[#171717]" />
                    <div>
                      <h3 className="text-xs font-semibold text-[#171717]">
                        Source Vendor / CML Registry ({vendors.length} Entries in S.R. Order)
                      </h3>
                      <p className="text-[11px] text-[#666666]">
                        Shufab Unit-1 &amp; Unit-2 stay separate despite shared CML 9512496440; Ayush preserves explicit NA.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setPasteOpen((p) => !p)}
                      className="rounded-lg border border-[#DCDCD7] bg-white px-2.5 py-1 text-[11px] font-medium text-[#171717] hover:bg-[#F5F5F2]"
                    >
                      {pasteOpen ? "Hide Paste Box" : "Paste Custom Vendor Table"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setVendors(VENDOR_CML_ENTRIES.map((v) => ({ ...v })))}
                      className="rounded-lg border border-[#EAEAE7] bg-white px-2.5 py-1 text-[11px] font-medium text-[#666666] hover:text-[#171717]"
                    >
                      Reset 14 Verified Entries
                    </button>
                  </div>
                </div>

                {pasteOpen && (
                  <div className="border-b border-[#EAEAE7] bg-[#FAFAF8] p-4 space-y-2">
                    <textarea
                      rows={5}
                      value={pasteText}
                      onChange={(e) => setPasteText(e.target.value)}
                      placeholder="Paste tab-separated, pipe-separated, or CSV vendor rows: S.R No | Vendor Name | CML No. | Type | IS | Year | Category"
                      className="w-full rounded-xl border border-[#DCDCD7] bg-white p-3 font-mono text-[11px] text-[#171717]"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={handleParseVendorPaste}
                        className="rounded-lg bg-[#171717] px-3 py-1.5 text-xs font-semibold text-white"
                      >
                        Apply Vendor Table
                      </button>
                    </div>
                  </div>
                )}

                <div className="max-h-[300px] overflow-auto">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className="sticky top-0 border-b border-[#EAEAE7] bg-[#FAFAF8] text-[11px] text-[#666666]">
                      <tr>
                        <th className="px-3 py-2 font-semibold">S.R No</th>
                        <th className="px-3 py-2 font-semibold">Vendor Name</th>
                        <th className="px-3 py-2 font-semibold">CML No.</th>
                        <th className="px-3 py-2 font-semibold">Type</th>
                        <th className="px-3 py-2 font-semibold">IS</th>
                        <th className="px-3 py-2 font-semibold">Year</th>
                        <th className="px-3 py-2 font-semibold">Category</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EAEAE7]">
                      {vendors.map((v) => (
                        <tr
                          key={`${v.serialNo}-${v.vendorName}`}
                          className={
                            v.verificationStatus === "needs_verification"
                              ? "bg-[#FFF6DF]/70"
                              : "hover:bg-[#FAFAF8]"
                          }
                        >
                          <td className="px-3 py-1.5 font-mono font-semibold text-[#171717]">
                            {v.serialNo}
                          </td>
                          <td className="px-3 py-1.5 font-medium text-[#171717]">
                            {v.vendorName}
                          </td>
                          <td className="px-3 py-1.5 font-mono text-[#171717]">
                            {v.cmlNumber ?? "MISSING"}
                          </td>
                          <td className="px-3 py-1.5 text-[#525252]">
                            {v.complianceType ?? "MISSING"}
                          </td>
                          <td className="px-3 py-1.5 font-mono text-[#525252]">
                            {v.isStandard ?? "MISSING"}
                          </td>
                          <td className="px-3 py-1.5 text-[#525252] tabular-nums">
                            {v.complianceYear ?? "MISSING"}
                          </td>
                          <td className="px-3 py-1.5 text-[#525252]">
                            {v.complianceCategory ?? "MISSING"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          ) : step === "review" && preview ? (
            <div className="space-y-5">
              {error && (
                <div className="rounded-xl border border-[#F6C8C8] bg-[#FDECEC] px-4 py-3 text-xs text-[#B93838]">
                  {error}
                </div>
              )}

              {/* Summary Strip */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                <div className="rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] p-3">
                  <p className="text-[11px] text-[#666666]">Pages Processed</p>
                  <p className="mt-1 text-lg font-bold text-[#171717] tabular-nums">
                    {preview.pagesProcessed}
                  </p>
                </div>
                <div className="rounded-xl border border-[#CBE7D5] bg-[#EAF5EE]/60 p-3">
                  <p className="text-[11px] text-[#16834A]">Unique Variants</p>
                  <p className="mt-1 text-lg font-bold text-[#16834A] tabular-nums">
                    {variants.length}
                  </p>
                </div>
                <div className="rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] p-3">
                  <p className="text-[11px] text-[#666666]">Duplicate Copies</p>
                  <p className="mt-1 text-lg font-bold text-[#171717] tabular-nums">
                    {preview.duplicateCopiesDetected}
                  </p>
                </div>
                <div className="rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] p-3">
                  <p className="text-[11px] text-[#666666]">Vendor Entries</p>
                  <p className="mt-1 text-lg font-bold text-[#171717] tabular-nums">
                    {vendors.length}
                  </p>
                </div>
                <div className="rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] p-3">
                  <p className="text-[11px] text-[#666666]">Already Saved</p>
                  <p className="mt-1 text-lg font-bold text-[#171717] tabular-nums">
                    {variants.filter((v) => v.alreadyExistsInLibrary).length}
                  </p>
                </div>
                <div
                  className={[
                    "rounded-xl border p-3",
                    reviewWarningCount > 0
                      ? "border-[#F3DFAB] bg-[#FFF6DF]"
                      : "border-[#CBE7D5] bg-[#EAF5EE]/60",
                  ].join(" ")}
                >
                  <p className="text-[11px] text-[#666666]">Requiring Review</p>
                  <p className="mt-1 text-lg font-bold text-[#171717] tabular-nums">
                    {reviewWarningCount}
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-2.5 rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] px-4 py-3 text-xs text-[#525252]">
                <CopyCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#16834A]" />
                <span>
                  Detected <strong>{preview.totalTablesRead}</strong> sticker tables across{" "}
                  <strong>{preview.pagesProcessed}</strong> pages and grouped consecutive duplicate physical copies into{" "}
                  <strong>{variants.length}</strong> unique size variants (each defaulted to{" "}
                  <strong>2 print copies</strong>). Edit any field below before confirming save.
                </span>
              </div>

              {/* Variants Accordion List in Original Sequence */}
              <div className="space-y-2.5">
                {variants.map((variant) => {
                  const isExpanded = expandedSeq === variant.sequence;
                  const needsReview = variant.extractionStatus !== "extracted";
                  return (
                    <div
                      key={`${variant.sequence}-${variant.stickerIdentifier}`}
                      className={[
                        "rounded-2xl border bg-white transition-colors",
                        needsReview ? "border-[#F3DFAB]" : "border-[#EAEAE7]",
                      ].join(" ")}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedSeq((curr) =>
                            curr === variant.sequence ? null : variant.sequence
                          )
                        }
                        className="flex w-full flex-wrap items-center justify-between gap-3 px-4 py-3 text-left"
                      >
                        <div className="flex flex-wrap items-center gap-2.5 text-xs">
                          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#171717] font-mono text-[11px] font-bold text-white">
                            {variant.sequence}
                          </span>
                          <span className="font-mono font-semibold text-[#171717]">
                            {variant.stickerIdentifier}
                          </span>
                          <span className="rounded-full border border-[#EAEAE7] bg-[#FAFAF8] px-2 py-0.5 text-[11px] font-medium text-[#171717]">
                            {variant.dimensions ?? variant.sizeVariant ?? "No size"}
                          </span>
                          <span className="rounded-full border border-[#EAEAE7] bg-[#FAFAF8] px-2 py-0.5 text-[11px] text-[#666666]">
                            Page {variant.sourcePage} · {variant.copiesDetected} copies detected
                          </span>
                          {variant.vendorLinkStatus === "linked" ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-[#CBE7D5] bg-[#EAF5EE] px-2 py-0.5 text-[11px] font-medium text-[#16834A]">
                              <ShieldCheck className="h-3 w-3" />
                              Vendor #{variant.vendorSerialNo}: {variant.vendorName}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full border border-[#F3DFAB] bg-[#FFF6DF] px-2 py-0.5 text-[11px] font-medium text-[#926200]">
                              <AlertTriangle className="h-3 w-3" />
                              Verify vendor/fields
                            </span>
                          )}
                          {variant.alreadyExistsInLibrary && (
                            <span className="rounded-full border border-[#DCDCD7] bg-[#F5F5F2] px-2 py-0.5 text-[10.5px] font-medium text-[#525252]">
                              Updates existing (no duplicate)
                            </span>
                          )}
                        </div>
                        <span className="flex items-center gap-2 text-xs font-medium text-[#666666]">
                          <span className="tabular-nums">
                            {variant.mrp ? `₹${variant.mrp}` : "No MRP"} · {variant.defaultPrintCopies} copy
                          </span>
                          {isExpanded ? (
                            <ChevronUp className="h-4 w-4" />
                          ) : (
                            <ChevronDown className="h-4 w-4" />
                          )}
                        </span>
                      </button>

                      {isExpanded && (
                        <div className="grid grid-cols-1 gap-5 border-t border-[#EAEAE7] bg-[#FAFAF8]/60 p-4 lg:grid-cols-12">
                          <div className="space-y-3 lg:col-span-7">
                            {variant.extractionNote && (
                              <div className="rounded-xl border border-[#F3DFAB] bg-[#FFF6DF] px-3 py-2 text-xs text-[#7D5606]">
                                {variant.extractionNote}
                              </div>
                            )}
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-xs">
                              <label className="block">
                                <span className="font-medium text-[#525252]">Sticker Identifier</span>
                                <input
                                  type="text"
                                  value={variant.stickerIdentifier}
                                  onChange={(e) =>
                                    updateVariantField(
                                      variant.sequence,
                                      "stickerIdentifier",
                                      e.target.value.toUpperCase()
                                    )
                                  }
                                  className="mt-1 w-full rounded-lg border border-[#DCDCD7] bg-white px-2.5 py-1.5 font-mono text-xs text-[#171717]"
                                />
                              </label>
                              <label className="block">
                                <span className="font-medium text-[#525252]">Default Print Copies / Page</span>
                                <input
                                  type="number"
                                  min={1}
                                  max={50}
                                  value={variant.defaultPrintCopies}
                                  onChange={(e) =>
                                    updateVariantField(
                                      variant.sequence,
                                      "defaultPrintCopies",
                                      Math.max(1, Math.min(50, Number(e.target.value) || 2))
                                    )
                                  }
                                  className="mt-1 w-full rounded-lg border border-[#DCDCD7] bg-white px-2.5 py-1.5 text-xs text-[#171717]"
                                />
                              </label>
                              <label className="block sm:col-span-2">
                                <span className="font-medium text-[#525252]">Product Name</span>
                                <input
                                  type="text"
                                  value={variant.productName}
                                  onChange={(e) =>
                                    updateVariantField(variant.sequence, "productName", e.target.value)
                                  }
                                  className="mt-1 w-full rounded-lg border border-[#DCDCD7] bg-white px-2.5 py-1.5 text-xs text-[#171717]"
                                />
                              </label>
                              <label className="block">
                                <span className="font-medium text-[#525252]">Common Name</span>
                                <input
                                  type="text"
                                  value={variant.commonName ?? ""}
                                  onChange={(e) =>
                                    updateVariantField(variant.sequence, "commonName", e.target.value || null)
                                  }
                                  className="mt-1 w-full rounded-lg border border-[#DCDCD7] bg-white px-2.5 py-1.5 text-xs text-[#171717]"
                                />
                              </label>
                              <label className="block">
                                <span className="font-medium text-[#525252]">Net Quantity</span>
                                <input
                                  type="text"
                                  value={variant.netQuantity ?? ""}
                                  onChange={(e) =>
                                    updateVariantField(variant.sequence, "netQuantity", e.target.value || null)
                                  }
                                  className="mt-1 w-full rounded-lg border border-[#DCDCD7] bg-white px-2.5 py-1.5 text-xs text-[#171717]"
                                />
                              </label>
                              <label className="block">
                                <span className="font-medium text-[#525252]">Colour</span>
                                <input
                                  type="text"
                                  value={variant.colorVariant ?? ""}
                                  onChange={(e) =>
                                    updateVariantField(variant.sequence, "colorVariant", e.target.value || null)
                                  }
                                  className="mt-1 w-full rounded-lg border border-[#DCDCD7] bg-white px-2.5 py-1.5 text-xs text-[#171717]"
                                />
                              </label>
                              <label className="block">
                                <span className="font-medium text-[#525252]">Size / Dimensions</span>
                                <input
                                  type="text"
                                  value={variant.dimensions ?? ""}
                                  onChange={(e) =>
                                    updateVariantField(variant.sequence, "dimensions", e.target.value || null)
                                  }
                                  className="mt-1 w-full rounded-lg border border-[#DCDCD7] bg-white px-2.5 py-1.5 text-xs text-[#171717]"
                                />
                              </label>
                              <label className="block">
                                <span className="font-medium text-[#525252]">Name of the Manufacturer</span>
                                <input
                                  type="text"
                                  value={variant.manufacturerName ?? ""}
                                  onChange={(e) =>
                                    updateVariantField(
                                      variant.sequence,
                                      "manufacturerName",
                                      e.target.value || null
                                    )
                                  }
                                  className="mt-1 w-full rounded-lg border border-[#DCDCD7] bg-white px-2.5 py-1.5 text-xs text-[#171717]"
                                />
                              </label>
                              <label className="block">
                                <span className="font-medium text-[#525252]">MRP (INR)</span>
                                <input
                                  type="number"
                                  step="0.01"
                                  value={variant.mrp ?? ""}
                                  onChange={(e) =>
                                    updateVariantField(
                                      variant.sequence,
                                      "mrp",
                                      e.target.value ? Number(e.target.value) : null
                                    )
                                  }
                                  className="mt-1 w-full rounded-lg border border-[#DCDCD7] bg-white px-2.5 py-1.5 text-xs text-[#171717]"
                                />
                              </label>
                              <label className="block">
                                <span className="font-medium text-[#525252]">CML Number</span>
                                <input
                                  type="text"
                                  value={variant.cmlNumber ?? ""}
                                  onChange={(e) =>
                                    updateVariantField(variant.sequence, "cmlNumber", e.target.value || null)
                                  }
                                  className="mt-1 w-full rounded-lg border border-[#DCDCD7] bg-white px-2.5 py-1.5 font-mono text-xs text-[#171717]"
                                />
                              </label>
                              <label className="block">
                                <span className="font-medium text-[#525252]">IS Standard</span>
                                <input
                                  type="text"
                                  value={variant.isStandardDocText ?? variant.isStandard ?? ""}
                                  onChange={(e) => {
                                    updateVariantField(
                                      variant.sequence,
                                      "isStandardDocText",
                                      e.target.value || null
                                    );
                                    updateVariantField(
                                      variant.sequence,
                                      "isStandard",
                                      e.target.value || null
                                    );
                                  }}
                                  className="mt-1 w-full rounded-lg border border-[#DCDCD7] bg-white px-2.5 py-1.5 font-mono text-xs text-[#171717]"
                                />
                              </label>
                              <label className="block">
                                <span className="font-medium text-[#525252]">Type / Year / Category</span>
                                <input
                                  type="text"
                                  value={[
                                    variant.complianceType,
                                    variant.complianceYear,
                                    variant.complianceCategory,
                                  ]
                                    .filter(Boolean)
                                    .join(" · ")}
                                  readOnly
                                  className="mt-1 w-full rounded-lg border border-[#EAEAE7] bg-[#F5F5F2] px-2.5 py-1.5 text-xs text-[#525252]"
                                />
                              </label>
                              <label className="block">
                                <span className="font-medium text-[#525252]">Month / Year of Manufacturing</span>
                                <input
                                  type="text"
                                  value={variant.manufacturingMonthYear ?? ""}
                                  onChange={(e) =>
                                    updateVariantField(
                                      variant.sequence,
                                      "manufacturingMonthYear",
                                      e.target.value || null
                                    )
                                  }
                                  className="mt-1 w-full rounded-lg border border-[#DCDCD7] bg-white px-2.5 py-1.5 text-xs text-[#171717]"
                                />
                              </label>
                              <label className="block sm:col-span-2">
                                <span className="font-medium text-[#525252]">Packaged &amp; Marketed by</span>
                                <textarea
                                  rows={2}
                                  value={variant.packagedBy ?? ""}
                                  onChange={(e) => {
                                    updateVariantField(
                                      variant.sequence,
                                      "packagedBy",
                                      e.target.value || null
                                    );
                                    updateVariantField(
                                      variant.sequence,
                                      "marketedBy",
                                      e.target.value || null
                                    );
                                  }}
                                  className="mt-1 w-full rounded-lg border border-[#DCDCD7] bg-white px-2.5 py-1.5 text-xs text-[#171717]"
                                />
                              </label>
                              <label className="block sm:col-span-2">
                                <span className="font-medium text-[#525252]">Customer Care</span>
                                <textarea
                                  rows={3}
                                  value={variant.customerCare ?? ""}
                                  onChange={(e) =>
                                    updateVariantField(
                                      variant.sequence,
                                      "customerCare",
                                      e.target.value || null
                                    )
                                  }
                                  className="mt-1 w-full rounded-lg border border-[#DCDCD7] bg-white px-2.5 py-1.5 text-xs text-[#171717]"
                                />
                              </label>
                            </div>
                          </div>

                          <div className="lg:col-span-5">
                            <p className="mb-2 text-[11px] font-semibold tracking-wide text-[#666666] uppercase">
                              Authentic Sticker Layout Preview
                            </p>
                            <OfficialStickerCard sticker={variantToPreviewCard(variant)} compact />
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : step === "done" && summary ? (
            <div className="space-y-5">
              <div className="flex items-start gap-3 rounded-2xl border border-[#CBE7D5] bg-[#EAF5EE] p-4">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[#16834A]" />
                <div className="text-xs text-[#14532D]">
                  <p className="text-sm font-semibold">
                    Special Sticker &amp; Vendor Import Completed
                  </p>
                  <p className="mt-0.5">
                    All verified size variants and vendor CML records are persisted in PostgreSQL cleanly with zero duplicate records.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] p-3.5 text-xs">
                  <p className="text-[#666666]">Pages Processed</p>
                  <p className="mt-1 text-xl font-bold text-[#171717] tabular-nums">
                    {summary.pagesProcessed}
                  </p>
                </div>
                <div className="rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] p-3.5 text-xs">
                  <p className="text-[#666666]">Unique Sticker Variants</p>
                  <p className="mt-1 text-xl font-bold text-[#16834A] tabular-nums">
                    {summary.uniqueVariantsDetected}
                  </p>
                </div>
                <div className="rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] p-3.5 text-xs">
                  <p className="text-[#666666]">Duplicate Copies Handled</p>
                  <p className="mt-1 text-xl font-bold text-[#171717] tabular-nums">
                    {summary.duplicateCopiesDetected}
                  </p>
                </div>
                <div className="rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] p-3.5 text-xs">
                  <p className="text-[#666666]">Vendor Entries Saved</p>
                  <p className="mt-1 text-xl font-bold text-[#171717] tabular-nums">
                    {summary.vendorEntriesSaved}
                  </p>
                </div>
                <div className="rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] p-3.5 text-xs">
                  <p className="text-[#666666]">Records Saved</p>
                  <p className="mt-1 text-xl font-bold text-[#171717] tabular-nums">
                    {summary.recordsSaved}{" "}
                    <span className="text-xs font-normal text-[#666666]">
                      ({summary.createdCount} new · {summary.updatedCount} updated)
                    </span>
                  </p>
                </div>
                <div className="rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] p-3.5 text-xs">
                  <p className="text-[#666666]">Requiring Review</p>
                  <p className="mt-1 text-xl font-bold text-[#171717] tabular-nums">
                    {summary.recordsRequiringReview}
                  </p>
                </div>
              </div>
            </div>
          ) : null}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#EAEAE7] bg-[#FAFAF8] px-6 py-3.5">
          <button
            type="button"
            onClick={step === "review" ? () => setStep("upload") : onClose}
            className="rounded-[9px] border border-[#DCDCD7] bg-white px-4 py-2 text-xs font-medium text-[#171717] hover:bg-[#F5F5F2]"
          >
            {step === "review" ? "Back" : "Close"}
          </button>

          {step === "review" && isAdmin && (
            <button
              type="button"
              disabled={saving || variants.length === 0}
              onClick={() => void handleConfirmImport()}
              className="inline-flex items-center gap-2 rounded-[9px] bg-[#171717] px-5 py-2 text-xs font-semibold text-white hover:bg-[#080808] disabled:opacity-60"
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#FCD10C]" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5 text-[#FCD10C]" />
              )}
              {saving
                ? "Saving to Sticker Library…"
                : `Confirm & Save ${variants.length} Variant(s) + ${vendors.length} Vendors`}
            </button>
          )}

          {step === "done" && onImportedPrintAll && (
            <button
              type="button"
              onClick={handlePrintImported}
              className="inline-flex items-center gap-2 rounded-[9px] bg-[#FCD10C] px-4 py-2 text-xs font-semibold text-[#171717] hover:bg-[#f0c40a]"
            >
              <Printer className="h-3.5 w-3.5" />
              Print All {variants.length} Variants (2/page default)
            </button>
          )}
        </div>
      </div>
    </>
  );
}
