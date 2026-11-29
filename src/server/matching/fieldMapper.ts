/**
 * Dynamic Field Mapper (Phase 6)
 *
 * Maps arbitrary Master Product columns (from master_products / rawData JSONB)
 * and Sticker fields (from sticker_references / custom_sticker_templates)
 * onto canonical semantic fields using alias tables, without hardcoding a
 * fixed schema for either side.
 *
 * Pure module (no DB / network imports) — safe for unit tests and Workers.
 */

import { normalizeComplianceValue } from "@/lib/compliance";

export type MasterProductInput = {
  productCode: string;
  name?: string | null;
  scanIdentifier?: string | null;
  categoryCode?: string | null;
  brand?: string | null;
  color?: string | null;
  size?: string | null;
  dimensions?: string | null;
  lengthMm?: string | null;
  widthMm?: string | null;
  heightMm?: string | null;
  lengthCm?: string | null;
  widthCm?: string | null;
  heightCm?: string | null;
  weightG?: string | null;
  mrp?: number | string | null;
  basePrice?: number | string | null;
  costPrice?: number | string | null;
  type?: string | null;
  catalogCategory?: string | null;
  cmlNumber?: string | null;
  isStandard?: string | null;
  complianceType?: string | null;
  complianceYear?: string | null;
  complianceCategory?: string | null;
  rawData?: Record<string, string> | null;
};

export type StickerInput = {
  id: string;
  stickerIdentifier: string;
  productName: string;
  commonName?: string | null;
  netQuantity?: string | null;
  dimensions?: string | null;
  manufacturingMonthYear?: string | null;
  batchNumber?: string | null;
  packagedBy?: string | null;
  marketedBy?: string | null;
  countryOfOrigin?: string | null;
  mrp?: number | string | null;
  customerCare?: string | null;
  colorVariant?: string | null;
  sizeVariant?: string | null;
  category?: string | null;
  cmlNumber?: string | null;
  isStandard?: string | null;
  complianceType?: string | null;
  complianceYear?: string | null;
  complianceCategory?: string | null;
  familyKey?: string | null;
  extractionStatus?: string;
  missingFields?: string[];
  extraFields?: Record<string, string | null | undefined>;
  /** Optional explicit list of required canonical keys for this template. */
  requiredFields?: string[];
};

export type CanonicalFieldDef = {
  canonicalKey: string;
  label: string;
  masterAliases: string[];
  stickerAliases: string[];
  comparable: boolean;
};

export const CANONICAL_FIELDS: CanonicalFieldDef[] = [
  {
    canonicalKey: "productIdentifier",
    label: "Product / Sticker Identifier",
    masterAliases: ["product code", "productcode", "sku", "scan identifier", "scanidentifier", "ean", "upc"],
    stickerAliases: ["stickeridentifier", "sticker identifier", "sku", "product code"],
    comparable: true,
  },
  {
    canonicalKey: "productName",
    label: "Product Name",
    masterAliases: ["name", "product name", "productname", "item name", "title"],
    stickerAliases: ["productname", "product name", "name of the product", "article name"],
    comparable: true,
  },
  {
    canonicalKey: "commonName",
    label: "Common / Category Name",
    masterAliases: ["category name", "catalog category full name", "catalogcategory", "sub_category", "category code"],
    stickerAliases: ["commonname", "common name", "generic name", "category"],
    comparable: true,
  },
  {
    canonicalKey: "mrp",
    label: "MRP",
    masterAliases: ["mrp", "maximum retail price", "max retail price"],
    stickerAliases: ["mrp", "maximum retail price"],
    comparable: true,
  },
  {
    canonicalKey: "color",
    label: "Colour",
    masterAliases: ["color", "colour", "color variant", "colour variant"],
    stickerAliases: ["colorvariant", "color variant", "colour", "color"],
    comparable: true,
  },
  {
    canonicalKey: "size",
    label: "Size / Variant",
    masterAliases: ["size", "variant size"],
    stickerAliases: ["sizevariant", "size variant", "size", "variant"],
    comparable: true,
  },
  {
    canonicalKey: "dimensions",
    label: "Dimensions",
    masterAliases: ["dimensions", "dimension", "length (mm)", "width (mm)", "height (mm)", "lengthmm", "widthmm", "heightmm"],
    stickerAliases: ["dimensions", "dimension", "product dimensions"],
    comparable: true,
  },
  {
    canonicalKey: "weight",
    label: "Weight",
    masterAliases: ["weight (gms)", "weight", "weightg", "weight (g)"],
    stickerAliases: ["weight", "net weight"],
    comparable: true,
  },
  {
    canonicalKey: "netQuantity",
    label: "Net Quantity",
    masterAliases: ["net quantity", "net qty", "component quantity", "quantity"],
    stickerAliases: ["netquantity", "net quantity", "net qty"],
    comparable: true,
  },
  {
    canonicalKey: "brand",
    label: "Brand",
    masterAliases: ["brand", "brand name"],
    stickerAliases: ["brand", "marketedby", "marketed by"],
    comparable: false,
  },
  {
    canonicalKey: "batchNumber",
    label: "Batch Number / Group",
    masterAliases: ["batch group", "batch number", "batch no"],
    stickerAliases: ["batchnumber", "batch number", "batch no", "lot number"],
    comparable: false,
  },
  {
    canonicalKey: "manufacturingMonthYear",
    label: "Mfg. Month / Year",
    masterAliases: ["manufacturing month", "mfg date"],
    stickerAliases: ["manufacturingmonthyear", "manufacturing month", "mfg month"],
    comparable: false,
  },
  {
    canonicalKey: "packagedBy",
    label: "Packaged By",
    masterAliases: ["packaged by"],
    stickerAliases: ["packagedby", "packaged by", "packaged & marketed by"],
    comparable: false,
  },
  {
    canonicalKey: "marketedBy",
    label: "Marketed By",
    masterAliases: ["marketed by"],
    stickerAliases: ["marketedby", "marketed by", "manufactured & marketed by"],
    comparable: false,
  },
  {
    canonicalKey: "countryOfOrigin",
    label: "Country of Origin",
    masterAliases: ["country of origin", "origin"],
    stickerAliases: ["countryoforigin", "country of origin", "made in"],
    comparable: false,
  },
  {
    canonicalKey: "customerCare",
    label: "Customer Care",
    masterAliases: ["customer care"],
    stickerAliases: ["customercare", "customer care", "customer care details"],
    comparable: false,
  },
  {
    canonicalKey: "cmlNumber",
    label: "CML Number",
    masterAliases: ["cmlnumber", "cml number", "cmlno", "cml no", "cm l number", "cml", "bis cml"],
    stickerAliases: ["cmlnumber", "cml number", "cmlno", "cml no", "cm l number", "cml"],
    comparable: true,
  },
  {
    canonicalKey: "isStandard",
    label: "IS Standard",
    masterAliases: ["isstandard", "is standard", "is code", "is no", "indian standard", "bis standard"],
    stickerAliases: ["isstandard", "is standard", "is code", "is no", "indian standard", "bis standard"],
    comparable: true,
  },
  {
    canonicalKey: "complianceType",
    label: "Type",
    masterAliases: ["compliancetype", "compliance type", "bis type", "is type", "certification type"],
    stickerAliases: ["compliancetype", "compliance type", "bis type", "is type", "certification type"],
    comparable: true,
  },
  {
    canonicalKey: "complianceYear",
    label: "Year",
    masterAliases: ["complianceyear", "compliance year", "bis year", "is year", "year"],
    stickerAliases: ["complianceyear", "compliance year", "bis year", "is year", "year"],
    comparable: true,
  },
  {
    canonicalKey: "complianceCategory",
    label: "Category",
    masterAliases: ["compliancecategory", "compliance category", "bis category", "is category"],
    stickerAliases: ["compliancecategory", "compliance category", "bis category", "is category"],
    comparable: true,
  },
];

const normKey = (key: string) => key.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Build a normalized map of all populated Master Product fields (rawData + typed fields). */
export function extractMasterFieldMap(product: MasterProductInput): Map<string, { rawKey: string; value: string }> {
  const map = new Map<string, { rawKey: string; value: string }>();

  const put = (rawKey: string, value: string | number | null | undefined) => {
    if (value === null || value === undefined) return;
    const str = String(value).trim();
    if (!str) return;
    map.set(normKey(rawKey), { rawKey, value: str });
  };

  // First load rawData (preserves all 50+ CSV columns dynamically)
  if (product.rawData) {
    for (const [k, v] of Object.entries(product.rawData)) {
      put(k, v);
    }
  }

  // Typed fields take precedence / fill in if rawData didn't have them
  put("Product Code", product.productCode);
  put("Name", product.name);
  put("Scan Identifier", product.scanIdentifier);
  put("Category Code", product.categoryCode);
  put("Brand", product.brand);
  put("Color", product.color);
  put("Size", product.size);
  put("Dimensions", product.dimensions);
  put("lengthMm", product.lengthMm);
  put("widthMm", product.widthMm);
  put("heightMm", product.heightMm);
  put("lengthCm", product.lengthCm);
  put("widthCm", product.widthCm);
  put("heightCm", product.heightCm);
  put("Weight (gms)", product.weightG);
  put("MRP", product.mrp);
  put("Type", product.type);
  put("Catalog Category Full Name", product.catalogCategory);
  put("cmlNumber", normalizeComplianceValue(product.cmlNumber));
  put("isStandard", normalizeComplianceValue(product.isStandard));
  put("complianceType", normalizeComplianceValue(product.complianceType));
  put("complianceYear", normalizeComplianceValue(product.complianceYear));
  put("complianceCategory", normalizeComplianceValue(product.complianceCategory));

  return map;
}

/** Build a normalized map of all Sticker fields (typed + any dynamic extraFields). */
export function extractStickerFieldMap(sticker: StickerInput): Map<string, { rawKey: string; value: string }> {
  const map = new Map<string, { rawKey: string; value: string }>();

  const put = (rawKey: string, value: string | number | null | undefined) => {
    if (value === null || value === undefined) return;
    const str = String(value).trim();
    if (!str) return;
    map.set(normKey(rawKey), { rawKey, value: str });
  };

  if (sticker.extraFields) {
    for (const [k, v] of Object.entries(sticker.extraFields)) {
      put(k, v);
    }
  }

  put("stickerIdentifier", sticker.stickerIdentifier);
  put("productName", sticker.productName);
  put("commonName", sticker.commonName);
  put("netQuantity", sticker.netQuantity);
  put("dimensions", sticker.dimensions);
  put("manufacturingMonthYear", sticker.manufacturingMonthYear);
  put("batchNumber", sticker.batchNumber);
  put("packagedBy", sticker.packagedBy);
  put("marketedBy", sticker.marketedBy);
  put("countryOfOrigin", sticker.countryOfOrigin);
  put("mrp", sticker.mrp);
  put("customerCare", sticker.customerCare);
  put("colorVariant", sticker.colorVariant);
  put("sizeVariant", sticker.sizeVariant);
  put("category", sticker.category);
  put("cmlNumber", normalizeComplianceValue(sticker.cmlNumber));
  put("isStandard", normalizeComplianceValue(sticker.isStandard));
  put("complianceType", normalizeComplianceValue(sticker.complianceType));
  put("complianceYear", normalizeComplianceValue(sticker.complianceYear));
  put("complianceCategory", normalizeComplianceValue(sticker.complianceCategory));

  return map;
}

export type MappedFieldPair = {
  canonicalKey: string;
  label: string;
  comparable: boolean;
  masterSourceKey: string | null;
  masterValue: string | null;
  stickerSourceKey: string | null;
  stickerValue: string | null;
};

/**
 * Dynamically maps Master Product fields to Sticker fields.
 * Special synthesis for composite dimensions (Length × Width × Height in mm).
 */
export function mapProductToStickerFields(
  product: MasterProductInput,
  sticker: StickerInput
): { mapped: MappedFieldPair[]; unmappedMasterKeys: string[]; unmappedStickerKeys: string[] } {
  const masterMap = extractMasterFieldMap(product);
  const stickerMap = extractStickerFieldMap(sticker);

  const usedMasterNorms = new Set<string>();
  const usedStickerNorms = new Set<string>();
  const mapped: MappedFieldPair[] = [];

  for (const def of CANONICAL_FIELDS) {
    let masterSourceKey: string | null = null;
    let masterValue: string | null = null;

    if (def.canonicalKey === "dimensions") {
      // Synthesize composite L x W x H with unit awareness:
      // 1) Explicit mm fields (lengthMm / rawData["Length (mm)"])
      // 2) Explicit cm fields (lengthCm / rawData["Length (cm)"])
      // 3) Pre-formatted dimensions string
      const lMm = masterMap.get(normKey("lengthMm")) ?? masterMap.get(normKey("Length (mm)"));
      const wMm = masterMap.get(normKey("widthMm")) ?? masterMap.get(normKey("Width (mm)"));
      const hMm = masterMap.get(normKey("heightMm")) ?? masterMap.get(normKey("Height (mm)"));

      const lCm = masterMap.get(normKey("lengthCm")) ?? masterMap.get(normKey("Length (cm)")) ?? masterMap.get(normKey("Length"));
      const wCm = masterMap.get(normKey("widthCm")) ?? masterMap.get(normKey("Width (cm)")) ?? masterMap.get(normKey("Width"));
      const hCm = masterMap.get(normKey("heightCm")) ?? masterMap.get(normKey("Height (cm)")) ?? masterMap.get(normKey("Height"));

      const direct = masterMap.get(normKey("Dimensions"));

      const buildDims = (
        parts: Array<{ rawKey: string; value: string } | undefined>,
        unit: "mm" | "cm"
      ) => {
        const present = parts.filter((p): p is { rawKey: string; value: string } => Boolean(p));
        if (present.length >= 2) {
          masterSourceKey = present.map((p) => p.rawKey).join(" × ");
          masterValue = `${present.map((p) => p.value).join(" × ")} ${unit}`;
          for (const p of present) usedMasterNorms.add(normKey(p.rawKey));
          return true;
        }
        return false;
      };

      if (!buildDims([lMm, wMm, hMm], "mm") && !buildDims([lCm, wCm, hCm], "cm") && direct) {
        masterSourceKey = direct.rawKey;
        masterValue = direct.value;
        usedMasterNorms.add(normKey(direct.rawKey));
      }
    } else {
      for (const alias of def.masterAliases) {
        const hit = masterMap.get(normKey(alias));
        if (hit) {
          masterSourceKey = hit.rawKey;
          masterValue = hit.value;
          usedMasterNorms.add(normKey(alias));
          break;
        }
      }
    }

    let stickerSourceKey: string | null = null;
    let stickerValue: string | null = null;
    for (const alias of def.stickerAliases) {
      const hit = stickerMap.get(normKey(alias));
      if (hit) {
        stickerSourceKey = hit.rawKey;
        stickerValue = hit.value;
        usedStickerNorms.add(normKey(alias));
        break;
      }
    }

    if (
      def.canonicalKey === "cmlNumber" ||
      def.canonicalKey === "isStandard" ||
      def.canonicalKey === "complianceType" ||
      def.canonicalKey === "complianceYear" ||
      def.canonicalKey === "complianceCategory"
    ) {
      masterValue = normalizeComplianceValue(masterValue);
      stickerValue = normalizeComplianceValue(stickerValue);
      if (masterValue === null) masterSourceKey = null;
      if (stickerValue === null) stickerSourceKey = null;
    }

    mapped.push({
      canonicalKey: def.canonicalKey,
      label: def.label,
      comparable: def.comparable,
      masterSourceKey,
      masterValue,
      stickerSourceKey,
      stickerValue,
    });
  }

  // Detect any remaining unmapped populated keys on either side
  const unmappedMasterKeys: string[] = [];
  for (const [nKey, entry] of masterMap.entries()) {
    if (!usedMasterNorms.has(nKey)) {
      unmappedMasterKeys.push(entry.rawKey);
    }
  }

  const unmappedStickerKeys: string[] = [];
  for (const [nKey, entry] of stickerMap.entries()) {
    if (!usedStickerNorms.has(nKey)) {
      unmappedStickerKeys.push(entry.rawKey);
    }
  }

  return { mapped, unmappedMasterKeys, unmappedStickerKeys };
}
