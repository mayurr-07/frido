"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowLeft,
  Barcode,
  CheckCircle2,
  FileSpreadsheet,
  History,
  Loader2,
  Pencil,
  ShieldCheck,
  Tag,
} from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { ComplianceEditModal } from "@/components/shared/ComplianceEditModal";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { useFridoStore } from "@/context/FridoStoreContext";
import { formatCurrency, formatDateTime } from "@/lib/utils";
import type { FieldProvenanceRow } from "@/server/productDetail";
import type { CategoryClassificationResult, ProductStatusSummary } from "@/lib/productCategories";

interface ProductDetailPayload {
  id: string;
  productCode: string;
  name: string;
  scanIdentifier: string | null;
  categoryCode: string | null;
  brand: string | null;
  color: string | null;
  size: string | null;
  mrp: number | null;
  basePrice: number | null;
  costPrice: number | null;
  lengthMm: string | null;
  widthMm: string | null;
  heightMm: string | null;
  weightG: string | null;
  type: string | null;
  catalogCategory: string | null;
  cmlNumber: string | null;
  isStandard: string | null;
  complianceType: string | null;
  complianceYear: string | null;
  complianceCategory: string | null;
  manualEditedFields: string[];
  rawData: Record<string, string>;
  isValid: boolean;
  validationIssues: string[];
  rowVersion: number;
  lastSyncedAt: string | null;
  updatedAt: string | null;
  categoryClassification: CategoryClassificationResult;
  statusSummary: ProductStatusSummary;
  rawCmlCandidates: string[];
  sourceBatch: {
    id: string;
    batchCode: string;
    filename: string;
    uploadedAt: string;
    batchType: string;
  } | null;
  importHistory: Array<{
    id: string;
    batchId: string;
    batchCode: string;
    filename: string;
    rowNumber: number;
    name: string | null;
    mrp: number | null;
    isValid: boolean;
    validationIssues: string[];
    rowKind: string;
    uploadedAt: string;
  }>;
  linkedStickers: Array<{
    id: string;
    stickerIdentifier: string;
    productName: string;
    commonName: string | null;
    mrp: number | null;
    manufacturerName: string | null;
    cmlNumber: string | null;
    isStandard: string | null;
    status: string;
    extractionStatus: string;
    missingFields: string[];
    sourcePage: number | null;
    documentName: string;
    vendorName: string | null;
    vendorVerificationStatus: string | null;
  }>;
  vendorLinks: Array<{
    id: string;
    serialNo: number;
    vendorName: string;
    cmlNumber: string | null;
    isStandard: string | null;
    complianceType: string | null;
    complianceYear: string | null;
    sourceLabel: string;
    verificationStatus: string;
    verificationNote: string | null;
  }>;
  matchHistory: Array<{
    id: string;
    batchCode: string;
    stickerIdentifier: string | null;
    status: "confirmed" | "needs_review" | "conflict" | "unmatched";
    matchType: string;
    ruleApplied: string;
    reviewState: string;
    reviewReason: string | null;
    lastUpdated: string;
  }>;
  reviewDecisions: Array<{
    id: string;
    action: string;
    actorName: string;
    note: string | null;
    previousStatus: string | null;
    newStatus: string | null;
    createdAt: string;
  }>;
  editHistory: Array<{
    id: string;
    fieldName: string;
    oldValue: string | null;
    newValue: string | null;
    source: string;
    editedByName: string;
    editedAt: string;
  }>;
  fieldProvenance: FieldProvenanceRow[];
  labelActivity: Array<{
    id: string;
    type: string;
    title: string;
    description: string;
    actorName: string;
    createdAt: string;
  }>;
}

export function ProductDetailClient({ sku }: { sku: string }) {
  const { user } = useFridoStore();
  const isAdmin = user?.role === "super_admin";

  const [detail, setDetail] = useState<ProductDetailPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editOpen, setEditOpen] = useState(false);

  const loadDetail = useCallback(async () => {
    setError(null);
    try {
      const res = await fetch(`/api/products/${encodeURIComponent(sku)}?detail=full`, {
        cache: "no-store",
      });
      const data = (await res.json()) as ProductDetailPayload & { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Failed to load product details");
      setDetail(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load product");
    } finally {
      setLoading(false);
    }
  }, [sku]);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (!cancelled) void loadDetail();
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [loadDetail]);

  if (loading) {
    return (
      <div className="flex min-h-[320px] items-center justify-center gap-2 rounded-2xl border border-[#EAEAE7] bg-white p-8 text-sm text-[#666666]">
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading product record &amp; audit trail for {sku}…
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="space-y-4 rounded-2xl border border-[#F6C8C8] bg-[#FDECEC] p-6 text-sm text-[#9B2C2C]">
        <p className="font-semibold">Unable to load SKU &ldquo;{sku}&rdquo;</p>
        <p className="text-xs">{error ?? "Product record not found"}</p>
        <Link
          href="/sticker-generator"
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#DCDCD7] bg-white px-3 py-1.5 text-xs font-medium text-[#171717]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Sticker &amp; Barcode Generator
        </Link>
      </div>
    );
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2 }}
      className="space-y-6"
    >
      <PageHeader
        title={`${detail.productCode} — ${detail.name || "Unnamed SKU"}`}
        subtitle="Full SKU source values, manual overrides, linked stickers, vendor CM/L compliance, match decisions, and audit history."
        meta={
          <>
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                detail.categoryClassification.isUncategorized
                  ? "border-[#F3DFAB] bg-[#FFF6DF] text-[#B67C0A]"
                  : "border-[#CBE7D5] bg-[#EAF5EE] text-[#16834A]"
              }`}
            >
              <Tag className="h-3 w-3" />
              {detail.categoryClassification.category ?? "Uncategorized"}
            </span>
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                detail.statusSummary.dataStatus === "complete"
                  ? "border-[#CBE7D5] bg-[#EAF5EE] text-[#16834A]"
                  : detail.statusSummary.dataStatus === "invalid"
                    ? "border-[#F6C8C8] bg-[#FDECEC] text-[#DC4545]"
                    : "border-[#F3DFAB] bg-[#FFF6DF] text-[#B67C0A]"
              }`}
            >
              {detail.statusSummary.dataStatus === "complete" ? (
                <CheckCircle2 className="h-3 w-3" />
              ) : (
                <AlertTriangle className="h-3 w-3" />
              )}
              {detail.statusSummary.dataStatus.replace(/_/g, " ")}
            </span>
            {detail.sourceBatch && (
              <span className="inline-flex items-center gap-1 rounded-full border border-[#EAEAE7] bg-white px-2.5 py-0.5 text-xs text-[#666666]">
                <FileSpreadsheet className="h-3 w-3" />
                Source: {detail.sourceBatch.filename} ({detail.sourceBatch.batchCode})
              </span>
            )}
          </>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/review-matches?tab=attention"
              className="inline-flex items-center gap-1.5 rounded-[9px] border border-[#DCDCD7] bg-white px-3 py-2 text-xs font-medium text-[#171717] hover:bg-[#F5F5F2]"
            >
              Needs Attention Queue
            </Link>
            <Link
              href="/sticker-generator"
              className="inline-flex items-center gap-1.5 rounded-[9px] border border-[#DCDCD7] bg-white px-3 py-2 text-xs font-medium text-[#171717] hover:bg-[#F5F5F2]"
            >
              <Barcode className="h-3.5 w-3.5" />
              Sticker Generator
            </Link>
            {isAdmin && (
              <button
                type="button"
                onClick={() => setEditOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-[9px] bg-[#171717] px-3.5 py-2 text-xs font-semibold text-white"
              >
                <Pencil className="h-3.5 w-3.5 text-[#FCD10C]" />
                Edit Compliance &amp; Category
              </button>
            )}
          </div>
        }
      />

      {/* Quick SKU Summary Grid */}
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-[#EAEAE7] bg-white p-4">
          <p className="text-xs text-[#666666]">MRP &amp; Barcode</p>
          <p className="mt-1 text-lg font-semibold text-[#171717] tabular-nums">
            {detail.mrp !== null ? formatCurrency(detail.mrp) : "Missing MRP"}
          </p>
          <p className="mt-0.5 font-mono text-xs text-[#666666]">
            Scan ID: {detail.scanIdentifier ?? "Not set"}
          </p>
        </div>
        <div className="rounded-2xl border border-[#EAEAE7] bg-white p-4">
          <p className="text-xs text-[#666666]">Variant &amp; Dimensions</p>
          <p className="mt-1 text-sm font-semibold text-[#171717]">
            {detail.color || "No colour"} · {detail.size || "No size"}
          </p>
          <p className="mt-0.5 text-xs text-[#666666]">
            {detail.lengthMm || "—"} × {detail.widthMm || "—"} × {detail.heightMm || "—"} mm ·{" "}
            {detail.weightG ? `${detail.weightG} g` : "Weight N/A"}
          </p>
        </div>
        <div className="rounded-2xl border border-[#EAEAE7] bg-white p-4">
          <p className="text-xs text-[#666666]">Canonical Category Provenance</p>
          <p className="mt-1 text-sm font-semibold text-[#171717]">
            {detail.categoryClassification.category ?? "Uncategorized"}
          </p>
          <p className="mt-0.5 text-xs text-[#666666]">
            {detail.categoryClassification.sourceField
              ? `${detail.categoryClassification.sourceField}: "${detail.categoryClassification.rawValue}"`
              : "No category field present in source"}
          </p>
        </div>
        <div className="rounded-2xl border border-[#EAEAE7] bg-white p-4">
          <p className="text-xs text-[#666666]">Linked Stickers &amp; Vendors</p>
          <p className="mt-1 text-lg font-semibold text-[#171717] tabular-nums">
            {detail.linkedStickers.length} sticker(s) · {detail.vendorLinks.length} vendor(s)
          </p>
          <p className="mt-0.5 text-xs text-[#666666]">
            Row version v{detail.rowVersion} · {detail.manualEditedFields.length} manual override(s)
          </p>
        </div>
      </div>

      {/* Source Values vs Current / Edited Values */}
      <div className="overflow-hidden rounded-2xl border border-[#EAEAE7] bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EAEAE7] px-5 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-[#171717]">
              Source Values vs. Current &amp; Edited Attributes
            </h2>
            <p className="text-xs text-[#666666]">
              Distinguishes untouched import source values from manual edits protected during
              future imports.
            </p>
          </div>
          {detail.statusSummary.issues.length > 0 && (
            <span className="rounded-full border border-[#F3DFAB] bg-[#FFF6DF] px-2.5 py-0.5 text-[11px] font-medium text-[#B67C0A]">
              {detail.statusSummary.issues.join(" · ")}
            </span>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="border-b border-[#EAEAE7] bg-[#FAFAF8] text-[#666666]">
              <tr>
                <th className="px-4 py-2.5 font-semibold">Field</th>
                <th className="px-4 py-2.5 font-semibold">Original Source Value</th>
                <th className="px-4 py-2.5 font-semibold">Current Stored Value</th>
                <th className="px-4 py-2.5 font-semibold">Origin / Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EAEAE7]">
              {detail.fieldProvenance.map((row) => (
                <tr key={row.field} className="hover:bg-[#FAFAF8]">
                  <td className="px-4 py-2.5 font-medium text-[#171717]">{row.label}</td>
                  <td className="px-4 py-2.5 font-mono text-[#666666]">
                    {row.sourceValue ?? <span className="text-[#929292]">Not in source</span>}
                  </td>
                  <td className="px-4 py-2.5 font-mono font-medium text-[#171717]">
                    {row.currentValue ?? <span className="text-[#929292]">Not set</span>}
                  </td>
                  <td className="px-4 py-2.5">
                    {row.isManuallyEdited ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-[#CFE0FB] bg-[#EDF4FE] px-2 py-0.5 text-[11px] font-medium text-[#2B5FA8]">
                        Edited manually
                        {row.lastEditedBy ? ` by ${row.lastEditedBy}` : ""}
                      </span>
                    ) : row.differsFromSource ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-[#F3DFAB] bg-[#FFF6DF] px-2 py-0.5 text-[11px] font-medium text-[#B67C0A]">
                        Updated from sync/reconciliation
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full border border-[#EAEAE7] bg-[#FAFAF8] px-2 py-0.5 text-[11px] text-[#666666]">
                        Matches source
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Linked Stickers & Vendor / CM-L Info */}
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="rounded-2xl border border-[#EAEAE7] bg-white p-5">
          <h2 className="text-sm font-semibold text-[#171717]">
            Linked Prize Stickers ({detail.linkedStickers.length})
          </h2>
          {detail.linkedStickers.length === 0 ? (
            <p className="mt-3 text-xs text-[#666666]">
              No sticker reference records currently share identifier &ldquo;{detail.productCode}&rdquo;.
            </p>
          ) : (
            <div className="mt-3 space-y-2.5">
              {detail.linkedStickers.map((s) => (
                <div
                  key={s.id}
                  className="rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] p-3 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-[#171717]">
                      {s.stickerIdentifier} · {s.documentName} (p.{s.sourcePage ?? "?"})
                    </span>
                    <span className="rounded border border-[#EAEAE7] bg-white px-2 py-0.5 text-[10px] font-medium text-[#171717]">
                      {s.status} · {s.extractionStatus}
                    </span>
                  </div>
                  <p className="mt-1 text-[#666666]">
                    {s.productName} · MRP {s.mrp !== null ? formatCurrency(s.mrp) : "Missing"} · CM/L{" "}
                    {s.cmlNumber ?? "None"} · {s.isStandard ?? "No IS Std"}
                  </p>
                  {s.missingFields.length > 0 && (
                    <p className="mt-1 text-[11px] text-[#DC4545]">
                      Missing fields: {s.missingFields.join(", ")}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-[#EAEAE7] bg-white p-5">
          <h2 className="text-sm font-semibold text-[#171717]">
            Vendor &amp; Compliance Records ({detail.vendorLinks.length})
          </h2>
          {detail.rawCmlCandidates.length > 1 && (
            <div className="mt-3 rounded-xl border border-[#F3DFAB] bg-[#FFF6DF] p-3 text-xs text-[#9C6908]">
              <ShieldCheck className="mr-1 inline h-3.5 w-3.5" />
              Source row contains {detail.rawCmlCandidates.length} CM/L candidates:{" "}
              <strong>{detail.rawCmlCandidates.join(", ")}</strong>
            </div>
          )}
          {detail.vendorLinks.length === 0 ? (
            <p className="mt-3 text-xs text-[#666666]">
              No linked vendor CM/L registry entries matched this product yet.
            </p>
          ) : (
            <div className="mt-3 space-y-2.5">
              {detail.vendorLinks.map((v) => (
                <div
                  key={v.id}
                  className="rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] p-3 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-[#171717]">
                      #{v.serialNo} {v.vendorName}
                    </span>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                        v.verificationStatus === "verified"
                          ? "border-[#CBE7D5] bg-[#EAF5EE] text-[#16834A]"
                          : "border-[#F3DFAB] bg-[#FFF6DF] text-[#B67C0A]"
                      }`}
                    >
                      {v.verificationStatus}
                    </span>
                  </div>
                  <p className="mt-1 text-[#666666]">
                    CM/L: {v.cmlNumber ?? "—"} · Standard: {v.isStandard ?? "—"} · Year:{" "}
                    {v.complianceYear ?? "—"} ({v.sourceLabel})
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Match & Review Decisions + Audit & Attribute Edit Trail */}
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="rounded-2xl border border-[#EAEAE7] bg-white p-5">
          <h2 className="text-sm font-semibold text-[#171717]">
            Match Results &amp; Review Decisions
          </h2>
          {detail.matchHistory.length === 0 && detail.reviewDecisions.length === 0 ? (
            <p className="mt-3 text-xs text-[#666666]">No batch match decisions recorded yet.</p>
          ) : (
            <div className="mt-3 space-y-2.5 text-xs">
              {detail.matchHistory.map((m) => (
                <div
                  key={m.id}
                  className="rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-[#171717]">{m.batchCode}</span>
                    <StatusBadge status={m.status} />
                  </div>
                  <p className="mt-1 text-[#666666]">
                    Rule: {m.ruleApplied} · Review state: {m.reviewState}
                  </p>
                  {m.reviewReason && (
                    <p className="mt-1 text-[11px] text-[#B67C0A]">{m.reviewReason}</p>
                  )}
                </div>
              ))}
              {detail.reviewDecisions.map((d) => (
                <div
                  key={d.id}
                  className="rounded-xl border border-[#CFE0FB] bg-[#EDF4FE]/60 p-2.5 text-[11px]"
                >
                  <strong>{d.action}</strong> by {d.actorName} ({formatDateTime(d.createdAt)})
                  {d.note ? ` — ${d.note}` : ""}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-[#EAEAE7] bg-white p-5">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-[#666666]" />
            <h2 className="text-sm font-semibold text-[#171717]">
              Audit &amp; Label Activity Trail
            </h2>
          </div>
          {detail.editHistory.length === 0 && detail.labelActivity.length === 0 ? (
            <p className="mt-3 text-xs text-[#666666]">
              No attribute edits or label activity logged for this SKU yet.
            </p>
          ) : (
            <div className="mt-3 max-h-80 space-y-2 overflow-y-auto text-xs">
              {detail.editHistory.map((e) => (
                <div
                  key={e.id}
                  className="rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] p-2.5"
                >
                  <div className="flex justify-between gap-2">
                    <span className="font-semibold text-[#171717]">{e.fieldName}</span>
                    <span className="text-[11px] text-[#929292]">
                      {formatDateTime(e.editedAt)}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[#666666]">
                    &ldquo;{e.oldValue ?? "null"}&rdquo; → &ldquo;{e.newValue ?? "null"}&rdquo; ·{" "}
                    <span className="font-medium text-[#171717]">{e.source}</span> by{" "}
                    {e.editedByName}
                  </p>
                </div>
              ))}
              {detail.labelActivity.map((a) => (
                <div
                  key={a.id}
                  className="rounded-xl border border-[#EAEAE7] bg-white p-2.5"
                >
                  <div className="flex justify-between gap-2">
                    <span className="font-semibold text-[#171717]">{a.title}</span>
                    <span className="text-[11px] text-[#929292]">
                      {formatDateTime(a.createdAt)}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[#666666]">{a.description}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Raw Source Columns */}
      <details className="rounded-2xl border border-[#EAEAE7] bg-white p-4">
        <summary className="cursor-pointer text-xs font-semibold text-[#171717]">
          Raw Source Data Columns ({Object.keys(detail.rawData ?? {}).length} fields)
        </summary>
        <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {Object.entries(detail.rawData ?? {}).map(([k, v]) => (
            <div key={k} className="rounded-lg border border-[#EAEAE7] bg-[#FAFAF8] p-2 text-xs">
              <p className="text-[11px] font-semibold text-[#666666]">{k}</p>
              <p className="mt-0.5 break-all font-mono text-[#171717]">{v || "—"}</p>
            </div>
          ))}
        </div>
      </details>

      <ComplianceEditModal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        entityType="master_product"
        entityId={detail.productCode}
        entityTitle={detail.name}
        identifierLabel={detail.productCode}
        initialValues={{
          rowVersion: detail.rowVersion,
          cmlNumber: detail.cmlNumber,
          isStandard: detail.isStandard,
          complianceType: detail.complianceType,
          complianceYear: detail.complianceYear,
          complianceCategory: detail.complianceCategory,
        }}
        onSaved={() => {
          void loadDetail();
        }}
      />
    </motion.div>
  );
}
