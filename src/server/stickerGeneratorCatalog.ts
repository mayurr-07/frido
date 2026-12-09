import {
  classifyCanonicalProductCategory,
  computeProductDataStatus,
  cleanCmlValue,
  PRODUCT_CATALOG_CATEGORIES,
  type CatalogCategoryFilter,
  type ProductCatalogCategory,
  type ProductDataStatus,
  type ProductStatusFilter,
} from "@/lib/productCategories";

export interface CatalogVendorOption {
  vendorName: string;
  cmlNumber: string | null;
  isStandard: string | null;
  verificationStatus: string;
}

export interface CatalogMasterRow {
  productCode: string;
  name: string | null;
  scanIdentifier: string | null;
  color: string | null;
  size: string | null;
  lengthMm: string | null;
  mrp: string | number | null;
  categoryCode: string | null;
  catalogCategory: string | null;
  complianceCategory: string | null;
  type: string | null;
  cmlNumber: string | null;
  isStandard: string | null;
  isValid: boolean;
  validationIssues: string[] | null;
  rawData: Record<string, string> | null;
}

export interface LinkedStickerSummary {
  sku: string;
  stickerId: string;
  stickerIdentifier: string;
  vendorName: string | null;
  cmlNumber: string | null;
  isStandard: string | null;
  verificationStatus: string | null;
  extractionStatus: string | null;
}

export interface VendorRegistryEntry {
  vendorName: string;
  cmlNumber: string | null;
  isStandard: string | null;
  verificationStatus: string;
}

export interface GeneratorCatalogProduct {
  sku: string;
  name: string;
  color: string;
  size: string;
  sizeLine: string;
  commonName: string;
  category: string;
  canonicalCategory: ProductCatalogCategory | null;
  isUncategorized: boolean;
  categoryReason: string | null;
  scanIdentifier: string | null;
  mrp: number | null;
  cmlNumber: string | null;
  isStandard: string | null;
  isValid: boolean;
  validationIssues: string[];
  dataStatus: ProductDataStatus;
  statusIssues: string[];
  stickerCount: number;
  linkedStickerIdentifier: string | null;
  vendorOptions: CatalogVendorOption[];
}

export interface CategoryCounts {
  all: number;
  Slippers: number;
  Sandals: number;
  Shoes: number;
  Sneakers: number;
  Slides: number;
  uncategorized: number;
}

export interface StatusCounts {
  all: number;
  complete: number;
  needs_attention: number;
  uncategorized: number;
  missing_compliance: number;
  missing_mrp: number;
  invalid: number;
}

export interface CatalogQueryInput {
  q?: string;
  vendor?: string;
  category?: string;
  status?: string;
  page?: number;
  pageSize?: number;
}

export interface CatalogQueryResult {
  products: GeneratorCatalogProduct[];
  vendors: string[];
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
  categoryCounts: CategoryCounts;
  statusCounts: StatusCounts;
}

function usable(value: string | null | undefined): string | null {
  const v = value?.trim();
  if (!v || /^(?:nill|none|n\/a|na|null|0|-)$/i.test(v)) return null;
  return v;
}

export function normalizeCategoryFilterParam(raw: string | null | undefined): CatalogCategoryFilter {
  const val = raw?.trim() ?? "";
  if (!val || val.toLowerCase() === "all") return "all";
  if (val.toLowerCase() === "uncategorized") return "uncategorized";
  const matched = PRODUCT_CATALOG_CATEGORIES.find(
    (c) => c.toLowerCase() === val.toLowerCase()
  );
  return matched ?? "all";
}

export function normalizeStatusFilterParam(raw: string | null | undefined): ProductStatusFilter {
  const val = (raw?.trim().toLowerCase() ?? "all") as ProductStatusFilter;
  const allowed: ProductStatusFilter[] = [
    "all",
    "complete",
    "needs_attention",
    "uncategorized",
    "missing_compliance",
    "missing_mrp",
    "invalid",
  ];
  return allowed.includes(val) ? val : "all";
}

export function buildGeneratorCatalogResponse(input: {
  rows: CatalogMasterRow[];
  linkedStickers: LinkedStickerSummary[];
  registry: VendorRegistryEntry[];
  query: CatalogQueryInput;
}): CatalogQueryResult {
  const q = (input.query.q ?? "").trim().toLowerCase();
  const vendorFilter = (input.query.vendor ?? "").trim().toLowerCase();
  const categoryFilter = normalizeCategoryFilterParam(input.query.category);
  const statusFilter = normalizeStatusFilterParam(input.query.status);
  const pageSize = Math.min(100, Math.max(1, Math.trunc(input.query.pageSize ?? 24) || 24));

  const optionsBySku = new Map<string, CatalogVendorOption[]>();
  const stickerCountBySku = new Map<string, number>();
  const primaryStickerIdBySku = new Map<string, string>();

  const addOption = (sku: string, option: CatalogVendorOption) => {
    const key = sku.toUpperCase();
    const options = optionsBySku.get(key) ?? [];
    const dedup = `${option.vendorName.toLowerCase()}|${option.cmlNumber ?? ""}|${option.isStandard ?? ""}`;
    if (
      !options.some(
        (item) =>
          `${item.vendorName.toLowerCase()}|${item.cmlNumber ?? ""}|${item.isStandard ?? ""}` ===
          dedup
      )
    ) {
      options.push(option);
    }
    optionsBySku.set(key, options);
  };

  const seenStickersPerSku = new Map<string, Set<string>>();
  for (const row of input.linkedStickers) {
    const key = row.sku.toUpperCase();
    const seen = seenStickersPerSku.get(key) ?? new Set<string>();
    if (!seen.has(row.stickerId)) {
      seen.add(row.stickerId);
      seenStickersPerSku.set(key, seen);
      stickerCountBySku.set(key, seen.size);
    }
    if (!primaryStickerIdBySku.has(key)) {
      primaryStickerIdBySku.set(key, row.stickerIdentifier);
    }
    if (row.vendorName) {
      addOption(key, {
        vendorName: row.vendorName,
        cmlNumber: cleanCmlValue(row.cmlNumber),
        isStandard: usable(row.isStandard),
        verificationStatus: row.verificationStatus ?? "needs_verification",
      });
    }
  }

  const vendorFilters = [...new Set(input.registry.map((v) => v.vendorName))].sort((a, b) =>
    a.localeCompare(b)
  );

  // Enrich & filter by text search and vendor first (status & category counts reflect active search + vendor).
  const enrichedAfterSearchAndVendor: Array<{
    item: GeneratorCatalogProduct;
    statusSummary: ReturnType<typeof computeProductDataStatus>;
  }> = [];

  for (const row of input.rows) {
    const skuKey = row.productCode.toUpperCase();
    if (q) {
      const hay = `${row.productCode} ${row.name ?? ""} ${row.color ?? ""} ${row.scanIdentifier ?? ""}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }

    const ownCml = cleanCmlValue(row.cmlNumber);
    if (ownCml) {
      let matches = input.registry.filter((vendor) => cleanCmlValue(vendor.cmlNumber) === ownCml);
      const productStandard = usable(row.isStandard);
      if (matches.length > 1 && productStandard) {
        const standardMatches = matches.filter(
          (vendor) => usable(vendor.isStandard)?.toLowerCase() === productStandard.toLowerCase()
        );
        if (standardMatches.length) matches = standardMatches;
      }
      for (const vendor of matches) {
        addOption(skuKey, {
          vendorName: vendor.vendorName,
          cmlNumber: ownCml,
          isStandard: productStandard ?? usable(vendor.isStandard),
          verificationStatus: vendor.verificationStatus,
        });
      }
    }

    const vendorOptions = optionsBySku.get(skuKey) ?? [];
    if (
      vendorFilter &&
      !vendorOptions.some((option) => option.vendorName.toLowerCase() === vendorFilter)
    ) {
      continue;
    }

    const rawData = row.rawData ?? {};
    const commonName =
      Object.entries(rawData).find(
        ([k, v]) => /^(common\s*name|commonname)$/i.test(k.trim()) && typeof v === "string" && v.trim()
      )?.[1]?.trim() ?? "";

    const categoryClassification = classifyCanonicalProductCategory({
      catalogCategory: row.catalogCategory,
      complianceCategory: row.complianceCategory,
      categoryCode: row.categoryCode,
      type: row.type,
      rawData,
    });

    const statusSummary = computeProductDataStatus({
      isValid: row.isValid,
      validationIssues: row.validationIssues,
      mrp: row.mrp,
      cmlNumber: row.cmlNumber,
      isStandard: row.isStandard,
      catalogCategory: row.catalogCategory,
      complianceCategory: row.complianceCategory,
      categoryCode: row.categoryCode,
      type: row.type,
      rawData,
    });

    const sizeLine = [row.size, row.lengthMm ? `Length ${row.lengthMm} mm` : null]
      .filter(Boolean)
      .join(" · ");

    const item: GeneratorCatalogProduct = {
      sku: row.productCode,
      name: row.name ?? row.productCode,
      color: row.color ?? "",
      size: row.size ?? "",
      sizeLine,
      commonName,
      category: row.catalogCategory ?? "",
      canonicalCategory: categoryClassification.category,
      isUncategorized: categoryClassification.isUncategorized,
      categoryReason: categoryClassification.reason,
      scanIdentifier: row.scanIdentifier ?? null,
      mrp: row.mrp !== null && row.mrp !== undefined ? Number(row.mrp) : null,
      cmlNumber: row.cmlNumber,
      isStandard: row.isStandard,
      isValid: row.isValid,
      validationIssues: row.validationIssues ?? [],
      dataStatus: statusSummary.dataStatus,
      statusIssues: statusSummary.issues,
      stickerCount: stickerCountBySku.get(skuKey) ?? 0,
      linkedStickerIdentifier: primaryStickerIdBySku.get(skuKey) ?? null,
      vendorOptions,
    };

    enrichedAfterSearchAndVendor.push({ item, statusSummary });
  }

  const statusCounts: StatusCounts = {
    all: enrichedAfterSearchAndVendor.length,
    complete: 0,
    needs_attention: 0,
    uncategorized: 0,
    missing_compliance: 0,
    missing_mrp: 0,
    invalid: 0,
  };

  for (const { item, statusSummary } of enrichedAfterSearchAndVendor) {
    if (item.dataStatus === "complete") statusCounts.complete++;
    if (item.dataStatus === "needs_attention") statusCounts.needs_attention++;
    if (item.dataStatus === "invalid") statusCounts.invalid++;
    if (item.isUncategorized) statusCounts.uncategorized++;
    if (statusSummary.hasMissingCompliance) statusCounts.missing_compliance++;
    if (statusSummary.hasMissingMrp) statusCounts.missing_mrp++;
  }

  const afterStatus = enrichedAfterSearchAndVendor.filter(({ item, statusSummary }) => {
    switch (statusFilter) {
      case "complete":
        return item.dataStatus === "complete";
      case "needs_attention":
        return item.dataStatus === "needs_attention";
      case "uncategorized":
        return item.isUncategorized;
      case "missing_compliance":
        return statusSummary.hasMissingCompliance;
      case "missing_mrp":
        return statusSummary.hasMissingMrp;
      case "invalid":
        return item.dataStatus === "invalid";
      case "all":
      default:
        return true;
    }
  });

  const categoryCounts: CategoryCounts = {
    all: afterStatus.length,
    Slippers: 0,
    Sandals: 0,
    Shoes: 0,
    Sneakers: 0,
    Slides: 0,
    uncategorized: 0,
  };

  for (const { item } of afterStatus) {
    if (item.canonicalCategory) {
      categoryCounts[item.canonicalCategory]++;
    } else {
      categoryCounts.uncategorized++;
    }
  }

  const afterCategory = afterStatus
    .map((entry) => entry.item)
    .filter((item) => {
      if (categoryFilter === "all") return true;
      if (categoryFilter === "uncategorized") return item.isUncategorized;
      return item.canonicalCategory === categoryFilter;
    });

  const totalCount = afterCategory.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const requestedPage = Math.trunc(input.query.page ?? 1) || 1;
  const page = Math.min(totalPages, Math.max(1, requestedPage));
  const offset = (page - 1) * pageSize;

  return {
    products: afterCategory.slice(offset, offset + pageSize),
    vendors: vendorFilters,
    page,
    pageSize,
    totalCount,
    totalPages,
    categoryCounts,
    statusCounts,
  };
}
