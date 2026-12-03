"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  History,
  Loader2,
  Lock,
  Save,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  COMPLIANCE_ATTRIBUTE_DEFS,
  STICKER_METADATA_FIELD_DEFS,
  STICKER_METADATA_SECTION_LABELS,
  type ComplianceAttributes,
  type ComplianceFieldKey,
  type StickerMetadataFieldKey,
  type StickerMetadataSection,
  type StickerMetadataValues,
  validateCompliancePatch,
  validateExtendedStickerPatch,
  validateStickerMetadataPatch,
} from "@/lib/compliance";
import { useFridoStore } from "@/context/FridoStoreContext";
import { formatDateTime } from "@/lib/utils";

interface HistoryEntry {
  id: string;
  fieldName: string;
  oldValue: string | null;
  newValue: string | null;
  source: string;
  editedByName: string;
  editedAt: string;
}

type ModalInitialValues = ComplianceAttributes &
  StickerMetadataValues & {
    rowVersion?: number | null;
    customerCare?: string | null;
    colorVariant?: string | null;
    sizeVariant?: string | null;
    manufacturerName?: string | null;
    manufacturingMonthYear?: string | null;
    packagedBy?: string | null;
    marketedBy?: string | null;
    countryOfOrigin?: string | null;
    bisCertificationUrl?: string | null;
    defaultPrintCopies?: number | null;
  };

interface ComplianceEditModalProps {
  open: boolean;
  onClose: () => void;
  entityType: "master_product" | "sticker_reference";
  entityId: string; // productCode (for master_product) or UUID (for sticker_reference)
  entityTitle: string;
  identifierLabel: string;
  initialValues?: ModalInitialValues;
  onSaved?: (updated: ModalInitialValues & Record<string, unknown>) => void;
}

function toMasterFormValues(
  values?: ModalInitialValues | null
): Record<ComplianceFieldKey, string> {
  return {
    cmlNumber: values?.cmlNumber ?? "",
    isStandard: values?.isStandard ?? "",
    complianceType: values?.complianceType ?? "",
    complianceYear: values?.complianceYear ?? "",
    complianceCategory: values?.complianceCategory ?? "",
  };
}

function toStickerFormValues(
  values?: ModalInitialValues | null,
  fallbackIdentifier = "",
  fallbackTitle = ""
): Record<string, string> {
  return {
    stickerIdentifier: values?.stickerIdentifier ?? fallbackIdentifier,
    productName: values?.productName ?? fallbackTitle,
    commonName: values?.commonName ?? "",
    netQuantity: values?.netQuantity ?? "",
    dimensions: values?.dimensions ?? "",
    mrp:
      values?.mrp !== undefined && values?.mrp !== null && Number.isFinite(Number(values.mrp))
        ? String(values.mrp)
        : "",
    customerCareDetails: values?.customerCareDetails ?? values?.customerCare ?? "",
    cmlNumber: values?.cmlNumber ?? "",
    isStandard: values?.isStandard ?? "",
    complianceType: values?.complianceType ?? "",
    complianceYear: values?.complianceYear ?? "",
    complianceCategory: values?.complianceCategory ?? "",
    colorVariant: values?.colorVariant ?? "",
    sizeVariant: values?.sizeVariant ?? "",
    manufacturerName: values?.manufacturerName ?? "",
    manufacturingMonthYear: values?.manufacturingMonthYear ?? "",
    packagedBy: values?.packagedBy ?? values?.marketedBy ?? "",
    marketedBy: values?.marketedBy ?? "",
    countryOfOrigin: values?.countryOfOrigin ?? "",
    bisCertificationUrl: values?.bisCertificationUrl ?? "",
    defaultPrintCopies:
      values?.defaultPrintCopies !== undefined && values?.defaultPrintCopies !== null
        ? String(values.defaultPrintCopies)
        : "2",
  };
}

export function ComplianceEditModal(props: ComplianceEditModalProps) {
  if (!props.open) return null;
  return (
    <ComplianceEditModalDialog
      key={`${props.entityType}:${props.entityId}`}
      {...props}
    />
  );
}

const STICKER_SECTIONS: StickerMetadataSection[] = ["product", "packaging", "compliance"];

function ComplianceEditModalDialog({
  onClose,
  entityType,
  entityId,
  entityTitle,
  identifierLabel,
  initialValues,
  onSaved,
}: ComplianceEditModalProps) {
  const { user, pushToast, refresh } = useFridoStore();
  const isAdmin = user?.role === "super_admin";
  const isStickerMode = entityType === "sticker_reference";

  const [form, setForm] = useState<Record<string, string>>(() =>
    isStickerMode
      ? toStickerFormValues(initialValues, identifierLabel, entityTitle)
      : toMasterFormValues(initialValues)
  );
  const [savedIdentifier, setSavedIdentifier] = useState<string>(
    initialValues?.stickerIdentifier ?? identifierLabel
  );
  const [confirmIdentifierChange, setConfirmIdentifierChange] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [rowVersion, setRowVersion] = useState<number | null>(
    typeof initialValues?.rowVersion === "number" ? initialValues.rowVersion : null
  );
  const [staleConflict, setStaleConflict] = useState(false);
  const [reloadSeq, setReloadSeq] = useState(0);
  const [manualEditedFields, setManualEditedFields] = useState<string[]>([]);
  const [originalExtracted, setOriginalExtracted] = useState<Record<string, unknown> | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);

  const endpoint = isStickerMode
    ? `/api/stickers/${encodeURIComponent(entityId)}/attributes`
    : `/api/products/${encodeURIComponent(entityId)}/attributes`;

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(endpoint, { cache: "no-store" });
        const payload = (await res.json().catch(() => null)) as {
          ok?: boolean;
          error?: string;
          product?: ModalInitialValues & { manualEditedFields?: string[]; rowVersion?: number };
          sticker?: ModalInitialValues & { originalExtracted?: Record<string, unknown> };
          history?: HistoryEntry[];
        } | null;

        if (!res.ok || !payload) {
          if (!cancelled) setFormError(payload?.error ?? "Unable to load current metadata");
          return;
        }

        const record = isStickerMode ? payload.sticker : payload.product;
        if (!cancelled && record) {
          if (isStickerMode) {
            setForm(toStickerFormValues(record, identifierLabel, entityTitle));
            if (record.stickerIdentifier) setSavedIdentifier(record.stickerIdentifier);
          } else {
            setForm(toMasterFormValues(record));
            setRowVersion(
              typeof payload.product?.rowVersion === "number" ? payload.product.rowVersion : null
            );
          }
          setStaleConflict(false);
          setManualEditedFields(payload.product?.manualEditedFields ?? []);
          setOriginalExtracted(payload.sticker?.originalExtracted ?? null);
          setHistory(payload.history ?? []);
        }
      } catch {
        if (!cancelled) setFormError("Network error while loading metadata details");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [endpoint, isStickerMode, identifierLabel, entityTitle, reloadSeq]);

  const identifierChanged = useMemo(() => {
    if (!isStickerMode) return false;
    const current = (form.stickerIdentifier ?? "").trim().toUpperCase();
    const baseline = savedIdentifier.trim().toUpperCase();
    return Boolean(current && baseline && current !== baseline);
  }, [isStickerMode, form.stickerIdentifier, savedIdentifier]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin) return;
    setFieldErrors({});
    setFormError(null);
    setSuccessMessage(null);
    setStaleConflict(false);

    if (isStickerMode && identifierChanged && !confirmIdentifierChange) {
      setFieldErrors({
        stickerIdentifier: "Please confirm the Sticker Identifier change impact below before saving.",
      });
      setFormError("Confirm the Sticker Identifier change safeguard to proceed.");
      return;
    }

    if (!isStickerMode && (typeof rowVersion !== "number" || rowVersion < 1)) {
      setFormError("Current product version is missing. Refresh metadata before saving.");
      setStaleConflict(true);
      return;
    }

    const validation = isStickerMode
      ? validateStickerMetadataPatch(form)
      : validateCompliancePatch(form);
    const extValidation = isStickerMode
      ? validateExtendedStickerPatch({
        colorVariant: form.colorVariant,
        sizeVariant: form.sizeVariant,
        manufacturerName: form.manufacturerName,
        manufacturingMonthYear: form.manufacturingMonthYear,
        packagedBy: form.packagedBy,
        marketedBy: form.marketedBy,
        countryOfOrigin: form.countryOfOrigin,
        bisCertificationUrl: form.bisCertificationUrl,
        defaultPrintCopies: form.defaultPrintCopies,
      })
      : { ok: true, values: {}, errors: {} };

    if (!validation.ok || !extValidation.ok) {
      setFieldErrors({
        ...(validation.errors as Record<string, string>),
        ...extValidation.errors,
      });
      setFormError(
        ("formError" in validation ? validation.formError : undefined) ??
        "Please correct validation errors."
      );
      return;
    }

    setSaving(true);
    try {
      const requestBody = isStickerMode
        ? { ...validation.values, ...extValidation.values }
        : { ...validation.values, rowVersion };

      const res = await fetch(endpoint, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestBody),
      });
      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        details?: {
          fieldErrors?: Record<string, string>;
          code?: string;
          currentRowVersion?: number;
        };
        product?: ModalInitialValues & Record<string, unknown> & { rowVersion?: number };
        sticker?: ModalInitialValues & Record<string, unknown>;
        history?: HistoryEntry[];
      } | null;

      if (!res.ok || !payload) {
        if (payload?.details?.fieldErrors) {
          setFieldErrors(payload.details.fieldErrors);
        }
        if (res.status === 409) {
          setStaleConflict(true);
          const latestHint =
            typeof payload?.details?.currentRowVersion === "number"
              ? ` (latest version is v${payload.details.currentRowVersion})`
              : "";
          setFormError(
            `${payload?.error ?? "This product changed while you were editing it"}${latestHint}. Refresh to load the newest values before re-submitting.`
          );
          return;
        }
        setFormError(payload?.error ?? `Save failed (${res.status})`);
        return;
      }

      const updated = (isStickerMode ? payload.sticker : payload.product) ?? {};
      if (isStickerMode) {
        setForm(toStickerFormValues(updated, identifierLabel, entityTitle));
        if (typeof updated.stickerIdentifier === "string") {
          setSavedIdentifier(updated.stickerIdentifier);
        }
        setConfirmIdentifierChange(false);
      } else {
        setForm(toMasterFormValues(updated));
        if (typeof updated.rowVersion === "number") {
          setRowVersion(updated.rowVersion);
        }
        if (Array.isArray(updated.manualEditedFields)) {
          setManualEditedFields(updated.manualEditedFields as string[]);
        }
      }
      setHistory(payload.history ?? []);
      setSuccessMessage(
        isStickerMode
          ? "All sticker metadata changes saved cleanly to PostgreSQL."
          : "Compliance attributes saved cleanly to PostgreSQL."
      );
      pushToast({
        title: isStickerMode ? "Sticker metadata updated" : "Compliance attributes updated",
        description: `${String(updated.stickerIdentifier ?? identifierLabel)} saved and synced across workspace views.`,
        variant: "success",
      });
      onSaved?.(updated);
      await refresh();
    } catch {
      setFormError("Network error while saving metadata.");
    } finally {
      setSaving(false);
    }
  }

  const updateInput = (key: string, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    if (key === "stickerIdentifier") {
      setConfirmIdentifierChange(false);
    }
    if (fieldErrors[key]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 print:hidden"
      role="dialog"
      aria-modal="true"
      aria-label={`Edit metadata for ${identifierLabel}`}
    >
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[#EAEAE7] bg-white shadow-xl">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-[#EAEAE7] px-6 py-4">
          <div className="min-w-0 pr-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-md bg-[#171717] px-2 py-0.5 font-mono text-[11px] font-semibold text-white">
                {savedIdentifier || identifierLabel}
              </span>
              {!isStickerMode ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-[#EAEAE7] bg-[#FAFAF8] px-2 py-0.5 text-[10.5px] font-medium text-[#666666]">
                  <Lock className="h-3 w-3" />
                  Identifier locked
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full border border-[#EAEAE7] bg-[#FAFAF8] px-2 py-0.5 text-[10.5px] font-medium text-[#666666]">
                  12 Editable Sticker Fields
                </span>
              )}
              {isAdmin ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-[#CBE7D5] bg-[#EAF5EE] px-2 py-0.5 text-[10.5px] font-medium text-[#16834A]">
                  <ShieldCheck className="h-3 w-3" />
                  SUPER_ADMIN edit access
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full border border-[#F3DFAB] bg-[#FEF9EC] px-2 py-0.5 text-[10.5px] font-medium text-[#926200]">
                  Read-only (Employee)
                </span>
              )}
            </div>
            <h2 className="mt-1.5 truncate text-base font-semibold text-[#171717]">
              {isStickerMode ? "Edit Sticker Metadata" : entityTitle}
            </h2>
            <p className="text-xs text-[#666666]">
              {isStickerMode
                ? "Updates sticker metadata in PostgreSQL without modifying the original uploaded Word (.docx) file."
                : "Updates canonical master_products compliance fields. Manually edited values take precedence over CSV reimports."}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close edit modal"
            className="rounded-lg p-1.5 text-[#666666] hover:bg-[#F5F5F2]"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSave} className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {!isAdmin && (
            <div className="flex items-start gap-2 rounded-xl border border-[#F3DFAB] bg-[#FEF9EC] px-3.5 py-2.5 text-xs text-[#926200]">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                You are in read-only mode. Editing Master Product or Sticker Library metadata requires an authenticated{" "}
                <code className="font-mono font-semibold">super_admin</code> account.
              </span>
            </div>
          )}

          {loading && (
            <div className="flex items-center gap-2 text-xs text-[#666666]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading saved metadata &amp; audit trail...
            </div>
          )}

          {formError && (
            <div className="flex items-start justify-between gap-3 rounded-xl border border-[#F6C8C8] bg-[#FDECEC] px-3.5 py-2.5 text-xs text-[#B93838]">
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{formError}</span>
              </div>
              {staleConflict && (
                <button
                  type="button"
                  onClick={() => {
                    setLoading(true);
                    setFormError(null);
                    setStaleConflict(false);
                    setReloadSeq((n) => n + 1);
                  }}
                  className="shrink-0 rounded-lg border border-[#F6C8C8] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#B93838] hover:bg-[#FFF5F5]"
                >
                  Refresh latest data
                </button>
              )}
            </div>
          )}

          {successMessage && (
            <div className="flex items-start gap-2 rounded-xl border border-[#CBE7D5] bg-[#EAF5EE] px-3.5 py-2.5 text-xs text-[#16834A]">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{successMessage}</span>
            </div>
          )}

          {isStickerMode ? (
            <div className="space-y-5">
              {STICKER_SECTIONS.map((section) => {
                const sectionFields = STICKER_METADATA_FIELD_DEFS.filter(
                  (f) => f.section === section
                );
                return (
                  <div
                    key={section}
                    className="rounded-xl border border-[#EAEAE7] bg-[#FAFAF8]/60 p-4"
                  >
                    <h3 className="mb-3 text-xs font-semibold tracking-wide text-[#171717] uppercase">
                      {STICKER_METADATA_SECTION_LABELS[section]}
                    </h3>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      {sectionFields.map((def) => {
                        const originalVal = originalExtracted?.[def.key];
                        const isFullWidth =
                          def.inputType === "textarea" ||
                          def.key === "productName" ||
                          def.key === "complianceCategory";
                        return (
                          <div
                            key={def.key}
                            className={isFullWidth ? "sm:col-span-2" : ""}
                          >
                            <label
                              htmlFor={`sticker-meta-${def.key}`}
                              className="flex items-center justify-between text-xs font-medium text-[#171717]"
                            >
                              <span>
                                {def.label}
                                {def.required && (
                                  <span className="ml-1 text-[#DC4545]">*</span>
                                )}
                              </span>
                            </label>
                            {def.inputType === "textarea" ? (
                              <textarea
                                id={`sticker-meta-${def.key}`}
                                rows={3}
                                readOnly={!isAdmin}
                                disabled={!isAdmin || saving}
                                value={form[def.key] ?? ""}
                                onChange={(e) => updateInput(def.key, e.target.value)}
                                placeholder={def.placeholder}
                                className={[
                                  "mt-1 w-full rounded-xl border px-3 py-2 text-xs text-[#171717] outline-none transition-colors",
                                  !isAdmin
                                    ? "border-[#EAEAE7] bg-[#F5F5F2] text-[#666666]"
                                    : fieldErrors[def.key]
                                      ? "border-[#D9534F] bg-[#FDECEC]/30 focus:border-[#B93838]"
                                      : "border-[#DCDCD7] bg-white focus:border-[#171717]",
                                ].join(" ")}
                              />
                            ) : (
                              <input
                                id={`sticker-meta-${def.key}`}
                                type={def.inputType === "number" ? "number" : "text"}
                                step={def.inputType === "number" ? "0.01" : undefined}
                                min={def.inputType === "number" ? "0.01" : undefined}
                                readOnly={!isAdmin}
                                disabled={!isAdmin || saving}
                                value={form[def.key] ?? ""}
                                onChange={(e) => updateInput(def.key, e.target.value)}
                                placeholder={def.placeholder}
                                className={[
                                  "mt-1 w-full rounded-xl border px-3 py-2 text-sm text-[#171717] outline-none transition-colors",
                                  def.key === "stickerIdentifier" ||
                                    def.key === "cmlNumber" ||
                                    def.key === "isStandard"
                                    ? "font-mono"
                                    : "",
                                  def.inputType === "number" ? "tabular-nums" : "",
                                  !isAdmin
                                    ? "border-[#EAEAE7] bg-[#F5F5F2] text-[#666666]"
                                    : fieldErrors[def.key]
                                      ? "border-[#D9534F] bg-[#FDECEC]/30 focus:border-[#B93838]"
                                      : "border-[#DCDCD7] bg-white focus:border-[#171717]",
                                ].join(" ")}
                              />
                            )}
                            {fieldErrors[def.key] ? (
                              <p className="mt-1 text-[11px] text-[#B93838]">
                                {fieldErrors[def.key]}
                              </p>
                            ) : (
                              <p className="mt-1 text-[11px] text-[#929292]">
                                {def.helpText}
                                {originalVal !== undefined &&
                                  originalVal !== null &&
                                  String(originalVal) !== (form[def.key] ?? "")
                                  ? ` (Original DOCX: "${String(originalVal)}")`
                                  : ""}
                              </p>
                            )}

                            {def.key === "stickerIdentifier" && identifierChanged && isAdmin && (
                              <div className="mt-2 rounded-xl border border-[#F3DFAB] bg-[#FEF9EC] p-3 text-xs text-[#7D5606]">
                                <div className="flex items-start gap-2">
                                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#D99A16]" />
                                  <div>
                                    <p className="font-semibold">
                                      Changing Sticker Identifier affects product matching
                                    </p>
                                    <p className="mt-0.5 text-[11px]">
                                      Updating from{" "}
                                      <code className="font-mono font-semibold">{savedIdentifier}</code>{" "}
                                      to{" "}
                                      <code className="font-mono font-semibold">
                                        {form.stickerIdentifier.trim().toUpperCase()}
                                      </code>{" "}
                                      updates future SKU candidate matching and this sticker&apos;s family key.
                                      Product SKUs and original DOCX binaries remain unchanged.
                                    </p>
                                    <label className="mt-2 flex items-center gap-2 font-medium text-[#171717]">
                                      <input
                                        type="checkbox"
                                        checked={confirmIdentifierChange}
                                        onChange={(e) => setConfirmIdentifierChange(e.target.checked)}
                                        className="h-3.5 w-3.5 rounded border-[#DCDCD7]"
                                      />
                                      I understand and confirm changing this Sticker Identifier
                                    </label>
                                  </div>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}

              {/* Extended Label & Source Fields */}
              <div className="space-y-3 rounded-xl border border-[#EAEAE7] bg-[#FAFAF8]/60 p-4">
                <p className="text-[11px] font-semibold tracking-wider text-[#666666] uppercase">
                  Manufacturer, Variant &amp; Label Details
                </p>
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                  {[
                    { key: "colorVariant", label: "Colour", placeholder: "e.g. Charcoal Black" },
                    { key: "sizeVariant", label: "Size Variant", placeholder: "e.g. 3 UK" },
                    { key: "manufacturerName", label: "Name of the Manufacturer", placeholder: "e.g. Comfort Footwear" },
                    { key: "manufacturingMonthYear", label: "Month / Year of Manufacturing", placeholder: "e.g. Nov-26 (FR-CCASS-1126)" },
                    { key: "countryOfOrigin", label: "Country of Origin", placeholder: "e.g. India" },
                    { key: "bisCertificationUrl", label: "BIS Certification Website", placeholder: "e.g. www.bis.gov.in" },
                  ].map((field) => (
                    <div key={field.key}>
                      <label htmlFor={`sticker-ext-${field.key}`} className="text-xs font-medium text-[#171717]">
                        {field.label}
                      </label>
                      <input
                        id={`sticker-ext-${field.key}`}
                        type="text"
                        readOnly={!isAdmin}
                        disabled={!isAdmin || saving}
                        value={form[field.key] ?? ""}
                        onChange={(e) => updateInput(field.key, e.target.value)}
                        placeholder={field.placeholder}
                        className="mt-1 w-full rounded-xl border border-[#DCDCD7] bg-white px-3 py-2 text-sm text-[#171717] outline-none focus:border-[#171717] disabled:bg-[#F5F5F2] disabled:text-[#666666]"
                      />
                      {fieldErrors[field.key] && (
                        <p className="mt-1 text-[11px] text-[#B93838]">{fieldErrors[field.key]}</p>
                      )}
                    </div>
                  ))}
                  <div>
                    <label htmlFor="sticker-ext-defaultPrintCopies" className="text-xs font-medium text-[#171717]">
                      Default Print Copies / Page
                    </label>
                    <input
                      id="sticker-ext-defaultPrintCopies"
                      type="number"
                      min={1}
                      max={100}
                      readOnly={!isAdmin}
                      disabled={!isAdmin || saving}
                      value={form.defaultPrintCopies ?? "2"}
                      onChange={(e) => updateInput("defaultPrintCopies", e.target.value)}
                      className="mt-1 w-full rounded-xl border border-[#DCDCD7] bg-white px-3 py-2 text-sm text-[#171717] tabular-nums outline-none focus:border-[#171717] disabled:bg-[#F5F5F2]"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label htmlFor="sticker-ext-packagedBy" className="text-xs font-medium text-[#171717]">
                      Packaged and Marketed by (Company &amp; Address)
                    </label>
                    <textarea
                      id="sticker-ext-packagedBy"
                      rows={2}
                      readOnly={!isAdmin}
                      disabled={!isAdmin || saving}
                      value={form.packagedBy ?? ""}
                      onChange={(e) => updateInput("packagedBy", e.target.value)}
                      placeholder="Arcatron Mobility Pvt Ltd..."
                      className="mt-1 w-full rounded-xl border border-[#DCDCD7] bg-white px-3 py-2 text-sm text-[#171717] outline-none focus:border-[#171717] disabled:bg-[#F5F5F2]"
                    />
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {COMPLIANCE_ATTRIBUTE_DEFS.map((def) => {
                const isManuallyProtected = manualEditedFields.includes(def.key);
                return (
                  <div
                    key={def.key}
                    className={def.key === "complianceCategory" ? "sm:col-span-2" : ""}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor={`compliance-${def.key}`}
                        className="text-xs font-medium text-[#171717]"
                      >
                        {def.label}
                      </label>
                      {isManuallyProtected && (
                        <span className="rounded bg-[#EAF5EE] px-1.5 py-0.5 text-[10px] font-medium text-[#16834A]">
                          Protected from CSV overwrite
                        </span>
                      )}
                    </div>
                    <input
                      id={`compliance-${def.key}`}
                      type="text"
                      readOnly={!isAdmin}
                      disabled={!isAdmin || saving}
                      value={form[def.key] ?? ""}
                      onChange={(e) => updateInput(def.key, e.target.value)}
                      placeholder={def.placeholder}
                      className={[
                        "mt-1 w-full rounded-xl border px-3 py-2 text-sm text-[#171717] outline-none transition-colors",
                        def.key === "cmlNumber" || def.key === "isStandard" ? "font-mono" : "",
                        !isAdmin
                          ? "border-[#EAEAE7] bg-[#F5F5F2] text-[#666666]"
                          : fieldErrors[def.key]
                            ? "border-[#D9534F] bg-[#FDECEC]/30 focus:border-[#B93838]"
                            : "border-[#DCDCD7] bg-white focus:border-[#171717]",
                      ].join(" ")}
                    />
                    {fieldErrors[def.key] ? (
                      <p className="mt-1 text-[11px] text-[#B93838]">{fieldErrors[def.key]}</p>
                    ) : (
                      <p className="mt-1 text-[11px] text-[#929292]">{def.helpText}</p>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Audit history */}
          {history.length > 0 && (
            <div className="rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] p-3.5">
              <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-[#171717]">
                <History className="h-3.5 w-3.5 text-[#666666]" />
                Metadata Edit History
              </div>
              <div className="max-h-40 space-y-2 overflow-y-auto pr-1">
                {history.map((entry) => (
                  <div
                    key={entry.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#EAEAE7] bg-white px-2.5 py-1.5 text-[11px]"
                  >
                    <div>
                      <span className="font-mono font-semibold text-[#171717]">
                        {entry.fieldName}
                      </span>
                      <span className="text-[#666666]">
                        : {entry.oldValue ?? "NA"} → {entry.newValue ?? "NA"}
                      </span>
                      <span className="ml-1.5 rounded bg-[#F5F5F2] px-1.5 py-0.5 text-[10px] text-[#666666]">
                        {entry.source}
                      </span>
                    </div>
                    <span className="text-[10.5px] text-[#929292]">
                      {entry.editedByName} · {formatDateTime(entry.editedAt)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Footer */}
          <div className="flex items-center justify-end gap-2.5 border-t border-[#EAEAE7] pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-[#DCDCD7] bg-white px-4 py-2 text-xs font-medium text-[#171717] hover:bg-[#F5F5F2]"
            >
              {isAdmin ? "Cancel" : "Close"}
            </button>
            {isAdmin && (
              <button
                type="submit"
                disabled={saving || loading}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#171717] px-4 py-2 text-xs font-semibold text-white hover:bg-[#2E2E2E] disabled:opacity-45"
              >
                {saving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                Save Changes
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
