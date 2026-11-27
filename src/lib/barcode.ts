/**
 * Pure barcode payload validation & formatting helpers.
 * Safe for both browser and server (Cloudflare Workers).
 */

export const MAX_BARCODE_QUANTITY = 10000;

export function resolveBarcodeValue(
  productCode: string,
  scanIdentifier?: string | null
): string {
  const scan = scanIdentifier?.trim();
  if (scan) return scan;
  return productCode.trim().toUpperCase();
}

export function validateBarcodeQuantity(rawQuantity: unknown): number {
  const quantity = Number(rawQuantity ?? 1);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_BARCODE_QUANTITY) {
    throw new Error(`quantity must be an integer between 1 and ${MAX_BARCODE_QUANTITY}`);
  }
  return quantity;
}
