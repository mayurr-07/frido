/**
 * Pure helpers for Custom Sticker Template field binding & live preview resolution.
 */

import { normalizeComplianceValue } from "@/lib/compliance";

export interface CustomTemplateField {
  fieldKey: string;
  label: string;
  sourceType?: "master" | "static";
  sourceKey?: string;
  staticText?: string;
  visible?: boolean;
  required?: boolean;
  x: number;
  y: number;
  fontSize: number;
  fontWeight: "normal" | "semibold" | "bold";
  align: "left" | "center" | "right";
  value?: string;
}

export interface BoundMasterProduct {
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
  cmlNumber?: string | null;
  isStandard?: string | null;
  complianceType?: string | null;
  complianceYear?: string | null;
  complianceCategory?: string | null;
  manualEditedFields?: string[];
  rawData?: Record<string, string>;
}

export const MASTER_SOURCE_ATTRIBUTES: Array<{ key: string; label: string }> = [
  { key: "productName", label: "Product Name" },
  { key: "productCode", label: "SKU / Product Code" },
  { key: "scanIdentifier", label: "Scan Identifier / Barcode" },
  { key: "mrp", label: "MRP (₹)" },
  { key: "color", label: "Colour" },
  { key: "size", label: "Size" },
  { key: "dimensions", label: "Dimensions (L × W × H mm)" },
  { key: "weightG", label: "Weight (g)" },
  { key: "brand", label: "Brand" },
  { key: "categoryCode", label: "Category Code" },
  { key: "catalogCategory", label: "Catalog Category" },
  { key: "type", label: "Product Type" },
  { key: "cmlNumber", label: "CML Number" },
  { key: "isStandard", label: "IS Standard" },
  { key: "complianceType", label: "Compliance Type" },
  { key: "complianceYear", label: "Year" },
  { key: "complianceCategory", label: "Category" },
];

export function getMasterSourceOptions(
  product: BoundMasterProduct | null
): Array<{ key: string; label: string }> {
  const base = [...MASTER_SOURCE_ATTRIBUTES];
  if (!product?.rawData) return base;
  const known = new Set(base.map((b) => b.key.toLowerCase()));
  for (const [k, v] of Object.entries(product.rawData)) {
    if (!v || !String(v).trim()) continue;
    if (!known.has(k.toLowerCase())) {
      base.push({ key: k, label: `${k} (CSV)` });
      known.add(k.toLowerCase());
    }
  }
  return base;
}

export function parsePositiveMrp(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  const str = String(value).trim();
  if (!str) return null;
  const cleaned = str.replace(/[₹,\s]/g, "").replace(/^rs\.?/i, "");
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function resolveMasterProductValue(
  product: BoundMasterProduct,
  sourceKey: string
): string | null {
  const raw = product.rawData ?? {};
  const str = (v: unknown): string | null => {
    if (v === null || v === undefined) return null;
    const s = String(v).trim();
    return s.length > 0 ? s : null;
  };

  if (sourceKey.toLowerCase() === "mrp" || sourceKey.toLowerCase() === "maximum retail price") {
    const validMrp =
      parsePositiveMrp(product.mrp) ??
      parsePositiveMrp(raw["MRP"] ?? raw["mrp"] ?? raw["Maximum Retail Price"]);
    return validMrp !== null ? `₹${validMrp.toLocaleString("en-IN")}` : null;
  }

  switch (sourceKey) {
    case "productCode":
      return str(product.productCode);
    case "productName":
      return str(product.name) ?? str(raw["Name"]);
    case "scanIdentifier":
    case "barcodeValue":
      return str(product.scanIdentifier) ?? str(raw["Scan Identifier"]) ?? str(product.productCode);
    case "color":
      return str(product.color) ?? str(raw["Color"]) ?? str(raw["Colour"]);
    case "size":
      return str(product.size) ?? str(raw["Size"]);
    case "brand":
      return str(product.brand) ?? str(raw["Brand"]);
    case "categoryCode":
      return str(product.categoryCode) ?? str(raw["Category Code"]);
    case "catalogCategory":
      return str(product.catalogCategory) ?? str(raw["Catalog Category Full Name"]);
    case "type":
      return str(product.type) ?? str(raw["Type"]);
    case "cmlNumber":
      return normalizeComplianceValue(product.cmlNumber ?? raw["CML Number"] ?? raw["cmlNumber"]);
    case "isStandard":
      return normalizeComplianceValue(product.isStandard ?? raw["IS Standard"] ?? raw["isStandard"]);
    case "complianceType":
      return normalizeComplianceValue(product.complianceType ?? raw["Compliance Type"] ?? raw["complianceType"]);
    case "complianceYear":
      return normalizeComplianceValue(product.complianceYear ?? raw["Year"] ?? raw["Compliance Year"] ?? raw["complianceYear"]);
    case "complianceCategory":
      return normalizeComplianceValue(product.complianceCategory ?? raw["Category"] ?? raw["Compliance Category"] ?? raw["complianceCategory"]);
    case "weightG":
      return str(product.weightG) ?? str(raw["Weight (gms)"]);
    case "dimensions": {
      const l = str(product.lengthMm) ?? str(raw["Length (mm)"]);
      const w = str(product.widthMm) ?? str(raw["Width (mm)"]);
      const h = str(product.heightMm) ?? str(raw["Height (mm)"]);
      const parts = [l, w, h].filter(Boolean);
      return parts.length >= 2 ? `${parts.join(" × ")} mm` : null;
    }
    default: {
      // Exact or case-insensitive lookup in rawData
      if (str(raw[sourceKey])) return str(raw[sourceKey]);
      const lower = sourceKey.toLowerCase();
      for (const [k, v] of Object.entries(raw)) {
        if (k.toLowerCase() === lower) return str(v);
      }
      return null;
    }
  }
}

export function resolveTemplateFieldDisplay(
  field: CustomTemplateField,
  boundProduct: BoundMasterProduct | null
): {
  text: string;
  isMissing: boolean;
  isUnbound: boolean;
  missingReason?: string;
} {
  const sourceType = field.sourceType ?? "master";
  if (sourceType === "static") {
    const txt = (field.staticText ?? "").trim();
    if (!txt) {
      return {
        text: `[Empty text: ${field.label}]`,
        isMissing: true,
        isUnbound: false,
        missingReason: "Static text is empty",
      };
    }
    return { text: txt, isMissing: false, isUnbound: false };
  }

  const effectiveSourceKey = field.sourceKey ?? field.fieldKey;
  if (!boundProduct) {
    return {
      text: `{${field.label}}`,
      isMissing: false,
      isUnbound: true,
    };
  }

  const resolved = resolveMasterProductValue(boundProduct, effectiveSourceKey);
  if (resolved === null) {
    return {
      text: `[Missing: ${field.label}]`,
      isMissing: true,
      isUnbound: false,
      missingReason: `Attribute "${effectiveSourceKey}" is not present on ${boundProduct.productCode}`,
    };
  }

  return { text: resolved, isMissing: false, isUnbound: false };
}

/**
 * Reorder a configured field cleanly up or down in the field stack / display sequence.
 */
export function reorderTemplateField(
  fields: CustomTemplateField[],
  fieldKey: string,
  direction: "up" | "down"
): CustomTemplateField[] {
  const idx = fields.findIndex((f) => f.fieldKey === fieldKey);
  if (idx === -1) return fields;
  const targetIdx = direction === "up" ? idx - 1 : idx + 1;
  if (targetIdx < 0 || targetIdx >= fields.length) return fields;
  const copy = [...fields];
  const [moved] = copy.splice(idx, 1);
  copy.splice(targetIdx, 0, moved);
  return copy;
}
