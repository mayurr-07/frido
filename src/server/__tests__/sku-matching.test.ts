import { describe, expect, it } from "vitest";
import {
  deriveFamilyKey,
  extractStickerBaseIdentifier,
} from "@/server/matching/engine";
import { mapProductToStickerFields } from "@/server/matching/fieldMapper";
import {
  compareProductWithSticker,
  getRequiredComparisonKeys,
  matchesIdentifierBoundary,
  parseDimensionsMm,
} from "@/server/matching/fieldComparator";
import {
  evaluateSkuMatchDecision,
  resolveStickerCandidates,
} from "@/server/matching/candidateResolver";
import type { MasterProductInput, StickerInput } from "@/server/matching/fieldMapper";

const baseProduct = (overrides: Partial<MasterProductInput> = {}): MasterProductInput => ({
  productCode: "FR-UCCP-W1",
  name: "Frido Ultimate Contour Cervical Pillow - White",
  scanIdentifier: "FR-UCCP-W1",
  brand: "FRIDO",
  color: "White",
  size: "Regular",
  lengthMm: "485",
  widthMm: "285",
  heightMm: "125",
  mrp: 2500,
  rawData: {
    "Product Code": "FR-UCCP-W1",
    Name: "Frido Ultimate Contour Cervical Pillow - White",
    "Length (mm)": "485",
    "Width (mm)": "285",
    "Height (mm)": "125",
    MRP: "2500.00",
    Color: "White",
    Size: "Regular",
  },
  ...overrides,
});

const baseSticker = (overrides: Partial<StickerInput> = {}): StickerInput => ({
  id: "s-uccp",
  stickerIdentifier: "FR-UCCP-0626",
  productName: "Frido Ultimate Contour Cervical Pillow",
  commonName: "Pillow",
  netQuantity: "1 N",
  dimensions: "485mm(L)x285mm(B)x125mm(H)",
  mrp: 2500,
  colorVariant: "White",
  sizeVariant: "Regular",
  extractionStatus: "extracted",
  familyKey: "FR-UCCP-0626",
  ...overrides,
});

describe("extractStickerBaseIdentifier & prefix boundaries", () => {
  it("strips MMYY/MYY date-code suffixes while preserving real numeric identifiers", () => {
    expect(extractStickerBaseIdentifier("FR-UCCP-0626")).toBe("FR-UCCP");
    expect(extractStickerBaseIdentifier("FR-ORSP-S-0626")).toBe("FR-ORSP-S");
    expect(extractStickerBaseIdentifier("FR-UCCP-626")).toBe("FR-UCCP");

    // Never strip non-date model/capacity/year numbers
    expect(extractStickerBaseIdentifier("PILLOW-4-COOLING")).toBe("PILLOW-4-COOLING");
    expect(extractStickerBaseIdentifier("MK-3P-500")).toBe("MK-3P-500");
    expect(deriveFamilyKey("FRD-SIT-CX-BLK")).toBe("FRD-SIT-CX");
    expect(deriveFamilyKey("FRD-SIT-CX-BLK-26")).toBe("FRD-SIT-CX");
  });

  it("enforces identifier boundaries and rejects prefix collisions (Regression #10)", () => {
    expect(matchesIdentifierBoundary("FR-UCCP-W1", "FR-UCCP")).toBe(true);
    expect(matchesIdentifierBoundary("FR-ORSP-S1", "FR-ORSP-S")).toBe(true);
    expect(matchesIdentifierBoundary("FR-KPX-1", "FR-KP")).toBe(false);
    expect(matchesIdentifierBoundary("FR-ORSP-L1", "FR-OR")).toBe(false);
    expect(matchesIdentifierBoundary("FR-CHTCX1", "FR-CHTC")).toBe(false);

    const candidates = resolveStickerCandidates(
      baseProduct({
        productCode: "FR-KPX-1",
        scanIdentifier: "FR-KPX-1",
        name: "Unrelated Product Alpha",
      }),
      [baseSticker({ id: "s-kp", stickerIdentifier: "FR-KP-0626", productName: "Frido Knee Pillow" })]
    );
    expect(candidates).toHaveLength(0);
  });
});

describe("template-driven required fields", () => {
  it("does NOT require colour, size, or dimensions when the sticker template omits them", () => {
    const minimalSticker = baseSticker({
      stickerIdentifier: "FR-CSC-0626",
      productName: "Frido Cloud Seat Cushion",
      mrp: 2899,
      colorVariant: null,
      sizeVariant: null,
      dimensions: null,
    });
    const reqKeys = getRequiredComparisonKeys(minimalSticker);
    expect(reqKeys.has("color")).toBe(false);
    expect(reqKeys.has("size")).toBe(false);
    expect(reqKeys.has("dimensions")).toBe(false);
    expect(reqKeys.has("mrp")).toBe(true);

    const product = baseProduct({
      productCode: "FR-CSC-0626",
      scanIdentifier: "FR-CSC-0626",
      name: "Frido Cloud Seat Cushion",
      mrp: 2899,
      color: "Black",
      size: "Standard",
    });

    const summary = compareProductWithSticker(product, minimalSticker);
    expect(summary.overallStatus).toBe("confirmed");
    expect(summary.blockingReasons).toHaveLength(0);
  });

  it("enforces colour, size, and dimensions when the sticker template defines them", () => {
    const richSticker = baseSticker({
      stickerIdentifier: "FR-UCCP-0626",
      colorVariant: "White",
      sizeVariant: "Regular",
      dimensions: "485mm(L)x285mm(B)x125mm(H)",
    });
    const reqKeys = getRequiredComparisonKeys(richSticker);
    expect(reqKeys.has("color")).toBe(true);
    expect(reqKeys.has("size")).toBe(true);
    expect(reqKeys.has("dimensions")).toBe(true);

    const missingColorProd = baseProduct({
      productCode: "FR-UCCP-0626",
      scanIdentifier: "FR-UCCP-0626",
      color: null,
      rawData: {
        "Length (mm)": "485",
        "Width (mm)": "285",
        "Height (mm)": "125",
        Size: "Regular",
        MRP: "2500",
      },
    });
    const summary = compareProductWithSticker(missingColorProd, richSticker);
    expect(summary.rows.find((r) => r.canonicalKey === "color")?.status).toBe("MISSING_IN_MASTER");
    expect(summary.overallStatus).toBe("needs_review");
  });

  it("still blocks confirmation if MRP is missing even on a minimal template", () => {
    const minimalSticker = baseSticker({
      stickerIdentifier: "FR-CSC-0626",
      colorVariant: null,
      sizeVariant: null,
      dimensions: null,
      mrp: null,
    });
    const summary = compareProductWithSticker(
      baseProduct({ productCode: "FR-CSC-0626", mrp: 2899 }),
      minimalSticker
    );
    expect(summary.overallStatus).toBe("needs_review");
  });
});

describe("fail-closed SKU matching regression suite", () => {
  it("1. Multiple valid candidates result in needs_review, never confirmed", () => {
    const slimProduct = baseProduct({
      productCode: "FR-ORSP-S1",
      scanIdentifier: "FR-ORSP-S1",
      name: "Frido Ultra Slim Deep Sleep Pillow - 2 Inch",
    });
    const candidates = resolveStickerCandidates(slimProduct, [
      baseSticker({
        id: "s-orsp",
        stickerIdentifier: "FR-ORSP-0626",
        productName: "Frido Ultimate Deep Sleep Pillow",
        familyKey: "FR-ORSP-0626",
      }),
      baseSticker({
        id: "s-orsp-s",
        stickerIdentifier: "FR-ORSP-S-0626",
        productName: "Frido Ultra Slim Deep Sleep Pillow",
        familyKey: "FR-ORSP-S",
      }),
    ]);
    expect(candidates).toHaveLength(2);
    expect(candidates[0].sticker.stickerIdentifier).toBe("FR-ORSP-S-0626");

    const decision = evaluateSkuMatchDecision(candidates);
    expect(decision.status).toBe("needs_review");
    expect(decision.status).not.toBe("confirmed");
  });

  it("2. Duplicate sticker identifiers result in conflict and never auto-confirm", () => {
    const exactProd = baseProduct({
      productCode: "FR-CHTC-0626",
      scanIdentifier: "FR-CHTC-0626",
      name: "Frido Cold & Hot Therapy Cap",
    });
    const candidates = resolveStickerCandidates(exactProd, [
      baseSticker({
        id: "s-chtc-1",
        stickerIdentifier: "FR-CHTC-0626",
        productName: "Frido Cold & Hot Therapy Cap",
      }),
      baseSticker({
        id: "s-chtc-2",
        stickerIdentifier: "FR-CHTC-0626",
        productName: "Frido Cold & Hot Therapy Cap",
      }),
    ]);
    expect(candidates).toHaveLength(2);
    expect(candidates[0].duplicateIdentifierCount).toBe(2);
    const decision = evaluateSkuMatchDecision(candidates);
    expect(decision.status).toBe("conflict");
  });

  it("3. Base identifier prefix match never auto-confirms even when all fields align", () => {
    const candidates = resolveStickerCandidates(baseProduct(), [baseSticker()]);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].ruleTier).toBe("base_identifier");
    expect(candidates[0].comparison.overallStatus).toBe("needs_review");
  });

  it("4. Family-key match never auto-confirms", () => {
    const candidates = resolveStickerCandidates(
      baseProduct({
        productCode: "FR-UCCP-SPECIAL",
        scanIdentifier: null,
        name: "Completely Different Label",
      }),
      [
        baseSticker({
          stickerIdentifier: "FR-UCCP-LEGACY",
          familyKey: "FR-UCCP",
        }),
      ]
    );
    expect(candidates).toHaveLength(1);
    expect(candidates[0].ruleTier).toBe("family_key");
    expect(candidates[0].comparison.overallStatus).toBe("needs_review");
  });

  it("5. Name-overlap match never auto-confirms", () => {
    const candidates = resolveStickerCandidates(
      baseProduct({
        productCode: "CUSTOM-999",
        scanIdentifier: null,
        name: "Frido Cervical Contour Pillow White",
      }),
      [
        baseSticker({
          stickerIdentifier: "FR-CBP-0626",
          productName: "Frido Cervical Contour Pillow",
          familyKey: "FR-CBP-0626",
        }),
      ]
    );
    expect(candidates).toHaveLength(1);
    expect(candidates[0].ruleTier).toBe("name_overlap");
    expect(candidates[0].comparison.overallStatus).toBe("needs_review");
  });

  it("6. Unreadable dimensions block automatic confirmation (-> needs_review)", () => {
    const summary = compareProductWithSticker(
      baseProduct(),
      baseSticker({ stickerIdentifier: "FR-UCCP-W1", dimensions: "Refer box" })
    );
    expect(summary.rows.find((r) => r.canonicalKey === "dimensions")?.status).toBe("UNREADABLE");
    expect(summary.overallStatus).toBe("needs_review");
  });

  it("7. Missing required colour or size (defined on template) blocks confirmation (-> needs_review)", () => {
    const missingColor = compareProductWithSticker(
      baseProduct({ productCode: "FR-UCCP-W1", color: null, rawData: { Size: "Regular", MRP: "2500", "Length (mm)": "485", "Width (mm)": "285", "Height (mm)": "125" } }),
      baseSticker({ stickerIdentifier: "FR-UCCP-W1", colorVariant: "White", sizeVariant: "Regular" })
    );
    expect(missingColor.rows.find((r) => r.canonicalKey === "color")?.status).toBe(
      "MISSING_IN_MASTER"
    );
    expect(missingColor.overallStatus).toBe("needs_review");

    const missingSize = compareProductWithSticker(
      baseProduct({ productCode: "FR-UCCP-W1", size: null, rawData: { Color: "White", MRP: "2500", "Length (mm)": "485", "Width (mm)": "285", "Height (mm)": "125" } }),
      baseSticker({ stickerIdentifier: "FR-UCCP-W1", colorVariant: "White", sizeVariant: "Regular" })
    );
    expect(missingSize.rows.find((r) => r.canonicalKey === "size")?.status).toBe(
      "MISSING_IN_MASTER"
    );
    expect(missingSize.overallStatus).toBe("needs_review");
  });

  it("8. Exact identifier and all required fields matching produces confirmed", () => {
    const exactProduct = baseProduct({
      productCode: "FR-UCCP-0626",
      scanIdentifier: "FR-UCCP-0626",
    });
    const exactSticker = baseSticker({ stickerIdentifier: "FR-UCCP-0626" });
    const candidates = resolveStickerCandidates(exactProduct, [exactSticker]);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].ruleTier).toBe("exact_identifier");
    expect(candidates[0].comparison.overallStatus).toBe("confirmed");
    expect(evaluateSkuMatchDecision(candidates).status).toBe("confirmed");
  });

  it("9. MRP mismatch produces conflict", () => {
    const summary = compareProductWithSticker(
      baseProduct({ productCode: "FR-UCCP-0626", mrp: 50 }),
      baseSticker({ mrp: 2500 })
    );
    expect(summary.rows.find((r) => r.canonicalKey === "mrp")?.status).toBe("MISMATCH");
    expect(summary.overallStatus).toBe("conflict");
  });
});

describe("fieldMapper & unit conversion", () => {
  it("synthesizes mm dimensions and converts cm/inch sticker dimensions accurately", () => {
    const { mapped } = mapProductToStickerFields(baseProduct(), baseSticker());
    expect(mapped.find((m) => m.canonicalKey === "dimensions")?.masterValue).toBe(
      "485 × 285 × 125 mm"
    );

    expect(parseDimensionsMm("60cm(L) x 40cm(B) x 11cm(H)")).toEqual([600, 400, 110]);
    expect(parseDimensionsMm("10 Inch(L) x 5 Inch(W) x 2 Inch(H)")).toEqual([254, 127, 50.8]);
  });
});
