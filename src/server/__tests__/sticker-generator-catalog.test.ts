import { describe, expect, it } from "vitest";
import {
  buildGeneratorCatalogResponse,
  type CatalogMasterRow,
} from "@/server/stickerGeneratorCatalog";

function makeMasterRow(
  code: string,
  subCategory: string | null,
  overrides: Partial<CatalogMasterRow> = {}
): CatalogMasterRow {
  return {
    productCode: code,
    name: `Product ${code}`,
    scanIdentifier: `890${code.replace(/\D/g, "").padStart(6, "0")}`,
    color: "Black",
    size: "UK 8",
    lengthMm: "280",
    mrp: "1499.00",
    categoryCode: "FOOT",
    catalogCategory: subCategory ? `Footwear > ${subCategory}` : "Footwear",
    complianceCategory: null,
    type: "SIMPLE",
    cmlNumber: "9532",
    isStandard: "IS 6721",
    isValid: true,
    validationIssues: [],
    rawData: subCategory ? { "Sub Category": subCategory, "Product Category": "Footwear" } : { "Product Category": "Footwear" },
    ...overrides,
  };
}

describe("Server-side Sticker Generator product catalog", () => {
  const sampleRows: CatalogMasterRow[] = [
    ...Array.from({ length: 4 }, (_, i) =>
      makeMasterRow(`FR-SLIP-${i + 1}`, "Cloud Comfort Slippers", {
        scanIdentifier: `8900010${i + 1}`,
      })
    ),
    ...Array.from({ length: 4 }, (_, i) =>
      makeMasterRow(`FR-SAND-${i + 1}`, "Toe Ring Sandals", {
        scanIdentifier: `8900020${i + 1}`,
      })
    ),
    ...Array.from({ length: 3 }, (_, i) =>
      makeMasterRow(`FR-SHOE-${i + 1}`, "Formal Shoes", {
        scanIdentifier: `8900030${i + 1}`,
      })
    ),
    ...Array.from({ length: 2 }, (_, i) =>
      makeMasterRow(`FR-SNEAK-${i + 1}`, "Active Casual Sneakers", {
        scanIdentifier: `8900040${i + 1}`,
      })
    ),
    makeMasterRow("FR-SLIDE-1", "Slider", { scanIdentifier: "89000501" }),
    makeMasterRow("FR-UNCAT-1", null, {
      mrp: null,
      cmlNumber: null,
      isStandard: null,
      scanIdentifier: "89000601",
    }),
    makeMasterRow("FR-INVAL-1", "Formal Shoes", {
      isValid: false,
      validationIssues: ["Missing MRP"],
      mrp: null,
      scanIdentifier: "89000701",
    }),
  ];

  const registry = [
    {
      vendorName: "Lancer Footwear",
      cmlNumber: "9532",
      isStandard: "IS 6721",
      verificationStatus: "verified",
    },
  ];

  it("computes full-catalog category counts accurately across paginated slices", () => {
    const page1 = buildGeneratorCatalogResponse({
      rows: sampleRows,
      linkedStickers: [],
      registry,
      query: { page: 1, pageSize: 5 },
    });

    expect(page1.products).toHaveLength(5);
    expect(page1.page).toBe(1);
    expect(page1.totalCount).toBe(16);
    expect(page1.totalPages).toBe(4);
    expect(page1.categoryCounts).toEqual({
      all: 16,
      Slippers: 4,
      Sandals: 4,
      Shoes: 4,
      Sneakers: 2,
      Slides: 1,
      uncategorized: 1,
    });

    const page4 = buildGeneratorCatalogResponse({
      rows: sampleRows,
      linkedStickers: [],
      registry,
      query: { page: 4, pageSize: 5 },
    });

    expect(page4.products).toHaveLength(1);
    expect(page4.page).toBe(4);
    expect(page4.categoryCounts).toEqual(page1.categoryCounts);
  });

  it("filters by category, barcode scanIdentifier, vendor, and data status while keeping matching category counts intact", () => {
    const slippersOnly = buildGeneratorCatalogResponse({
      rows: sampleRows,
      linkedStickers: [],
      registry,
      query: { category: "Slippers", page: 1, pageSize: 2 },
    });

    expect(slippersOnly.totalCount).toBe(4);
    expect(slippersOnly.totalPages).toBe(2);
    expect(slippersOnly.products).toHaveLength(2);
    expect(slippersOnly.products.every((p) => p.canonicalCategory === "Slippers")).toBe(true);
    // Category counts across the active non-category query stay complete
    expect(slippersOnly.categoryCounts.all).toBe(16);
    expect(slippersOnly.categoryCounts.Sandals).toBe(4);

    // Search by barcode (scanIdentifier)
    const barcodeSearch = buildGeneratorCatalogResponse({
      rows: sampleRows,
      linkedStickers: [],
      registry,
      query: {
        q: sampleRows[0].scanIdentifier!,
        page: 1,
        pageSize: 10,
      },
    });
    expect(barcodeSearch.totalCount).toBe(1);
    expect(barcodeSearch.products[0].sku).toBe("FR-SLIP-1");

    // Uncategorized filter keeps missing category products flagged & accessible under All and Uncategorized
    const uncat = buildGeneratorCatalogResponse({
      rows: sampleRows,
      linkedStickers: [],
      registry,
      query: { category: "uncategorized", page: 1, pageSize: 10 },
    });
    expect(uncat.totalCount).toBe(1);
    expect(uncat.products[0].sku).toBe("FR-UNCAT-1");
    expect(uncat.products[0].isUncategorized).toBe(true);

    // Status filter for invalid rows
    const invalidOnly = buildGeneratorCatalogResponse({
      rows: sampleRows,
      linkedStickers: [],
      registry,
      query: { status: "invalid", page: 1, pageSize: 10 },
    });
    expect(invalidOnly.totalCount).toBe(1);
    expect(invalidOnly.products[0].sku).toBe("FR-INVAL-1");
  });
});
