import { z } from "zod";

export const COMPLIANCE_FIELD_KEYS = [
  "cmlNumber",
  "isStandard",
  "complianceType",
  "complianceYear",
  "complianceCategory",
] as const;

export type ComplianceFieldKey = (typeof COMPLIANCE_FIELD_KEYS)[number];

export interface ComplianceAttributes {
  cmlNumber?: string | null;
  isStandard?: string | null;
  complianceType?: string | null;
  complianceYear?: string | null;
  complianceCategory?: string | null;
}

export interface ComplianceFieldDefinition {
  key: ComplianceFieldKey;
  label: string;
  shortLabel: string;
  placeholder: string;
  example: string;
  helpText: string;
  maxLength: number;
}

export const COMPLIANCE_ATTRIBUTE_DEFS: readonly ComplianceFieldDefinition[] = [
  {
    key: "cmlNumber",
    label: "CML Number",
    shortLabel: "CML No.",
    placeholder: "e.g. 9300122111",
    example: "9300122111",
    helpText: "BIS CM/L license number stored as text to preserve leading zeros.",
    maxLength: 64,
  },
  {
    key: "isStandard",
    label: "IS Standard",
    shortLabel: "IS Std",
    placeholder: "e.g. IS-6721",
    example: "IS-6721",
    helpText: "Indian Standard specification code; formatting and hyphens are preserved.",
    maxLength: 64,
  },
  {
    key: "complianceType",
    label: "Type",
    shortLabel: "Type",
    placeholder: "e.g. TYPE-1",
    example: "TYPE-1",
    helpText: "Certification or regulatory product type classification (not ERP SKU type).",
    maxLength: 64,
  },
  {
    key: "complianceYear",
    label: "Year",
    shortLabel: "Year",
    placeholder: "e.g. 2023",
    example: "2023",
    helpText: "4-digit certification/standard year (1900-2100).",
    maxLength: 16,
  },
  {
    key: "complianceCategory",
    label: "Category",
    shortLabel: "Category",
    placeholder: "e.g. Sandal and Slippers",
    example: "Sandal and Slippers",
    helpText: "Compliance/BIS product category label.",
    maxLength: 120,
  },
] as const;

export const COMPLIANCE_FIELD_LABEL_MAP: Record<ComplianceFieldKey, string> = {
  cmlNumber: "CML Number",
  isStandard: "IS Standard",
  complianceType: "Type",
  complianceYear: "Year",
  complianceCategory: "Category",
};

export const IMMUTABLE_IDENTIFIER_KEYS = new Set([
  "productCode",
  "product_code",
  "sku",
  "stickerIdentifier",
  "sticker_identifier",
  "id",
  "documentId",
  "document_id",
]);

const MISSING_PLACEHOLDERS = new Set([
  "",
  "na",
  "n/a",
  "n.a.",
  "n.a",
  "nil",
  "none",
  "null",
  "undefined",
  "not applicable",
  "not available",
  "-",
  "--",
  "—",
]);

const GENERIC_ERP_TYPES = new Set([
  "SIMPLE",
  "BUNDLE",
  "CONFIGURABLE",
  "VIRTUAL",
  "GROUPED",
  "DOWNLOADABLE",
]);

export function isMissingCompliancePlaceholder(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  const trimmed = String(value).trim();
  if (!trimmed) return true;
  return MISSING_PLACEHOLDERS.has(trimmed.toLowerCase());
}

/**
 * Normalizes a certification/compliance string while strictly preserving leading zeros
 * and internal formatting. Values like "NA", "N/A", "-", or blank become `null`.
 */
export function normalizeComplianceValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  if (MISSING_PLACEHOLDERS.has(trimmed.toLowerCase())) return null;
  return trimmed;
}

/**
 * ERP CSVs frequently carry a "Type" column containing values like "SIMPLE" or "BUNDLE".
 * Those belong to ERP SKU structure (`master_products.type`), not BIS compliance Type.
 */
export function isGenericErpType(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  return GENERIC_ERP_TYPES.has(String(value).trim().toUpperCase());
}

export function normalizeCsvComplianceType(
  explicitComplianceType: unknown,
  fallbackTypeColumn: unknown
): string | null {
  const direct = normalizeComplianceValue(explicitComplianceType);
  if (direct) return direct;

  const fallback = normalizeComplianceValue(fallbackTypeColumn);
  if (!fallback || isGenericErpType(fallback)) return null;
  return fallback;
}

const SINGLE_FIELD_VALIDATORS: Record<ComplianceFieldKey, z.ZodType<string | null>> = {
  cmlNumber: z
    .string()
    .max(64, "CML Number must be 64 characters or fewer")
    .regex(
      /^[A-Za-z0-9\-\/\.\s]+$/,
      "CML Number may only contain letters, digits, hyphens, slashes, dots, and spaces"
    )
    .nullable(),
  isStandard: z
    .string()
    .max(64, "IS Standard must be 64 characters or fewer")
    .regex(
      /^[A-Za-z0-9\-\/\:\(\)\s]+$/,
      "IS Standard contains invalid characters (example: IS-6721)"
    )
    .nullable(),
  complianceType: z
    .string()
    .max(64, "Type must be 64 characters or fewer")
    .nullable(),
  complianceYear: z
    .string()
    .regex(/^(19\d{2}|20\d{2}|2100)$/, "Year must be a valid 4-digit year between 1900 and 2100")
    .nullable(),
  complianceCategory: z
    .string()
    .max(120, "Category must be 120 characters or fewer")
    .nullable(),
};

export interface ComplianceValidationResult {
  ok: boolean;
  values: Partial<ComplianceAttributes>;
  errors: Partial<Record<ComplianceFieldKey, string>>;
  formError?: string;
}

export function assertNoImmutableIdentifierEdits(body: Record<string, unknown>): string[] {
  const attempted: string[] = [];
  for (const key of Object.keys(body)) {
    if (IMMUTABLE_IDENTIFIER_KEYS.has(key)) {
      attempted.push(key);
    }
  }
  return attempted;
}

export function validateCompliancePatch(
  rawBody: Record<string, unknown>
): ComplianceValidationResult {
  const immutableAttempted = assertNoImmutableIdentifierEdits(rawBody);
  if (immutableAttempted.length > 0) {
    return {
      ok: false,
      values: {},
      errors: {},
      formError: `Immutable identifier field(s) cannot be edited here: ${immutableAttempted.join(", ")}`,
    };
  }

  const values: Partial<ComplianceAttributes> = {};
  const errors: Partial<Record<ComplianceFieldKey, string>> = {};

  for (const key of COMPLIANCE_FIELD_KEYS) {
    if (!(key in rawBody)) continue;
    const normalized = normalizeComplianceValue(rawBody[key]);
    const parsed = SINGLE_FIELD_VALIDATORS[key].safeParse(normalized);
    if (!parsed.success) {
      errors[key] = parsed.error.issues[0]?.message ?? "Invalid value";
    } else {
      values[key] = parsed.data;
    }
  }

  if (Object.keys(errors).length > 0) {
    return {
      ok: false,
      values,
      errors,
      formError: "Please fix validation errors before saving.",
    };
  }

  return {
    ok: true,
    values,
    errors: {},
  };
}

/* -------------------------------------------------------------------------- */
/* Full Sticker Metadata (12 fields across Product, Packaging, Compliance)    */
/* -------------------------------------------------------------------------- */

export const STICKER_METADATA_FIELD_KEYS = [
  "stickerIdentifier",
  "productName",
  "commonName",
  "netQuantity",
  "dimensions",
  "mrp",
  "customerCareDetails",
  "cmlNumber",
  "isStandard",
  "complianceType",
  "complianceYear",
  "complianceCategory",
] as const;

export type StickerMetadataFieldKey = (typeof STICKER_METADATA_FIELD_KEYS)[number];

export type StickerMetadataSection = "product" | "packaging" | "compliance";

export interface StickerMetadataValues {
  stickerIdentifier?: string | null;
  productName?: string | null;
  commonName?: string | null;
  netQuantity?: string | null;
  dimensions?: string | null;
  mrp?: number | null;
  customerCareDetails?: string | null;
  cmlNumber?: string | null;
  isStandard?: string | null;
  complianceType?: string | null;
  complianceYear?: string | null;
  complianceCategory?: string | null;
}

export interface StickerMetadataFieldDefinition {
  key: StickerMetadataFieldKey;
  label: string;
  section: StickerMetadataSection;
  inputType: "text" | "number" | "textarea";
  required?: boolean;
  placeholder: string;
  helpText: string;
}

export const STICKER_METADATA_FIELD_DEFS: readonly StickerMetadataFieldDefinition[] = [
  {
    key: "stickerIdentifier",
    label: "Sticker Identifier",
    section: "product",
    inputType: "text",
    required: true,
    placeholder: "e.g. FR-UCCP-0626",
    helpText: "Unique reference identifier used to match products to this sticker.",
  },
  {
    key: "productName",
    label: "Product Name",
    section: "product",
    inputType: "text",
    required: true,
    placeholder: "e.g. Frido Ultimate Pro Seat Cushion",
    helpText: "Official product title printed on the prize sticker.",
  },
  {
    key: "commonName",
    label: "Common Name",
    section: "product",
    inputType: "text",
    placeholder: "e.g. Seat Cushion",
    helpText: "Generic or common commodity name.",
  },
  {
    key: "netQuantity",
    label: "Net Quantity",
    section: "packaging",
    inputType: "text",
    placeholder: "e.g. 1 Unit",
    helpText: "Packaged quantity declared on the sticker.",
  },
  {
    key: "dimensions",
    label: "Dimensions",
    section: "packaging",
    inputType: "text",
    placeholder: "e.g. 45 x 38 x 12 cm",
    helpText: "Product physical dimensions as printed on packaging.",
  },
  {
    key: "mrp",
    label: "MRP (Incl. of all taxes)",
    section: "packaging",
    inputType: "number",
    placeholder: "e.g. 2499",
    helpText: "Positive maximum retail price in INR.",
  },
  {
    key: "customerCareDetails",
    label: "Customer Care",
    section: "packaging",
    inputType: "textarea",
    placeholder: "Customer care address, email, and helpline number",
    helpText: "Consumer grievance & support contact block.",
  },
  {
    key: "cmlNumber",
    label: "CML Number",
    section: "compliance",
    inputType: "text",
    placeholder: "e.g. 9300122111",
    helpText: "BIS CM/L license number stored as text to preserve leading zeros.",
  },
  {
    key: "isStandard",
    label: "IS Standard",
    section: "compliance",
    inputType: "text",
    placeholder: "e.g. IS-6721",
    helpText: "Indian Standard specification code; formatting and hyphens are preserved.",
  },
  {
    key: "complianceType",
    label: "Type",
    section: "compliance",
    inputType: "text",
    placeholder: "e.g. TYPE-1",
    helpText: "Certification or regulatory product type classification.",
  },
  {
    key: "complianceYear",
    label: "Year",
    section: "compliance",
    inputType: "text",
    placeholder: "e.g. 2023",
    helpText: "4-digit certification/standard year (1900-2100).",
  },
  {
    key: "complianceCategory",
    label: "Category",
    section: "compliance",
    inputType: "text",
    placeholder: "e.g. Sandal and Slippers",
    helpText: "Compliance/BIS product category label.",
  },
] as const;

export const STICKER_METADATA_SECTION_LABELS: Record<StickerMetadataSection, string> = {
  product: "Product Details",
  packaging: "Packaging Details",
  compliance: "Compliance Details",
};

const IMMUTABLE_STICKER_SYSTEM_KEYS = new Set(["id", "documentId", "document_id"]);

function normalizeOptionalText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  return trimmed.length > 0 ? trimmed : null;
}

export interface StickerMetadataValidationResult {
  ok: boolean;
  values: StickerMetadataValues;
  errors: Partial<Record<StickerMetadataFieldKey, string>>;
  formError?: string;
}

export function validateStickerMetadataPatch(
  rawBody: Record<string, unknown>
): StickerMetadataValidationResult {
  const immutableAttempted = Object.keys(rawBody).filter((k) =>
    IMMUTABLE_STICKER_SYSTEM_KEYS.has(k)
  );
  if (immutableAttempted.length > 0) {
    return {
      ok: false,
      values: {},
      errors: {},
      formError: `System identifier(s) cannot be modified: ${immutableAttempted.join(", ")}`,
    };
  }

  const values: StickerMetadataValues = {};
  const errors: Partial<Record<StickerMetadataFieldKey, string>> = {};

  if ("stickerIdentifier" in rawBody) {
    const rawId = normalizeOptionalText(rawBody.stickerIdentifier);
    if (!rawId) {
      errors.stickerIdentifier = "Sticker Identifier is required";
    } else {
      const upper = rawId.toUpperCase();
      if (upper.length < 2 || upper.length > 120) {
        errors.stickerIdentifier = "Sticker Identifier must be between 2 and 120 characters";
      } else if (!/^[A-Z0-9._\-\/]+$/.test(upper)) {
        errors.stickerIdentifier =
          "Sticker Identifier may only contain letters, digits, hyphens, slashes, dots, and underscores";
      } else {
        values.stickerIdentifier = upper;
      }
    }
  }

  if ("productName" in rawBody) {
    const prodName = normalizeOptionalText(rawBody.productName);
    if (!prodName) {
      errors.productName = "Product Name is required";
    } else if (prodName.length < 2 || prodName.length > 250) {
      errors.productName = "Product Name must be between 2 and 250 characters";
    } else {
      values.productName = prodName;
    }
  }

  if ("commonName" in rawBody) {
    const val = normalizeOptionalText(rawBody.commonName);
    if (val && val.length > 250) {
      errors.commonName = "Common Name must be 250 characters or fewer";
    } else {
      values.commonName = val;
    }
  }

  if ("netQuantity" in rawBody) {
    const val = normalizeOptionalText(rawBody.netQuantity);
    if (val && val.length > 120) {
      errors.netQuantity = "Net Quantity must be 120 characters or fewer";
    } else {
      values.netQuantity = val;
    }
  }

  if ("dimensions" in rawBody) {
    const val = normalizeOptionalText(rawBody.dimensions);
    if (val && val.length > 160) {
      errors.dimensions = "Dimensions must be 160 characters or fewer";
    } else {
      values.dimensions = val;
    }
  }

  if ("mrp" in rawBody) {
    const rawMrp = rawBody.mrp;
    if (rawMrp === null || rawMrp === undefined || String(rawMrp).trim() === "") {
      values.mrp = null;
    } else {
      const cleaned =
        typeof rawMrp === "number"
          ? rawMrp
          : Number(String(rawMrp).trim().replace(/[₹,\s]/g, "").replace(/^rs\.?/i, ""));
      if (!Number.isFinite(cleaned) || cleaned <= 0) {
        errors.mrp = "MRP must be a positive number greater than 0";
      } else {
        values.mrp = Math.round(cleaned * 100) / 100;
      }
    }
  }

  if ("customerCareDetails" in rawBody || "customerCare" in rawBody) {
    const rawCare = "customerCareDetails" in rawBody ? rawBody.customerCareDetails : rawBody.customerCare;
    const val = normalizeOptionalText(rawCare);
    if (val && val.length > 1000) {
      errors.customerCareDetails = "Customer Care details must be 1000 characters or fewer";
    } else {
      values.customerCareDetails = val;
    }
  }

  for (const key of COMPLIANCE_FIELD_KEYS) {
    if (!(key in rawBody)) continue;
    const normalized = normalizeComplianceValue(rawBody[key]);
    const parsed = SINGLE_FIELD_VALIDATORS[key].safeParse(normalized);
    if (!parsed.success) {
      errors[key] = parsed.error.issues[0]?.message ?? "Invalid value";
    } else {
      values[key] = parsed.data;
    }
  }

  if (Object.keys(errors).length > 0) {
    return {
      ok: false,
      values,
      errors,
      formError: "Please fix validation errors before saving.",
    };
  }

  return {
    ok: true,
    values,
    errors: {},
  };
}

export interface ExtendedStickerFieldValues {
  colorVariant?: string | null;
  sizeVariant?: string | null;
  manufacturerName?: string | null;
  manufacturingMonthYear?: string | null;
  packagedBy?: string | null;
  marketedBy?: string | null;
  countryOfOrigin?: string | null;
  bisCertificationUrl?: string | null;
  batchNumber?: string | null;
  defaultPrintCopies?: number | null;
}

export function validateExtendedStickerPatch(rawBody: Record<string, unknown>): {
  ok: boolean;
  values: ExtendedStickerFieldValues;
  errors: Record<string, string>;
} {
  const values: ExtendedStickerFieldValues = {};
  const errors: Record<string, string> = {};

  const textLimits: Array<[keyof Omit<ExtendedStickerFieldValues, "defaultPrintCopies">, number, string]> = [
    ["colorVariant", 120, "Colour"],
    ["sizeVariant", 120, "Size Variant"],
    ["manufacturerName", 200, "Name of the Manufacturer"],
    ["manufacturingMonthYear", 120, "Month / Year of Manufacturing"],
    ["packagedBy", 500, "Packaged By"],
    ["marketedBy", 500, "Packaged & Marketed By"],
    ["countryOfOrigin", 120, "Country of Origin"],
    ["bisCertificationUrl", 200, "BIS Certification URL"],
    ["batchNumber", 120, "Batch Number"],
  ];

  for (const [key, maxLen, label] of textLimits) {
    if (!(key in rawBody)) continue;
    const val = normalizeOptionalText(rawBody[key]);
    if (val && val.length > maxLen) {
      errors[key] = `${label} must be ${maxLen} characters or fewer`;
    } else {
      values[key] = val;
    }
  }

  if ("defaultPrintCopies" in rawBody) {
    const n = Number(rawBody.defaultPrintCopies);
    if (!Number.isInteger(n) || n < 1 || n > 100) {
      errors.defaultPrintCopies = "Default print copies must be an integer between 1 and 100";
    } else {
      values.defaultPrintCopies = n;
    }
  }

  return { ok: Object.keys(errors).length === 0, values, errors };
}

