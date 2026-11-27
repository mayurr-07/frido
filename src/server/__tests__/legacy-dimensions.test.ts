import { describe, expect, it } from "vitest";
import {
  extractLegacyRawDimensions,
  extractLegacyRawWeight,
  projectDimensionAndWeightRawData,
} from "@/server/repository";
import { compareProductWithSticker } from "@/server/matching/fieldComparator";
import type { MasterProductInput, StickerInput } from "@/server/matching/fieldMapper";

const sticker = (overrides: Partial<StickerInput> = {}): StickerInput => ({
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
  ...overrides,
});

describe("Review Matches legacy dimensions & weight projection", () => {
  it("projects only non-empty dimension and weight fields while preserving original rawData", () => {
    const full50ColRawData: Record<string, string> = {
      "Product Code": "FR-UCCP-0626",
      Name: "Frido Ultimate Contour Cervical Pillow",
      "Length (mm)": "485",
      "Width (mm)": "285",
      "Height (mm)": "125",
      "Weight (gms)": "1120.000",
      "Image Url": "https://cdn.example.com/very-long-url",
      "Catalog Category Full Name": "Pillows > Cervical",
      "HSN CODE": "94049099",
      "Batch Group": "CC_VAD",
      Description: "Long description text that does not need to be sent",
      EAN: "",
    };
    const snapshot = { ...full50ColRawData };

    const projected = projectDimensionAndWeightRawData(full50ColRawData);
    expect(full50ColRawData).toEqual(snapshot); // original never mutated
    expect(projected).toEqual({
      "Length (mm)": "485",
      "Width (mm)": "285",
      "Height (mm)": "125",
      "Weight (gms)": "1120.000",
    });

    expect(extractLegacyRawWeight(projected)).toBe("1120.000");
    expect(extractLegacyRawDimensions(projected)).toBe("485 × 285 × 125 mm");
  });

  it("extracts mm dimensions from rawData when typed dimensions are null and compares accurately", () => {
    const rawData = {
      "Product Code": "FR-UCCP-0626",
      "Length (mm)": "485",
      "Width (mm)": "285",
      "Height (mm)": "125",
      "Weight (gms)": "950",
    };

    const projected = projectDimensionAndWeightRawData(rawData);
    const extracted = extractLegacyRawDimensions(projected);
    expect(extracted).toBe("485 × 285 × 125 mm");

    const legacyProduct: MasterProductInput = {
      productCode: "FR-UCCP-0626",
      name: "Frido Ultimate Contour Cervical Pillow",
      color: "White",
      size: "Regular",
      mrp: 2500,
      lengthCm: undefined,
      widthCm: undefined,
      heightCm: undefined,
      dimensions: extracted,
      weightG: extractLegacyRawWeight(projected),
      rawData: projected,
    };

    const comparison = compareProductWithSticker(legacyProduct, sticker());
    const dimRow = comparison.rows.find((r) => r.canonicalKey === "dimensions");
    expect(dimRow?.status).toBe("MATCH");
    expect(comparison.overallStatus).toBe("confirmed");
  });

  it("handles alternative CSV header variants (length_cm / net weight) and typed cm dimensions", () => {
    const altRaw = {
      length_cm: "60",
      width_cm: "40",
      height_cm: "11",
      "Net Weight": "1.2 kg",
      "Unrelated Column": "ignored",
    };
    const projected = projectDimensionAndWeightRawData(altRaw);
    expect(projected).toEqual({
      length_cm: "60",
      width_cm: "40",
      height_cm: "11",
      "Net Weight": "1.2 kg",
    });
    expect(extractLegacyRawDimensions(projected)).toBe("60 × 40 × 11 cm");
    expect(extractLegacyRawWeight(projected)).toBe("1.2 kg");

    const comparison = compareProductWithSticker(
      {
        productCode: "FR-LP-CC-0626",
        name: "Frido Latex Pillow-Cooling",
        color: "White",
        size: "Standard",
        mrp: 5000,
        lengthCm: "60",
        widthCm: "40",
        heightCm: "11",
      },
      sticker({
        stickerIdentifier: "FR-LP-CC-0626",
        productName: "Frido Latex Pillow-Cooling",
        dimensions: "600mm x 400mm x 110mm",
        mrp: 5000,
        sizeVariant: "Standard",
      })
    );
    expect(comparison.rows.find((r) => r.canonicalKey === "dimensions")?.status).toBe("MATCH");
  });
});
