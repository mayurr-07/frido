import type { VendorCmlRecord } from "@/types/frido";

export interface VendorCmlEntryInput {
  serialNo: number;
  vendorName: string;
  cmlNumber: string | null;
  complianceType: string | null;
  isStandard: string | null;
  complianceYear: string | null;
  complianceCategory: string | null;
  verificationStatus?: "verified" | "needs_verification";
  verificationNote?: string | null;
}

/**
 * Authoritative 14-vendor CML table extracted verbatim from the source screenshot
 * in original S.R. No. order.
 *
 * Rules:
 * - Shufab Unit-1 and Shufab Unit-2 share CML 9512496440 and MUST remain separate entries.
 * - ATI Impex retains exact `IS-1743`.
 * - Ayush preserves explicit `NA` strings (distinct from absent/null fields).
 */
export const VENDOR_CML_ENTRIES: readonly VendorCmlEntryInput[] = [
  {
    serialNo: 1,
    vendorName: "K.G Shoes",
    cmlNumber: "9300122111",
    complianceType: "TYPE-1",
    isStandard: "IS-6721",
    complianceYear: "2023",
    complianceCategory: "Sandal and Slippers",
    verificationStatus: "verified",
  },
  {
    serialNo: 2,
    vendorName: "Kaps Overseas",
    cmlNumber: "8800147114",
    complianceType: "TYPE-2",
    isStandard: "IS-17043",
    complianceYear: "2024",
    complianceCategory: "General Shoes",
    verificationStatus: "verified",
  },
  {
    serialNo: 3,
    vendorName: "Sucheta",
    cmlNumber: "8800226017",
    complianceType: "TYPE-1",
    isStandard: "IS-6721",
    complianceYear: "2026",
    complianceCategory: "Sandal and Slippers",
    verificationStatus: "verified",
  },
  {
    serialNo: 4,
    vendorName: "Wagh",
    cmlNumber: "7700303313",
    complianceType: "TYPE-2",
    isStandard: "IS-6721",
    complianceYear: "2023",
    complianceCategory: "Sandal and Slippers",
    verificationStatus: "verified",
  },
  {
    serialNo: 5,
    vendorName: "Adorn",
    cmlNumber: "7800109532",
    complianceType: "TYPE-2",
    isStandard: "IS-6721",
    complianceYear: "2023",
    complianceCategory: "Sandal",
    verificationStatus: "verified",
  },
  {
    serialNo: 6,
    vendorName: "ATI Impex",
    cmlNumber: "8800207013",
    complianceType: "TYPE-2",
    isStandard: "IS-1743",
    complianceYear: "2024",
    complianceCategory: "Sneakers",
    verificationStatus: "verified",
  },
  {
    serialNo: 7,
    vendorName: "Anargh",
    cmlNumber: "8800213412",
    complianceType: "TYPE-1",
    isStandard: "IS-6721",
    complianceYear: "2023",
    complianceCategory: "Sandal and Slippers",
    verificationStatus: "verified",
  },
  {
    serialNo: 8,
    vendorName: "Daflexi",
    cmlNumber: "8800238117",
    complianceType: "TYPE-2",
    isStandard: "IS-6721",
    complianceYear: "2026",
    complianceCategory: "Sandal and Slippers",
    verificationStatus: "verified",
  },
  {
    serialNo: 9,
    vendorName: "Shufab Unit-1",
    cmlNumber: "9512496440",
    complianceType: "TYPE-2",
    isStandard: "IS-15844",
    complianceYear: "2023",
    complianceCategory: "Sports Shoe General Purpose",
    verificationStatus: "verified",
  },
  {
    serialNo: 10,
    vendorName: "Shufab Unit-2",
    cmlNumber: "9512496440",
    complianceType: "TYPE-1",
    isStandard: "IS-6721",
    complianceYear: "2023",
    complianceCategory: "Sandal and Slippers",
    verificationStatus: "verified",
  },
  {
    serialNo: 11,
    vendorName: "Comfort Footwear",
    cmlNumber: "8100159609",
    complianceType: "TYPE-2",
    isStandard: "IS-6721",
    complianceYear: "2023",
    complianceCategory: "Slippers",
    verificationStatus: "verified",
  },
  {
    serialNo: 12,
    vendorName: "Ankur Foottech",
    cmlNumber: "9512590724",
    complianceType: "TYPE-2",
    isStandard: "IS-6721",
    complianceYear: "2023",
    complianceCategory: "Slippers",
    verificationStatus: "verified",
  },
  {
    serialNo: 13,
    vendorName: "K.R Industries",
    cmlNumber: "8530074918",
    complianceType: "TYPE-2",
    isStandard: "IS-6721",
    complianceYear: "2023",
    complianceCategory: "Slippers",
    verificationStatus: "verified",
  },
  {
    serialNo: 14,
    vendorName: "Ayush",
    cmlNumber: "NA",
    complianceType: "NA",
    isStandard: "NA",
    complianceYear: "NA",
    complianceCategory: "NA",
    verificationStatus: "verified",
  },
] as const;

export function isExplicitNa(value: string | null | undefined): boolean {
  if (value === null || value === undefined) return false;
  const norm = value.trim().toLowerCase();
  return norm === "na" || norm === "n/a";
}

/** Extracts the core CML identifier token (preserving leading zeros). */
export function extractCmlNumberValue(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (isExplicitNa(trimmed)) return "NA";
  // e.g. "C/ML – 8100159609" -> "8100159609"
  const afterPrefix = trimmed.replace(/^(?:cm\/l|c\/ml|cml)\s*(?:no\.?|number)?\s*[:\-–—]?\s*/i, "").trim();
  const digits = afterPrefix.match(/\d{6,}/);
  if (digits) return digits[0];
  return afterPrefix || null;
}

const normVendorName = (name: string | null | undefined): string =>
  (name ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const normIsDigits = (isStd: string | null | undefined): string => {
  if (!isStd || isExplicitNa(isStd)) return "";
  const m = isStd.match(/IS[\s\-:]*([0-9]+)/i);
  return m ? m[1] : isStd.trim().toUpperCase();
};

export type VendorLinkStatus = "linked" | "unmatched" | "mismatch" | "ambiguous";

export interface VendorLinkOutcome {
  status: VendorLinkStatus;
  vendor: (VendorCmlEntryInput & { id?: string }) | null;
  note: string | null;
}

/**
 * Links a sticker variant to a vendor CML entry using verified CML number + manufacturer name.
 * Never attaches a vendor record merely because category matches.
 */
export function linkVendorToSticker(params: {
  manufacturerName: string | null | undefined;
  cmlNumber: string | null | undefined;
  isStandard?: string | null | undefined;
  vendors: Array<VendorCmlEntryInput & { id?: string }>;
}): VendorLinkOutcome {
  const mfgNorm = normVendorName(params.manufacturerName);
  const cmlExtracted = extractCmlNumberValue(params.cmlNumber);

  if (!cmlExtracted || isExplicitNa(cmlExtracted)) {
    return {
      status: "unmatched",
      vendor: null,
      note: "Sticker does not carry a valid numeric CML number for vendor linking.",
    };
  }

  if (!mfgNorm) {
    return {
      status: "unmatched",
      vendor: null,
      note: `Manufacturer name is missing on sticker for CML ${cmlExtracted}; refusing unverified vendor match.`,
    };
  }

  const cmlMatches = params.vendors.filter(
    (v) => v.cmlNumber && !isExplicitNa(v.cmlNumber) && extractCmlNumberValue(v.cmlNumber) === cmlExtracted
  );

  if (cmlMatches.length === 0) {
    return {
      status: "unmatched",
      vendor: null,
      note: `No vendor registry entry matches CML ${cmlExtracted}.`,
    };
  }

  // Exact manufacturer name match among vendors carrying the same CML
  const nameAndCmlMatches = cmlMatches.filter((v) => normVendorName(v.vendorName) === mfgNorm);

  if (nameAndCmlMatches.length === 0) {
    return {
      status: "mismatch",
      vendor: null,
      note: `CML ${cmlExtracted} belongs to ${cmlMatches.map((v) => v.vendorName).join(" / ")}, which does not match sticker manufacturer "${params.manufacturerName}".`,
    };
  }

  let resolvedCandidates = nameAndCmlMatches;
  if (resolvedCandidates.length > 1 && params.isStandard) {
    const docIs = normIsDigits(params.isStandard);
    const byIs = resolvedCandidates.filter((v) => normIsDigits(v.isStandard) === docIs);
    if (byIs.length > 0) resolvedCandidates = byIs;
  }

  if (resolvedCandidates.length > 1) {
    return {
      status: "ambiguous",
      vendor: null,
      note: `Multiple vendor entries share manufacturer "${params.manufacturerName}" and CML ${cmlExtracted}; manual selection required.`,
    };
  }

  const matched = resolvedCandidates[0];
  const docIs = normIsDigits(params.isStandard);
  const vendorIs = normIsDigits(matched.isStandard);
  if (docIs && vendorIs && docIs !== vendorIs) {
    return {
      status: "mismatch",
      vendor: matched,
      note: `Vendor "${matched.vendorName}" (S.R. ${matched.serialNo}) specifies ${matched.isStandard}, while sticker states "${params.isStandard}".`,
    };
  }

  return {
    status: "linked",
    vendor: matched,
    note: null,
  };
}

/**
 * Parses pasted TSV/CSV/pipe vendor CML table rows preserving original S.R. order
 * and explicit `NA` strings. Flags incomplete/unreadable cells for manual verification.
 */
export function parseVendorCmlTableText(rawText: string): VendorCmlEntryInput[] {
  const lines = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const parsed: VendorCmlEntryInput[] = [];
  for (const line of lines) {
    // Skip header row
    if (/^s\.?\s*r\.?\s*no\b/i.test(line) && /vendor\s*name/i.test(line)) {
      continue;
    }

    const cells = line.includes("\t")
      ? line.split("\t").map((c) => c.trim())
      : line.includes("|")
      ? line.split("|").map((c) => c.trim()).filter((c, i, arr) => !(c === "" && (i === 0 || i === arr.length - 1)))
      : line.split(",").map((c) => c.trim());

    if (cells.length < 2) continue;

    const serialNum = Number(cells[0]);
    const serialNo = Number.isInteger(serialNum) && serialNum > 0 ? serialNum : parsed.length + 1;
    const vendorName = cells[1]?.trim() || "";
    const cmlRaw = cells[2]?.trim() || "";
    const typeRaw = cells[3]?.trim() || "";
    const isRaw = cells[4]?.trim() || "";
    const yearRaw = cells[5]?.trim() || "";
    const categoryRaw = cells.slice(6).join(", ").trim();

    const missingParts: string[] = [];
    if (!vendorName) missingParts.push("Vendor Name");
    if (!cmlRaw) missingParts.push("CML No.");
    if (!typeRaw) missingParts.push("Type");
    if (!isRaw) missingParts.push("IS");
    if (!yearRaw) missingParts.push("Year");
    if (!categoryRaw) missingParts.push("Category");

    parsed.push({
      serialNo,
      vendorName: vendorName || `Row ${serialNo} (Verify Name)`,
      cmlNumber: cmlRaw ? (isExplicitNa(cmlRaw) ? "NA" : cmlRaw) : null,
      complianceType: typeRaw ? (isExplicitNa(typeRaw) ? "NA" : typeRaw) : null,
      isStandard: isRaw ? (isExplicitNa(isRaw) ? "NA" : isRaw) : null,
      complianceYear: yearRaw ? (isExplicitNa(yearRaw) ? "NA" : yearRaw) : null,
      complianceCategory: categoryRaw ? (isExplicitNa(categoryRaw) ? "NA" : categoryRaw) : null,
      verificationStatus: missingParts.length > 0 ? "needs_verification" : "verified",
      verificationNote:
        missingParts.length > 0
          ? `Incomplete/uncertain cell(s): ${missingParts.join(", ")}. Manual verification required.`
          : null,
    });
  }

  return parsed.sort((a, b) => a.serialNo - b.serialNo);
}

export function serializeVendorCmlRecord(row: {
  id: string;
  serialNo: number;
  vendorName: string;
  cmlNumber: string | null;
  complianceType: string | null;
  isStandard: string | null;
  complianceYear: string | null;
  complianceCategory: string | null;
  sourceLabel: string;
  verificationStatus: string;
  verificationNote: string | null;
}): VendorCmlRecord {
  return {
    id: row.id,
    serialNo: row.serialNo,
    vendorName: row.vendorName,
    cmlNumber: row.cmlNumber,
    complianceType: row.complianceType,
    isStandard: row.isStandard,
    complianceYear: row.complianceYear,
    complianceCategory: row.complianceCategory,
    sourceLabel: row.sourceLabel,
    verificationStatus:
      row.verificationStatus === "needs_verification" ? "needs_verification" : "verified",
    verificationNote: row.verificationNote ?? undefined,
  };
}
