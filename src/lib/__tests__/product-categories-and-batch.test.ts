import { describe, expect, it } from "vitest";
import {
  classifyCanonicalProductCategory,
  computeProductDataStatus,
} from "@/lib/productCategories";
import {
  buildCategoryChips,
  clampBatchQuantity,
  expandBatchLabelCopies,
  paginateBatchPriceSheets,
  removeBatchQueueItem,
  setBatchQueueQuantity,
  upsertBatchQueueItem,
  type BatchQueueProduct,
} from "@/lib/stickerGeneratorBatch";

function makeQueueProduct(sku: string, overrides: Partial<BatchQueueProduct> = {}): BatchQueueProduct {
  return {
    sku,
    name: `Product ${sku}`,
    color: "Black",
    size: "42",
    sizeLine: "42",
    commonName: "Footwear",
    scanIdentifier: `890000${sku}`,
    mrp: 1999,
    cmlNumber: "9532",
    isStandard: "IS 6721",
    vendorOptions: [],
    ...overrides,
  };
}

describe("Canonical product category classification", () => {
  it("maps explicit canonical category fields without guessing from SKU text", () => {
    expect(
      classifyCanonicalProductCategory({
        catalogCategory: "Footwear > Slider",
        rawData: { "Product Category": "Footwear", "Sub Category": "Slider" },
      })
    ).toMatchObject({ category: "Slides", isUncategorized: false });

    expect(
      classifyCanonicalProductCategory({
        rawData: { "Sub Category": "Arch Support Slippers", "Product Category": "Footwear" },
      })
    ).toMatchObject({ category: "Slippers", isUncategorized: false });

    expect(
      classifyCanonicalProductCategory({
        catalogCategory: "Cloud Comfort Sandals Toeless",
      })
    ).toMatchObject({ category: "Sandals", isUncategorized: false });

    expect(
      classifyCanonicalProductCategory({
        complianceCategory: "Active Casual Sneakers",
      })
    ).toMatchObject({ category: "Sneakers", isUncategorized: false });

    expect(
      classifyCanonicalProductCategory({
        catalogCategory: "Barefoot Sock Shoe Pro",
      })
    ).toMatchObject({ category: "Shoes", isUncategorized: false });
  });

  it("never guesses category from ambiguous broad labels or empty inputs (always marks uncategorized)", () => {
    // Broad Footwear without sub-category remains uncategorized
    const broad = classifyCanonicalProductCategory({
      catalogCategory: "Footwear",
      categoryCode: "FR-SLIDER-BLK-42",
      rawData: { "Product Category": "Footwear", "Sub Category": "" },
    });
    expect(broad.category).toBeNull();
    expect(broad.isUncategorized).toBe(true);

    // Puneri Chappal is not unambiguously Slippers/Sandals/Shoes/Sneakers/Slides
    const chappal = classifyCanonicalProductCategory({
      rawData: { "Product Category": "Footwear", "Sub Category": "Puneri Chappal" },
    });
    expect(chappal.category).toBeNull();
    expect(chappal.isUncategorized).toBe(true);

    // Conflicting canonical fields never pick a side automatically
    const conflict = classifyCanonicalProductCategory({
      catalogCategory: "Sandals",
      complianceCategory: "Slippers",
    });
    expect(conflict.category).toBeNull();
    expect(conflict.isUncategorized).toBe(true);
    expect(conflict.reason).toBe("conflicting_category_fields");
  });

  it("computes data status flags cleanly across missing MRP, uncategorized, and dual CM/L", () => {
    const summary = computeProductDataStatus({
      isValid: true,
      validationIssues: [],
      mrp: null,
      cmlNumber: null,
      isStandard: "IS 6721",
      catalogCategory: "Footwear",
      rawData: { "CM/L 1": "9532", "CM/L 2": "6017" },
    });

    expect(summary.dataStatus).toBe("needs_attention");
    expect(summary.isUncategorized).toBe(true);
    expect(summary.hasMissingMrp).toBe(true);
    expect(summary.hasMultipleCml).toBe(true);
    expect(summary.issues).toContain("Missing MRP");
  });
});

describe("Sticker Generator category chips and batch label queue", () => {
  it("builds category chips with exact server totals and optional Uncategorized chip", () => {
    const chipsWithUncat = buildCategoryChips({
      all: 25,
      Slippers: 5,
      Sandals: 6,
      Shoes: 4,
      Sneakers: 3,
      Slides: 2,
      uncategorized: 5,
    });
    expect(chipsWithUncat.map((c) => `${c.label}:${c.count}`)).toEqual([
      "All:25",
      "Slippers:5",
      "Sandals:6",
      "Shoes:4",
      "Sneakers:3",
      "Slides:2",
      "Uncategorized:5",
    ]);
  });

  it("manages per-SKU batch quantities, clamps bounds, and pairs 2 stickers per 4x6 sheet", () => {
    const p1 = makeQueueProduct("SKU-1");
    const p2 = makeQueueProduct("SKU-2");

    let queue = upsertBatchQueueItem([], p1, 2);
    queue = upsertBatchQueueItem(queue, p2, 1);
    expect(queue).toHaveLength(2);
    expect(queue[0].quantity).toBe(2);

    queue = setBatchQueueQuantity(queue, "SKU-1", 3);
    expect(clampBatchQuantity(9999)).toBe(200);
    expect(clampBatchQuantity(0)).toBe(1);

    const copies = expandBatchLabelCopies(queue);
    expect(copies.map((c) => `${c.sku}#${c.copyNumber}`)).toEqual([
      "SKU-1#1",
      "SKU-1#2",
      "SKU-1#3",
      "SKU-2#1",
    ]);

    // 4 labels => 2 sheets (2 per sheet); add 1 more label => 3rd sheet with 1 sticker
    const twoSheets = paginateBatchPriceSheets(queue);
    expect(twoSheets).toHaveLength(2);
    expect(twoSheets[0].stickers).toHaveLength(2);
    expect(twoSheets[1].stickers).toHaveLength(2);

    queue = upsertBatchQueueItem(queue, p2, 1);
    const threeSheets = paginateBatchPriceSheets(queue);
    expect(threeSheets).toHaveLength(3);
    expect(threeSheets[2].stickers).toHaveLength(1);

    queue = removeBatchQueueItem(queue, "SKU-1");
    expect(queue).toHaveLength(1);
    expect(queue[0].product.sku).toBe("SKU-2");
  });
});
