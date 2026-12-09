import type { CategoryCounts } from "@/server/stickerGeneratorCatalog";
import {
  PRODUCT_CATALOG_CATEGORIES,
  type CatalogCategoryFilter,
} from "@/lib/productCategories";

export interface BatchQueueProduct {
  sku: string;
  name: string;
  color: string;
  size: string;
  sizeLine: string;
  commonName: string;
  scanIdentifier: string | null;
  mrp: number | null;
  cmlNumber: string | null;
  isStandard: string | null;
  vendorOptions: Array<{
    vendorName: string;
    cmlNumber: string | null;
    isStandard: string | null;
    verificationStatus: string;
  }>;
}

export interface BatchLabelEntry {
  product: BatchQueueProduct;
  quantity: number;
}

export interface ExpandedLabelCopy {
  key: string;
  sku: string;
  copyNumber: number;
  totalForSku: number;
  product: BatchQueueProduct;
}

export interface BatchPriceSheetPage {
  pageNumber: number;
  stickers: [ExpandedLabelCopy] | [ExpandedLabelCopy, ExpandedLabelCopy];
}

export interface CategoryChipDescriptor {
  key: CatalogCategoryFilter;
  label: string;
  count: number;
}

export const MAX_BATCH_COPIES_PER_SKU = 200;

export function buildCategoryChips(counts: CategoryCounts): CategoryChipDescriptor[] {
  const chips: CategoryChipDescriptor[] = [
    { key: "all", label: "All", count: counts.all },
    ...PRODUCT_CATALOG_CATEGORIES.map((category) => ({
      key: category,
      label: category,
      count: counts[category],
    })),
  ];

  if (counts.uncategorized > 0) {
    chips.push({
      key: "uncategorized",
      label: "Uncategorized",
      count: counts.uncategorized,
    });
  }

  return chips;
}

export function clampBatchQuantity(quantity: number): number {
  if (!Number.isFinite(quantity)) return 1;
  return Math.max(1, Math.min(MAX_BATCH_COPIES_PER_SKU, Math.trunc(quantity)));
}

export function upsertBatchQueueItem(
  queue: BatchLabelEntry[],
  product: BatchQueueProduct,
  quantityDelta = 1
): BatchLabelEntry[] {
  const existingIndex = queue.findIndex((item) => item.product.sku === product.sku);
  if (existingIndex === -1) {
    return [...queue, { product, quantity: clampBatchQuantity(quantityDelta) }];
  }
  return queue.map((item, idx) =>
    idx === existingIndex
      ? {
          ...item,
          product,
          quantity: clampBatchQuantity(item.quantity + quantityDelta),
        }
      : item
  );
}

export function setBatchQueueQuantity(
  queue: BatchLabelEntry[],
  sku: string,
  quantity: number
): BatchLabelEntry[] {
  const clamped = clampBatchQuantity(quantity);
  return queue.map((item) =>
    item.product.sku === sku ? { ...item, quantity: clamped } : item
  );
}

export function removeBatchQueueItem(
  queue: BatchLabelEntry[],
  sku: string
): BatchLabelEntry[] {
  return queue.filter((item) => item.product.sku !== sku);
}

export function expandBatchLabelCopies(queue: BatchLabelEntry[]): ExpandedLabelCopy[] {
  const expanded: ExpandedLabelCopy[] = [];
  for (const entry of queue) {
    const qty = clampBatchQuantity(entry.quantity);
    for (let copyNumber = 1; copyNumber <= qty; copyNumber++) {
      expanded.push({
        key: `${entry.product.sku}::${copyNumber}`,
        sku: entry.product.sku,
        copyNumber,
        totalForSku: qty,
        product: entry.product,
      });
    }
  }
  return expanded;
}

export function paginateBatchPriceSheets(queue: BatchLabelEntry[]): BatchPriceSheetPage[] {
  const copies = expandBatchLabelCopies(queue);
  const pages: BatchPriceSheetPage[] = [];
  for (let i = 0; i < copies.length; i += 2) {
    const first = copies[i];
    const second = copies[i + 1];
    pages.push({
      pageNumber: pages.length + 1,
      stickers: second ? [first, second] : [first],
    });
  }
  return pages;
}
