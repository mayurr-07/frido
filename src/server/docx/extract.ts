import { createHash } from "node:crypto";
import mammoth from "mammoth";
import { normalizeComplianceValue } from "@/lib/compliance";
import {
  extractCmlNumberValue,
  linkVendorToSticker,
  VENDOR_CML_ENTRIES,
  type VendorCmlEntryInput,
  type VendorLinkStatus,
} from "@/lib/vendorCml";

export type ExtractedSticker = {
  stickerIdentifier: string | null;
  productName: string | null;
  commonName: string | null;
  netQuantity: string | null;
  dimensions: string | null;
  colorVariant: string | null;
  sizeVariant: string | null;
  manufacturingMonthYear: string | null;
  batchNumber: string | null;
  packagedBy: string | null;
  marketedBy: string | null;
  countryOfOrigin: string | null;
  mrp: number | null;
  customerCare: string | null;
  cmlNumber: string | null;
  isStandard: string | null;
  complianceType: string | null;
  complianceYear: string | null;
  complianceCategory: string | null;
  missingFields: string[];
  extractionStatus: "extracted" | "needs_attention" | "conflicted";
  extractionNote: string | null;
  familyKey: string | null;
  rawText: string;
};

export interface ExtractedStickerVariant {
  sequence: number;
  sourcePage: number;
  sourcePages: number[];
  sourceTableIndices: number[];
  copiesDetected: number;
  defaultPrintCopies: number;
  stickerIdentifier: string;
  familyKey: string | null;
  productName: string;
  commonName: string | null;
  netQuantity: string | null;
  colorVariant: string | null;
  sizeVariant: string | null;
  dimensions: string | null;
  ukSize: string | null;
  euSize: string | null;
  lengthCm: string | null;
  manufacturerName: string | null;
  isStandardDocText: string | null;
  bisCertificationUrl: string | null;
  cmlDocText: string | null;
  cmlNumber: string | null;
  isStandard: string | null;
  complianceType: string | null;
  complianceYear: string | null;
  complianceCategory: string | null;
  manufacturingMonthYear: string | null;
  manufacturingReferenceCode: string | null;
  batchNumber: string | null;
  packagedAndMarketedByName: string | null;
  packagedAndMarketedByAddress: string | null;
  packagedBy: string | null;
  marketedBy: string | null;
  countryOfOrigin: string | null;
  mrp: number | null;
  mrpRawText: string | null;
  customerCare: string | null;
  customerCareIntro: string | null;
  customerCareAddress: string | null;
  helpline: string | null;
  email: string | null;
  isiLogoDataUrl: string | null;
  vendorLinkStatus: VendorLinkStatus;
  vendorSerialNo: number | null;
  vendorName: string | null;
  vendorLinkNote: string | null;
  missingFields: string[];
  uncertainFields: string[];
  extractionStatus: "extracted" | "needs_attention" | "conflicted";
  extractionNote: string | null;
  rawTableText: string;
}

export interface MultiVariantDocxExtraction {
  filename: string;
  contentHash: string;
  fileSize: number;
  pagesProcessed: number;
  totalTablesRead: number;
  uniqueVariantsDetected: number;
  duplicateCopiesDetected: number;
  recordsRequiringReview: number;
  variants: ExtractedStickerVariant[];
}

const FIELD_LABELS: Array<{ key: keyof ExtractedSticker; labels: string[] }> = [
  { key: "commonName", labels: ["common name", "generic name", "common/generic name"] },
  { key: "productName", labels: ["product name", "name of the product", "article name", "product"] },
  { key: "netQuantity", labels: ["net quantity", "net qty", "quantity", "net content"] },
  { key: "dimensions", labels: ["dimensions", "dimension", "product dimensions", "size (cm)", "size/dimensions", "size / dimensions"] },
  // Explicit colour / variant fields only. A product name is never used as colour or size evidence.
  { key: "colorVariant", labels: ["colour", "color", "colour variant", "color variant", "shade", "colour name"] },
  { key: "sizeVariant", labels: ["size variant", "variant size", "size (variant)", "variant"] },
  { key: "manufacturingMonthYear", labels: ["month / year of manufacturing", "month/year of manufacturing", "manufacturing month", "mfg month", "date of manufacture", "mfg. date", "manufactured on"] },
  { key: "batchNumber", labels: ["batch number", "batch no", "lot number", "lot no"] },
  { key: "packagedBy", labels: ["packaged and marketed by", "packaged & marketed by", "packaged by", "packed by", "packer"] },
  { key: "marketedBy", labels: ["marketed by", "manufactured & marketed by", "mfg & mktd by", "manufactured by", "marketer"] },
  { key: "countryOfOrigin", labels: ["country of origin", "origin", "made in"] },
  { key: "mrp", labels: ["mrp", "maximum retail price", "mrp (incl. of all taxes)", "mrp inclusive of all taxes"] },
  { key: "customerCare", labels: ["customer care", "customer care details", "for customer care", "contact us", "care"] },
  { key: "cmlNumber", labels: ["cml number", "cml no.", "cml no", "cm/l no.", "cm/l number", "c/ml", "cm/l", "cml", "licence no", "license no"] },
  { key: "isStandard", labels: ["is standard", "is code", "indian standard", "bis standard", "is no"] },
  { key: "complianceType", labels: ["compliance type", "bis type", "is type", "type"] },
  { key: "complianceYear", labels: ["compliance year", "bis year", "is year", "year"] },
  { key: "complianceCategory", labels: ["compliance category", "bis category", "is category", "category"] },
];

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&ndash;/gi, "–")
    .replace(/&mdash;/gi, "—");
}

function stripTags(value: string): string {
  return decodeEntities(value.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

function extractParagraphLines(cellHtml: string): string[] {
  const pMatches = cellHtml.match(/<p[\s\S]*?<\/p>/gi);
  if (!pMatches || pMatches.length === 0) {
    const clean = stripTags(cellHtml);
    return clean ? [clean] : [];
  }
  return pMatches.map(stripTags).filter(Boolean);
}

/** Extracts table cell pairs from mammoth's HTML output: [[label, value], ...] */
export function extractTablePairs(html: string): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  const rows = html.match(/<tr[\s\S]*?<\/tr>/gi) ?? [];
  for (const row of rows) {
    const cells = (row.match(/<t[dh][\s\S]*?<\/t[dh]>/gi) ?? []).map(stripTags).filter(Boolean);
    if (cells.length >= 2) pairs.push([cells[0], cells.slice(1).join(" ")]);
  }
  return pairs;
}

function labelMatch(text: string): { key: keyof ExtractedSticker; value: string } | null {
  const normalized = text.toLowerCase().replace(/\s+/g, " ").trim();
  for (const field of FIELD_LABELS) {
    for (const label of field.labels) {
      if (normalized.startsWith(`${label}:`) || normalized.startsWith(`${label} -`)) {
        const value = text.replace(/^[^:\-]+[:\-]/, "").trim();
        if (value) return { key: field.key, value };
      }
    }
  }
  return null;
}

const MRP_PATTERN = /(?:₹|rs\.?\s*)\s*([\d,]+(?:\.\d{1,2})?)/i;

export function parseMrp(value: string | null): number | null {
  if (!value) return null;
  const match = value.match(MRP_PATTERN) ?? value.replace(/,/g, "").match(/(\d+(?:\.\d{1,2})?)/);
  if (!match) return null;
  const parsed = Number(match[1].replace(/,/g, ""));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function normalizeIdentifier(value: string | null): string | null {
  if (!value) return null;
  const tokens = value.toUpperCase().match(/[A-Z]{2,6}(?:[-_/][A-Z0-9]{1,8}){2,}/g);
  if (!tokens || tokens.length === 0) return null;
  return tokens[0].replace(/[_/]/g, "-");
}

function familyKey(identifier: string | null, productName: string | null): string | null {
  if (identifier) {
    const segments = identifier.split("-").filter(Boolean);
    if (segments.length >= 2 && /^\d{3,4}$/.test(segments[2] ?? "")) {
      return segments.slice(0, 2).join("-");
    }
    return segments.slice(0, 3).join("-");
  }
  if (!productName) return null;
  const words = productName.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  return words.slice(0, 3).join("-");
}

/**
 * Normalizes wrapped paragraphs cleanly: starts a new line for headings such as
 * Address:, Helpline -, Email -, while joining mid-sentence word wraps with a space.
 */
function normalizeMultilineLines(lines: string[]): string[] {
  const merged: string[] = [];
  for (const line of lines) {
    const cleaned = line.replace(/\s+/g, " ").trim();
    if (!cleaned) continue;
    const startsNewBlock =
      merged.length === 0 ||
      /^(address\s*:|helpline\b|email\b|in case of\b|for details\b|\d+\/\d+\b)/i.test(cleaned);
    if (startsNewBlock) {
      merged.push(cleaned);
    } else {
      merged[merged.length - 1] = `${merged[merged.length - 1]} ${cleaned}`;
    }
  }
  return merged;
}

function parseSizeDimensions(raw: string | null): {
  ukSize: string | null;
  euSize: string | null;
  lengthCm: string | null;
  sizeVariant: string | null;
} {
  if (!raw) {
    return { ukSize: null, euSize: null, lengthCm: null, sizeVariant: null };
  }
  const ukMatch = raw.match(/(\d+(?:\.\d+)?)\s*UK/i);
  const euMatch = raw.match(/\(?\s*(\d+(?:\.\d+)?)\s*EU\s*\)?/i);
  const lenMatch = raw.match(/Length\s+(\d+(?:\.\d+)?\s*CM)/i);
  const ukSize = ukMatch ? ukMatch[1] : null;
  const euSize = euMatch ? euMatch[1] : null;
  const lengthCm = lenMatch ? lenMatch[1].replace(/\s+/g, " ").toUpperCase() : null;
  return {
    ukSize,
    euSize,
    lengthCm,
    sizeVariant: ukSize ? `${ukSize} UK` : null,
  };
}

function parseSingleStickerTableHtml(
  tableHtml: string,
  tableIndex: number,
  filename: string,
  vendors: Array<VendorCmlEntryInput & { id?: string }>
): ExtractedStickerVariant {
  const rows = tableHtml.match(/<tr[\s\S]*?<\/tr>/gi) ?? [];

  let commonName: string | null = null;
  let productName: string | null = null;
  let netQuantity: string | null = null;
  let colorVariant: string | null = null;
  let dimensions: string | null = null;
  let manufacturerName: string | null = null;
  let isStandardDocText: string | null = null;
  let bisCertificationUrl: string | null = null;
  let cmlDocText: string | null = null;
  let cmlNumber: string | null = null;
  let isiLogoDataUrl: string | null = null;
  let manufacturingMonthYear: string | null = null;
  let manufacturingReferenceCode: string | null = null;
  let batchNumber: string | null = null;
  let packagedAndMarketedByName: string | null = null;
  let packagedAndMarketedByAddress: string | null = null;
  let packagedBy: string | null = null;
  let marketedBy: string | null = null;
  let countryOfOrigin: string | null = null;
  let mrp: number | null = null;
  let mrpRawText: string | null = null;
  let customerCare: string | null = null;
  let customerCareIntro: string | null = null;
  let customerCareAddress: string | null = null;
  let helpline: string | null = null;
  let email: string | null = null;
  let explicitIdentifier: string | null = null;

  const rawTextParts: string[] = [];

  for (const row of rows) {
    const cellsHtml = row.match(/<t[dh][\s\S]*?<\/t[dh]>/gi) ?? [];
    if (cellsHtml.length < 2) continue;

    const leftLines = extractParagraphLines(cellsHtml[0] ?? "");
    const rightCellsHtml = cellsHtml.slice(1).join(" ");
    const rightLines = extractParagraphLines(rightCellsHtml);
    const leftText = leftLines.join(" ").trim();
    const rightText = rightLines.join(" ").trim();
    const lowerLeft = leftText.toLowerCase();

    rawTextParts.push(`${leftText}: ${rightText}`);

    // Extract embedded ISI or mark PNG inside any cell
    const imgMatch = rightCellsHtml.match(/<img[^>]+src="(data:image\/[^"]+)"/i);
    if (imgMatch && !isiLogoDataUrl) {
      isiLogoDataUrl = imgMatch[1];
    }

    if (/^common\s+name\b/i.test(lowerLeft) || /^generic\s+name\b/i.test(lowerLeft)) {
      commonName = rightText || null;
    } else if (/^product\s+name\b/i.test(lowerLeft) || /^article\s+name\b/i.test(lowerLeft)) {
      productName = rightText || null;
    } else if (/^net\s+quantity\b/i.test(lowerLeft) || /^net\s+qty\b/i.test(lowerLeft)) {
      netQuantity = rightText || null;
    } else if (/^colou?r\b/i.test(lowerLeft)) {
      colorVariant = rightText || null;
    } else if (/^size\s*\/?\s*dimensions?\b/i.test(lowerLeft) || /^dimensions?\b/i.test(lowerLeft)) {
      dimensions = rightText || null;
    } else if (/^name\s+of\s+the\s+manufacturer\b/i.test(lowerLeft) || /^manufacturer\b/i.test(lowerLeft)) {
      manufacturerName = rightText || null;
    } else if (/^is\s+\d+/i.test(lowerLeft) || /bis\s+certification/i.test(lowerLeft) || /c\/?ml/i.test(rightText)) {
      const isLine = leftLines.find((l) => /^IS\s+\d+/i.test(l)) ?? leftText.match(/IS\s+\d+(?:\s*:\s*\d{4})?/i)?.[0] ?? null;
      if (isLine) isStandardDocText = isLine.replace(/\s+/g, " ").trim();
      const urlMatch = leftText.match(/(?:https?:\/\/|www\.)[^\s]+/i);
      if (urlMatch) bisCertificationUrl = urlMatch[0];
      if (rightText) {
        cmlDocText = rightText.replace(/\s+/g, " ").trim();
        cmlNumber = extractCmlNumberValue(cmlDocText);
      }
    } else if (/month\s*\/?\s*year\s+of\s+manufacturing/i.test(lowerLeft) || /^mfg\b/i.test(lowerLeft)) {
      manufacturingMonthYear = rightText || null;
      const codeMatch = rightText.match(/\(([A-Z0-9]{2,}(?:-[A-Z0-9]+)+)\)/i);
      if (codeMatch) {
        manufacturingReferenceCode = codeMatch[1].toUpperCase();
      }
    } else if (/^packaged\s*(?:&|and)?\s*marketed\s*by\b/i.test(lowerLeft)) {
      const normalized = normalizeMultilineLines(rightLines);
      const addrIdx = normalized.findIndex((l) => /^address\s*:/i.test(l));
      if (addrIdx > 0) {
        packagedAndMarketedByName = normalized.slice(0, addrIdx).join(" ");
        packagedAndMarketedByAddress = normalized
          .slice(addrIdx)
          .join(" ")
          .replace(/^address\s*:\s*/i, "")
          .trim();
      } else if (normalized.length > 0) {
        packagedAndMarketedByName = normalized[0];
        packagedAndMarketedByAddress = normalized.slice(1).join(", ") || null;
      }
      const joined = normalized.join("\n");
      packagedBy = joined || null;
      marketedBy = joined || null;
    } else if (/^country\s+of\s+origin\b/i.test(lowerLeft)) {
      countryOfOrigin = rightText || null;
    } else if (/^mrp\b/i.test(lowerLeft) || /maximum\s+retail\s+price/i.test(lowerLeft)) {
      mrpRawText = rightText || null;
      mrp = parseMrp(rightText);
    } else if (/^customer\s+care\b/i.test(lowerLeft)) {
      const normalized = normalizeMultilineLines(rightLines);
      customerCare = normalized.join("\n") || null;
      for (const line of normalized) {
        if (/^helpline\s*[:\-–]/i.test(line)) {
          helpline = line.replace(/^helpline\s*[:\-–]\s*/i, "").trim() || null;
        } else if (/^email\s*[:\-–]/i.test(line)) {
          email = line.replace(/^email\s*[:\-–]\s*/i, "").trim() || null;
        } else if (/complaint|contact\s+customer\s+care/i.test(line) && !customerCareIntro) {
          customerCareIntro = line;
        } else if (!customerCareAddress) {
          customerCareAddress = line;
        } else {
          customerCareAddress = `${customerCareAddress} ${line}`.trim();
        }
      }
    } else if (/^(sticker\s+identifier|identifier|sku|product\s+code)\b/i.test(lowerLeft)) {
      explicitIdentifier = rightText || null;
    } else if (/^batch\s+(no|number)\b/i.test(lowerLeft)) {
      batchNumber = rightText || null;
    }
  }

  const parsedSize = parseSizeDimensions(dimensions);
  const resolvedBaseCode =
    manufacturingReferenceCode ??
    normalizeIdentifier(explicitIdentifier) ??
    normalizeIdentifier(filename);
  const sizeSuffix = parsedSize.ukSize ? `UK${parsedSize.ukSize}` : `V${tableIndex}`;
  const stickerIdentifier = explicitIdentifier
    ? explicitIdentifier.toUpperCase()
    : resolvedBaseCode
    ? `${resolvedBaseCode}-${sizeSuffix}`
    : `${filename.replace(/\.docx$/i, "").replace(/[^a-zA-Z0-9]+/g, "-").toUpperCase()}-${sizeSuffix}`;

  const computedFamilyKey = familyKey(resolvedBaseCode ?? stickerIdentifier, productName);

  // Link strictly through verified CML number + manufacturer name
  const vendorOutcome = linkVendorToSticker({
    manufacturerName,
    cmlNumber,
    isStandard: isStandardDocText,
    vendors,
  });

  const vendorIs = vendorOutcome.vendor?.isStandard ?? null;
  const resolvedIsStandard =
    isStandardDocText ?? (vendorIs ? normalizeComplianceValue(vendorIs) : null);

  const missingFields: string[] = [];
  if (!productName) missingFields.push("Product Name");
  if (!commonName) missingFields.push("Common Name");
  if (!netQuantity) missingFields.push("Net Quantity");
  if (!colorVariant) missingFields.push("Colour");
  if (!dimensions) missingFields.push("Size/Dimensions");
  if (!manufacturerName) missingFields.push("Name of the Manufacturer");
  if (!resolvedIsStandard) missingFields.push("IS Standard");
  if (!cmlNumber) missingFields.push("CML Number");
  if (!manufacturingMonthYear) missingFields.push("Month / Year of Manufacturing");
  if (!marketedBy && !packagedBy) missingFields.push("Packaged and Marketed by");
  if (!countryOfOrigin) missingFields.push("Country of Origin");
  if (!mrp) missingFields.push("MRP");
  if (!customerCare) missingFields.push("Customer Care");

  const uncertainFields: string[] = [];
  if (vendorOutcome.status !== "linked" && vendorOutcome.note) {
    uncertainFields.push(vendorOutcome.note);
  }
  if (!resolvedBaseCode) {
    uncertainFields.push("No manufacturing reference code found in document; generated variant identifier.");
  }

  const criticalMissing = !productName || !mrp || !stickerIdentifier;
  const extractionStatus: ExtractedStickerVariant["extractionStatus"] =
    vendorOutcome.status === "mismatch"
      ? "conflicted"
      : criticalMissing || uncertainFields.length > 0
      ? "needs_attention"
      : "extracted";

  const notes: string[] = [];
  if (missingFields.length > 0) {
    notes.push(`Missing field(s): ${missingFields.join(", ")}.`);
  }
  if (uncertainFields.length > 0) {
    notes.push(uncertainFields.join(" "));
  }

  return {
    sequence: tableIndex,
    sourcePage: Math.ceil(tableIndex / 2),
    sourcePages: [Math.ceil(tableIndex / 2)],
    sourceTableIndices: [tableIndex],
    copiesDetected: 1,
    defaultPrintCopies: 1,
    stickerIdentifier,
    familyKey: computedFamilyKey,
    productName: productName ?? "Unidentified product (verify DOCX)",
    commonName,
    netQuantity,
    colorVariant,
    sizeVariant: parsedSize.sizeVariant,
    dimensions,
    ukSize: parsedSize.ukSize,
    euSize: parsedSize.euSize,
    lengthCm: parsedSize.lengthCm,
    manufacturerName,
    isStandardDocText,
    bisCertificationUrl,
    cmlDocText,
    cmlNumber,
    isStandard: resolvedIsStandard,
    complianceType: vendorOutcome.vendor ? normalizeComplianceValue(vendorOutcome.vendor.complianceType) : null,
    complianceYear: vendorOutcome.vendor ? normalizeComplianceValue(vendorOutcome.vendor.complianceYear) : null,
    complianceCategory: vendorOutcome.vendor ? normalizeComplianceValue(vendorOutcome.vendor.complianceCategory) : null,
    manufacturingMonthYear,
    manufacturingReferenceCode,
    batchNumber,
    packagedAndMarketedByName,
    packagedAndMarketedByAddress,
    packagedBy,
    marketedBy,
    countryOfOrigin,
    mrp,
    mrpRawText,
    customerCare,
    customerCareIntro,
    customerCareAddress,
    helpline,
    email,
    isiLogoDataUrl,
    vendorLinkStatus: vendorOutcome.status,
    vendorSerialNo: vendorOutcome.vendor?.serialNo ?? null,
    vendorName: vendorOutcome.vendor?.vendorName ?? null,
    vendorLinkNote: vendorOutcome.note,
    missingFields,
    uncertainFields,
    extractionStatus,
    extractionNote: notes.length > 0 ? notes.join(" ") : null,
    rawTableText: rawTextParts.join("\n"),
  };
}

function variantSignature(v: ExtractedStickerVariant): string {
  return [
    v.productName.trim().toLowerCase(),
    (v.commonName ?? "").trim().toLowerCase(),
    (v.netQuantity ?? "").trim().toLowerCase(),
    (v.colorVariant ?? "").trim().toLowerCase(),
    (v.dimensions ?? "").trim().toLowerCase(),
    (v.manufacturerName ?? "").trim().toLowerCase(),
    (v.cmlNumber ?? "").trim().toLowerCase(),
    (v.isStandardDocText ?? "").trim().toLowerCase(),
    (v.manufacturingMonthYear ?? "").trim().toLowerCase(),
    v.mrp ?? "",
  ].join("|");
}

/**
 * Multi-page / multi-variant sticker DOCX extractor (e.g. CCASS-CB-ALL (9609).docx).
 * Detects duplicate physical copies of the same size variant per page instead of
 * creating duplicate library entries, preserves all source fields, and links verified
 * vendor CML metadata strictly by manufacturer + CML number.
 */
export async function extractMultiVariantDocx(
  buffer: Buffer,
  filename: string,
  vendors: Array<VendorCmlEntryInput & { id?: string }> = [...VENDOR_CML_ENTRIES]
): Promise<MultiVariantDocxExtraction> {
  const htmlResult = await mammoth.convertToHtml({ buffer });
  const tables = htmlResult.value.match(/<table[\s\S]*?<\/table>/gi) ?? [];
  const contentHash = createHash("sha256").update(buffer).digest("hex");

  const rawVariants = tables.map((tableHtml, idx) =>
    parseSingleStickerTableHtml(tableHtml, idx + 1, filename, vendors)
  );

  // Deduplicate identical physical copies while preserving original extraction sequence
  const grouped: ExtractedStickerVariant[] = [];
  const bySignature = new Map<string, number>();

  for (const variant of rawVariants) {
    const sig = variantSignature(variant);
    const existingIdx = bySignature.get(sig);
    if (existingIdx !== undefined) {
      const target = grouped[existingIdx];
      target.copiesDetected += 1;
      target.defaultPrintCopies = target.copiesDetected;
      target.sourceTableIndices.push(...variant.sourceTableIndices);
      for (const pg of variant.sourcePages) {
        if (!target.sourcePages.includes(pg)) target.sourcePages.push(pg);
      }
      if (!target.isiLogoDataUrl && variant.isiLogoDataUrl) {
        target.isiLogoDataUrl = variant.isiLogoDataUrl;
      }
    } else {
      const nextSequence = grouped.length + 1;
      const inferredPage =
        tables.length >= 2 && tables.length % 2 === 0
          ? Math.ceil(variant.sourceTableIndices[0] / 2)
          : nextSequence;
      grouped.push({
        ...variant,
        sequence: nextSequence,
        sourcePage: inferredPage,
        sourcePages: [inferredPage],
      });
      bySignature.set(sig, grouped.length - 1);
    }
  }

  const duplicateCopiesDetected = rawVariants.length - grouped.length;
  const maxPage = grouped.reduce((max, v) => Math.max(max, ...v.sourcePages, v.sourcePage), 0);
  const recordsRequiringReview = grouped.filter((v) => v.extractionStatus !== "extracted").length;

  return {
    filename,
    contentHash,
    fileSize: buffer.length,
    pagesProcessed: maxPage || grouped.length,
    totalTablesRead: rawVariants.length,
    uniqueVariantsDetected: grouped.length,
    duplicateCopiesDetected,
    recordsRequiringReview,
    variants: grouped,
  };
}

/**
 * Legacy single-sticker DOCX extraction. Reads the submitted Word binary with mammoth,
 * combines table cell pairs with labelled text lines, and reports missing or
 * contradictory evidence instead of guessing.
 */
export async function extractStickerFromDocx(
  buffer: Buffer,
  filename: string
): Promise<ExtractedSticker> {
  const [raw, html] = await Promise.all([
    mammoth.extractRawText({ buffer }),
    mammoth.convertToHtml({ buffer }),
  ]);

  const text = raw.value.replace(/\u00a0/g, " ");
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const fields: Record<string, string> = {};

  // Table pairs are the strongest signal on prize stickers.
  for (const [label, value] of extractTablePairs(html.value)) {
    const normalizedLabel = label.toLowerCase().replace(/[:\s]+$/, "");
    const field = FIELD_LABELS.find((f) => f.labels.some((l) => normalizedLabel.startsWith(l)));
    if (field && value && !fields[field.key as string]) {
      fields[field.key as string] = value;
    }
  }

  // Labelled text lines fill gaps.
  for (const line of lines) {
    const match = labelMatch(line);
    if (match && !fields[match.key as string]) {
      fields[match.key as string] = match.value;
    }
  }

  // Identifier: explicit label first, then the first FRD-style token in the document.
  const identifierLabel = lines.find((line) => /^(sticker identifier|identifier|product code|sku)\b/i.test(line));
  const identifier =
    normalizeIdentifier(identifierLabel?.replace(/^[^:\-]+[:\-]/, "") ?? null) ??
    normalizeIdentifier(lines.join(" ")) ??
    normalizeIdentifier(filename);

  const productName = fields.productName?.trim() || null;
  const mrpValues = Array.from(
    new Set(
      (text.match(new RegExp(MRP_PATTERN, "gi")) ?? [])
        .map((entry) => parseMrp(entry))
        .filter((value): value is number => value !== null)
    )
  );
  const declaredMrp = parseMrp(fields.mrp ?? null) ?? (mrpValues.length === 1 ? mrpValues[0] : null);

  // Critical fields: absence blocks automatic matching confirmation.
  const criticalMissing: string[] = [];
  if (!identifier) criticalMissing.push("Sticker Identifier");
  if (!productName) criticalMissing.push("Product Name");
  if (!declaredMrp) criticalMissing.push("MRP");

  // Informational fields: absence is recorded as a warning but does NOT block confirmation.
  const informationalMissing: string[] = [];
  if (!fields.netQuantity) informationalMissing.push("Net Quantity");
  if (!fields.dimensions) informationalMissing.push("Dimensions");
  if (!fields.marketedBy && !fields.packagedBy) informationalMissing.push("Packaged & Marketed By");

  // missingFields preserves the full list for UI display (Sticker Library, Inspect drawer).
  const missingFields: string[] = [...criticalMissing, ...informationalMissing];

  const conflicts: string[] = [];
  if (mrpValues.length > 1) {
    conflicts.push(`Multiple different MRP values found: ${mrpValues.map((v) => `₹${v}`).join(", ")}`);
  }
  if (!productName && !fields.commonName) {
    conflicts.push("Document has no identifiable product name in its tables or text.");
  }

  // Only truly blocking issues cause needs_attention.
  // Informational-only warnings keep extractionStatus as "extracted".
  const extractionStatus: ExtractedSticker["extractionStatus"] =
    conflicts.length > 0 || criticalMissing.length > 0 ? "needs_attention" : "extracted";

  const notes: string[] = [];
  if (conflicts.length > 0) notes.push(conflicts.join(" "));
  if (criticalMissing.length > 0) {
    notes.push(
      `Missing critical field(s): ${criticalMissing.join(", ")}. Automatic confirmation is blocked until verified.`
    );
  }
  if (informationalMissing.length > 0) {
    notes.push(`Informational warning — missing field(s): ${informationalMissing.join(", ")}.`);
  }
  const extractionNote = notes.length > 0 ? notes.join(" ") : null;

  const marketedValue = fields.marketedBy ?? fields.packagedBy ?? null;

  return {
    stickerIdentifier: identifier,
    productName,
    commonName: fields.commonName ?? null,
    netQuantity: fields.netQuantity ?? null,
    dimensions: fields.dimensions ?? null,
    colorVariant: fields.colorVariant ?? null,
    sizeVariant: fields.sizeVariant ?? null,
    manufacturingMonthYear: fields.manufacturingMonthYear ?? null,
    batchNumber: fields.batchNumber ?? null,
    packagedBy: fields.packagedBy ?? null,
    marketedBy: marketedValue,
    countryOfOrigin: fields.countryOfOrigin ?? null,
    mrp: declaredMrp,
    customerCare: fields.customerCare ?? null,
    cmlNumber: normalizeComplianceValue(fields.cmlNumber),
    isStandard: normalizeComplianceValue(fields.isStandard),
    complianceType: normalizeComplianceValue(fields.complianceType),
    complianceYear: normalizeComplianceValue(fields.complianceYear),
    complianceCategory: normalizeComplianceValue(fields.complianceCategory),
    missingFields,
    extractionStatus,
    extractionNote,
    familyKey: familyKey(identifier, productName),
    rawText: text.slice(0, 20000),
  };
}
