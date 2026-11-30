"use client";

/**
 * SkuBarcodeFlow — unified SKU-driven product validation, barcode generation,
 * sticker candidate matching, dynamic field comparison & price-sticker preview.
 */

import React, { useCallback, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Barcode,
  CheckCircle2,
  Eye,
  FileText,
  HelpCircle,
  Loader2,
  Minus,
  Pencil,
  RefreshCcw,
  Search,
  Send,
  X,
  XCircle,
} from "lucide-react";
import { BarcodePreviewModal } from "./BarcodePreviewModal";
import { StickerPreviewModal } from "@/components/stickers/StickerPreviewModal";
import { ComplianceEditModal } from "@/components/shared/ComplianceEditModal";
import { useFridoStore } from "@/context/FridoStoreContext";
import type { StickerReference } from "@/types/frido";
import type {
  FieldComparisonStatus,
  ProductStickerComparisonSummary,
} from "@/server/matching/fieldComparator";
import { formatCurrency } from "@/lib/utils";

/** Shape returned by /api/products/validate */
export interface ValidatedProduct {
  id: string;
  productCode: string;
  name: string;
  scanIdentifier?: string;
  categoryCode?: string;
  brand?: string;
  color?: string;
  size?: string;
  lengthMm?: string;
  widthMm?: string;
  heightMm?: string;
  weightG?: string;
  mrp?: number;
  type?: string;
  catalogCategory?: string;
  cmlNumber?: string;
  isStandard?: string;
  complianceType?: string;
  complianceYear?: string;
  complianceCategory?: string;
  manualEditedFields?: string[];
  isValid?: boolean;
  validationIssues?: string[];
}

interface CandidateStickerDto {
  id: string;
  stickerIdentifier: string;
  productName: string;
  commonName: string | null;
  colorVariant: string | null;
  sizeVariant: string | null;
  mrp: number | null;
  dimensions: string | null;
  netQuantity: string | null;
  manufacturingMonthYear: string | null;
  batchNumber: string | null;
  packagedBy: string | null;
  marketedBy: string | null;
  countryOfOrigin: string | null;
  customerCare: string | null;
  cmlNumber?: string | null;
  isStandard?: string | null;
  complianceType?: string | null;
  complianceYear?: string | null;
  complianceCategory?: string | null;
  manufacturerName?: string | null;
  bisCertificationUrl?: string | null;
  defaultPrintCopies?: number;
  extendedMetadata?: Record<string, unknown>;
  extractionStatus: "extracted" | "needs_attention" | "conflicted";
  extractionNote: string | null;
  familyKey: string | null;
  missingFields: string[];
  documentName: string | null;
  matchReason: string;
  ruleTier: string;
  score: number;
  duplicateIdentifierCount?: number;
  comparison: ProductStickerComparisonSummary;
}

type FlowStage = "idle" | "validating" | "ready" | "error";

const FIELD_STATUS_META: Record<FieldComparisonStatus, { label: string; cls: string }> = {
  MATCH: { label: "Match", cls: "bg-[#EAF5EE] text-[#16834A] border-[#CBE7D5]" },
  MISMATCH: { label: "Mismatch", cls: "bg-[#FDECEC] text-[#B93838] border-[#F6C8C8]" },
  MISSING_IN_MASTER: { label: "Missing in Master", cls: "bg-[#F0F0ED] text-[#666666] border-[#DCDCD7]" },
  MISSING_IN_STICKER: { label: "Missing on Sticker", cls: "bg-[#FEF9EC] text-[#926200] border-[#F3DFAB]" },
  UNMAPPED: { label: "Unmapped", cls: "bg-[#F0F0ED] text-[#666666] border-[#DCDCD7]" },
  UNREADABLE: { label: "Unreadable", cls: "bg-[#FEF9EC] text-[#926200] border-[#F3DFAB]" },
  NOT_APPLICABLE: { label: "Reference Only", cls: "bg-[#FAFAF8] text-[#888888] border-[#EAEAE7]" },
};

const OVERALL_BADGE: Record<string, { label: string; cls: string }> = {
  confirmed: { label: "Confirmed Match", cls: "bg-[#EAF5EE] text-[#16834A] border-[#CBE7D5]" },
  needs_review: { label: "Needs Review", cls: "bg-[#FEF9EC] text-[#926200] border-[#F3DFAB]" },
  conflict: { label: "Conflict Detected", cls: "bg-[#FDECEC] text-[#B93838] border-[#F6C8C8]" },
};

export function SkuBarcodeFlow() {
  const router = useRouter();
  const { refresh, setActiveBatchId, pushToast, user } = useFridoStore();
  const isAdmin = user?.role === "super_admin";

  const [stage, setStage] = useState<FlowStage>("idle");
  const [editComplianceOpen, setEditComplianceOpen] = useState(false);
  const [sku, setSku] = useState("");
  const [product, setProduct] = useState<ValidatedProduct | null>(null);
  const [quantity, setQuantity] = useState<number | "">(1);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Barcode state (hidden behind Eye button until opened)
  const [barcodeGenerating, setBarcodeGenerating] = useState(false);
  const [barcodeValue, setBarcodeValue] = useState<string>("");
  const [barcodeQty, setBarcodeQty] = useState<number>(1);
  const [barcodePreviewOpen, setBarcodePreviewOpen] = useState(false);

  // Sticker candidates & comparison state
  const [candidatesLoading, setCandidatesLoading] = useState(false);
  const [candidates, setCandidates] = useState<CandidateStickerDto[]>([]);
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);
  const [savingReview, setSavingReview] = useState(false);

  const skuInputRef = useRef<HTMLInputElement>(null);

  const reset = useCallback(() => {
    setStage("idle");
    setSku("");
    setProduct(null);
    setQuantity(1);
    setErrorMsg(null);
    setBarcodeValue("");
    setBarcodeQty(1);
    setBarcodePreviewOpen(false);
    setCandidates([]);
    setSelectedCandidateId(null);
    setTimeout(() => skuInputRef.current?.focus(), 50);
  }, []);

  const fetchCandidates = useCallback(async (productCode: string) => {
    setCandidatesLoading(true);
    try {
      const res = await fetch(
        `/api/stickers/candidates?productCode=${encodeURIComponent(productCode)}`
      );
      if (!res.ok) return;
      const data = (await res.json()) as { candidates: CandidateStickerDto[] };
      setCandidates(data.candidates ?? []);
      setSelectedCandidateId(data.candidates?.[0]?.id ?? null);
    } finally {
      setCandidatesLoading(false);
    }
  }, []);

  const validateSku = useCallback(async () => {
    const trimmed = sku.trim().toUpperCase();
    if (!trimmed) return;

    setStage("validating");
    setErrorMsg(null);
    setBarcodeValue("");
    setCandidates([]);
    setSelectedCandidateId(null);

    try {
      const res = await fetch(`/api/products/validate?sku=${encodeURIComponent(trimmed)}`);
      if (!res.ok) throw new Error(`Server error ${res.status}`);
      const data = (await res.json()) as { valid: boolean; product: ValidatedProduct | null };

      if (!data.valid || !data.product) {
        setErrorMsg(`SKU "${trimmed}" was not found in the master catalogue.`);
        setStage("error");
        return;
      }

      setSku(trimmed);
      setProduct(data.product);
      setStage("ready");
      void fetchCandidates(data.product.productCode);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Validation failed. Please try again.");
      setStage("error");
    }
  }, [sku, fetchCandidates]);

  const handleGenerateBarcodes = useCallback(async () => {
    if (!product) return;
    const qty = typeof quantity === "number" && quantity >= 1 ? quantity : 1;

    setBarcodeGenerating(true);
    try {
      const res = await fetch("/api/barcodes/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sku: product.productCode, quantity: qty }),
      });
      if (!res.ok) {
        const err = (await res.json()) as { error?: string };
        throw new Error(err.error ?? `Server error ${res.status}`);
      }
      const data = (await res.json()) as { barcodeValue: string; quantity: number };
      setBarcodeValue(data.barcodeValue);
      setBarcodeQty(data.quantity);
      pushToast({
        title: "Barcodes ready",
        description: `Generated ${data.quantity} barcode label(s) for ${product.productCode}. Click the eye icon to preview.`,
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "Barcode generation failed",
        description: err instanceof Error ? err.message : "Unable to generate barcodes",
        variant: "danger",
      });
    } finally {
      setBarcodeGenerating(false);
    }
  }, [product, quantity, pushToast]);

  const activeCandidate =
    candidates.find((c) => c.id === selectedCandidateId) ?? candidates[0] ?? null;

  const handleSendToReview = useCallback(async () => {
    if (!product) return;
    setSavingReview(true);
    try {
      const res = await fetch("/api/sku-matches", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          productCode: product.productCode,
          stickerId: activeCandidate?.id,
          quantity: typeof quantity === "number" ? quantity : 1,
        }),
      });
      if (!res.ok) {
        const err = (await res.json()) as { error?: string };
        throw new Error(err.error ?? `Failed (${res.status})`);
      }
      const data = (await res.json()) as { matchId: string; batchCode: string };
      await refresh();
      setActiveBatchId(data.batchCode);
      pushToast({
        title: "Saved to Review Workspace",
        description: `${product.productCode} added to ${data.batchCode}.`,
        variant: "success",
      });
      router.push(`/review-matches?match=${encodeURIComponent(data.matchId)}`);
    } catch (err) {
      pushToast({
        title: "Could not save match",
        description: err instanceof Error ? err.message : "Save failed",
        variant: "danger",
      });
    } finally {
      setSavingReview(false);
    }
  }, [product, activeCandidate, quantity, refresh, setActiveBatchId, pushToast, router]);

  const handleSkuKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === "Enter") void validateSku();
    },
    [validateSku]
  );

  const toStickerReference = (c: CandidateStickerDto): StickerReference => ({
    id: c.id,
    documentId: "",
    documentName: c.documentName ?? `${c.stickerIdentifier}.docx`,
    documentSource: "uploaded",
    stickerIdentifier: c.stickerIdentifier,
    productName: c.productName,
    commonName: c.commonName ?? undefined,
    netQuantity: c.netQuantity ?? undefined,
    dimensions: c.dimensions ?? undefined,
    manufacturingMonthYear: c.manufacturingMonthYear ?? undefined,
    batchNumber: c.batchNumber ?? undefined,
    packagedBy: c.packagedBy ?? undefined,
    marketedBy: c.marketedBy ?? undefined,
    countryOfOrigin: c.countryOfOrigin ?? undefined,
    mrp: c.mrp ?? undefined,
    customerCareDetails: c.customerCare ?? undefined,
    colorVariant: c.colorVariant ?? undefined,
    sizeVariant: c.sizeVariant ?? undefined,
    cmlNumber: c.cmlNumber ?? undefined,
    isStandard: c.isStandard ?? undefined,
    complianceType: c.complianceType ?? undefined,
    complianceYear: c.complianceYear ?? undefined,
    complianceCategory: c.complianceCategory ?? undefined,
    manufacturerName: c.manufacturerName ?? undefined,
    bisCertificationUrl: c.bisCertificationUrl ?? undefined,
    defaultPrintCopies: c.defaultPrintCopies ?? 2,
    extendedMetadata: c.extendedMetadata ?? undefined,
    familyKey: c.familyKey ?? undefined,
    missingFields: c.missingFields ?? [],
    extractionStatus: c.extractionStatus,
    extractionNote: c.extractionNote ?? undefined,
    lastUpdated: new Date().toISOString(),
  });

  const dimsDisplay =
    product?.lengthMm || product?.widthMm || product?.heightMm
      ? [product.lengthMm, product.widthMm, product.heightMm].filter(Boolean).join(" × ") + " mm"
      : null;

  return (
    <div className="space-y-5">
      {/* Step 1 + Step 2 Card */}
      <div className="rounded-2xl border border-[#EAEAE7] bg-white p-5">
        <div className="mb-4 flex items-center gap-2">
          <Barcode className="h-4 w-4 text-[#FCD10C]" />
          <h2 className="text-sm font-semibold text-[#171717]">
            SKU Validation & Barcode Generation
          </h2>
        </div>

        {/* Step 1: SKU input */}
        <div className="space-y-3">
          <label className="block text-xs font-medium text-[#444]">
            Step 1 · Enter Product SKU (Product Code)
          </label>
          <div className="flex gap-2">
            <div className="relative flex-1">
              <input
                ref={skuInputRef}
                type="text"
                value={sku}
                onChange={(e) => {
                  setSku(e.target.value);
                  if (stage === "error") setStage("idle");
                }}
                onKeyDown={handleSkuKeyDown}
                placeholder="e.g. FR-UCCP-W1 or MK-ULTP-S-G"
                disabled={stage === "validating" || stage === "ready"}
                className={[
                  "w-full rounded-[9px] border px-3.5 py-2.5 font-mono text-sm text-[#171717] outline-none transition-colors placeholder:text-[#AAAAAA]",
                  stage === "error"
                    ? "border-[#DC4545] bg-[#FDECEC] focus:border-[#DC4545]"
                    : stage === "ready"
                      ? "border-[#16834A] bg-[#F0FAF4] text-[#16834A]"
                      : "border-[#DCDCD7] focus:border-[#171717]",
                ].join(" ")}
                autoComplete="off"
                spellCheck={false}
              />
              {stage === "ready" && (
                <CheckCircle2 className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#16834A]" />
              )}
            </div>

            {stage !== "ready" ? (
              <button
                type="button"
                onClick={() => void validateSku()}
                disabled={stage === "validating" || !sku.trim()}
                className="inline-flex items-center gap-1.5 rounded-[9px] bg-[#171717] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#333] disabled:opacity-40"
              >
                {stage === "validating" ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Search className="h-4 w-4" />
                )}
                Validate SKU
              </button>
            ) : (
              <button
                type="button"
                onClick={reset}
                className="inline-flex items-center gap-1.5 rounded-[9px] border border-[#DCDCD7] bg-white px-4 py-2.5 text-sm font-medium text-[#171717] transition-colors hover:bg-[#F5F5F2]"
              >
                <RefreshCcw className="h-3.5 w-3.5" />
                Change SKU
              </button>
            )}
          </div>

          {stage === "error" && errorMsg && (
            <div className="flex items-start gap-2 rounded-lg border border-[#F6C8C8] bg-[#FDECEC] px-3 py-2.5 text-xs text-[#B93838]">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{errorMsg}</span>
              <button type="button" onClick={reset} className="ml-auto shrink-0">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Confirmed Product & Quantity */}
        {stage === "ready" && product && (
          <div className="mt-5 space-y-4">
            <div className="rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] p-4">
              <div className="mb-1 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs font-semibold text-[#171717]">
                    {product.productCode}
                  </span>
                  {product.isValid === false && (
                    <span className="rounded-full border border-[#F3DFAB] bg-[#FEF9EC] px-2 py-0.5 text-[10px] font-medium text-[#926200]">
                      Master warning: {product.validationIssues?.[0] ?? "Incomplete CSV row"}
                    </span>
                  )}
                </div>
                <span className="text-xs font-bold text-[#171717] tabular-nums">
                  {product.mrp != null ? `MRP ${formatCurrency(product.mrp)}` : "MRP missing"}
                </span>
              </div>
              <p className="text-sm font-medium text-[#171717]">{product.name}</p>
              <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-[#666666]">
                {product.brand && <span>Brand: {product.brand}</span>}
                {product.color && <span>Colour: {product.color}</span>}
                {product.size && <span>Size: {product.size}</span>}
                {dimsDisplay && <span>Dimensions: {dimsDisplay}</span>}
                {product.scanIdentifier && (
                  <span className="font-mono">Scan ID: {product.scanIdentifier}</span>
                )}
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#EAEAE7] pt-2.5 text-[11px]">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[#666666]">
                  <span>
                    CML: <strong className="font-mono text-[#171717]">{product.cmlNumber ?? "Not set"}</strong>
                  </span>
                  <span>
                    IS: <strong className="font-mono text-[#171717]">{product.isStandard ?? "Not set"}</strong>
                  </span>
                  <span>
                    Type: <strong className="text-[#171717]">{product.complianceType ?? "Not set"}</strong>
                  </span>
                  <span>
                    Year: <strong className="text-[#171717]">{product.complianceYear ?? "Not set"}</strong>
                  </span>
                  <span>
                    Category: <strong className="text-[#171717]">{product.complianceCategory ?? "Not set"}</strong>
                  </span>
                </div>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => setEditComplianceOpen(true)}
                    className="inline-flex items-center gap-1 rounded-md border border-[#DCDCD7] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#171717] hover:bg-[#F5F5F2]"
                  >
                    <Pencil className="h-3 w-3" />
                    Edit Attributes
                  </button>
                )}
              </div>
            </div>

            {/* Step 2: Quantity + Hidden Barcode Preview */}
            <div>
              <label className="mb-1.5 block text-xs font-medium text-[#444]">
                Step 2 · Quantity & Barcode Labels
              </label>
              <div className="flex flex-wrap items-center gap-2.5">
                <input
                  type="number"
                  min={1}
                  max={10000}
                  value={quantity}
                  onChange={(e) =>
                    setQuantity(
                      e.target.value === ""
                        ? ""
                        : Math.max(1, Math.min(10000, Number(e.target.value)))
                    )
                  }
                  aria-label="Barcode quantity"
                  className="w-32 rounded-[9px] border border-[#DCDCD7] px-3.5 py-2.5 text-sm text-[#171717] outline-none focus:border-[#171717] tabular-nums"
                />
                <button
                  type="button"
                  onClick={() => void handleGenerateBarcodes()}
                  disabled={!quantity || Number(quantity) < 1 || barcodeGenerating}
                  className="inline-flex items-center gap-2 rounded-[9px] bg-[#FCD10C] px-5 py-2.5 text-sm font-semibold text-[#171717] transition-colors hover:bg-[#f0c40a] disabled:opacity-40"
                >
                  {barcodeGenerating ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Barcode className="h-4 w-4" />
                  )}
                  Generate Barcodes
                  {!barcodeGenerating && <ArrowRight className="h-4 w-4" />}
                </button>

                {/* Hidden preview toggle via Eye Icon */}
                {barcodeValue && (
                  <button
                    type="button"
                    onClick={() => setBarcodePreviewOpen(true)}
                    className="inline-flex items-center gap-2 rounded-[9px] border border-[#171717] bg-white px-4 py-2.5 text-xs font-semibold text-[#171717] transition-colors hover:bg-[#F5F5F2]"
                    title="Preview generated barcodes"
                  >
                    <Eye className="h-4 w-4" />
                    Preview {barcodeQty} Barcode{barcodeQty !== 1 ? "s" : ""} ({barcodeValue})
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Step 3: Matched Price Sticker & Field Comparison */}
      {stage === "ready" && product && (
        <div className="rounded-2xl border border-[#EAEAE7] bg-white p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FileText className="h-4 w-4 text-[#171717]" />
              <div>
                <h2 className="text-sm font-semibold text-[#171717]">
                  Step 3 · Price Sticker Matching & Verification
                </h2>
                <p className="text-xs text-[#666666]">
                  Deterministic rule-based candidate resolution & dynamic field comparison
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => void handleSendToReview()}
              disabled={savingReview || candidatesLoading}
              className="inline-flex items-center gap-1.5 rounded-[9px] bg-[#171717] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#333] disabled:opacity-40"
            >
              {savingReview ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5 text-[#FCD10C]" />
              )}
              Save &amp; Open in Review Matches
            </button>
          </div>

          {candidatesLoading ? (
            <div className="flex items-center justify-center py-8 text-xs text-[#666666]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Resolving sticker candidates…
            </div>
          ) : candidates.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#DCDCD7] bg-[#FAFAF8] p-6 text-center">
              <p className="text-sm font-medium text-[#171717]">
                No matching price sticker found for {product.productCode}
              </p>
              <p className="mt-1 text-xs text-[#666666]">
                You can still save this SKU to the Review Matches queue to assign a sticker manually
                or design one in the Sticker Library.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Candidate tabs if multiple */}
              {candidates.length > 1 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="mr-1 text-xs font-medium text-[#666666]">
                    {candidates.length} candidates:
                  </span>
                  {candidates.map((cand) => {
                    const active = activeCandidate?.id === cand.id;
                    return (
                      <button
                        key={cand.id}
                        type="button"
                        onClick={() => setSelectedCandidateId(cand.id)}
                        className={[
                          "rounded-lg border px-2.5 py-1 font-mono text-xs font-medium transition-colors",
                          active
                            ? "border-[#171717] bg-[#171717] text-white"
                            : "border-[#DCDCD7] bg-white text-[#171717] hover:bg-[#F5F5F2]",
                        ].join(" ")}
                      >
                        {cand.stickerIdentifier}
                      </button>
                    );
                  })}
                </div>
              )}

              {activeCandidate && (
                <>
                  {/* Candidate Header + Eye Icon Preview */}
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] p-4">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-bold text-[#171717]">
                          {activeCandidate.stickerIdentifier}
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${OVERALL_BADGE[activeCandidate.comparison.overallStatus]?.cls ?? ""
                            }`}
                        >
                          {OVERALL_BADGE[activeCandidate.comparison.overallStatus]?.label ??
                            activeCandidate.comparison.overallStatus}
                        </span>
                        <span className="rounded-full border border-[#EAEAE7] bg-white px-2 py-0.5 text-[10px] font-medium text-[#666666]">
                          {activeCandidate.matchReason}
                        </span>
                      </div>
                      <p className="text-sm font-medium text-[#171717]">
                        {activeCandidate.productName}
                      </p>
                      <p className="text-xs text-[#666666]">
                        Source: <span className="font-mono">{activeCandidate.documentName}</span> ·{" "}
                        {activeCandidate.comparison.matchCount} match ·{" "}
                        {activeCandidate.comparison.mismatchCount} mismatch ·{" "}
                        {activeCandidate.comparison.missingCount} missing
                      </p>
                      {activeCandidate.comparison.blockingReasons?.length > 0 && (
                        <p className="text-[11px] font-medium text-[#926200]">
                          {activeCandidate.comparison.blockingReasons[0]}
                        </p>
                      )}
                    </div>

                    <StickerPreviewModal
                      sticker={toStickerReference(activeCandidate)}
                      productCode={product.productCode}
                      precomputedComparison={activeCandidate.comparison}
                      trigger={
                        <>
                          <Eye className="h-3.5 w-3.5" />
                          <span>Preview Price Sticker</span>
                        </>
                      }
                    />
                  </div>

                  {/* Dynamic Field-by-Field Comparison Table */}
                  <div className="overflow-x-auto rounded-xl border border-[#EAEAE7]">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead className="border-b border-[#EAEAE7] bg-[#FAFAF8] text-[#666666]">
                        <tr>
                          <th className="px-4 py-2.5 font-semibold">Field</th>
                          <th className="px-4 py-2.5 font-semibold">Master CSV Value</th>
                          <th className="px-4 py-2.5 font-semibold">Sticker Value</th>
                          <th className="px-4 py-2.5 text-right font-semibold">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EAEAE7]">
                        {activeCandidate.comparison.rows
                          .filter((r) => r.status !== "NOT_APPLICABLE")
                          .map((row) => {
                            const meta = FIELD_STATUS_META[row.status];
                            return (
                              <tr key={row.canonicalKey} className="hover:bg-[#FAFAF8]">
                                <td className="px-4 py-2.5 font-medium text-[#171717]">
                                  {row.label}
                                </td>
                                <td className="px-4 py-2.5 text-[#444]">
                                  {row.masterValue ?? <span className="text-[#AAAAAA]">—</span>}
                                </td>
                                <td className="px-4 py-2.5 text-[#444]">
                                  {row.stickerValue ?? <span className="text-[#AAAAAA]">—</span>}
                                </td>
                                <td className="px-4 py-2.5 text-right whitespace-nowrap">
                                  <span
                                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${meta.cls}`}
                                    title={row.reason}
                                  >
                                    {row.status === "MATCH" && <CheckCircle2 className="h-3 w-3" />}
                                    {row.status === "MISMATCH" && <XCircle className="h-3 w-3" />}
                                    {(row.status === "MISSING_IN_STICKER" ||
                                      row.status === "UNREADABLE") && (
                                        <AlertTriangle className="h-3 w-3" />
                                      )}
                                    {row.status === "MISSING_IN_MASTER" && (
                                      <HelpCircle className="h-3 w-3" />
                                    )}
                                    {row.status === "NOT_APPLICABLE" && (
                                      <Minus className="h-3 w-3" />
                                    )}
                                    {meta.label}
                                  </span>
                                </td>
                              </tr>
                            );
                          })}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {/* Barcode Preview Modal (only rendered when Eye button clicked) */}
      {barcodePreviewOpen && product && barcodeValue && (
        <BarcodePreviewModal
          product={product}
          quantity={barcodeQty}
          barcodeValue={barcodeValue}
          onClose={() => setBarcodePreviewOpen(false)}
        />
      )}

      {product && (
        <ComplianceEditModal
          open={editComplianceOpen}
          onClose={() => setEditComplianceOpen(false)}
          entityType="master_product"
          entityId={product.productCode}
          entityTitle={product.name}
          identifierLabel={product.productCode}
          initialValues={{
            cmlNumber: product.cmlNumber ?? null,
            isStandard: product.isStandard ?? null,
            complianceType: product.complianceType ?? null,
            complianceYear: product.complianceYear ?? null,
            complianceCategory: product.complianceCategory ?? null,
          }}
          onSaved={(updated) => {
            setProduct((prev) =>
              prev
                ? {
                    ...prev,
                    cmlNumber: updated.cmlNumber ?? undefined,
                    isStandard: updated.isStandard ?? undefined,
                    complianceType: updated.complianceType ?? undefined,
                    complianceYear: updated.complianceYear ?? undefined,
                    complianceCategory: updated.complianceCategory ?? undefined,
                  }
                : prev
            );
            void fetchCandidates(product.productCode);
          }}
        />
      )}
    </div>
  );
}
