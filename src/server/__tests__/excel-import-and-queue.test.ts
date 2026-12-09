import { describe, expect, it, vi } from "vitest";
import { getTableName, type Table } from "drizzle-orm";
import type { SessionUser } from "@/server/auth";
import { buildAttentionQueueItems } from "@/server/attentionQueue";
import { buildProductFieldProvenance } from "@/server/productDetail";
import { confirmExcelImportChunk } from "@/server/excelImport";

const ADMIN_USER: SessionUser = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  email: "admin@myfrido.com",
  displayName: "Ops Admin",
  jobTitle: null,
  role: "super_admin",
  preferences: {},
};

const SESSION_ID = "11111111-1111-4111-8111-111111111111";

function makeSessionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: SESSION_ID,
    fileHash: "abc123",
    filename: "Catalog.xlsx",
    fileSize: 2048,
    status: "preview",
    sheetSummary: [],
    columnMappings: { SKU: "productCode", "Item Name": "name", MRP: "mrp" },
    unknownColumns: [],
    parsedRows: [
      {
        rowNumber: 2,
        sheetName: "SKU Master",
        productCode: "SKU-NEW-1",
        name: "Slider One",
        group: "new",
        conflictSource: null,
        data: {
          productCode: "SKU-NEW-1",
          name: "Slider One",
          mrp: 1299,
          cmlNumber: "9532",
          isStandard: "IS 6721",
          catalogCategory: "Slider",
        },
        raw: { SKU: "SKU-NEW-1", "Item Name": "Slider One", MRP: "1299" },
        cmlCandidates: ["9532"],
        hasMultipleCml: false,
        isUncategorized: false,
        canonicalCategory: "Slides",
        hardIssues: [],
        uncertainFlags: [],
        diffs: [],
        recommendedAction: "insert",
      },
      {
        rowNumber: 3,
        sheetName: "SKU Master",
        productCode: "SKU-CONFLICT-1",
        name: "Sandal Two Updated",
        group: "conflict",
        conflictSource: "existing_database",
        data: {
          productCode: "SKU-CONFLICT-1",
          name: "Sandal Two Updated",
          mrp: 1599,
          cmlNumber: "9532",
          isStandard: "IS 6721",
          catalogCategory: "Sandals",
        },
        raw: { SKU: "SKU-CONFLICT-1", "Item Name": "Sandal Two Updated", MRP: "1599" },
        cmlCandidates: ["9532"],
        hasMultipleCml: false,
        isUncategorized: false,
        canonicalCategory: "Sandals",
        hardIssues: [],
        uncertainFlags: [],
        diffs: [
          {
            field: "name",
            label: "Product Name",
            existingValue: "Sandal Two Original",
            incomingValue: "Sandal Two Updated",
          },
        ],
        recommendedAction: "review",
      },
    ],
    vendorRows: [],
    reconciliationSummary: {},
    resolutions: {},
    processedSkus: [],
    importedCount: 0,
    updatedCount: 0,
    skippedCount: 0,
    errorCount: 0,
    lastError: null,
    batchId: null,
    createdBy: ADMIN_USER.id,
    createdByName: ADMIN_USER.displayName,
    createdAt: new Date("2026-12-09T10:00:00Z"),
    updatedAt: new Date("2026-12-09T10:00:00Z"),
    ...overrides,
  };
}

describe("Excel resume safety, conflict non-overwrite, attention queue & provenance", () => {
  it("skips previously processed SKUs when resuming and never silently overwrites unresolved conflicts", async () => {
    const insertedTables: Array<{ table: string; values: unknown }> = [];
    const updatedTables: Array<{ table: string; values: unknown }> = [];

    const sessionWithPriorCheckpoint = makeSessionRow({
      status: "failed",
      batchId: "22222222-2222-4222-8222-222222222222",
      processedSkus: ["SKU-NEW-1"], // Already committed in chunk 1 before failure
      importedCount: 1,
    });

    const mockDb = {
      select: vi.fn().mockImplementation(() => ({
        from: vi.fn().mockImplementation((table: Table) => {
          const name = getTableName(table);
          if (name === "workbook_import_sessions") {
            return {
              where: vi.fn().mockReturnValue({
                limit: vi.fn().mockResolvedValue([sessionWithPriorCheckpoint]),
              }),
            };
          }
          if (name === "csv_batches") {
            return {
              where: vi.fn().mockReturnValue({
                limit: vi.fn().mockResolvedValue([{ batchCode: "XLSX-2026-0001" }]),
              }),
            };
          }
          return {
            where: vi.fn().mockResolvedValue([]),
          };
        }),
      })),
      transaction: vi.fn().mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          execute: vi.fn().mockResolvedValue({ rows: [] }),
          select: vi.fn().mockImplementation(() => ({
            from: vi.fn().mockImplementation((table: Table) => {
              const name = getTableName(table);
              if (name === "csv_batches") {
                return {
                  where: vi.fn().mockReturnValue({
                    limit: vi.fn().mockResolvedValue([{ batchCode: "XLSX-2026-0001" }]),
                  }),
                };
              }
              return { where: vi.fn().mockResolvedValue([]) };
            }),
          })),
          insert: vi.fn().mockImplementation((table: Table) => ({
            values: vi.fn().mockImplementation((values: unknown) => {
              insertedTables.push({ table: getTableName(table), values });
              return {
                returning: vi.fn().mockResolvedValue([]),
                onConflictDoNothing: vi.fn().mockReturnValue({
                  returning: vi.fn().mockResolvedValue([]),
                }),
              };
            }),
          })),
          update: vi.fn().mockImplementation((table: Table) => ({
            set: vi.fn().mockImplementation((values: unknown) => {
              updatedTables.push({ table: getTableName(table), values });
              return {
                where: vi.fn().mockReturnValue({
                  returning: vi.fn().mockResolvedValue([
                    {
                      id: SESSION_ID,
                      status: "completed",
                      importedCount: 1,
                      updatedCount: 0,
                      skippedCount: 1,
                      errorCount: 0,
                    },
                  ]),
                }),
              };
            }),
          })),
        };
        return fn(tx);
      }),
    };

    // Unresolved conflict ("skip" default) -> SKU-NEW-1 is NOT re-inserted and SKU-CONFLICT-1 is NOT overwritten
    const res = await confirmExcelImportChunk({
      sessionId: SESSION_ID,
      resolutions: {},
      user: ADMIN_USER,
      dbInstance: mockDb as never,
    });

    expect(res.status).toBe("completed");
    expect(res.importedCount).toBe(1);
    expect(insertedTables.some((entry) => entry.table === "master_products")).toBe(false);
    expect(updatedTables.some((entry) => entry.table === "master_products")).toBe(false);
  });

  it("builds combined Needs Attention queue across all 5 issue categories without auto-picking conflict winners", () => {
    const queue = buildAttentionQueueItems({
      products: [
        {
          productCode: "SKU-UNCAT",
          name: "Uncat Item",
          mrp: "999",
          scanIdentifier: "8901",
          categoryCode: "FOOT",
          catalogCategory: "Footwear",
          complianceCategory: null,
          type: "SIMPLE",
          cmlNumber: null,
          isStandard: null,
          isValid: true,
          validationIssues: [],
          rawData: { "Product Category": "Footwear", "CM/L 1": "9532", "CM/L 2": "6017" },
          batchCode: "BATCH-2026-001",
        },
      ],
      stickers: [
        {
          id: "s1",
          stickerIdentifier: "DUP-01",
          productName: "Item A",
          documentId: "d1",
          documentName: "DocA.docx",
          sourcePage: 1,
          status: "active",
          extractionStatus: "needs_attention",
          missingFields: ["mrp"],
          cmlNumber: null,
          isStandard: null,
        },
        {
          id: "s2",
          stickerIdentifier: "DUP-01",
          productName: "Item A Copy",
          documentId: "d2",
          documentName: "DocB.docx",
          sourcePage: 2,
          status: "active",
          extractionStatus: "extracted",
          missingFields: [],
          cmlNumber: "9532",
          isStandard: "IS 6721",
        },
      ],
      vendors: [
        {
          id: "v1",
          serialNo: 1,
          vendorName: "Vendor One",
          cmlNumber: "9532",
          isStandard: "IS 6721",
          sourceLabel: "vendor_cml_table",
          verificationStatus: "verified",
          verificationNote: null,
        },
        {
          id: "v2",
          serialNo: 2,
          vendorName: "Vendor Two",
          cmlNumber: "9532",
          isStandard: "IS 6721",
          sourceLabel: "xlsx_vendor_sheet",
          verificationStatus: "needs_verification",
          verificationNote: null,
        },
      ],
      workbookSessions: [
        {
          id: "ws-1",
          filename: "Master.xlsx",
          status: "preview",
          parsedRows: [
            {
              rowNumber: 5,
              productCode: "SKU-CONF",
              group: "conflict",
              conflictSource: "existing_database",
              diffs: [
                {
                  field: "mrp",
                  label: "MRP",
                  existingValue: "999",
                  incomingValue: "1099",
                },
              ],
            },
          ],
        },
      ],
      resolutionsByKey: new Map([
        [
          "uncategorized:SKU-UNCAT",
          {
            status: "deferred",
            note: "Waiting on catalog manager",
            resolvedByName: "Ops Admin",
            updatedAt: new Date("2026-12-09T11:00:00Z"),
          },
        ],
      ]),
    });

    expect(queue.counts.deferred).toBe(1);
    expect(queue.counts.missing_required_fields).toBe(2); // product + sticker s1
    expect(queue.counts.conflicting_sku_values).toBe(1);
    expect(queue.counts.duplicate_sticker_identifier).toBe(1);
    expect(queue.counts.unresolved_vendor_cml_conflict).toBe(3); // multi CM/L SKU + unverified v2 + shared CM/L 9532
  });

  it("distinguishes original source values from manual overrides in Product Detail provenance", () => {
    const provenance = buildProductFieldProvenance(
      {
        id: "p1",
        productCode: "FR-SLIP-1",
        name: "Frido Slippers",
        scanIdentifier: "8901234",
        categoryCode: "FOOT",
        brand: "Frido",
        color: "Black",
        size: "M",
        lengthMm: null,
        widthMm: null,
        heightMm: null,
        weightG: null,
        basePrice: null,
        costPrice: null,
        mrp: "1499.00",
        enabled: true,
        type: "SIMPLE",
        catalogCategory: "Footwear",
        cmlNumber: "009532",
        isStandard: "IS 6721",
        complianceType: null,
        complianceYear: "2024",
        complianceCategory: "Slippers",
        manualEditedFields: ["cmlNumber", "complianceCategory"],
        rawData: {
          "Item Name": "Frido Slippers",
          "Sub Category": "",
          "CM/L 1": "9532",
          MRP: "1499",
        },
        isValid: true,
        validationIssues: [],
        importedFromBatchId: null,
        updatedBy: ADMIN_USER.id,
        rowVersion: 2,
        dimensionUnitSource: "legacy_unverified",
        lengthUnitSource: "legacy_unverified",
        widthUnitSource: "legacy_unverified",
        heightUnitSource: "legacy_unverified",
        dimensionMigrationVersion: 0,
        dimensionPreMigration: null,
        updatedAt: new Date("2026-12-09T12:00:00Z"),
        lastSyncedAt: new Date("2026-12-09T10:00:00Z"),
        createdAt: new Date("2026-12-09T09:00:00Z"),
      },
      [
        {
          id: "e1",
          entityType: "master_product",
          entityKey: "FR-SLIP-1",
          fieldName: "cmlNumber",
          oldValue: "9532",
          newValue: "009532",
          source: "manual_edit",
          editedBy: ADMIN_USER.id,
          editedByName: "Ops Admin",
          editedAt: new Date("2026-12-09T12:00:00Z"),
        },
      ]
    );

    const cmlRow = provenance.find((r) => r.field === "cmlNumber")!;
    expect(cmlRow.sourceValue).toBe("9532");
    expect(cmlRow.currentValue).toBe("009532");
    expect(cmlRow.isManuallyEdited).toBe(true);
    expect(cmlRow.differsFromSource).toBe(true);
    expect(cmlRow.lastEditedBy).toBe("Ops Admin");
  });
});
