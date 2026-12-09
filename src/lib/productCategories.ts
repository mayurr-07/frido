export const PRODUCT_CATALOG_CATEGORIES = [
  "Slippers",
  "Sandals",
  "Shoes",
  "Sneakers",
  "Slides",
] as const;

export type ProductCatalogCategory = (typeof PRODUCT_CATALOG_CATEGORIES)[number];
export type CatalogCategoryFilter = "all" | ProductCatalogCategory | "uncategorized";
export type ProductDataStatus = "complete" | "needs_attention" | "invalid";
export type ProductStatusFilter =
  | "all"
  | "complete"
  | "needs_attention"
  | "uncategorized"
  | "missing_compliance"
  | "missing_mrp"
  | "invalid";

export interface CategoryClassificationResult {
  category: ProductCatalogCategory | null;
  isUncategorized: boolean;
  sourceField: string | null;
  rawValue: string | null;
  reason:
    | null
    | "missing_category"
    | "unrecognized_category"
    | "ambiguous_category"
    | "conflicting_category_fields";
}

export interface ProductStatusSummary {
  dataStatus: ProductDataStatus;
  isUncategorized: boolean;
  hasMissingCompliance: boolean;
  hasMissingMrp: boolean;
  hasMultipleCml: boolean;
  issues: string[];
}

const GENERIC_NON_SPECIFIC_LABELS = new Set([
  "",
  "na",
  "n/a",
  "none",
  "null",
  "nill",
  "0",
  "-",
  "footwear",
  "walk",
  "sit",
  "sleep",
  "simple",
  "default",
  "general",
  "accessories",
]);

function readRawField(
  rawData: Record<string, string> | null | undefined,
  candidates: string[]
): { key: string; value: string } | null {
  if (!rawData || typeof rawData !== "object") return null;
  const normalized = new Map<string, { key: string; value: string }>();
  for (const [key, val] of Object.entries(rawData)) {
    if (typeof val !== "string") continue;
    const trimmed = val.trim();
    if (!trimmed) continue;
    normalized.set(key.trim().toLowerCase().replace(/[^a-z0-9]+/g, ""), {
      key,
      value: trimmed,
    });
  }
  for (const candidate of candidates) {
    const hit = normalized.get(candidate.toLowerCase().replace(/[^a-z0-9]+/g, ""));
    if (hit) return hit;
  }
  return null;
}

function matchSegmentToCategories(segment: string): ProductCatalogCategory[] {
  const cleaned = segment.trim().toLowerCase();
  if (!cleaned || GENERIC_NON_SPECIFIC_LABELS.has(cleaned)) return [];

  const matched: ProductCatalogCategory[] = [];
  if (/\bsneakers?\b/i.test(cleaned)) matched.push("Sneakers");
  if (/\bslippers?\b/i.test(cleaned)) matched.push("Slippers");
  if (/\bsandals?\b/i.test(cleaned)) matched.push("Sandals");
  if (/\bslides?\b|\bsliders?\b/i.test(cleaned)) matched.push("Slides");
  if (/\bshoes?\b/i.test(cleaned)) matched.push("Shoes");
  return matched;
}

function classifySingleCandidate(rawValue: string): {
  category: ProductCatalogCategory | null;
  ambiguous: boolean;
  informative: boolean;
} {
  const segments = rawValue
    .split(/[>|/]/)
    .map((part) => part.trim())
    .filter(Boolean);

  if (segments.length === 0) {
    return { category: null, ambiguous: false, informative: false };
  }

  // Inspect leaf segments first so "Frido > Walk > Sandals" uses "Sandals".
  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i];
    if (GENERIC_NON_SPECIFIC_LABELS.has(seg.toLowerCase())) continue;
    const matches = matchSegmentToCategories(seg);
    if (matches.length > 1) {
      return { category: null, ambiguous: true, informative: true };
    }
    if (matches.length === 1) {
      return { category: matches[0], ambiguous: false, informative: true };
    }
    return { category: null, ambiguous: false, informative: true };
  }

  return { category: null, ambiguous: false, informative: false };
}

/**
 * Classifies a product strictly from canonical category fields.
 * Never guesses from SKU/productCode or marketing product names.
 */
export function classifyCanonicalProductCategory(input: {
  catalogCategory?: string | null;
  complianceCategory?: string | null;
  categoryCode?: string | null;
  type?: string | null;
  rawData?: Record<string, string> | null;
}): CategoryClassificationResult {
  const candidates: Array<{ sourceField: string; value: string }> = [];

  const subCat = readRawField(input.rawData, [
    "Sub Category",
    "sub_category",
    "SubCategory",
    "Sub-Category",
  ]);
  if (subCat) candidates.push({ sourceField: `rawData.${subCat.key}`, value: subCat.value });

  if (input.catalogCategory?.trim()) {
    candidates.push({ sourceField: "catalogCategory", value: input.catalogCategory.trim() });
  }
  if (input.complianceCategory?.trim()) {
    candidates.push({
      sourceField: "complianceCategory",
      value: input.complianceCategory.trim(),
    });
  }

  const rawCat = readRawField(input.rawData, [
    "Product Category",
    "Category",
    "Category Name",
    "Catalog Category Full Name",
  ]);
  if (rawCat) candidates.push({ sourceField: `rawData.${rawCat.key}`, value: rawCat.value });

  if (input.categoryCode?.trim()) {
    const trimmedCode = input.categoryCode.trim();
    // Only consider categoryCode if it explicitly names a canonical category, never SKU-like codes with hyphens/digits.
    if (!/[-_\d]/.test(trimmedCode)) {
      candidates.push({ sourceField: "categoryCode", value: trimmedCode });
    }
  }
  if (input.type?.trim()) {
    candidates.push({ sourceField: "type", value: input.type.trim() });
  }

  if (candidates.length === 0) {
    return {
      category: null,
      isUncategorized: true,
      sourceField: null,
      rawValue: null,
      reason: "missing_category",
    };
  }

  const resolvedCategories = new Set<ProductCatalogCategory>();
  let firstResolved: {
    category: ProductCatalogCategory;
    sourceField: string;
    value: string;
  } | null = null;
  let firstInformative: { sourceField: string; value: string } | null = null;

  for (const candidate of candidates) {
    const parsed = classifySingleCandidate(candidate.value);
    if (parsed.ambiguous) {
      return {
        category: null,
        isUncategorized: true,
        sourceField: candidate.sourceField,
        rawValue: candidate.value,
        reason: "ambiguous_category",
      };
    }
    if (parsed.category) {
      resolvedCategories.add(parsed.category);
      if (!firstResolved) {
        firstResolved = {
          category: parsed.category,
          sourceField: candidate.sourceField,
          value: candidate.value,
        };
      }
    } else if (parsed.informative && !firstInformative) {
      firstInformative = { sourceField: candidate.sourceField, value: candidate.value };
    }
  }

  if (resolvedCategories.size > 1 && firstResolved) {
    return {
      category: null,
      isUncategorized: true,
      sourceField: firstResolved.sourceField,
      rawValue: firstResolved.value,
      reason: "conflicting_category_fields",
    };
  }

  if (firstResolved) {
    return {
      category: firstResolved.category,
      isUncategorized: false,
      sourceField: firstResolved.sourceField,
      rawValue: firstResolved.value,
      reason: null,
    };
  }

  const fallback = firstInformative ?? candidates[0];
  return {
    category: null,
    isUncategorized: true,
    sourceField: fallback?.sourceField ?? null,
    rawValue: fallback?.value ?? null,
    reason: fallback ? "unrecognized_category" : "missing_category",
  };
}

export function extractRawCmlList(rawData: Record<string, string> | null | undefined): string[] {
  if (!rawData || typeof rawData !== "object") return [];
  const results: string[] = [];
  const keys = ["CM/L 1", "CM/L 2", "CM/L 3", "CM/L 4", "cml_1", "cml_2", "cml_3", "cml_4"];
  for (const key of keys) {
    const raw = rawData[key];
    if (typeof raw !== "string") continue;
    const cleaned = raw.trim().replace(/^(?:c\/ml|cm\/l)\s*[-:]?\s*/i, "");
    if (!cleaned || /^(?:0|na|n\/a|none|null|nill|-)$/i.test(cleaned)) continue;
    if (!results.includes(cleaned)) results.push(cleaned);
  }
  return results;
}

export function cleanCmlValue(value: string | null | undefined): string | null {
  if (!value) return null;
  const cleaned = value.trim().replace(/^(?:c\/ml|cm\/l)\s*[-:]?\s*/i, "");
  if (!cleaned || /^(?:0|na|n\/a|none|null|nill|-)$/i.test(cleaned)) return null;
  return cleaned;
}

export function computeProductDataStatus(input: {
  isValid?: boolean | null;
  validationIssues?: string[] | null;
  mrp?: number | string | null;
  cmlNumber?: string | null;
  isStandard?: string | null;
  catalogCategory?: string | null;
  complianceCategory?: string | null;
  categoryCode?: string | null;
  type?: string | null;
  rawData?: Record<string, string> | null;
}): ProductStatusSummary {
  const issues: string[] = [...(input.validationIssues ?? [])];
  const categoryResult = classifyCanonicalProductCategory(input);
  const isUncategorized = categoryResult.isUncategorized;

  const numericMrp =
    input.mrp === null || input.mrp === undefined || input.mrp === ""
      ? null
      : Number(input.mrp);
  const hasMissingMrp = numericMrp === null || !Number.isFinite(numericMrp) || numericMrp <= 0;

  const cleanedCml = cleanCmlValue(input.cmlNumber);
  const rawCmls = extractRawCmlList(input.rawData);
  const hasMultipleCml = rawCmls.length > 1;
  const cleanedStd = input.isStandard?.trim() ?? "";
  const hasMissingCompliance =
    !cleanedCml && rawCmls.length === 0 ? true : !cleanedStd || /^(?:0|na|n\/a|none)$/i.test(cleanedStd);

  if (isUncategorized) {
    issues.push(
      categoryResult.reason === "conflicting_category_fields"
        ? "Conflicting category values"
        : "Uncategorized product"
    );
  }
  if (hasMissingMrp && !issues.some((i) => /mrp/i.test(i))) {
    issues.push("Missing MRP");
  }
  if (hasMissingCompliance) {
    issues.push("Missing compliance / CM-L");
  }
  if (hasMultipleCml) {
    issues.push(`Multiple CM/L values (${rawCmls.length})`);
  }

  const isInvalid = input.isValid === false || (input.validationIssues?.length ?? 0) > 0;
  const dataStatus: ProductDataStatus = isInvalid
    ? "invalid"
    : isUncategorized || hasMissingMrp || hasMissingCompliance || hasMultipleCml
      ? "needs_attention"
      : "complete";

  return {
    dataStatus,
    isUncategorized,
    hasMissingCompliance,
    hasMissingMrp,
    hasMultipleCml,
    issues: Array.from(new Set(issues)),
  };
}
