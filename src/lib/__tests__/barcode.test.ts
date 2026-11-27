import { describe, expect, it } from "vitest";
import {
  MAX_BARCODE_QUANTITY,
  resolveBarcodeValue,
  validateBarcodeQuantity,
} from "@/lib/barcode";

describe("barcode helpers", () => {
  it("prefers scanIdentifier when present and falls back to normalized productCode", () => {
    expect(resolveBarcodeValue("MK-ULTP-S-G", "8906000010011")).toBe("8906000010011");
    expect(resolveBarcodeValue(" mk-ultp-s-g ", "")).toBe("MK-ULTP-S-G");
    expect(resolveBarcodeValue("FR-UCCP-W1", null)).toBe("FR-UCCP-W1");
  });

  it("validates integer barcode quantities within range", () => {
    expect(validateBarcodeQuantity(1)).toBe(1);
    expect(validateBarcodeQuantity(250)).toBe(250);
    expect(validateBarcodeQuantity(MAX_BARCODE_QUANTITY)).toBe(MAX_BARCODE_QUANTITY);
    expect(() => validateBarcodeQuantity(0)).toThrow();
    expect(() => validateBarcodeQuantity(-5)).toThrow();
    expect(() => validateBarcodeQuantity(1.5)).toThrow();
    expect(() => validateBarcodeQuantity(MAX_BARCODE_QUANTITY + 1)).toThrow();
  });
});
