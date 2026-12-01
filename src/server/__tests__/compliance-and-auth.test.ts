import { afterEach, describe, expect, it, vi } from "vitest";
import {
  normalizeComplianceValue,
  normalizeCsvComplianceType,
  STICKER_METADATA_FIELD_DEFS,
  validateCompliancePatch,
  validateStickerMetadataPatch,
} from "@/lib/compliance";
import { parseItemMasterCsv } from "@/lib/csv";
import { computeMergedComplianceFields } from "@/server/masterProductSync";
import { compareProductWithSticker } from "@/server/matching/fieldComparator";
import { matchProduct } from "@/server/matching/engine";
import {
  MASTER_SOURCE_ATTRIBUTES,
  reorderTemplateField,
  resolveMasterProductValue,
  resolveTemplateFieldDisplay,
  type BoundMasterProduct,
  type CustomTemplateField,
} from "@/lib/customSticker";

// Mock DB & Next headers minimally so we can verify auth enforcement guarantees directly.
const { mockCookiesGet, mockCookiesSet, mockDbSelect, mockDbInsert } = vi.hoisted(() => ({
  mockCookiesGet: vi.fn(),
  mockCookiesSet: vi.fn(),
  mockDbSelect: vi.fn(),
  mockDbInsert: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    get: mockCookiesGet,
    set: mockCookiesSet,
    delete: vi.fn(),
  })),
}));

vi.mock("@/db", () => ({
  db: {
    select: mockDbSelect,
    insert: mockDbInsert,
    delete: vi.fn(),
  },
}));

import { createSession, getSessionUser, isAuthEnforced, requireAdmin, requireUser } from "@/server/auth";
import { decodeSkuParam } from "@/server/errors";

const originalNodeEnv = process.env.NODE_ENV;
const originalAuthRequired = process.env.AUTH_REQUIRED;
const originalDbUrl = process.env.DATABASE_URL;

afterEach(() => {
  vi.unstubAllEnvs();
  process.env.AUTH_REQUIRED = originalAuthRequired;
  process.env.DATABASE_URL = originalDbUrl;
  vi.clearAllMocks();
});

describe("Compliance normalization & validation", () => {
  it("preserves leading zeros and IS formatting while treating NA/- as null", () => {
    expect(normalizeComplianceValue("009300122111")).toBe("009300122111");
    expect(normalizeComplianceValue("  IS-6721  ")).toBe("IS-6721");
    expect(normalizeComplianceValue("NA")).toBeNull();
    expect(normalizeComplianceValue("n/a")).toBeNull();
    expect(normalizeComplianceValue("-")).toBeNull();
    expect(normalizeComplianceValue("")).toBeNull();
    expect(normalizeComplianceValue("Not Applicable")).toBeNull();
  });

  it("distinguishes ERP SKU type SIMPLE/BUNDLE from compliance Type", () => {
    expect(normalizeCsvComplianceType(undefined, "SIMPLE")).toBeNull();
    expect(normalizeCsvComplianceType(undefined, "BUNDLE")).toBeNull();
    expect(normalizeCsvComplianceType(undefined, "TYPE-1")).toBe("TYPE-1");
    expect(normalizeCsvComplianceType("TYPE-2", "SIMPLE")).toBe("TYPE-2");
  });

  it("validates compliance patch and blocks immutable identifier edits", () => {
    const valid = validateCompliancePatch({
      cmlNumber: "009300122111",
      isStandard: "IS-6721",
      complianceType: "TYPE-1",
      complianceYear: "2023",
      complianceCategory: "Sandal and Slippers",
    });
    expect(valid.ok).toBe(true);
    expect(valid.values.cmlNumber).toBe("009300122111");

    const invalidYear = validateCompliancePatch({ complianceYear: "23" });
    expect(invalidYear.ok).toBe(false);
    expect(invalidYear.errors.complianceYear).toBeDefined();

    const blockedSku = validateCompliancePatch({
      productCode: "NEW-SKU",
      cmlNumber: "9300122111",
    });
    expect(blockedSku.ok).toBe(false);
    expect(blockedSku.formError).toContain("productCode");

    const blockedStickerId = validateCompliancePatch({
      stickerIdentifier: "FR-NEW-01",
    });
    expect(blockedStickerId.ok).toBe(false);
    expect(blockedStickerId.formError).toContain("stickerIdentifier");
  });

  it("validates all 12 sticker metadata fields across product, packaging, and compliance sections", () => {
    expect(STICKER_METADATA_FIELD_DEFS).toHaveLength(12);

    const validFull = validateStickerMetadataPatch({
      stickerIdentifier: "  fr-test-01 ",
      productName: "Frido Test Cushion",
      commonName: "Cushion",
      netQuantity: "1 Unit",
      dimensions: "45 x 38 x 12 cm",
      mrp: "₹2,499",
      customerCareDetails: "support@myfrido.com\n1800-000-000",
      cmlNumber: "009300122111",
      isStandard: "IS-6721",
      complianceType: "TYPE-1",
      complianceYear: "2023",
      complianceCategory: "Sandal and Slippers",
    });
    expect(validFull.ok).toBe(true);
    expect(validFull.values.stickerIdentifier).toBe("FR-TEST-01");
    expect(validFull.values.mrp).toBe(2499);
    expect(validFull.values.cmlNumber).toBe("009300122111");

    // Empty optional fields clear cleanly while required fields fail cleanly
    const optionalCleared = validateStickerMetadataPatch({
      stickerIdentifier: "FR-TEST-01",
      productName: "Frido Test Cushion",
      commonName: "",
      netQuantity: "",
      dimensions: "",
      mrp: "",
      customerCareDetails: "",
      cmlNumber: "NA",
    });
    expect(optionalCleared.ok).toBe(true);
    expect(optionalCleared.values.commonName).toBeNull();
    expect(optionalCleared.values.mrp).toBeNull();
    expect(optionalCleared.values.cmlNumber).toBeNull();

    // Negative / zero MRP & empty Sticker Identifier rejected
    const invalidSticker = validateStickerMetadataPatch({
      stickerIdentifier: "",
      productName: "",
      mrp: "0",
    });
    expect(invalidSticker.ok).toBe(false);
    expect(invalidSticker.errors.stickerIdentifier).toBeDefined();
    expect(invalidSticker.errors.productName).toBeDefined();
    expect(invalidSticker.errors.mrp).toBeDefined();

    // System row IDs remain immutable
    const blockedDoc = validateStickerMetadataPatch({ documentId: "doc-1" });
    expect(blockedDoc.ok).toBe(false);
  });
});

describe("Item Master CSV compliance parsing & reimport precedence", () => {
  it("parses compliance columns preserving leading zeros and converting NA to null", () => {
    const csv = [
      "Category Code,Product Code,Name,MRP,Type,Compliance Type,CML Number,IS Standard,Year,Category",
      "FOOTWEAR,FR-SLIP-01,Frido Slipper,999,SIMPLE,TYPE-1,009300122111,IS-6721,2023,Sandal and Slippers",
      "FOOTWEAR,FR-SLIP-02,Frido Slipper 2,999,SIMPLE,NA,NA,-,2024,NA",
    ].join("\n");

    const parsed = parseItemMasterCsv(csv, "compliance.csv");
    expect(parsed.validRows).toBe(2);

    const row1 = parsed.rows[0].data;
    expect(row1.categoryCode).toBe("FOOTWEAR");
    expect(row1.type).toBe("SIMPLE");
    expect(row1.cmlNumber).toBe("009300122111");
    expect(row1.isStandard).toBe("IS-6721");
    expect(row1.complianceType).toBe("TYPE-1");
    expect(row1.complianceYear).toBe("2023");
    expect(row1.complianceCategory).toBe("Sandal and Slippers");

    const row2 = parsed.rows[1].data;
    expect(row2.cmlNumber).toBeNull();
    expect(row2.isStandard).toBeNull();
    expect(row2.complianceType).toBeNull();
    expect(row2.complianceYear).toBe("2024");
    expect(row2.complianceCategory).toBeNull();
  });

  it("preserves manually edited fields during repeated CSV reimport", () => {
    const existing = {
      productCode: "FR-SLIP-01",
      cmlNumber: "009300999999",
      isStandard: "IS-6721",
      complianceType: "TYPE-1",
      complianceYear: "2023",
      complianceCategory: "Sandal and Slippers",
      manualEditedFields: ["cmlNumber", "complianceCategory"],
    };

    const csv = [
      "Product Code,Name,MRP,CML Number,IS Standard,Compliance Type,Year,Category",
      "FR-SLIP-01,Frido Slipper,999,1111111111,IS-9999,TYPE-2,2025,Other Category",
    ].join("\n");
    const parsed = parseItemMasterCsv(csv, "reimport.csv");

    const merged = computeMergedComplianceFields(
      existing,
      parsed.rows[0].data,
      new Set(parsed.detectedFields)
    );

    // Manually edited fields are preserved; non-edited fields take new CSV values
    expect(merged.values.cmlNumber).toBe("009300999999");
    expect(merged.values.complianceCategory).toBe("Sandal and Slippers");
    expect(merged.values.isStandard).toBe("IS-9999");
    expect(merged.values.complianceType).toBe("TYPE-2");
    expect(merged.values.complianceYear).toBe("2025");

    expect(merged.auditLogs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          fieldName: "cmlNumber",
          source: "csv_reimport_skipped",
          oldValue: "009300999999",
          newValue: "1111111111",
        }),
        expect.objectContaining({
          fieldName: "isStandard",
          source: "csv_import",
          oldValue: "IS-6721",
          newValue: "IS-9999",
        }),
      ])
    );
  });
});

describe("Dynamic field comparator with compliance attributes", () => {
  it("confirms exact matches and catches leading-zero mismatches or missing required compliance fields", () => {
    const sticker = {
      id: "st-1",
      stickerIdentifier: "FR-SLIP-01",
      productName: "Frido Slipper",
      mrp: 999,
      cmlNumber: "009300122111",
      isStandard: "IS-6721",
      complianceType: "TYPE-1",
      complianceYear: "2023",
      complianceCategory: "Sandal and Slippers",
      extractionStatus: "extracted",
    };

    const matched = compareProductWithSticker(
      {
        productCode: "FR-SLIP-01",
        name: "Frido Slipper",
        mrp: 999,
        cmlNumber: "009300122111",
        isStandard: "IS-6721",
        complianceType: "TYPE-1",
        complianceYear: "2023",
        complianceCategory: "Sandal and Slippers",
      },
      sticker
    );
    expect(matched.overallStatus).toBe("confirmed");

    // Leading-zero mismatch must NOT pass
    const zeroMismatch = compareProductWithSticker(
      {
        productCode: "FR-SLIP-01",
        name: "Frido Slipper",
        mrp: 999,
        cmlNumber: "9300122111",
        isStandard: "IS-6721",
        complianceType: "TYPE-1",
        complianceYear: "2023",
        complianceCategory: "Sandal and Slippers",
      },
      sticker
    );
    expect(zeroMismatch.overallStatus).toBe("needs_review");
    expect(
      zeroMismatch.rows.find((r) => r.canonicalKey === "cmlNumber")?.status
    ).toBe("MISMATCH");

    // "NA" on master when sticker requires CML Number -> MISSING_IN_MASTER -> needs_review
    const missingMaster = compareProductWithSticker(
      {
        productCode: "FR-SLIP-01",
        name: "Frido Slipper",
        mrp: 999,
        cmlNumber: "NA",
        isStandard: "IS-6721",
        complianceType: "TYPE-1",
        complianceYear: "2023",
        complianceCategory: "Sandal and Slippers",
      },
      sticker
    );
    expect(missingMaster.overallStatus).toBe("needs_review");
    expect(
      missingMaster.rows.find((r) => r.canonicalKey === "cmlNumber")?.status
    ).toBe("MISSING_IN_MASTER");

    // Batch matching engine honors compliance comparisons deterministically
    const batchMatchOk = matchProduct(
      {
        id: "ip-1",
        rowNumber: 1,
        productCode: "FR-SLIP-01",
        name: "Frido Slipper",
        mrp: 999,
        cmlNumber: "009300122111",
        isStandard: "IS-6721",
      },
      [
        {
          id: "st-1",
          stickerIdentifier: "FR-SLIP-01",
          productName: "Frido Slipper",
          mrp: 999,
          cmlNumber: "009300122111",
          isStandard: "IS-6721",
          extractionStatus: "extracted",
        },
      ],
      []
    );
    expect(batchMatchOk.status).toBe("confirmed");

    const batchMatchMismatch = matchProduct(
      {
        id: "ip-2",
        rowNumber: 2,
        productCode: "FR-SLIP-01",
        name: "Frido Slipper",
        mrp: 999,
        cmlNumber: "9300122111",
      },
      [
        {
          id: "st-1",
          stickerIdentifier: "FR-SLIP-01",
          productName: "Frido Slipper",
          mrp: 999,
          cmlNumber: "009300122111",
          extractionStatus: "extracted",
        },
      ],
      []
    );
    expect(batchMatchMismatch.status).toBe("needs_review");
  });
});

describe("Custom Sticker Builder compliance fields & reordering", () => {
  it("exposes all 5 compliance fields, flags NA as missing, and reorders fields", () => {
    const keys = MASTER_SOURCE_ATTRIBUTES.map((a) => a.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        "cmlNumber",
        "isStandard",
        "complianceType",
        "complianceYear",
        "complianceCategory",
      ])
    );

    const product: BoundMasterProduct = {
      id: "mp-1",
      productCode: "FR-SLIP-01",
      name: "Frido Slipper",
      mrp: 999,
      cmlNumber: "009300122111",
      isStandard: "IS-6721",
      complianceType: "NA",
      complianceYear: "2023",
      complianceCategory: "Sandal and Slippers",
    };

    expect(resolveMasterProductValue(product, "cmlNumber")).toBe("009300122111");
    expect(resolveMasterProductValue(product, "complianceType")).toBeNull();

    const typeField: CustomTemplateField = {
      fieldKey: "complianceType",
      label: "Compliance Type",
      sourceType: "master",
      sourceKey: "complianceType",
      x: 10,
      y: 20,
      fontSize: 10,
      fontWeight: "normal",
      align: "left",
    };
    const display = resolveTemplateFieldDisplay(typeField, product);
    expect(display.isMissing).toBe(true);
    expect(display.text).toBe("[Missing: Compliance Type]");

    const ordered = reorderTemplateField(
      [
        { ...typeField, fieldKey: "a", label: "A" },
        { ...typeField, fieldKey: "b", label: "B" },
        { ...typeField, fieldKey: "c", label: "C" },
      ],
      "c",
      "up"
    );
    expect(ordered.map((f) => f.fieldKey)).toEqual(["a", "c", "b"]);
  });
});

describe("Production auth & fallback least-privilege security", () => {
  it("enforces authentication in production even when AUTH_REQUIRED is unset", async () => {
    vi.stubEnv("NODE_ENV", "production");
    delete process.env.AUTH_REQUIRED;
    process.env.DATABASE_URL = "postgres://localhost:5432/test";
    mockCookiesGet.mockReturnValue(undefined);

    expect(isAuthEnforced()).toBe(true);
    await expect(requireUser()).rejects.toMatchObject({ status: 401 });
    await expect(requireAdmin()).rejects.toMatchObject({ status: 401 });
    // Ensure fallback DB query was never called when auth is enforced
    expect(mockDbSelect).not.toHaveBeenCalled();
  });

  it("never grants super_admin through non-production fallback configuration", async () => {
    vi.stubEnv("NODE_ENV", originalNodeEnv === "production" ? "development" : originalNodeEnv ?? "test");
    delete process.env.AUTH_REQUIRED;
    process.env.DATABASE_URL = "postgres://localhost:5432/test";
    mockCookiesGet.mockReturnValue(undefined);

    // Simulate active employee returned by non-prod fallback query
    const limitMock = vi.fn(async () => [
      {
        id: "emp-1",
        email: "ops@myfrido.com",
        displayName: "Priya Nair",
        jobTitle: "Compliance Executive",
        role: "employee",
        preferences: {},
      },
    ]);
    const orderByMock = vi.fn(() => ({ limit: limitMock }));
    const whereMock = vi.fn(() => ({ orderBy: orderByMock }));
    const fromMock = vi.fn(() => ({ where: whereMock }));
    mockDbSelect.mockReturnValue({ from: fromMock });

    const user = await requireUser();
    expect(user.role).toBe("employee");
    await expect(requireAdmin()).rejects.toMatchObject({ status: 403 });
  });

  it("sets Secure session cookies unconditionally in production regardless of proxy headers (SEC-01)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    delete process.env.ALLOW_INSECURE_LOCAL_COOKIE;
    process.env.DATABASE_URL = "postgres://localhost:5432/test";

    const valuesMock = vi.fn(async () => []);
    mockDbInsert.mockReturnValue({ values: valuesMock });

    await createSession("user-1");

    expect(mockCookiesSet).toHaveBeenCalledWith(
      "frido_session",
      expect.any(String),
      expect.objectContaining({
        httpOnly: true,
        sameSite: "lax",
        secure: true,
        path: "/",
      })
    );
  });

  it("propagates DB/session lookup failures as 503 instead of masking as 401 (SEC-02)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    process.env.DATABASE_URL = "postgres://localhost:5432/test";
    mockCookiesGet.mockReturnValue({ value: "valid-looking-token" });
    mockDbSelect.mockImplementation(() => {
      throw new Error("connection terminated unexpectedly");
    });

    await expect(getSessionUser()).rejects.toMatchObject({ status: 503 });
  });

  it("rejects malformed URL-encoded SKU parameters cleanly with 400 (UI-03)", () => {
    expect(decodeSkuParam("frd-sit%20cx")).toBe("FRD-SIT CX");
    expect(() => decodeSkuParam("%E0%A4%A")).toThrowError(/Invalid SKU encoding/);
    expect(() => decodeSkuParam("   ")).toThrowError(/Missing SKU/);
  });
});
