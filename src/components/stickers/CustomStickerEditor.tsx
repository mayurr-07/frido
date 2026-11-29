"use client";

/**
 * CustomStickerEditor — create or edit a custom sticker template with
 * Master Product SKU binding, configurable master-attribute or custom static-text
 * fields, explicit missing-field indicators, and live scaled preview.
 */

import React, { useCallback, useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Loader2,
  Package,
  Plus,
  Printer,
  Save,
  Search,
  Trash2,
  Type,
  X,
} from "lucide-react";
import { PrintPortal } from "@/components/shared/PrintPortal";
import { usePrintTrigger } from "@/lib/usePrintTrigger";
import {
  getMasterSourceOptions,
  MASTER_SOURCE_ATTRIBUTES,
  parsePositiveMrp,
  reorderTemplateField,
  resolveTemplateFieldDisplay,
  type BoundMasterProduct,
  type CustomTemplateField,
} from "@/lib/customSticker";

export type TemplateField = CustomTemplateField & { order?: number };

export interface TemplateLayout {
  widthMm: number;
  heightMm: number;
  sampleSku?: string;
}

interface CustomStickerTemplate {
  id?: string;
  name: string;
  layoutConfig: TemplateLayout;
  fieldConfig: Record<string, Omit<TemplateField, "fieldKey">>;
}

const DEFAULT_LAYOUT: TemplateLayout = { widthMm: 60, heightMm: 40 };

const PALETTE_FIELDS: Array<{ key: string; label: string }> = [
  ...MASTER_SOURCE_ATTRIBUTES,
  { key: "netQuantity", label: "Net Quantity (Static/Custom)" },
  { key: "batchNumber", label: "Batch Number" },
  { key: "mfgMonthYear", label: "Mfg. Month/Year" },
  { key: "customerCare", label: "Customer Care" },
  { key: "countryOfOrigin", label: "Country of Origin" },
];

interface Props {
  initial?: CustomStickerTemplate;
  onSaved?: (template: CustomStickerTemplate & { id: string }) => void;
  onCancel?: () => void;
}

export function CustomStickerEditor({ initial, onSaved, onCancel }: Props) {
  const triggerPrint = usePrintTrigger();
  const [name, setName] = useState(initial?.name ?? "New Template");
  const [layout, setLayout] = useState<TemplateLayout>(initial?.layoutConfig ?? DEFAULT_LAYOUT);
  const [fields, setFields] = useState<TemplateField[]>(() => {
    const cfg = initial?.fieldConfig ?? {};
    return Object.entries(cfg)
      .map(([fieldKey, v], idx) => ({
        fieldKey,
        sourceType: v.sourceType ?? "master",
        sourceKey: v.sourceKey ?? fieldKey,
        order: typeof (v as TemplateField).order === "number" ? (v as TemplateField).order : idx,
        ...v,
      }))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedField, setSelectedField] = useState<string | null>(null);

  // Master Product / SKU binding state
  const [skuQuery, setSkuQuery] = useState(initial?.layoutConfig?.sampleSku ?? "");
  const [skuValidating, setSkuValidating] = useState(false);
  const [skuError, setSkuError] = useState<string | null>(null);
  const [boundProduct, setBoundProduct] = useState<BoundMasterProduct | null>(null);

  const handleLoadSku = useCallback(async () => {
    const trimmed = skuQuery.trim().toUpperCase();
    if (!trimmed) return;
    setSkuValidating(true);
    setSkuError(null);
    try {
      const res = await fetch(`/api/products/validate?sku=${encodeURIComponent(trimmed)}`);
      if (!res.ok) throw new Error(`Validation failed (${res.status})`);
      const data = (await res.json()) as { valid: boolean; product: BoundMasterProduct | null };
      if (!data.valid || !data.product) {
        setBoundProduct(null);
        setSkuError(`SKU "${trimmed}" was not found in master_products.`);
        return;
      }
      setSkuQuery(data.product.productCode);
      setBoundProduct(data.product);
      setLayout((l) => ({ ...l, sampleSku: data.product!.productCode }));
    } catch (err) {
      setSkuError(err instanceof Error ? err.message : "Failed to load SKU");
    } finally {
      setSkuValidating(false);
    }
  }, [skuQuery]);

  const handleClearSku = useCallback(() => {
    setBoundProduct(null);
    setSkuQuery("");
    setSkuError(null);
    setLayout((l) => {
      const next = { ...l };
      delete next.sampleSku;
      return next;
    });
  }, []);

  const addMasterField = useCallback(
    (key: string) => {
      if (fields.some((f) => f.fieldKey === key)) {
        setSelectedField(key);
        return;
      }
      const def = PALETTE_FIELDS.find((f) => f.key === key);
      const isDefaultStatic = ["netQuantity", "batchNumber", "mfgMonthYear", "customerCare", "countryOfOrigin"].includes(key);
      setFields((prev) => [
        ...prev,
        {
          fieldKey: key,
          label: def?.label ?? key,
          sourceType: isDefaultStatic ? "static" : "master",
          sourceKey: key,
          staticText: "",
          visible: true,
          required: false,
          x: 6,
          y: Math.min(85, 8 + prev.length * 14),
          fontSize: 10,
          fontWeight: "normal",
          align: "left",
        },
      ]);
      setSelectedField(key);
    },
    [fields]
  );

  const addStaticTextField = useCallback(() => {
    const key = `customText_${Date.now().toString(36)}`;
    setFields((prev) => [
      ...prev,
      {
        fieldKey: key,
        label: "Custom Text",
        sourceType: "static",
        staticText: "MRP (Incl. of all taxes)",
        visible: true,
        required: false,
        x: 6,
        y: Math.min(85, 8 + prev.length * 14),
        fontSize: 10,
        fontWeight: "normal",
        align: "left",
      },
    ]);
    setSelectedField(key);
  }, []);

  const updateField = useCallback((key: string, patch: Partial<TemplateField>) => {
    setFields((prev) => prev.map((f) => (f.fieldKey === key ? { ...f, ...patch } : f)));
  }, []);

  const removeField = useCallback((key: string) => {
    setFields((prev) => prev.filter((f) => f.fieldKey !== key));
    setSelectedField(null);
  }, []);

  const moveField = useCallback((key: string, direction: "up" | "down") => {
    setFields((prev) => reorderTemplateField(prev, key, direction) as TemplateField[]);
  }, []);

  const handleSave = useCallback(async () => {
    if (!name.trim()) {
      setError("Template name is required.");
      return;
    }
    setSaving(true);
    setError(null);

    const fieldConfig: Record<string, Omit<TemplateField, "fieldKey">> = {};
    fields.forEach((f, idx) => {
      const { fieldKey, ...rest } = f;
      fieldConfig[fieldKey] = { ...rest, order: idx };
    });

    const body: Omit<CustomStickerTemplate, "id"> = {
      name: name.trim(),
      layoutConfig: layout,
      fieldConfig,
    };

    try {
      const url = initial?.id
        ? `/api/stickers/custom/${initial.id}`
        : "/api/stickers/custom";
      const method = initial?.id ? "PUT" : "POST";
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const err = (await res.json()) as { error?: string };
        throw new Error(err.error ?? `Server error ${res.status}`);
      }
      const data = (await res.json()) as { template: CustomStickerTemplate & { id: string } };
      onSaved?.(data.template);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  }, [name, layout, fields, initial, onSaved]);

  const sel = selectedField ? fields.find((f) => f.fieldKey === selectedField) ?? null : null;
  const sourceOptions = useMemo(() => getMasterSourceOptions(boundProduct), [boundProduct]);
  const missingConfiguredFields = useMemo(() => {
    if (!boundProduct) return [];
    return fields
      .map((f) => ({ field: f, display: resolveTemplateFieldDisplay(f, boundProduct) }))
      .filter((item) => item.display.isMissing);
  }, [fields, boundProduct]);

  const previewScale = 3.5;

  return (
    <div className="flex flex-col gap-5">
      {/* Name + dimensions */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="sm:col-span-1">
          <label className="mb-1 block text-xs font-medium text-[#444]">Template Name</label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full rounded-[9px] border border-[#DCDCD7] px-3.5 py-2.5 text-sm text-[#171717] outline-none focus:border-[#171717]"
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-[#444]">Width (mm)</label>
          <input
            type="number"
            min={20}
            max={200}
            value={layout.widthMm}
            onChange={(e) => setLayout((l) => ({ ...l, widthMm: Number(e.target.value) }))}
            className="w-full rounded-[9px] border border-[#DCDCD7] px-3.5 py-2.5 text-sm text-[#171717] outline-none focus:border-[#171717]"
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-[#444]">Height (mm)</label>
          <input
            type="number"
            min={15}
            max={200}
            value={layout.heightMm}
            onChange={(e) => setLayout((l) => ({ ...l, heightMm: Number(e.target.value) }))}
            className="w-full rounded-[9px] border border-[#DCDCD7] px-3.5 py-2.5 text-sm text-[#171717] outline-none focus:border-[#171717]"
          />
        </div>
      </div>

      {/* Master Product / SKU Binding Bar */}
      <div className="rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Package className="h-4 w-4 text-[#171717]" />
            <div>
              <p className="text-xs font-semibold text-[#171717]">
                Bind Master Product SKU (Live Data Preview)
              </p>
              <p className="text-[11px] text-[#666666]">
                Populates only the fields configured in this template from master_products. Missing fields are flagged explicitly.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="text"
              value={skuQuery}
              onChange={(e) => {
                setSkuQuery(e.target.value);
                if (skuError) setSkuError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleLoadSku();
              }}
              placeholder="Enter SKU e.g. FR-UCCP-W1"
              aria-label="Master product SKU for preview"
              className="w-48 rounded-lg border border-[#DCDCD7] bg-white px-3 py-1.5 font-mono text-xs text-[#171717] outline-none focus:border-[#171717]"
            />
            <button
              type="button"
              onClick={() => void handleLoadSku()}
              disabled={skuValidating || !skuQuery.trim()}
              className="inline-flex items-center gap-1 rounded-lg bg-[#171717] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#333] disabled:opacity-40"
            >
              {skuValidating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Search className="h-3.5 w-3.5" />
              )}
              Load SKU
            </button>
            {boundProduct && (
              <button
                type="button"
                onClick={handleClearSku}
                className="rounded-lg border border-[#DCDCD7] bg-white p-1.5 text-[#666666] hover:bg-[#F5F5F2]"
                title="Clear bound SKU"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {skuError && (
          <div className="mt-2.5 flex items-center gap-1.5 rounded-lg border border-[#F6C8C8] bg-[#FDECEC] px-3 py-1.5 text-xs text-[#B93838]">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span>{skuError}</span>
          </div>
        )}

        {boundProduct && (
          <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-lg border border-[#CBE7D5] bg-[#EAF5EE] px-3 py-1.5 text-xs text-[#16834A]">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            <span className="font-mono font-semibold">{boundProduct.productCode}</span>
            <span>· {boundProduct.name}</span>
            {parsePositiveMrp(boundProduct.mrp) !== null ? (
              <span className="font-semibold">
                · ₹{Number(parsePositiveMrp(boundProduct.mrp)).toLocaleString("en-IN")}
              </span>
            ) : (
              <span className="font-semibold text-[#926200]">· MRP missing/invalid</span>
            )}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        {/* Field palette */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold text-[#444]">Add Fields</p>
            <button
              type="button"
              onClick={addStaticTextField}
              className="inline-flex items-center gap-1 rounded-md border border-[#DCDCD7] bg-white px-2 py-1 text-[11px] font-medium text-[#171717] hover:bg-[#F5F5F2]"
            >
              <Type className="h-3 w-3" />
              + Static Text
            </button>
          </div>
          <div className="max-h-72 overflow-y-auto space-y-1 rounded-xl border border-[#EAEAE7] p-2">
            {PALETTE_FIELDS.map((f) => {
              const added = fields.some((x) => x.fieldKey === f.key);
              return (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => addMasterField(f.key)}
                  className={[
                    "flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs transition-colors",
                    added
                      ? "bg-[#EAF5EE] text-[#16834A]"
                      : "hover:bg-[#F5F5F2] text-[#444]",
                  ].join(" ")}
                >
                  <span>{f.label}</span>
                  {!added && <Plus className="h-3.5 w-3.5 text-[#AAAAAA]" />}
                </button>
              );
            })}
          </div>

          {fields.length > 0 && (
            <div className="mt-3 space-y-1.5">
              <p className="text-xs font-semibold text-[#444]">Field Order ({fields.length})</p>
              <div className="max-h-48 overflow-y-auto space-y-1 rounded-xl border border-[#EAEAE7] p-2">
                {fields.map((f, idx) => (
                  <div
                    key={f.fieldKey}
                    className={[
                      "flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs",
                      selectedField === f.fieldKey ? "bg-[#FEF9EC]" : "bg-[#FAFAF8]",
                    ].join(" ")}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedField(f.fieldKey)}
                      className="min-w-0 flex-1 truncate text-left font-medium text-[#171717]"
                    >
                      {idx + 1}. {f.label}
                    </button>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => moveField(f.fieldKey, "up")}
                        aria-label={`Move ${f.label} up`}
                        className="rounded border border-[#DCDCD7] bg-white p-1 text-[#555] hover:bg-[#F5F5F2] disabled:opacity-30"
                      >
                        <ArrowUp className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === fields.length - 1}
                        onClick={() => moveField(f.fieldKey, "down")}
                        aria-label={`Move ${f.label} down`}
                        className="rounded border border-[#DCDCD7] bg-white p-1 text-[#555] hover:bg-[#F5F5F2] disabled:opacity-30"
                      >
                        <ArrowDown className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Live preview */}
        <div className="flex flex-col gap-2">
          <p className="text-xs font-semibold text-[#444]">
            Live Preview {boundProduct ? `(${boundProduct.productCode})` : "(Template Mode)"}
          </p>
          <div
            className="relative overflow-hidden rounded-lg border border-[#DCDCD7] bg-white shadow-sm"
            style={{
              width: layout.widthMm * previewScale,
              height: layout.heightMm * previewScale,
            }}
          >
            {fields
              .filter((f) => f.visible !== false)
              .map((f) => {
                const display = resolveTemplateFieldDisplay(f, boundProduct);
                return (
                  <div
                    key={f.fieldKey}
                    onClick={() => setSelectedField(f.fieldKey)}
                    title={display.missingReason}
                    className={[
                      "absolute cursor-pointer select-none rounded px-1 transition-colors",
                      display.isMissing
                        ? "border border-[#F3DFAB] bg-[#FEF9EC] text-[#926200]"
                        : display.isUnbound
                        ? "text-[#666666] italic"
                        : "text-[#171717]",
                      selectedField === f.fieldKey
                        ? "ring-2 ring-[#FCD10C]"
                        : "hover:bg-[#F5F5F2]",
                    ].join(" ")}
                    style={{
                      left: `${f.x}%`,
                      top: `${f.y}%`,
                      fontSize: f.fontSize * previewScale * 0.36,
                      fontWeight:
                        f.fontWeight === "bold"
                          ? 700
                          : f.fontWeight === "semibold"
                          ? 600
                          : 400,
                      textAlign: f.align,
                      whiteSpace: "nowrap",
                    }}
                  >
                    {display.text}
                  </div>
                );
              })}
          </div>
          <p className="text-[10px] text-[#AAAAAA]">
            {layout.widthMm}mm × {layout.heightMm}mm · Click a field to configure its source & position
          </p>

          {missingConfiguredFields.length > 0 && (
            <div className="rounded-lg border border-[#F3DFAB] bg-[#FEF9EC] px-3 py-2 text-[11px] text-[#926200]">
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                Missing field(s) on {boundProduct?.productCode}:
              </div>
              <ul className="mt-1 list-disc pl-4">
                {missingConfiguredFields.map(({ field, display }) => (
                  <li key={field.fieldKey}>
                    {field.label} ({display.missingReason})
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {/* Field editor */}
        <div className="space-y-3">
          <p className="text-xs font-semibold text-[#444]">
            {sel ? `Edit: ${sel.label}` : "Select a field"}
          </p>
          {sel ? (
            <div className="space-y-3 rounded-xl border border-[#EAEAE7] p-4">
              <div>
                <label className="mb-1 block text-[11px] text-[#666]">Display Label</label>
                <input
                  type="text"
                  value={sel.label}
                  onChange={(e) => updateField(sel.fieldKey, { label: e.target.value })}
                  className="w-full rounded-lg border border-[#DCDCD7] px-2.5 py-1.5 text-xs focus:border-[#171717] outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] text-[#666]">Value Source</label>
                <select
                  value={sel.sourceType ?? "master"}
                  onChange={(e) =>
                    updateField(sel.fieldKey, {
                      sourceType: e.target.value as "master" | "static",
                    })
                  }
                  className="w-full rounded-lg border border-[#DCDCD7] px-2.5 py-1.5 text-xs focus:border-[#171717] outline-none"
                >
                  <option value="master">Master Product Attribute</option>
                  <option value="static">Custom Static Text</option>
                </select>
              </div>

              {(sel.sourceType ?? "master") === "master" ? (
                <div>
                  <label className="mb-1 block text-[11px] text-[#666]">
                    Master Product Source Field
                  </label>
                  <select
                    value={sel.sourceKey ?? sel.fieldKey}
                    onChange={(e) => updateField(sel.fieldKey, { sourceKey: e.target.value })}
                    className="w-full rounded-lg border border-[#DCDCD7] px-2.5 py-1.5 text-xs focus:border-[#171717] outline-none"
                  >
                    {sourceOptions.map((opt) => (
                      <option key={opt.key} value={opt.key}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div>
                  <label className="mb-1 block text-[11px] text-[#666]">Static Text</label>
                  <input
                    type="text"
                    value={sel.staticText ?? ""}
                    onChange={(e) => updateField(sel.fieldKey, { staticText: e.target.value })}
                    placeholder="Enter fixed label text"
                    className="w-full rounded-lg border border-[#DCDCD7] px-2.5 py-1.5 text-xs focus:border-[#171717] outline-none"
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] text-[#666]">X Position (%)</label>
                  <input
                    type="number"
                    min={0}
                    max={95}
                    value={sel.x}
                    onChange={(e) => updateField(sel.fieldKey, { x: Number(e.target.value) })}
                    className="w-full rounded-lg border border-[#DCDCD7] px-2.5 py-1.5 text-xs focus:border-[#171717] outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[#666]">Y Position (%)</label>
                  <input
                    type="number"
                    min={0}
                    max={95}
                    value={sel.y}
                    onChange={(e) => updateField(sel.fieldKey, { y: Number(e.target.value) })}
                    className="w-full rounded-lg border border-[#DCDCD7] px-2.5 py-1.5 text-xs focus:border-[#171717] outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] text-[#666]">Font Size (pt)</label>
                  <input
                    type="number"
                    min={6}
                    max={36}
                    value={sel.fontSize}
                    onChange={(e) => updateField(sel.fieldKey, { fontSize: Number(e.target.value) })}
                    className="w-full rounded-lg border border-[#DCDCD7] px-2.5 py-1.5 text-xs focus:border-[#171717] outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[#666]">Weight</label>
                  <select
                    value={sel.fontWeight}
                    onChange={(e) =>
                      updateField(sel.fieldKey, {
                        fontWeight: e.target.value as TemplateField["fontWeight"],
                      })
                    }
                    className="w-full rounded-lg border border-[#DCDCD7] px-2.5 py-1.5 text-xs focus:border-[#171717] outline-none"
                  >
                    <option value="normal">Normal</option>
                    <option value="semibold">Semibold</option>
                    <option value="bold">Bold</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[11px] text-[#666]">Alignment</label>
                <div className="flex gap-1">
                  {(["left", "center", "right"] as const).map((a) => {
                    const Icon = a === "left" ? AlignLeft : a === "center" ? AlignCenter : AlignRight;
                    return (
                      <button
                        key={a}
                        type="button"
                        onClick={() => updateField(sel.fieldKey, { align: a })}
                        className={[
                          "flex h-8 w-8 items-center justify-center rounded-lg border text-xs transition-colors",
                          sel.align === a
                            ? "border-[#171717] bg-[#171717] text-white"
                            : "border-[#DCDCD7] bg-white text-[#666666] hover:border-[#999]",
                        ].join(" ")}
                      >
                        <Icon className="h-3.5 w-3.5" />
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 pt-1">
                <label className="flex items-center gap-1.5 text-[11px] font-medium text-[#171717]">
                  <input
                    type="checkbox"
                    checked={sel.visible !== false}
                    onChange={(e) => updateField(sel.fieldKey, { visible: e.target.checked })}
                    className="h-3.5 w-3.5 rounded border-[#DCDCD7]"
                  />
                  Visible on sticker
                </label>
                <label className="flex items-center gap-1.5 text-[11px] font-medium text-[#171717]">
                  <input
                    type="checkbox"
                    checked={Boolean(sel.required)}
                    onChange={(e) => updateField(sel.fieldKey, { required: e.target.checked })}
                    className="h-3.5 w-3.5 rounded border-[#DCDCD7]"
                  />
                  Required field
                </label>
              </div>

              <button
                type="button"
                onClick={() => removeField(sel.fieldKey)}
                className="inline-flex items-center gap-1.5 text-xs text-[#B93838] hover:underline"
              >
                <Trash2 className="h-3 w-3" />
                Remove field
              </button>
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-[#DCDCD7] p-4 text-center text-xs text-[#AAAAAA]">
              Click a field in the preview or add one from the palette.
            </div>
          )}
        </div>
      </div>

      {/* Error */}
      {error && (
        <p className="rounded-lg border border-[#F6C8C8] bg-[#FDECEC] px-3 py-2 text-xs text-[#B93838]">
          {error}
        </p>
      )}

      {/* Actions */}
      <div className="flex flex-wrap items-center justify-end gap-2.5">
        <button
          type="button"
          onClick={triggerPrint}
          className="inline-flex items-center gap-1.5 rounded-[9px] border border-[#DCDCD7] bg-white px-4 py-2.5 text-sm font-medium text-[#171717] hover:bg-[#F5F5F2]"
        >
          <Printer className="h-4 w-4" />
          Print Sticker
        </button>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="rounded-[9px] border border-[#DCDCD7] bg-white px-4 py-2.5 text-sm font-medium text-[#171717] hover:bg-[#F5F5F2]"
          >
            Cancel
          </button>
        )}
        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={saving}
          className="inline-flex items-center gap-2 rounded-[9px] bg-[#171717] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#333] disabled:opacity-40"
        >
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
          {initial?.id ? "Save Changes" : "Create Template"}
        </button>
      </div>

      <PrintPortal>
        <div
          className="sticker-print-card relative overflow-hidden rounded-lg border border-[#171717] bg-white"
          style={{
            width: `${layout.widthMm}mm`,
            height: `${layout.heightMm}mm`,
          }}
        >
          {fields
            .filter((f) => f.visible !== false)
            .map((f) => {
              const display = resolveTemplateFieldDisplay(f, boundProduct);
            return (
              <div
                key={`print-${f.fieldKey}`}
                style={{
                  position: "absolute",
                  left: `${f.x}%`,
                  top: `${f.y}%`,
                  fontSize: `${f.fontSize}pt`,
                  fontWeight:
                    f.fontWeight === "bold"
                      ? 700
                      : f.fontWeight === "semibold"
                      ? 600
                      : 400,
                  textAlign: f.align,
                  whiteSpace: "nowrap",
                }}
              >
                {display.text}
              </div>
            );
          })}
        </div>
      </PrintPortal>
    </div>
  );
}
