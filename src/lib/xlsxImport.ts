import JSZip from "jszip";
import Papa from "papaparse";
import { normalizeComplianceValue, normalizeCsvComplianceType } from "@/lib/compliance";
import { sanitizeCsvFormula, type ParsedProductData } from "@/lib/csv";
import {
  classifyCanonicalProductCategory,
  cleanCmlValue,
  extractRawCmlList,
} from "@/lib/productCategories";

export type WorkbookSheetRole = "products" | "vendors" | "other";

export interface WorkbookSheetSummary {
  name: string;
  rowCount: number;
  headers: string[];
  role: WorkbookSheetRole;
}

export interface VendorSheetRow {
  rowNumber: number;
  vendorName: string;
  cmlNumber: string | null;
  isStandard: string | null;
  complianceYear: string | null;
  raw: Record<string, string>;
  issues: string[];
}

export interface ParsedWorkbookRow {
  rowNumber: number;
  sheetName: string;
  data: ParsedProductData;
  raw: Record<string, string>;
  cmlCandidates: string[];
  hasMultipleCml: boolean;
  isUncategorized: boolean;
  canonicalCategory: string | null;
  hardIssues: string[];
  uncertainFlags: string[];
  isComplete: boolean;
}

export interface ParsedWorkbook {
  filename: string;
  productSheetName: string;
  vendorSheetName: string | null;
  sheets: WorkbookSheetSummary[];
  headers: string[];
  columnMappings: Record<string, string>;
  unknownColumns: string[];
  rows: ParsedWorkbookRow[];
  vendorRows: VendorSheetRow[];
  totalRows: number;
}

export type ReconciliationGroup =
  | "new"
  | "unchanged"
  | "exact_duplicate"
  | "conflict"
  | "invalid_incomplete";

export interface FieldDiff {
  field: string;
  label: string;
  existingValue: string | null;
  incomingValue: string | null;
  isManualProtected?: boolean;
}

export interface ExistingProductSnapshot {
  productCode: string;
  name: string | null;
  scanIdentifier: string | null;
  categoryCode: string | null;
  brand: string | null;
  color: string | null;
  size: string | null;
  mrp: string | number | null;
  type: string | null;
  catalogCategory: string | null;
  cmlNumber: string | null;
  isStandard: string | null;
  complianceType: string | null;
  complianceYear: string | null;
  complianceCategory: string | null;
  manualEditedFields?: string[] | null;
  isValid: boolean;
}

export interface ReconciledWorkbookRow {
  rowNumber: number;
  sheetName: string;
  productCode: string;
  name: string;
  group: ReconciliationGroup;
  conflictSource: null | "existing_database" | "within_workbook";
  data: ParsedProductData;
  raw: Record<string, string>;
  cmlCandidates: string[];
  hasMultipleCml: boolean;
  isUncategorized: boolean;
  canonicalCategory: string | null;
  hardIssues: string[];
  uncertainFlags: string[];
  diffs: FieldDiff[];
  recommendedAction: "insert" | "skip" | "review";
}

export interface ReconciliationSummary {
  totalRows: number;
  newCount: number;
  unchangedCount: number;
  exactDuplicateCount: number;
  conflictCount: number;
  invalidIncompleteCount: number;
  uncertainReviewCount: number;
  vendorRowCount: number;
}

export class XlsxStructureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XlsxStructureError";
  }
}

const normalizeHeader = (value: string): string =>
  value
    .replace(/^\uFEFF/, "")
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");

const PRODUCT_COLUMN_MAP: Array<{
  key: string;
  label: string;
  aliases: string[];
}> = [
  { key: "productCode", label: "Product Code / SKU", aliases: ["product code", "sku", "code", "item code"] },
  { key: "name", label: "Product Name", aliases: ["name", "product name", "item name", "title"] },
  { key: "categoryCode", label: "Category Code", aliases: ["category code"] },
  { key: "description", label: "Description", aliases: ["description", "desc", "product description"] },
  {
    key: "scanIdentifier",
    label: "Barcode / Scan ID",
    aliases: ["scan identifier", "barcode", "ean", "upc", "scan id"],
  },
  { key: "brand", label: "Brand", aliases: ["brand", "brand name"] },
  { key: "color", label: "Color", aliases: ["color", "colour"] },
  { key: "size", label: "Size", aliases: ["size", "variant size"] },
  { key: "lengthCm", label: "Length", aliases: ["length", "length cm", "length mm"] },
  { key: "widthCm", label: "Width", aliases: ["width", "width cm", "width mm"] },
  { key: "heightCm", label: "Height", aliases: ["height", "height cm", "height mm"] },
  { key: "weightG", label: "Weight", aliases: ["weight", "weight g", "weight gm", "weight gms"] },
  { key: "basePrice", label: "Base Price", aliases: ["base price"] },
  { key: "costPrice", label: "Cost Price", aliases: ["cost price"] },
  { key: "mrp", label: "MRP", aliases: ["mrp", "price", "retail price", "max retail price"] },
  { key: "enabled", label: "Enabled", aliases: ["enabled", "active", "is enabled"] },
  { key: "type", label: "Type", aliases: ["type", "product type"] },
  { key: "componentProductCode", label: "Component Product Code", aliases: ["component product code", "component code"] },
  {
    key: "catalogCategory",
    label: "Catalog Category",
    aliases: ["catalog category full name", "catalog category", "product category"],
  },
  { key: "subCategory", label: "Sub Category", aliases: ["sub category", "subcategory", "category name"] },
  {
    key: "cmlNumber",
    label: "CM/L Number",
    aliases: ["cml number", "cml no", "cml no.", "cm/l", "cm l number", "cml", "bis cml"],
  },
  {
    key: "isStandard",
    label: "IS Standard",
    aliases: ["is standard", "is code", "is no", "indian standard", "bis standard"],
  },
  {
    key: "complianceType",
    label: "Compliance Type",
    aliases: ["compliance type", "bis type", "is type", "certification type"],
  },
  {
    key: "complianceYear",
    label: "Compliance Year",
    aliases: ["compliance year", "bis year", "is year", "year"],
  },
  {
    key: "complianceCategory",
    label: "Compliance Category",
    aliases: ["compliance category", "bis category", "is category", "category"],
  },
];

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

function columnLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function cleanCellValue(value: string | undefined): string | null {
  if (value === undefined || value === null) return null;
  const cleaned = value.replace(/^\uFEFF/, "").trim();
  return cleaned.length > 0 ? cleaned : null;
}

function parseMoneyStrict(value: string | null): { value: number | null; issue?: string } {
  if (value === null) return { value: null, issue: "Missing MRP" };
  const normalized = value.replace(/[₹,\s]/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(normalized)) {
    return { value: null, issue: `Invalid MRP "${value}"` };
  }
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return { value: null, issue: `MRP must be greater than zero ("${value}")` };
  }
  return { value: Math.round(parsed * 100) / 100 };
}

function parseOptionalNumber(value: string | null): number | null {
  if (value === null) return null;
  const normalized = value.replace(/[₹,\s]/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(normalized)) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) / 100 : null;
}

function parseEnabled(value: string | null): boolean | null {
  if (value === null) return null;
  const norm = value.toLowerCase();
  if (["true", "yes", "1", "y", "active"].includes(norm)) return true;
  if (["false", "no", "0", "n", "inactive"].includes(norm)) return false;
  return null;
}

function parseSharedStrings(xml: string | undefined): string[] {
  if (!xml) return [];
  const strings: string[] = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let siMatch: RegExpExecArray | null;
  while ((siMatch = siRe.exec(xml))) {
    const tParts: string[] = [];
    const tRe = /<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/g;
    let tMatch: RegExpExecArray | null;
    while ((tMatch = tRe.exec(siMatch[1]))) {
      tParts.push(decodeXmlEntities(tMatch[1]));
    }
    strings.push(tParts.join(""));
  }
  return strings;
}

function parseSheetMatrix(xml: string, sharedStrings: string[]): string[][] {
  const matrix: string[][] = [];
  const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null;

  while ((rowMatch = rowRe.exec(xml))) {
    const rowValues: string[] = [];
    let fallbackColIdx = 0;

    // Supports both self-closing (<c r="E2" s="1"/>) and value-bearing (<c r="A2" t="s"><v>0</v></c>) cells
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cellMatch: RegExpExecArray | null;

    while ((cellMatch = cellRe.exec(rowMatch[2]))) {
      const attrs = cellMatch[1];
      const inner = cellMatch[2] ?? "";

      const refMatch = /\br="([A-Z]+)\d+"/.exec(attrs);
      const colIdx = refMatch ? columnLettersToIndex(refMatch[1]) : fallbackColIdx;
      fallbackColIdx = colIdx + 1;

      const typeMatch = /\bt="([^"]+)"/.exec(attrs);
      const cellType = typeMatch ? typeMatch[1] : "";

      let textVal = "";
      if (cellType === "inlineStr") {
        const tParts: string[] = [];
        const tRe = /<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/g;
        let tm: RegExpExecArray | null;
        while ((tm = tRe.exec(inner))) {
          tParts.push(decodeXmlEntities(tm[1]));
        }
        textVal = tParts.join("");
      } else {
        const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
        if (vMatch) {
          const rawV = decodeXmlEntities(vMatch[1]);
          if (cellType === "s") {
            const idx = Number(rawV);
            textVal = Number.isInteger(idx) && sharedStrings[idx] !== undefined ? sharedStrings[idx] : "";
          } else if (cellType === "b") {
            textVal = rawV === "1" ? "TRUE" : "FALSE";
          } else {
            textVal = rawV;
          }
        }
      }

      rowValues[colIdx] = textVal.trim();
    }

    if (rowValues.some((v) => v && v.length > 0)) {
      matrix.push(rowValues);
    }
  }

  return matrix;
}

export async function parseWorkbookBuffer(
  input: ArrayBuffer | Uint8Array,
  filename: string
): Promise<ParsedWorkbook> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(input);
  } catch {
    throw new XlsxStructureError("Invalid .xlsx archive. Upload a valid Excel (.xlsx) workbook.");
  }

  const workbookXml = await zip.file("xl/workbook.xml")?.async("text");
  const relsXml = await zip.file("xl/_rels/workbook.xml.rels")?.async("text");
  if (!workbookXml || !relsXml) {
    throw new XlsxStructureError("Missing workbook metadata inside the .xlsx archive.");
  }

  const sharedStringsXml = await zip.file("xl/sharedStrings.xml")?.async("text");
  const sharedStrings = parseSharedStrings(sharedStringsXml);

  const relTargetById = new Map<string, string>();
  const relRe = /<Relationship\b([^>]*?)\/?>(?:<\/Relationship>)?/g;
  let relMatch: RegExpExecArray | null;
  while ((relMatch = relRe.exec(relsXml))) {
    const attrs = relMatch[1];
    const id = /\bId="([^"]+)"/.exec(attrs)?.[1];
    const target = /\bTarget="([^"]+)"/.exec(attrs)?.[1];
    if (id && target) {
      const normalized = target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^xl\//, "")}`;
      relTargetById.set(id, normalized);
    }
  }

  const sheetEntries: Array<{ name: string; target: string }> = [];
  const sheetTagRe = /<sheet\b([^>]*?)\/?>(?:<\/sheet>)?/g;
  let sMatch: RegExpExecArray | null;
  while ((sMatch = sheetTagRe.exec(workbookXml))) {
    const attrs = sMatch[1];
    const name = decodeXmlEntities(/\bname="([^"]+)"/.exec(attrs)?.[1] ?? "Sheet");
    const rId = /\br:id="([^"]+)"/.exec(attrs)?.[1];
    const target = rId ? relTargetById.get(rId) : undefined;
    if (target) {
      sheetEntries.push({ name, target });
    }
  }

  if (sheetEntries.length === 0) {
    throw new XlsxStructureError("No worksheets found inside the workbook.");
  }

  const parsedSheets: Array<{
    name: string;
    headers: string[];
    rows: Array<Record<string, string>>;
    role: WorkbookSheetRole;
    columnMappings: Record<string, string>;
  }> = [];

  for (const sheet of sheetEntries) {
    const xml = await zip.file(sheet.target)?.async("text");
    if (!xml) continue;
    const matrix = parseSheetMatrix(xml, sharedStrings);
    if (matrix.length === 0) {
      parsedSheets.push({
        name: sheet.name,
        headers: [],
        rows: [],
        role: "other",
        columnMappings: {},
      });
      continue;
    }

    const rawHeaders = matrix[0].map((cell, idx) => cleanCellValue(cell) ?? `Column_${idx + 1}`);
    const rowObjects: Array<Record<string, string>> = [];
    for (let r = 1; r < matrix.length; r++) {
      const cells = matrix[r];
      const obj: Record<string, string> = {};
      let hasValue = false;
      for (let c = 0; c < rawHeaders.length; c++) {
        const val = cleanCellValue(cells[c]) ?? "";
        if (val) hasValue = true;
        obj[rawHeaders[c]] = val;
      }
      if (hasValue) rowObjects.push(obj);
    }

    const normalizedHeaders = rawHeaders.map(normalizeHeader);
    const hasSku = normalizedHeaders.some((h) =>
      PRODUCT_COLUMN_MAP[0].aliases.includes(h)
    );
    const hasName = normalizedHeaders.some((h) =>
      PRODUCT_COLUMN_MAP[1].aliases.includes(h)
    );
    const hasVendorHeader =
      normalizedHeaders.some((h) => h === "vendor" || h === "vendor name") &&
      normalizedHeaders.some((h) => h.includes("cm/l") || h.includes("cml"));

    let role: WorkbookSheetRole = "other";
    const columnMappings: Record<string, string> = {};

    if (hasSku && hasName) {
      role = "products";
      for (const header of rawHeaders) {
        const norm = normalizeHeader(header);
        const mapped = PRODUCT_COLUMN_MAP.find((f) => f.aliases.includes(norm));
        if (mapped) {
          columnMappings[header] = mapped.key;
        }
      }
    } else if (hasVendorHeader) {
      role = "vendors";
    }

    parsedSheets.push({
      name: sheet.name,
      headers: rawHeaders,
      rows: rowObjects,
      role,
      columnMappings,
    });
  }

  const productSheet =
    parsedSheets.find((s) => s.role === "products") ?? null;

  if (!productSheet) {
    throw new XlsxStructureError(
      "Could not find a product worksheet with SKU / Product Code and Item Name / Name columns."
    );
  }
  if (productSheet.rows.length === 0) {
    throw new XlsxStructureError(`Worksheet "${productSheet.name}" contains headers but no product rows.`);
  }

  const vendorSheet = parsedSheets.find((s) => s.role === "vendors") ?? null;

  const keyToHeader = new Map<string, string>();
  for (const [header, key] of Object.entries(productSheet.columnMappings)) {
    if (!keyToHeader.has(key)) {
      keyToHeader.set(key, header);
    }
  }

  const knownHeaders = new Set(Object.keys(productSheet.columnMappings));
  const unknownColumns = productSheet.headers.filter((h) => !knownHeaders.has(h));

  const parsedRows: ParsedWorkbookRow[] = productSheet.rows.map((rawRow, idx) => {
    const get = (key: string): string | null => {
      const header = keyToHeader.get(key);
      return header ? cleanCellValue(rawRow[header]) : null;
    };

    const hardIssues: string[] = [];
    const uncertainFlags: string[] = [];

    const rawCode = get("productCode");
    const productCode = rawCode ? rawCode.trim().toUpperCase() : "";
    const name = get("name") ?? "";

    if (!productCode) hardIssues.push("Missing Product Code / SKU");
    if (!name) hardIssues.push("Missing Product Name");

    const mrpParsed = parseMoneyStrict(get("mrp"));
    if (mrpParsed.issue) {
      hardIssues.push(mrpParsed.issue);
    }

    const scanIdentifier = get("scanIdentifier");
    if (!scanIdentifier) {
      uncertainFlags.push("Missing barcode / Scan ID");
    } else if (!/^[A-Za-z0-9._-]+$/.test(scanIdentifier)) {
      uncertainFlags.push("Scan Identifier contains unusual characters");
    }

    const rawSubCategory = get("subCategory");
    const rawCatalogCategory = get("catalogCategory");
    const combinedCategory =
      rawSubCategory && rawCatalogCategory && rawSubCategory.toLowerCase() !== rawCatalogCategory.toLowerCase()
        ? `${rawCatalogCategory} > ${rawSubCategory}`
        : rawSubCategory ?? rawCatalogCategory;

    const categoryClassification = classifyCanonicalProductCategory({
      catalogCategory: combinedCategory,
      complianceCategory: get("complianceCategory"),
      categoryCode: get("categoryCode"),
      type: get("type"),
      rawData: rawRow,
    });

    if (categoryClassification.isUncategorized) {
      uncertainFlags.push(
        categoryClassification.reason === "conflicting_category_fields"
          ? "Conflicting category values — review required"
          : "Uncategorized product"
      );
    }

    // Handle explicit CM/L column AND multi-vendor CM/L 1..4 without guessing
    const directCml = cleanCmlValue(normalizeComplianceValue(get("cmlNumber")));
    const multiCmls = extractRawCmlList(rawRow);
    const cmlCandidates = Array.from(
      new Set([...(directCml ? [directCml] : []), ...multiCmls])
    );
    const hasMultipleCml = cmlCandidates.length > 1;
    const isStandard = normalizeComplianceValue(get("isStandard"));
    const complianceYear = normalizeComplianceValue(get("complianceYear"));

    let resolvedCmlNumber: string | null = null;
    if (cmlCandidates.length === 1) {
      resolvedCmlNumber = cmlCandidates[0];
    } else if (hasMultipleCml) {
      uncertainFlags.push(
        `Multiple CM/L values (${cmlCandidates.join(", ")}) — review required`
      );
    } else {
      uncertainFlags.push("Missing or zero CM/L compliance number");
    }

    if (!isStandard) {
      uncertainFlags.push("Missing IS Standard");
    }

    const data: ParsedProductData = {
      categoryCode: get("categoryCode"),
      productCode,
      name,
      description: get("description"),
      scanIdentifier,
      brand: get("brand"),
      color: get("color"),
      size: get("size"),
      lengthCm: get("lengthCm"),
      widthCm: get("widthCm"),
      heightCm: get("heightCm"),
      weightG: get("weightG"),
      basePrice: parseOptionalNumber(get("basePrice")),
      costPrice: parseOptionalNumber(get("costPrice")),
      mrp: mrpParsed.value,
      enabled: parseEnabled(get("enabled")),
      type: get("type"),
      componentProductCode: get("componentProductCode"),
      catalogCategory: combinedCategory,
      cmlNumber: resolvedCmlNumber,
      isStandard,
      complianceType: normalizeCsvComplianceType(get("complianceType"), get("type")),
      complianceYear,
      complianceCategory: get("complianceCategory"),
    };

    return {
      rowNumber: idx + 2,
      sheetName: productSheet.name,
      data,
      raw: rawRow,
      cmlCandidates,
      hasMultipleCml,
      isUncategorized: categoryClassification.isUncategorized,
      canonicalCategory: categoryClassification.category,
      hardIssues,
      uncertainFlags,
      isComplete: hardIssues.length === 0,
    };
  });

  const vendorRows: VendorSheetRow[] = vendorSheet
    ? vendorSheet.rows.map((rawRow, idx) => {
        const findVal = (pred: (h: string) => boolean): string | null => {
          for (const [k, v] of Object.entries(rawRow)) {
            if (pred(normalizeHeader(k))) return cleanCellValue(v);
          }
          return null;
        };
        const vendorName = findVal((h) => h === "vendor" || h === "vendor name") ?? "";
        const cmlNumber = cleanCmlValue(findVal((h) => h.includes("cm/l") || h.includes("cml")));
        const isStandard = findVal((h) => h.includes("standard"));
        const complianceYear = findVal((h) => h === "year" || h.includes("year"));
        const issues: string[] = [];
        if (!vendorName) issues.push("Missing Vendor Name");
        if (!cmlNumber) issues.push("Missing CM/L Number");
        return {
          rowNumber: idx + 2,
          vendorName,
          cmlNumber,
          isStandard,
          complianceYear,
          raw: rawRow,
          issues,
        };
      })
    : [];

  return {
    filename,
    productSheetName: productSheet.name,
    vendorSheetName: vendorSheet?.name ?? null,
    sheets: parsedSheets.map((s) => ({
      name: s.name,
      rowCount: s.rows.length,
      headers: s.headers,
      role: s.role,
    })),
    headers: productSheet.headers,
    columnMappings: productSheet.columnMappings,
    unknownColumns,
    rows: parsedRows,
    vendorRows,
    totalRows: parsedRows.length,
  };
}

function stableRowSignature(data: ParsedProductData): string {
  return JSON.stringify({
    sku: data.productCode,
    name: data.name,
    scanIdentifier: data.scanIdentifier,
    categoryCode: data.categoryCode,
    brand: data.brand,
    color: data.color,
    size: data.size,
    mrp: data.mrp,
    catalogCategory: data.catalogCategory,
    cmlNumber: data.cmlNumber,
    isStandard: data.isStandard,
    complianceYear: data.complianceYear,
  });
}

function normalizeCmp(val: string | number | null | undefined): string | null {
  if (val === null || val === undefined) return null;
  const text = String(val).trim();
  return text.length === 0 ? null : text;
}

export function computeExistingProductDiffs(
  existing: ExistingProductSnapshot,
  incoming: ParsedProductData
): FieldDiff[] {
  const manualSet = new Set(existing.manualEditedFields ?? []);
  const diffs: FieldDiff[] = [];

  const checkField = (
    field: string,
    label: string,
    existingVal: string | number | null | undefined,
    incomingVal: string | number | null | undefined,
    numeric = false
  ) => {
    const inc = normalizeCmp(incomingVal);
    if (inc === null) return; // Empty cell in Excel never silently wipes an existing value
    const ext = normalizeCmp(existingVal);
    if (numeric && ext !== null) {
      if (Number(ext) === Number(inc)) return;
    } else if (ext === inc) {
      return;
    }
    diffs.push({
      field,
      label,
      existingValue: ext,
      incomingValue: inc,
      isManualProtected: manualSet.has(field),
    });
  };

  checkField("name", "Product Name", existing.name, incoming.name);
  checkField("scanIdentifier", "Barcode / Scan ID", existing.scanIdentifier, incoming.scanIdentifier);
  checkField("color", "Color", existing.color, incoming.color);
  checkField("size", "Size", existing.size, incoming.size);
  checkField("mrp", "MRP", existing.mrp, incoming.mrp, true);
  checkField("catalogCategory", "Category", existing.catalogCategory, incoming.catalogCategory);
  checkField("cmlNumber", "CM/L Number", existing.cmlNumber, incoming.cmlNumber);
  checkField("isStandard", "IS Standard", existing.isStandard, incoming.isStandard);
  checkField("complianceYear", "Compliance Year", existing.complianceYear, incoming.complianceYear);

  return diffs;
}

export function reconcileWorkbookRows(
  rows: ParsedWorkbookRow[],
  existingBySku: Map<string, ExistingProductSnapshot>,
  vendorRowsCount = 0
): { rows: ReconciledWorkbookRow[]; summary: ReconciliationSummary } {
  // Pre-scan for within-workbook SKU conflicts so no conflicting first row is auto-imported.
  const signaturesBySku = new Map<string, Map<string, ParsedWorkbookRow>>();
  const conflictingWithinFileSkus = new Set<string>();
  for (const row of rows) {
    if (!row.isComplete || !row.data.productCode) continue;
    const sig = stableRowSignature(row.data);
    let sigMap = signaturesBySku.get(row.data.productCode);
    if (!sigMap) {
      sigMap = new Map();
      signaturesBySku.set(row.data.productCode, sigMap);
    }
    if (!sigMap.has(sig)) sigMap.set(sig, row);
    if (sigMap.size > 1) conflictingWithinFileSkus.add(row.data.productCode);
  }

  const seenWithinFile = new Map<string, { signature: string; row: ParsedWorkbookRow }>();
  const reconciled: ReconciledWorkbookRow[] = [];

  for (const row of rows) {
    const sku = row.data.productCode;

    if (!row.isComplete) {
      reconciled.push({
        rowNumber: row.rowNumber,
        sheetName: row.sheetName,
        productCode: sku,
        name: row.data.name,
        group: "invalid_incomplete",
        conflictSource: null,
        data: row.data,
        raw: row.raw,
        cmlCandidates: row.cmlCandidates,
        hasMultipleCml: row.hasMultipleCml,
        isUncategorized: row.isUncategorized,
        canonicalCategory: row.canonicalCategory,
        hardIssues: row.hardIssues,
        uncertainFlags: row.uncertainFlags,
        diffs: [],
        recommendedAction: "review",
      });
      continue;
    }

    if (conflictingWithinFileSkus.has(sku)) {
      const firstVariant = signaturesBySku.get(sku)?.values().next().value as
        | ParsedWorkbookRow
        | undefined;
      const peerVariant = Array.from(signaturesBySku.get(sku)?.values() ?? []).find(
        (v) => v.rowNumber !== row.rowNumber
      ) ?? firstVariant;
      const diffs = peerVariant
        ? computeExistingProductDiffs(
            {
              productCode: peerVariant.data.productCode,
              name: peerVariant.data.name,
              scanIdentifier: peerVariant.data.scanIdentifier,
              categoryCode: peerVariant.data.categoryCode,
              brand: peerVariant.data.brand,
              color: peerVariant.data.color,
              size: peerVariant.data.size,
              mrp: peerVariant.data.mrp,
              type: peerVariant.data.type,
              catalogCategory: peerVariant.data.catalogCategory,
              cmlNumber: peerVariant.data.cmlNumber,
              isStandard: peerVariant.data.isStandard,
              complianceType: peerVariant.data.complianceType,
              complianceYear: peerVariant.data.complianceYear,
              complianceCategory: peerVariant.data.complianceCategory,
              isValid: true,
            },
            row.data
          )
        : [];

      reconciled.push({
        rowNumber: row.rowNumber,
        sheetName: row.sheetName,
        productCode: sku,
        name: row.data.name,
        group: "conflict",
        conflictSource: "within_workbook",
        data: row.data,
        raw: row.raw,
        cmlCandidates: row.cmlCandidates,
        hasMultipleCml: row.hasMultipleCml,
        isUncategorized: row.isUncategorized,
        canonicalCategory: row.canonicalCategory,
        hardIssues: [`Duplicate SKU "${sku}" has conflicting values within this workbook`],
        uncertainFlags: row.uncertainFlags,
        diffs,
        recommendedAction: "review",
      });
      continue;
    }

    const sig = stableRowSignature(row.data);
    const prior = seenWithinFile.get(sku);
    if (prior) {
      reconciled.push({
        rowNumber: row.rowNumber,
        sheetName: row.sheetName,
        productCode: sku,
        name: row.data.name,
        group: "exact_duplicate",
        conflictSource: null,
        data: row.data,
        raw: row.raw,
        cmlCandidates: row.cmlCandidates,
        hasMultipleCml: row.hasMultipleCml,
        isUncategorized: row.isUncategorized,
        canonicalCategory: row.canonicalCategory,
        hardIssues: [],
        uncertainFlags: row.uncertainFlags,
        diffs: [],
        recommendedAction: "skip",
      });
      continue;
    }

    seenWithinFile.set(sku, { signature: sig, row });

    const existing = existingBySku.get(sku);
    if (!existing) {
      reconciled.push({
        rowNumber: row.rowNumber,
        sheetName: row.sheetName,
        productCode: sku,
        name: row.data.name,
        group: "new",
        conflictSource: null,
        data: row.data,
        raw: row.raw,
        cmlCandidates: row.cmlCandidates,
        hasMultipleCml: row.hasMultipleCml,
        isUncategorized: row.isUncategorized,
        canonicalCategory: row.canonicalCategory,
        hardIssues: [],
        uncertainFlags: row.uncertainFlags,
        diffs: [],
        recommendedAction: "insert",
      });
      continue;
    }

    const diffs = computeExistingProductDiffs(existing, row.data);
    if (diffs.length === 0) {
      reconciled.push({
        rowNumber: row.rowNumber,
        sheetName: row.sheetName,
        productCode: sku,
        name: row.data.name,
        group: "unchanged",
        conflictSource: null,
        data: row.data,
        raw: row.raw,
        cmlCandidates: row.cmlCandidates,
        hasMultipleCml: row.hasMultipleCml,
        isUncategorized: row.isUncategorized,
        canonicalCategory: row.canonicalCategory,
        hardIssues: [],
        uncertainFlags: row.uncertainFlags,
        diffs: [],
        recommendedAction: "skip",
      });
    } else {
      reconciled.push({
        rowNumber: row.rowNumber,
        sheetName: row.sheetName,
        productCode: sku,
        name: row.data.name,
        group: "conflict",
        conflictSource: "existing_database",
        data: row.data,
        raw: row.raw,
        cmlCandidates: row.cmlCandidates,
        hasMultipleCml: row.hasMultipleCml,
        isUncategorized: row.isUncategorized,
        canonicalCategory: row.canonicalCategory,
        hardIssues: [],
        uncertainFlags: row.uncertainFlags,
        diffs,
        recommendedAction: "review",
      });
    }
  }

  const summary: ReconciliationSummary = {
    totalRows: reconciled.length,
    newCount: reconciled.filter((r) => r.group === "new").length,
    unchangedCount: reconciled.filter((r) => r.group === "unchanged").length,
    exactDuplicateCount: reconciled.filter((r) => r.group === "exact_duplicate").length,
    conflictCount: reconciled.filter((r) => r.group === "conflict").length,
    invalidIncompleteCount: reconciled.filter((r) => r.group === "invalid_incomplete").length,
    uncertainReviewCount: reconciled.filter((r) => r.uncertainFlags.length > 0).length,
    vendorRowCount: vendorRowsCount,
  };

  return { rows: reconciled, summary };
}

export function buildWorkbookReconciliationCsv(
  rows: ReconciledWorkbookRow[],
  resolutions: Record<string, "skip" | "use_incoming"> = {}
): string {
  return Papa.unparse(
    rows.map((row) => ({
      "Row Number": row.rowNumber,
      Sheet: sanitizeCsvFormula(row.sheetName),
      SKU: sanitizeCsvFormula(row.productCode),
      "Item Name": sanitizeCsvFormula(row.name),
      Classification: row.group,
      "Conflict Source": row.conflictSource ?? "",
      "Resolution Chosen":
        row.group === "conflict" ? resolutions[row.productCode] ?? "skip" : row.recommendedAction,
      "Canonical Category": row.canonicalCategory ?? "Uncategorized",
      "Hard Validation Issues": sanitizeCsvFormula(row.hardIssues.join(" | ")),
      "Uncertain Review Flags": sanitizeCsvFormula(row.uncertainFlags.join(" | ")),
      "Field Differences": sanitizeCsvFormula(
        row.diffs
          .map(
            (d) =>
              `${d.label}: existing="${d.existingValue ?? ""}" vs incoming="${d.incomingValue ?? ""}"`
          )
          .join(" ; ")
      ),
      "Raw Row": sanitizeCsvFormula(JSON.stringify(row.raw)),
    })),
    {
      columns: [
        "Row Number",
        "Sheet",
        "SKU",
        "Item Name",
        "Classification",
        "Conflict Source",
        "Resolution Chosen",
        "Canonical Category",
        "Hard Validation Issues",
        "Uncertain Review Flags",
        "Field Differences",
        "Raw Row",
      ],
    }
  );
}
