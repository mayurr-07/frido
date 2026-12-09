import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import {
  buildWorkbookReconciliationCsv,
  parseWorkbookBuffer,
  reconcileWorkbookRows,
  type ExistingProductSnapshot,
} from "@/lib/xlsxImport";

async function buildMockXlsx(sheets: Array<{ name: string; rows: Array<Array<string | null>> }>): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
    </Types>`
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
    </Relationships>`
  );

  const sharedStrings: string[] = [];
  const ssIndex = new Map<string, number>();
  const intern = (val: string): number => {
    const existing = ssIndex.get(val);
    if (existing !== undefined) return existing;
    const idx = sharedStrings.length;
    sharedStrings.push(val);
    ssIndex.set(val, idx);
    return idx;
  };

  const colLetter = (colIdx: number) => String.fromCharCode(65 + colIdx);

  const sheetRels: string[] = [];
  const wbSheets: string[] = [];

  sheets.forEach((sheet, idx) => {
    const sheetNum = idx + 1;
    wbSheets.push(`<sheet name="${sheet.name}" sheetId="${sheetNum}" r:id="rId${sheetNum}"/>`);
    sheetRels.push(
      `<Relationship Id="rId${sheetNum}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${sheetNum}.xml"/>`
    );

    const rowXml = sheet.rows
      .map((row, rIdx) => {
        const rNum = rIdx + 1;
        const cells = row
          .map((cellVal, cIdx) => {
            const ref = `${colLetter(cIdx)}${rNum}`;
            // Test self-closing blank cells cleanly (critical Excel XML edge case!)
            if (cellVal === null || cellVal === "") {
              return `<c r="${ref}" s="1"/>`;
            }
            const sIdx = intern(cellVal);
            return `<c r="${ref}" t="s"><v>${sIdx}</v></c>`;
          })
          .join("");
        return `<row r="${rNum}">${cells}</row>`;
      })
      .join("");

    zip.file(
      `xl/worksheets/sheet${sheetNum}.xml`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
      <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowXml}</sheetData></worksheet>`
    );
  });

  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${wbSheets.join("")}</sheets></workbook>`
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheetRels.join("")}</Relationships>`
  );
  zip.file(
    "xl/sharedStrings.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${sharedStrings
      .map((s) => `<si><t>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</t></si>`)
      .join("")}</sst>`
  );

  return zip.generateAsync({ type: "uint8array" });
}

describe("Excel (.xlsx) parser, column mapping & reconciliation", () => {
  it("parses multi-sheet workbooks with self-closing blank cells, preserves unrecognized columns, and avoids guessing dual CM/Ls", async () => {
    const buffer = await buildMockXlsx([
      {
        name: "SKU Master",
        rows: [
          [
            "SKU",
            "Item Name",
            "Product Category",
            "Sub Category",
            "Colour",
            "Size",
            "MRP",
            "IS STANDARD",
            "Year",
            "CM/L 1",
            "CM/L 2",
            "Vendor Count",
          ],
          [
            "FR-NEW-01",
            "Frido Slider",
            "Footwear",
            "Slider",
            "Black",
            "UK 8",
            "1299",
            "IS 6721",
            "2023",
            "9532",
            null,
            "1",
          ],
          [
            "FR-DUAL-01",
            "Frido Slipper Dual Vendor",
            "Footwear",
            "Cloud Comfort Slippers",
            null, // self-closing blank cell before Size!
            "UK 7",
            "1499",
            "IS 6721",
            "2024",
            "9532",
            "6017",
            "2",
          ],
          [
            "FR-NOMRP-01",
            "Frido Unpriced Sandal",
            "Footwear",
            "",
            "Beige",
            "36",
            "",
            "IS 6721",
            "2023",
            "0",
            null,
            "0",
          ],
        ],
      },
      {
        name: "Vendor List",
        rows: [
          ["CM/L NUMBER", "Vendor"],
          ["9532", "Lancer Footwear"],
          ["6017", "Aeroplast India"],
        ],
      },
    ]);

    const parsed = await parseWorkbookBuffer(buffer, "Frido_Master.xlsx");
    expect(parsed.productSheetName).toBe("SKU Master");
    expect(parsed.vendorSheetName).toBe("Vendor List");
    expect(parsed.vendorRows).toHaveLength(2);
    expect(parsed.unknownColumns).toContain("Vendor Count");

    // Row 2: single CM/L resolved cleanly, Slides category resolved cleanly
    expect(parsed.rows[0].data.cmlNumber).toBe("9532");
    expect(parsed.rows[0].canonicalCategory).toBe("Slides");
    expect(parsed.rows[0].isComplete).toBe(true);
    expect(parsed.rows[0].raw["Vendor Count"]).toBe("1");

    // Row 3: blank Colour self-closing cell did not shift Size, dual CM/L never auto-picked
    expect(parsed.rows[1].data.color).toBeNull();
    expect(parsed.rows[1].data.size).toBe("UK 7");
    expect(parsed.rows[1].hasMultipleCml).toBe(true);
    expect(parsed.rows[1].data.cmlNumber).toBeNull();
    expect(parsed.rows[1].uncertainFlags.some((f) => /Multiple CM\/L/i.test(f))).toBe(true);

    // Row 4: missing MRP is NOT inferred; flagged invalid_incomplete + uncategorized
    expect(parsed.rows[2].isComplete).toBe(false);
    expect(parsed.rows[2].hardIssues).toContain("Missing MRP");
    expect(parsed.rows[2].isUncategorized).toBe(true);
    expect(parsed.rows[2].data.cmlNumber).toBeNull();
  });

  it("classifies rows into new, unchanged, exact_duplicate, conflict (with field diffs), and invalid_incomplete", async () => {
    const buffer = await buildMockXlsx([
      {
        name: "SKU Master",
        rows: [
          ["SKU", "Item Name", "Sub Category", "MRP", "CM/L 1", "IS STANDARD"],
          ["SKU-NEW", "New Sandal", "Toe Ring Sandals", "999", "9532", "IS 6721"],
          ["SKU-UNCHANGED", "Existing Shoe", "Formal Shoes", "1999", "9532", "IS 6721"],
          ["SKU-NEW", "New Sandal", "Toe Ring Sandals", "999", "9532", "IS 6721"], // exact duplicate in file
          ["SKU-INFILE-CONFLICT", "FlipFlop A", "Cloud Comfort Slippers", "999", "9532", "IS 6721"],
          ["SKU-INFILE-CONFLICT", "FlipFlop B", "Cloud Comfort Slippers", "1099", "9532", "IS 6721"], // conflicts within workbook -> both quarantined!
          ["SKU-DB-CONFLICT", "Updated Name", "Formal Shoes", "2499", "6017", "IS 6721"], // conflicts with DB
          ["SKU-NO-MRP", "Incomplete Row", "Formal Shoes", "", "0", ""],
        ],
      },
    ]);

    const parsed = await parseWorkbookBuffer(buffer, "Reconcile.xlsx");
    const existingMap = new Map<string, ExistingProductSnapshot>([
      [
        "SKU-UNCHANGED",
        {
          productCode: "SKU-UNCHANGED",
          name: "Existing Shoe",
          scanIdentifier: null,
          categoryCode: null,
          brand: null,
          color: null,
          size: null,
          mrp: "1999.00",
          type: null,
          catalogCategory: "Formal Shoes",
          cmlNumber: "9532",
          isStandard: "IS 6721",
          complianceType: null,
          complianceYear: null,
          complianceCategory: null,
          isValid: true,
        },
      ],
      [
        "SKU-DB-CONFLICT",
        {
          productCode: "SKU-DB-CONFLICT",
          name: "Original Name",
          scanIdentifier: null,
          categoryCode: null,
          brand: null,
          color: null,
          size: null,
          mrp: "1999.00",
          type: null,
          catalogCategory: "Formal Shoes",
          cmlNumber: "9532",
          isStandard: "IS 6721",
          complianceType: null,
          complianceYear: null,
          complianceCategory: null,
          manualEditedFields: ["mrp"],
          isValid: true,
        },
      ],
    ]);

    const reconciled = reconcileWorkbookRows(parsed.rows, existingMap);
    expect(reconciled.summary).toEqual({
      totalRows: 7,
      newCount: 1,
      unchangedCount: 1,
      exactDuplicateCount: 1,
      conflictCount: 3, // 2 within-workbook conflicting rows + 1 DB conflict
      invalidIncompleteCount: 1,
      uncertainReviewCount: 7,
      vendorRowCount: 0,
    });
    expect(
      reconciled.rows
        .filter((r) => r.productCode === "SKU-INFILE-CONFLICT")
        .every((r) => r.group === "conflict" && r.conflictSource === "within_workbook")
    ).toBe(true);

    const dbConflict = reconciled.rows.find((r) => r.productCode === "SKU-DB-CONFLICT")!;
    expect(dbConflict.group).toBe("conflict");
    expect(dbConflict.conflictSource).toBe("existing_database");
    expect(dbConflict.diffs.map((d) => d.field)).toEqual(["name", "mrp", "cmlNumber"]);
    expect(dbConflict.diffs.find((d) => d.field === "mrp")?.isManualProtected).toBe(true);

    const csvReport = buildWorkbookReconciliationCsv(reconciled.rows, {
      "SKU-DB-CONFLICT": "skip",
    });
    expect(csvReport).toContain("SKU-DB-CONFLICT");
    expect(csvReport).toContain("skip");
  });
});
