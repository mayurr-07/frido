import { describe, expect, it } from "vitest";
import {
  parsePositiveMrp,
  resolveMasterProductValue,
  resolveTemplateFieldDisplay,
  type BoundMasterProduct,
  type CustomTemplateField,
} from "@/lib/customSticker";

const sampleProduct = (overrides: Partial<BoundMasterProduct> = {}): BoundMasterProduct => ({
  id: "p1",
  productCode: "FR-UCCP-W1",
  name: "Frido Ultimate Contour Cervical Pillow - White",
  mrp: 50,
  color: "White",
  size: "Regular",
  lengthMm: "485",
  widthMm: "300",
  heightMm: "110",
  rawData: {
    "HSN CODE": "94049099",
    "Batch Group": "CC_VAD",
  },
  ...overrides,
});

const mrpField: CustomTemplateField = {
  fieldKey: "mrp",
  label: "MRP",
  sourceType: "master",
  sourceKey: "mrp",
  x: 10,
  y: 10,
  fontSize: 12,
  fontWeight: "bold",
  align: "left",
};

describe("custom sticker SKU binding & MRP validation", () => {
  it("populates only configured master attributes with actual product values", () => {
    const res = resolveTemplateFieldDisplay(mrpField, sampleProduct());
    expect(res.isMissing).toBe(false);
    expect(res.text).toBe("₹50");

    const hsnField: CustomTemplateField = {
      fieldKey: "hsn",
      label: "HSN",
      sourceType: "master",
      sourceKey: "HSN CODE",
      x: 10,
      y: 25,
      fontSize: 10,
      fontWeight: "normal",
      align: "left",
    };
    expect(resolveTemplateFieldDisplay(hsnField, sampleProduct()).text).toBe("94049099");
  });

  it("treats null, empty, zero, negative, and non-numeric MRP as missing (never ₹0)", () => {
    expect(parsePositiveMrp(null)).toBeNull();
    expect(parsePositiveMrp(undefined)).toBeNull();
    expect(parsePositiveMrp("")).toBeNull();
    expect(parsePositiveMrp(0)).toBeNull();
    expect(parsePositiveMrp("0.00")).toBeNull();
    expect(parsePositiveMrp(-50)).toBeNull();
    expect(parsePositiveMrp("-199")).toBeNull();
    expect(parsePositiveMrp("N/A")).toBeNull();
    expect(parsePositiveMrp("₹1,599.00")).toBe(1599);

    for (const badProd of [
      sampleProduct({ mrp: undefined, rawData: {} }),
      sampleProduct({ mrp: undefined, rawData: { MRP: "" } }),
      sampleProduct({ mrp: 0, rawData: { MRP: "0.00" } }),
      sampleProduct({ mrp: -10, rawData: { MRP: "-10" } }),
      sampleProduct({ mrp: undefined, rawData: { MRP: "invalid" } }),
    ]) {
      expect(resolveMasterProductValue(badProd, "mrp")).toBeNull();
      expect(resolveMasterProductValue(badProd, "MRP")).toBeNull();
      const display = resolveTemplateFieldDisplay(mrpField, badProd);
      expect(display.isMissing).toBe(true);
      expect(display.text).toBe("[Missing: MRP]");
      expect(display.text).not.toContain("₹0");
    }
  });

  it("preserves valid positive MRP from typed field or rawData fallback", () => {
    expect(resolveMasterProductValue(sampleProduct({ mrp: 1599 }), "mrp")).toBe("₹1,599");
    expect(
      resolveMasterProductValue(
        sampleProduct({ mrp: undefined, rawData: { MRP: "2499.00" } }),
        "mrp"
      )
    ).toBe("₹2,499");
  });

  it("explicitly flags missing source attributes instead of using placeholder product data", () => {
    const weightField: CustomTemplateField = {
      fieldKey: "weightG",
      label: "Weight",
      sourceType: "master",
      sourceKey: "weightG",
      value: "999g fake placeholder",
      x: 10,
      y: 40,
      fontSize: 10,
      fontWeight: "normal",
      align: "left",
    };
    const res = resolveTemplateFieldDisplay(weightField, sampleProduct());
    expect(res.isMissing).toBe(true);
    expect(res.text).toBe("[Missing: Weight]");
    expect(res.text).not.toContain("999g");
  });

  it("supports custom static text fields independently of bound SKU", () => {
    const staticField: CustomTemplateField = {
      fieldKey: "origin",
      label: "Origin",
      sourceType: "static",
      staticText: "Made in India",
      x: 10,
      y: 60,
      fontSize: 9,
      fontWeight: "normal",
      align: "left",
    };
    const res = resolveTemplateFieldDisplay(staticField, sampleProduct());
    expect(res.isMissing).toBe(false);
    expect(res.text).toBe("Made in India");
  });
});
