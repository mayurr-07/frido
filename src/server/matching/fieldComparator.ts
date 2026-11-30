/**
 * Deterministic Field-by-Field Comparator (Phase 6)
 *
 * Compares dynamically mapped Master Product and Sticker fields using
 * explicit, deterministic rules (no AI/LLM):
 *  - Numeric equality for MRP (mismatch -> conflict)
 *  - Unit-normalized dimensions (mm / cm / inch) with 5% manufacturing tolerance
 *  - Boundary-safe identifier prefix matching for SKU vs Sticker Identifier
 *  - Token/text normalization for Product Name, Colour, Size, Category
 *
 * Fail-closed rules:
 *  - Unreadable comparable fields block automatic confirmation (-> needs_review)
 *  - Missing required comparable fields (identifier, name, mrp, color, size, dimensions)
 *    prevent automatic confirmation (-> needs_review)
 *  - Any comparable mismatch (non-MRP) -> needs_review
 *  - MRP mismatch or conflicted sticker -> conflict
 */

import { normalizeComplianceValue } from "@/lib/compliance";
import { extractStickerBaseIdentifier, parseDimensions, compareDimensions } from "./engine";
import {
  mapProductToStickerFields,
  type MappedFieldPair,
  type MasterProductInput,
  type StickerInput,
} from "./fieldMapper";

export type FieldComparisonStatus =
  | "MATCH"
  | "MISMATCH"
  | "MISSING_IN_MASTER"
  | "MISSING_IN_STICKER"
  | "UNMAPPED"
  | "UNREADABLE"
  | "NOT_APPLICABLE";

export type FieldComparisonRow = {
  canonicalKey: string;
  label: string;
  masterSourceKey: string | null;
  masterValue: string | null;
  stickerSourceKey: string | null;
  stickerValue: string | null;
  status: FieldComparisonStatus;
  reason?: string;
};

export type ProductStickerComparisonSummary = {
  productCode: string;
  stickerId: string;
  stickerIdentifier: string;
  overallStatus: "confirmed" | "needs_review" | "conflict";
  matchCount: number;
  mismatchCount: number;
  missingCount: number;
  rows: FieldComparisonRow[];
  unmappedMasterCount: number;
  unmappedStickerCount: number;
  blockingReasons: string[];
};

export const CORE_REQUIRED_KEYS = new Set([
  "productIdentifier",
  "productName",
  "mrp",
]);

/**
 * Determine which comparison fields are mandatory for the given sticker template.
 * Core identity & price fields (productIdentifier, productName, mrp) are always
 * required; Colour, Size / Variant, and Dimensions are required only when the
 * applicable sticker template actually defines them (or lists them in requiredFields).
 */
export function getRequiredComparisonKeys(sticker: StickerInput): Set<string> {
  const keys = new Set(CORE_REQUIRED_KEYS);

  if (sticker.requiredFields && sticker.requiredFields.length > 0) {
    for (const field of sticker.requiredFields) {
      const normalized = field.trim().toLowerCase();
      if (normalized === "color" || normalized === "colour") keys.add("color");
      else if (normalized === "size" || normalized === "sizevariant") keys.add("size");
      else if (normalized === "dimensions" || normalized === "dimension") keys.add("dimensions");
      else keys.add(field.trim());
    }
    return keys;
  }

  if (
    sticker.colorVariant?.trim() ||
    sticker.extraFields?.color?.trim() ||
    sticker.extraFields?.colour?.trim()
  ) {
    keys.add("color");
  }
  if (sticker.sizeVariant?.trim() || sticker.extraFields?.size?.trim()) {
    keys.add("size");
  }
  if (sticker.dimensions?.trim() || sticker.extraFields?.dimensions?.trim()) {
    keys.add("dimensions");
  }
  if (normalizeComplianceValue(sticker.cmlNumber ?? sticker.extraFields?.cmlNumber)) {
    keys.add("cmlNumber");
  }
  if (normalizeComplianceValue(sticker.isStandard ?? sticker.extraFields?.isStandard)) {
    keys.add("isStandard");
  }
  if (normalizeComplianceValue(sticker.complianceType ?? sticker.extraFields?.complianceType)) {
    keys.add("complianceType");
  }
  if (normalizeComplianceValue(sticker.complianceYear ?? sticker.extraFields?.complianceYear)) {
    keys.add("complianceYear");
  }
  if (normalizeComplianceValue(sticker.complianceCategory ?? sticker.extraFields?.complianceCategory)) {
    keys.add("complianceCategory");
  }

  return keys;
}

const normText = (v?: string | null) =>
  (v ?? "").trim().toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

/**
 * Boundary-safe size matching: prevents "1" from matching "10 UK" or "11 UK",
 * while allowing "3" <-> "3 UK", "UK3" <-> "3 UK (35.5 EU)", "10" <-> "UK 10".
 */
export function sizesMatchBoundary(a?: string | null, b?: string | null): boolean {
  const na = normText(a);
  const nb = normText(b);
  if (!na || !nb) return false;
  if (na === nb) return true;

  const extractSizeTokens = (s: string): string[] => {
    const ukExplicit =
      s.match(/\b(\d+(?:\.\d+)?)\s*uk\b/i) ??
      s.match(/\buk\s*(\d+(?:\.\d+)?)\b/i);
    if (ukExplicit) {
      return [ukExplicit[1]];
    }
    const numOnly = s.match(/^\d+(?:\.\d+)?$/);
    if (numOnly) return [numOnly[0]];

    return Array.from(
      new Set(
        s
          .split(" ")
          .filter((part) => part && !["uk", "eu", "cm", "mm", "length", "size"].includes(part))
      )
    );
  };

  const ta = extractSizeTokens(na);
  const tb = new Set(extractSizeTokens(nb));
  return ta.some((t) => tb.has(t));
}

export const normIdentifierCode = (v?: string | null) =>
  (v ?? "").trim().toUpperCase().replace(/[\s_]+/g, "-").replace(/-+/g, "-");

/**
 * Controlled identifier boundary check.
 * Rejects partial prefix collisions such as FR-KP matching FR-KPX-1 or FR-OR matching FR-ORSP-1.
 * Allows:
 *  - Exact equality (FR-UCCP === FR-UCCP)
 *  - Hyphen boundary (FR-UCCP-W1 starts with FR-UCCP-)
 *  - Explicit numeric variant suffix directly after a letter segment (FR-ORSP-S1 starts with FR-ORSP-S + 1..3 digits)
 */
export function matchesIdentifierBoundary(candidateCode: string, baseIdentifier: string): boolean {
  const candidate = normIdentifierCode(candidateCode);
  const base = normIdentifierCode(baseIdentifier);
  if (!candidate || !base || base.length < 4) return false;
  if (candidate === base) return true;
  if (candidate.startsWith(`${base}-`)) return true;
  if (candidate.startsWith(base)) {
    const rest = candidate.slice(base.length);
    return /^\d{1,3}$/.test(rest);
  }
  return false;
}

/** Parse numeric dimensions converted into millimetres (mm) for unit-aware comparison. */
export function parseDimensionsMm(value?: string | null): number[] | null {
  if (!value) return null;
  const nums = parseDimensions(value);
  if (!nums) return null;

  const lower = value.toLowerCase();
  let multiplier = 1; // default mm (Master CSV stores mm)
  if (/(?:\d|\b)\s*(?:inch|inches|in)\b|"/.test(lower)) {
    multiplier = 25.4;
  } else if (/(?:\d|\b)\s*cm\b/.test(lower)) {
    multiplier = 10;
  }
  return nums.map((n) => Math.round(n * multiplier * 100) / 100);
}

function parseMoney(value?: string | null): number | null {
  if (!value) return null;
  const cleaned = value.replace(/[₹,\s]/g, "").replace(/^rs\.?/i, "");
  const match = cleaned.match(/-?\d+(?:\.\d+)?/);
  if (!match) return null;
  const n = Number(match[0]);
  return Number.isFinite(n) ? n : null;
}

function comparePair(
  pair: MappedFieldPair,
  product: MasterProductInput,
  requiredKeys: Set<string>
): FieldComparisonRow {
  const base: Omit<FieldComparisonRow, "status" | "reason"> = {
    canonicalKey: pair.canonicalKey,
    label: pair.label,
    masterSourceKey: pair.masterSourceKey,
    masterValue: pair.masterValue,
    stickerSourceKey: pair.stickerSourceKey,
    stickerValue: pair.stickerValue,
  };

  if (!pair.comparable) {
    return { ...base, status: "NOT_APPLICABLE", reason: "Sticker regulatory/metadata field" };
  }

  const isRequired = requiredKeys.has(pair.canonicalKey);

  if (!pair.masterValue && !pair.stickerValue) {
    return {
      ...base,
      status: isRequired ? "MISSING_IN_STICKER" : "NOT_APPLICABLE",
      reason: isRequired
        ? "Required attribute absent on both Item Master and sticker"
        : "Absent on both sides",
    };
  }
  if (!pair.masterValue && pair.stickerValue) {
    return { ...base, status: "MISSING_IN_MASTER", reason: "Not present in Item Master" };
  }
  if (pair.masterValue && !pair.stickerValue) {
    return { ...base, status: "MISSING_IN_STICKER", reason: "Not extracted on sticker reference" };
  }

  const mVal = pair.masterValue!;
  const sVal = pair.stickerValue!;

  switch (pair.canonicalKey) {
    case "productIdentifier": {
      const mCode = normIdentifierCode(mVal);
      const scanCode = normIdentifierCode(product.scanIdentifier);
      const sCode = normIdentifierCode(sVal);
      const sBase = extractStickerBaseIdentifier(sCode);

      if (mCode === sCode || (scanCode && scanCode === sCode)) {
        return { ...base, status: "MATCH", reason: "Exact identifier match" };
      }
      if (
        sBase &&
        (matchesIdentifierBoundary(mCode, sBase) ||
          (scanCode && matchesIdentifierBoundary(scanCode, sBase)))
      ) {
        return {
          ...base,
          status: "MATCH",
          reason: `SKU prefix aligns with sticker base identifier (${sBase})`,
        };
      }
      return { ...base, status: "MISMATCH", reason: `Master "${mVal}" differs from sticker "${sVal}"` };
    }

    case "mrp": {
      const mNum = parseMoney(mVal);
      const sNum = parseMoney(sVal);
      if (mNum === null || sNum === null) {
        return { ...base, status: "UNREADABLE", reason: "MRP value could not be parsed numerically" };
      }
      if (Math.abs(mNum - sNum) < 0.01) {
        return { ...base, status: "MATCH", reason: "MRP values match" };
      }
      return {
        ...base,
        status: "MISMATCH",
        reason: `MRP conflict: Master ₹${mNum} vs Sticker ₹${sNum}`,
      };
    }

    case "dimensions": {
      const mDims = parseDimensionsMm(mVal);
      const sDims = parseDimensionsMm(sVal);
      if (!mDims || !sDims) {
        return {
          ...base,
          status: "UNREADABLE",
          reason: "Dimensions could not be parsed into structured measurements",
        };
      }
      const res = compareDimensions(mDims, sDims);
      if (res === "match") {
        return { ...base, status: "MATCH", reason: "Dimensions align within 5% tolerance" };
      }
      if (res === "differs") {
        return {
          ...base,
          status: "MISMATCH",
          reason: `Master (${mDims.join("×")} mm) differs from Sticker (${sDims.join("×")} mm)`,
        };
      }
      return { ...base, status: "UNREADABLE", reason: "Incomplete dimension components" };
    }

    case "productName": {
      const mNorm = normText(mVal);
      const sNorm = normText(sVal);
      if (mNorm === sNorm || mNorm.includes(sNorm) || sNorm.includes(mNorm)) {
        return { ...base, status: "MATCH", reason: "Product names align" };
      }
      const sTokens = sNorm.split(" ").filter((t) => t.length > 2);
      const mSet = new Set(mNorm.split(" "));
      const shared = sTokens.filter((t) => mSet.has(t));
      if (sTokens.length > 0 && shared.length / sTokens.length >= 0.6) {
        return { ...base, status: "MATCH", reason: "Product name tokens match closely" };
      }
      return { ...base, status: "MISMATCH", reason: "Product names differ" };
    }

    case "cmlNumber": {
      const mNorm = normalizeComplianceValue(mVal);
      const sNorm = normalizeComplianceValue(sVal);
      if (!mNorm || !sNorm) {
        return {
          ...base,
          status: !mNorm ? "MISSING_IN_MASTER" : "MISSING_IN_STICKER",
          reason: !mNorm ? "Missing CML Number in Item Master" : "Missing CML Number on sticker",
        };
      }
      // Preserve leading zeros and exact digit formatting.
      if (mNorm.toUpperCase() === sNorm.toUpperCase()) {
        return { ...base, status: "MATCH", reason: "CML Numbers match exactly" };
      }
      return {
        ...base,
        status: "MISMATCH",
        reason: `CML Number mismatch: Master "${mNorm}" vs Sticker "${sNorm}"`,
      };
    }

    case "isStandard":
    case "complianceType":
    case "complianceYear":
    case "complianceCategory": {
      const mNorm = normalizeComplianceValue(mVal);
      const sNorm = normalizeComplianceValue(sVal);
      if (!mNorm || !sNorm) {
        return {
          ...base,
          status: !mNorm ? "MISSING_IN_MASTER" : "MISSING_IN_STICKER",
          reason: !mNorm ? `Missing ${pair.label} in Item Master` : `Missing ${pair.label} on sticker`,
        };
      }
      const canonical = (val: string) => val.replace(/\s+/g, " ").trim().toUpperCase();
      if (canonical(mNorm) === canonical(sNorm)) {
        return { ...base, status: "MATCH" };
      }
      return {
        ...base,
        status: "MISMATCH",
        reason: `${pair.label} mismatch: Master "${mNorm}" vs Sticker "${sNorm}"`,
      };
    }

    case "size": {
      if (sizesMatchBoundary(mVal, sVal)) {
        return { ...base, status: "MATCH" };
      }
      return { ...base, status: "MISMATCH", reason: `Master "${mVal}" differs from Sticker "${sVal}"` };
    }

    case "color":
    case "commonName": {
      const mNorm = normText(mVal);
      const sNorm = normText(sVal);
      if (mNorm === sNorm || mNorm.includes(sNorm) || sNorm.includes(mNorm)) {
        return { ...base, status: "MATCH" };
      }
      return { ...base, status: "MISMATCH", reason: `Master "${mVal}" differs from Sticker "${sVal}"` };
    }

    default: {
      return normText(mVal) === normText(sVal)
        ? { ...base, status: "MATCH" }
        : { ...base, status: "MISMATCH" };
    }
  }
}

export function compareProductWithSticker(
  product: MasterProductInput,
  sticker: StickerInput
): ProductStickerComparisonSummary {
  const { mapped, unmappedMasterKeys, unmappedStickerKeys } = mapProductToStickerFields(product, sticker);
  const requiredKeys = getRequiredComparisonKeys(sticker);

  const rows = mapped.map((pair) => comparePair(pair, product, requiredKeys));

  const blockingReasons: string[] = [];

  const mrpMismatch = rows.find((r) => r.canonicalKey === "mrp" && r.status === "MISMATCH");
  if (mrpMismatch?.reason) blockingReasons.push(mrpMismatch.reason);

  const stickerConflicted = sticker.extractionStatus === "conflicted";
  if (stickerConflicted) blockingReasons.push("Sticker reference extraction is marked conflicted.");

  const stickerIncomplete = sticker.extractionStatus === "needs_attention";
  if (stickerIncomplete) blockingReasons.push("Sticker reference extraction needs attention.");

  const anyMismatch = rows.filter((r) => r.status === "MISMATCH");
  for (const m of anyMismatch) {
    if (m.canonicalKey !== "mrp") {
      blockingReasons.push(m.reason ?? `${m.label} does not match.`);
    }
  }

  const anyUnreadable = rows.filter((r) => r.status === "UNREADABLE");
  for (const u of anyUnreadable) {
    blockingReasons.push(u.reason ?? `${u.label} is unreadable.`);
  }

  const missingRequired = rows.filter(
    (r) =>
      requiredKeys.has(r.canonicalKey) &&
      (r.status === "MISSING_IN_MASTER" || r.status === "MISSING_IN_STICKER")
  );
  if (missingRequired.length > 0) {
    blockingReasons.push(
      `Missing required field(s): ${missingRequired.map((r) => r.label).join(", ")}`
    );
  }

  let overallStatus: "confirmed" | "needs_review" | "conflict" = "confirmed";
  if (mrpMismatch || stickerConflicted) {
    overallStatus = "conflict";
  } else if (
    anyMismatch.length > 0 ||
    anyUnreadable.length > 0 ||
    missingRequired.length > 0 ||
    stickerIncomplete
  ) {
    overallStatus = "needs_review";
  }

  return {
    productCode: product.productCode,
    stickerId: sticker.id,
    stickerIdentifier: sticker.stickerIdentifier,
    overallStatus,
    matchCount: rows.filter((r) => r.status === "MATCH").length,
    mismatchCount: rows.filter((r) => r.status === "MISMATCH").length,
    missingCount: rows.filter(
      (r) => r.status === "MISSING_IN_MASTER" || r.status === "MISSING_IN_STICKER"
    ).length,
    rows,
    unmappedMasterCount: unmappedMasterKeys.length,
    unmappedStickerCount: unmappedStickerKeys.length,
    blockingReasons,
  };
}
