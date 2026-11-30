import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import {
  extractCmlNumberValue,
  isExplicitNa,
  linkVendorToSticker,
  parseVendorCmlTableText,
  VENDOR_CML_ENTRIES,
} from "@/lib/vendorCml";
import { extractMultiVariantDocx } from "@/server/docx/extract";
import { validateExtendedStickerPatch, validateStickerMetadataPatch } from "@/lib/compliance";
import { sizesMatchBoundary } from "@/server/matching/fieldComparator";
import { matchProduct, type EngineProduct, type EngineSticker } from "@/server/matching/engine";
import { resolveStickerCandidates } from "@/server/matching/candidateResolver";

const SOURCE_DOCX_PATH = "C:\\Users\\Mayur M Rayphale\\Downloads\\CCASS-CB-ALL (9609).docx";

async function buildSyntheticVariantDocx(variants: Array<{
  uk: string;
  eu: string;
  len: string;
  copies?: number;
  manufacturer?: string;
  cmlText?: string;
  mrpText?: string;
}>): Promise<Buffer> {
  const tablesXml = variants
    .flatMap((v) => {
      const copies = v.copies ?? 2;
      const tbl = `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Common Name</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Slippers</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>Product Name</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Frido Cloud Comfort Arch Support Slippers</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>Net Quantity</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>1 Pair (2 N)</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>Colour</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Charcoal Black</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>Size/Dimensions</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>${v.uk} UK (${v.eu} EU) Length ${v.len}</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>Name of the Manufacturer</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>${v.manufacturer ?? "Comfort Footwear"}</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>IS 6721 : 2023</w:t></w:r></w:p><w:p><w:r><w:t>For Details of BIS Certification Visit www.bis.gov.in</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>${v.cmlText ?? "C/ML – 8100159609"}</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>Month / Year of Manufacturing</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Nov-26 (FR-CCASS-1126)</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>Packaged and Marketed by</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Arcatron Mobility Pvt Ltd</w:t></w:r></w:p><w:p><w:r><w:t>Address: 403/2, 4th Floor, Amar Tech Park, Patil Nagar, Balewadi, Pune, Maharashtra - 411045</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>Country of Origin</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>India</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>MRP</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>${v.mrpText ?? "Rs. 1,999.00 (Inc. of all Taxes)"}</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>Customer Care</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>In case of consumer complaints, please contact customer care manager</w:t></w:r></w:p><w:p><w:r><w:t>403/2, 4th Floor, Amar Tech Park, Patil Nagar, Balewadi, Pune, Maharashtra - 411045</w:t></w:r></w:p><w:p><w:r><w:t>Helpline - 1800 2030 777</w:t></w:r></w:p><w:p><w:r><w:t>Email - help@myfrido.com</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
      return Array.from({ length: copies }, () => tbl);
    })
    .join("");

  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`
  );
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${tablesXml}<w:sectPr/></w:body></w:document>`
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

describe("Vendor CML table extraction and linking rules", () => {
  it("preserves all 14 vendor entries in original S.R. order without merging shared CMLs or stripping NA", () => {
    expect(VENDOR_CML_ENTRIES).toHaveLength(14);
    expect(VENDOR_CML_ENTRIES.map((v) => v.serialNo)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14,
    ]);

    // Exact punctuation & values
    expect(VENDOR_CML_ENTRIES[0]).toMatchObject({
      serialNo: 1,
      vendorName: "K.G Shoes",
      cmlNumber: "9300122111",
      complianceType: "TYPE-1",
      isStandard: "IS-6721",
      complianceYear: "2023",
      complianceCategory: "Sandal and Slippers",
    });
    expect(VENDOR_CML_ENTRIES[5]).toMatchObject({
      serialNo: 6,
      vendorName: "ATI Impex",
      cmlNumber: "8800207013",
      isStandard: "IS-1743",
      complianceCategory: "Sneakers",
    });

    // Shufab Unit-1 & Unit-2 remain completely separate entries despite identical CML 9512496440
    const shufab1 = VENDOR_CML_ENTRIES[8];
    const shufab2 = VENDOR_CML_ENTRIES[9];
    expect(shufab1.cmlNumber).toBe("9512496440");
    expect(shufab2.cmlNumber).toBe("9512496440");
    expect(shufab1.vendorName).toBe("Shufab Unit-1");
    expect(shufab1.isStandard).toBe("IS-15844");
    expect(shufab2.vendorName).toBe("Shufab Unit-2");
    expect(shufab2.isStandard).toBe("IS-6721");

    // Comfort Footwear
    expect(VENDOR_CML_ENTRIES[10]).toMatchObject({
      serialNo: 11,
      vendorName: "Comfort Footwear",
      cmlNumber: "8100159609",
      complianceType: "TYPE-2",
      isStandard: "IS-6721",
      complianceYear: "2023",
      complianceCategory: "Slippers",
    });

    // Ayush keeps explicit NA strings rather than empty/null fabrication
    expect(VENDOR_CML_ENTRIES[13]).toMatchObject({
      serialNo: 14,
      vendorName: "Ayush",
      cmlNumber: "NA",
      complianceType: "NA",
      isStandard: "NA",
      complianceYear: "NA",
      complianceCategory: "NA",
    });
    expect(isExplicitNa("NA")).toBe(true);
    expect(isExplicitNa(null)).toBe(false);
    expect(isExplicitNa("")).toBe(false);
  });

  it("links vendor CML only on verified manufacturer + CML match and never by category alone", () => {
    const comfort = linkVendorToSticker({
      manufacturerName: "Comfort Footwear",
      cmlNumber: "C/ML – 8100159609",
      isStandard: "IS 6721 : 2023",
      vendors: [...VENDOR_CML_ENTRIES],
    });
    expect(comfort.status).toBe("linked");
    expect(comfort.vendor?.serialNo).toBe(11);
    expect(comfort.vendor?.complianceType).toBe("TYPE-2");

    // Same category (Slippers), different manufacturer -> NEVER attach Ankur Foottech CML to Comfort Footwear
    const wrongManufacturer = linkVendorToSticker({
      manufacturerName: "Ankur Foottech",
      cmlNumber: "C/ML – 8100159609",
      isStandard: "IS 6721 : 2023",
      vendors: [...VENDOR_CML_ENTRIES],
    });
    expect(wrongManufacturer.status).toBe("mismatch");
    expect(wrongManufacturer.vendor).toBeNull();

    // Shared CML 9512496440 distinguishes Shufab Unit-1 vs Unit-2 strictly by manufacturer name
    const s1 = linkVendorToSticker({
      manufacturerName: "Shufab Unit-1",
      cmlNumber: "9512496440",
      isStandard: "IS-15844",
      vendors: [...VENDOR_CML_ENTRIES],
    });
    const s2 = linkVendorToSticker({
      manufacturerName: "Shufab Unit-2",
      cmlNumber: "9512496440",
      isStandard: "IS-6721",
      vendors: [...VENDOR_CML_ENTRIES],
    });
    expect(s1.status).toBe("linked");
    expect(s1.vendor?.serialNo).toBe(9);
    expect(s2.status).toBe("linked");
    expect(s2.vendor?.serialNo).toBe(10);

    // Explicit NA vendor never falsely links as certified
    const ayush = linkVendorToSticker({
      manufacturerName: "Ayush",
      cmlNumber: "NA",
      vendors: [...VENDOR_CML_ENTRIES],
    });
    expect(ayush.status).toBe("unmatched");
    expect(ayush.vendor).toBeNull();
  });

  it("flags incomplete or uncertain vendor table rows for manual verification without guessing", () => {
    const parsed = parseVendorCmlTableText(
      [
        "S.R No\tVendor Name\tCML No.\tType\tIS\tYear\tCategory",
        "14\tAyush\tNA\tNA\tNA\tNA\tNA",
        "15\tUnknown Factory\t\tTYPE-1\tIS-6721\t\tSlippers",
      ].join("\n")
    );
    expect(parsed).toHaveLength(2);
    expect(parsed[0].verificationStatus).toBe("verified");
    expect(parsed[0].cmlNumber).toBe("NA");

    expect(parsed[1].verificationStatus).toBe("needs_verification");
    expect(parsed[1].cmlNumber).toBeNull();
    expect(parsed[1].complianceYear).toBeNull();
    expect(parsed[1].verificationNote).toContain("Manual verification required");
  });
});

describe("Multi-page CCASS-CB-ALL DOCX extraction & deduplication", () => {
  it("extracts all 10 sequential size variants from 20 two-copy tables with exact field values", async () => {
    const expectedSpecs = [
      { seq: 1, uk: "3", eu: "35.5", len: "22 CM" },
      { seq: 2, uk: "4", eu: "37", len: "22.9 CM" },
      { seq: 3, uk: "5", eu: "38", len: "23.7 CM" },
      { seq: 4, uk: "6", eu: "39", len: "24.6 CM" },
      { seq: 5, uk: "7", eu: "41", len: "25.4 CM" },
      { seq: 6, uk: "8", eu: "42", len: "26.2 CM" },
      { seq: 7, uk: "9", eu: "43", len: "27.1 CM" },
      { seq: 8, uk: "10", eu: "44", len: "27.9 CM" },
      { seq: 9, uk: "11", eu: "45", len: "28.8 CM" },
      { seq: 10, uk: "12", eu: "46", len: "29.6 CM" },
    ];

    const buffer = fs.existsSync(SOURCE_DOCX_PATH)
      ? fs.readFileSync(SOURCE_DOCX_PATH)
      : await buildSyntheticVariantDocx(expectedSpecs);

    const result = await extractMultiVariantDocx(buffer, path.basename(SOURCE_DOCX_PATH));

    expect(result.pagesProcessed).toBe(10);
    expect(result.totalTablesRead).toBe(20);
    expect(result.uniqueVariantsDetected).toBe(10);
    expect(result.duplicateCopiesDetected).toBe(10);
    expect(result.recordsRequiringReview).toBe(0);

    expect(result.variants).toHaveLength(10);
    for (let i = 0; i < expectedSpecs.length; i++) {
      const spec = expectedSpecs[i];
      const v = result.variants[i];
      expect(v.sequence).toBe(spec.seq);
      expect(v.sourcePage).toBe(spec.seq);
      expect(v.copiesDetected).toBe(2);
      expect(v.defaultPrintCopies).toBe(2);
      expect(v.stickerIdentifier).toBe(`FR-CCASS-1126-UK${spec.uk}`);
      expect(v.familyKey).toBe("FR-CCASS");
      expect(v.commonName).toBe("Slippers");
      expect(v.productName).toBe("Frido Cloud Comfort Arch Support Slippers");
      expect(v.netQuantity).toBe("1 Pair (2 N)");
      expect(v.colorVariant).toBe("Charcoal Black");
      expect(v.ukSize).toBe(spec.uk);
      expect(v.euSize).toBe(spec.eu);
      expect(v.lengthCm).toBe(spec.len);
      expect(v.dimensions).toBe(`${spec.uk} UK (${spec.eu} EU) Length ${spec.len}`);
      expect(v.manufacturerName).toBe("Comfort Footwear");
      expect(v.isStandardDocText).toBe("IS 6721 : 2023");
      expect(v.bisCertificationUrl).toBe("www.bis.gov.in");
      expect(extractCmlNumberValue(v.cmlDocText)).toBe("8100159609");
      expect(v.cmlNumber).toBe("8100159609");
      expect(v.manufacturingMonthYear).toBe("Nov-26 (FR-CCASS-1126)");
      expect(v.manufacturingReferenceCode).toBe("FR-CCASS-1126");
      expect(v.packagedBy).toContain("Arcatron Mobility Pvt Ltd");
      expect(v.packagedBy).toContain("403/2, 4th Floor, Amar Tech Park, Patil Nagar, Balewadi, Pune, Maharashtra - 411045");
      expect(v.countryOfOrigin).toBe("India");
      expect(v.mrp).toBe(1999);
      expect(v.mrpRawText).toBe("Rs. 1,999.00 (Inc. of all Taxes)");
      expect(v.customerCare).toContain("In case of consumer complaints, please contact customer care manager");
      expect(v.helpline).toBe("1800 2030 777");
      expect(v.email).toBe("help@myfrido.com");
      expect(v.vendorLinkStatus).toBe("linked");
      expect(v.vendorSerialNo).toBe(11);
      expect(v.complianceType).toBe("TYPE-2");
      expect(v.complianceYear).toBe("2023");
      expect(v.complianceCategory).toBe("Slippers");
      expect(v.extractionStatus).toBe("extracted");
      expect(v.missingFields).toEqual([]);
    }
  });

  it("flags missing/uncertain fields when MRP or manufacturer mismatches vendor without fabricating values", async () => {
    const buffer = await buildSyntheticVariantDocx([
      {
        uk: "7",
        eu: "41",
        len: "25.4 CM",
        copies: 1,
        manufacturer: "Unknown Footwear Co",
        cmlText: "C/ML – 8100159609",
        mrpText: "Pending",
      },
    ]);

    const result = await extractMultiVariantDocx(buffer, "uncertain.docx");
    expect(result.variants).toHaveLength(1);
    const v = result.variants[0];
    expect(v.mrp).toBeNull();
    expect(v.vendorLinkStatus).toBe("mismatch");
    expect(v.complianceType).toBeNull();
    expect(v.extractionStatus).toBe("conflicted");
    expect(v.missingFields).toContain("MRP");
    expect(v.uncertainFields.length).toBeGreaterThan(0);
  });
});

describe("Per-variant sticker editing, validation & SKU matching", () => {
  it("validates single-variant updates cleanly without corrupting other fields", () => {
    const metaCheck = validateStickerMetadataPatch({
      stickerIdentifier: "FR-CCASS-1126-UK3",
      productName: "Frido Cloud Comfort Arch Support Slippers",
      commonName: "Slippers",
      mrp: "1999",
      cmlNumber: "8100159609",
    });
    const extCheck = validateExtendedStickerPatch({
      colorVariant: "Charcoal Black",
      sizeVariant: "3 UK",
      manufacturerName: "Comfort Footwear",
      defaultPrintCopies: 4,
    });
    expect(metaCheck.ok).toBe(true);
    expect(extCheck.ok).toBe(true);
    expect(extCheck.values.defaultPrintCopies).toBe(4);
  });

  it("matches SKU size variants accurately without prefix collisions or fabricated stickers", () => {
    expect(sizesMatchBoundary("3", "3 UK")).toBe(true);
    expect(sizesMatchBoundary("10", "10 UK")).toBe(true);
    expect(sizesMatchBoundary("1", "10 UK")).toBe(false);
    expect(sizesMatchBoundary("9", "10 UK (44 EU) Length 27.9 CM")).toBe(false);

    const tenVariants: EngineSticker[] = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((uk, idx) => ({
      id: `stk-${uk}`,
      stickerIdentifier: `FR-CCASS-1126-UK${uk}`,
      productName: "Frido Cloud Comfort Arch Support Slippers",
      commonName: "Slippers",
      colorVariant: "Charcoal Black",
      sizeVariant: `${uk} UK`,
      dimensions: `${uk} UK (${35 + idx} EU) Length ${22 + idx} CM`,
      netQuantity: "1 Pair (2 N)",
      mrp: 1999,
      cmlNumber: "8100159609",
      isStandard: "IS 6721 : 2023",
      complianceType: "TYPE-2",
      complianceYear: "2023",
      complianceCategory: "Slippers",
      extractionStatus: "extracted",
      familyKey: "FR-CCASS",
    }));

    const sku3: EngineProduct = {
      id: "prod-3",
      rowNumber: 1,
      productCode: "FR-CCASS-03-CB1",
      name: "Frido Cloud Comfort Arch Support Slippers - Charcoal Black - UK3",
      color: "Charcoal Black",
      size: "3",
      mrp: 1999,
      cmlNumber: "8100159609",
      isStandard: "IS 6721 : 2023",
      complianceType: "TYPE-2",
      complianceYear: "2023",
      complianceCategory: "Slippers",
    };

    const sku10: EngineProduct = {
      ...sku3,
      id: "prod-10",
      productCode: "FR-CCASS-10-CB1",
      name: "Frido Cloud Comfort Arch Support Slippers - Charcoal Black - UK 10",
      size: "10",
    };

    const res3 = matchProduct(sku3, tenVariants, []);
    expect(res3.stickerId).toBe("stk-3");
    expect(res3.candidateStickerIds).toHaveLength(10);
    // Attribute matching never auto-confirms without R1/R2
    expect(res3.status).toBe("needs_review");

    const res10 = matchProduct(sku10, tenVariants, []);
    expect(res10.stickerId).toBe("stk-10");
    expect(res10.candidateStickerIds[0]).toBe("stk-10");

    // Candidate resolver also ranks exact size #1 and exposes relevant variants cleanly
    const resolved = resolveStickerCandidates(
      {
        productCode: sku10.productCode,
        name: sku10.name,
        color: sku10.color,
        size: sku10.size,
        mrp: "1999",
      },
      tenVariants.map((s) => ({ ...s }))
    );
    expect(resolved[0]?.sticker.stickerIdentifier).toBe("FR-CCASS-1126-UK10");

    // Unmatched SKU never produces a fabricated sticker
    const unknownSku: EngineProduct = {
      id: "prod-none",
      rowNumber: 2,
      productCode: "NON-EXISTENT-ITEM-999",
      name: "Completely Unrelated Accessory",
      mrp: 499,
    };
    const resUnknown = matchProduct(unknownSku, tenVariants, []);
    expect(resUnknown.status).toBe("unmatched");
    expect(resUnknown.stickerId).toBeNull();
    expect(resUnknown.candidateStickerIds).toEqual([]);
  });
});
