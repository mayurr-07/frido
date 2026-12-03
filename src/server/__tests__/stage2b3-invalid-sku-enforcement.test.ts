import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName, type Table } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { NextRequest } from "next/server";
import type { db as appDb } from "@/db";
import type { SessionUser } from "@/server/auth";
import {
  bulkApproveMatches,
  getBatchInvalidProducts,
  hydrateMatchRows,
  recordReviewDecision,
} from "@/server/repository";

const pgDialect = new PgDialect();

const ADMIN_USER: SessionUser = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  email: "admin@myfrido.com",
  displayName: "Ops Admin",
  jobTitle: null,
  role: "super_admin",
  preferences: {},
};

const STICKER_ID_1 = "11111111-1111-4111-8111-111111111111";
const DOC_ID_1 = "22222222-2222-4222-8222-222222222222";
const BATCH_ID_VAL = "33333333-3333-4333-8333-333333333333";
const BATCH_ID_CSV = "44444444-4444-4444-8444-444444444444";
const PRODUCT_ID_INVALID_VAL = "55555555-5555-4555-8555-555555555555";
const PRODUCT_ID_INVALID_CSV = "66666666-6666-4666-8666-666666666666";
const PRODUCT_ID_VALID = "77777777-7777-4777-8777-777777777777";
const MATCH_ID_INVALID_VAL = "88888888-8888-4888-8888-888888888888";
const MATCH_ID_INVALID_CSV = "99999999-9999-4999-8999-999999999999";
const MATCH_ID_VALID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function makeStickerRow(overrides: Record<string, unknown> = {}) {
  const now = new Date("2026-12-01T10:00:00Z");
  return {
    id: STICKER_ID_1,
    documentId: DOC_ID_1,
    stickerIdentifier: "FR-VALID-01",
    productName: "Frido Valid Product",
    commonName: "Product",
    netQuantity: "1 N",
    dimensions: "30 x 20 x 10 cm",
    manufacturingMonthYear: "06/2026",
    batchNumber: null,
    packagedBy: "Arcatron",
    marketedBy: "Arcatron",
    countryOfOrigin: "India",
    mrp: "1499.00",
    customerCare: "support@myfrido.com",
    colorVariant: "Black",
    sizeVariant: "M",
    category: "FOOT",
    manufacturerName: "Arcatron",
    bisCertificationUrl: null,
    sourcePage: 1,
    extractionSequence: 1,
    defaultPrintCopies: 2,
    duplicateCopiesDetected: 1,
    vendorRecordId: null,
    extendedMetadata: {},
    cmlNumber: null,
    isStandard: null,
    complianceType: null,
    complianceYear: null,
    complianceCategory: null,
    originalExtracted: {},
    familyKey: "FR-VALID",
    missingFields: [],
    extractionStatus: "extracted",
    extractionNote: null,
    status: "active",
    archivedReason: null,
    archivedAt: null,
    archivedBy: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

interface DbOp {
  kind: "begin" | "commit" | "rollback" | "execute" | "select" | "insert" | "update";
  table?: string;
  forUpdate?: boolean;
  params?: unknown[];
  values?: unknown;
}

function createScriptedDb(handlers: {
  onSelect?: (ctx: {
    inTx: boolean;
    table: string;
    forUpdate: boolean;
    whereParams: unknown[];
  }) => unknown[];
  onInsert?: (ctx: { table: string; values: unknown }) => unknown[];
  onUpdate?: (ctx: { table: string; values: unknown }) => unknown[];
} = {}) {
  const ops: DbOp[] = [];

  function renderExpr(expr: unknown): { params: unknown[] } {
    if (!expr) return { params: [] };
    try {
      return { params: pgDialect.sqlToQuery(expr as Parameters<PgDialect["sqlToQuery"]>[0]).params };
    } catch {
      return { params: [] };
    }
  }

  function makeExec(inTx: boolean) {
    return {
      execute: vi.fn(async () => {
        ops.push({ kind: "execute" });
        return { rows: [] };
      }),
      select: vi.fn(() => {
        const state = { table: "unknown", whereExpr: null as unknown, forUpdate: false };
        const builder = {
          from(tbl: Table) {
            state.table = getTableName(tbl);
            return builder;
          },
          innerJoin() {
            return builder;
          },
          leftJoin() {
            return builder;
          },
          where(expr: unknown) {
            state.whereExpr = expr;
            return builder;
          },
          orderBy() {
            return builder;
          },
          limit() {
            return builder;
          },
          for(mode: string) {
            if (mode === "update") state.forUpdate = true;
            return builder;
          },
          then(resolve: (val: unknown[]) => unknown) {
            const w = renderExpr(state.whereExpr);
            ops.push({ kind: "select", table: state.table, forUpdate: state.forUpdate, params: w.params });
            return Promise.resolve(
              handlers.onSelect?.({
                inTx,
                table: state.table,
                forUpdate: state.forUpdate,
                whereParams: w.params,
              }) ?? []
            ).then(resolve);
          },
        };
        return builder;
      }),
      insert: vi.fn((tbl: Table) => {
        const table = getTableName(tbl);
        let vals: unknown;
        const builder = {
          values(v: unknown) {
            vals = v;
            return builder;
          },
          onConflictDoNothing() {
            return builder;
          },
          returning() {
            return builder;
          },
          then(resolve: (val: unknown[]) => unknown) {
            ops.push({ kind: "insert", table, values: vals });
            return Promise.resolve(handlers.onInsert?.({ table, values: vals }) ?? []).then(resolve);
          },
        };
        return builder;
      }),
      update: vi.fn((tbl: Table) => {
        const table = getTableName(tbl);
        let vals: unknown;
        const builder = {
          set(v: unknown) {
            vals = v;
            return builder;
          },
          where() {
            return builder;
          },
          returning() {
            return builder;
          },
          then(resolve: (val: unknown[]) => unknown) {
            ops.push({ kind: "update", table, values: vals });
            return Promise.resolve(handlers.onUpdate?.({ table, values: vals }) ?? []).then(resolve);
          },
        };
        return builder;
      }),
    };
  }

  const root = makeExec(false);
  const db = {
    select: root.select,
    transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
      ops.push({ kind: "begin" });
      try {
        const res = await cb(makeExec(true));
        ops.push({ kind: "commit" });
        return res;
      } catch (err) {
        ops.push({ kind: "rollback" });
        throw err;
      }
    }),
  } as unknown as typeof appDb;

  return { db, ops };
}

describe("Phase 2B Stage 2B-3 — Invalid SKU Matching & Approval Enforcement (Mocked Tests)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.doUnmock("@/db");
    vi.doUnmock("@/server/auth");
  });

  describe("1. POST /api/sku-matches validation gate", () => {
    it("rejects invalid master_products (is_valid = false) with 422 INVALID_PRODUCT_CANNOT_MATCH and creates zero records", async () => {
      const { db, ops } = createScriptedDb({
        onSelect: ({ table }) => {
          if (table === "master_products") {
            return [
              {
                id: "mp-invalid",
                productCode: "FR-BAD-01",
                name: "",
                scanIdentifier: null,
                categoryCode: null,
                brand: "Frido",
                color: null,
                size: null,
                lengthMm: null,
                widthMm: null,
                heightMm: null,
                weightG: null,
                basePrice: null,
                costPrice: null,
                mrp: null,
                enabled: true,
                type: "simple",
                catalogCategory: null,
                cmlNumber: null,
                isStandard: null,
                complianceType: null,
                complianceYear: null,
                complianceCategory: null,
                rawData: {},
                isValid: false,
                validationIssues: ["Missing Name", "Missing MRP"],
              },
            ];
          }
          return [];
        },
      });

      vi.resetModules();
      vi.doMock("@/db", () => ({ db }));
      vi.doMock("@/server/auth", async () => {
        const actual = await vi.importActual<typeof import("@/server/auth")>("@/server/auth");
        return { ...actual, requireUser: vi.fn(async () => ADMIN_USER) };
      });

      const { POST } = await import("@/app/api/sku-matches/route");
      const res = await POST(
        new NextRequest("http://localhost:3000/api/sku-matches", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ productCode: "fr-bad-01", quantity: 1 }),
        })
      );

      expect(res.status).toBe(422);
      const body = (await res.json()) as {
        ok: boolean;
        error: string;
        details: { code: string; productCode: string; validationIssues: string[] };
      };
      expect(body.ok).toBe(false);
      expect(body.details.code).toBe("INVALID_PRODUCT_CANNOT_MATCH");
      expect(body.details.productCode).toBe("FR-BAD-01");
      expect(body.details.validationIssues).toEqual(["Missing Name", "Missing MRP"]);

      // Zero candidate loads, zero transactions, zero batch/product/match/audit writes
      expect(ops.some((o) => o.table === "sticker_references")).toBe(false);
      expect(ops.some((o) => o.kind === "begin")).toBe(false);
      expect(ops.some((o) => o.kind === "insert")).toBe(false);
      expect(ops.some((o) => o.kind === "update")).toBe(false);
    });

    it("allows valid master_products (is_valid = true) through the existing Stage 2A SKU validation flow", async () => {
      const { db, ops } = createScriptedDb({
        onSelect: ({ inTx, table, forUpdate }) => {
          if (table === "master_products" && (!inTx || forUpdate)) {
            return [
              {
                id: "mp-valid",
                productCode: "FR-VALID-01",
                name: "Frido Valid Product",
                scanIdentifier: "890123",
                categoryCode: "FOOT",
                brand: "Frido",
                color: "Black",
                size: "M",
                lengthMm: "300",
                widthMm: "200",
                heightMm: "100",
                weightG: "400",
                basePrice: "1000",
                costPrice: "500",
                mrp: "1499",
                enabled: true,
                type: "simple",
                catalogCategory: "Footwear",
                cmlNumber: null,
                isStandard: null,
                complianceType: null,
                complianceYear: null,
                complianceCategory: null,
                rawData: {},
                isValid: true,
                validationIssues: [],
              },
            ];
          }
          if (!inTx && table === "product_family_mappings") return [];
          if (!inTx && table === "sticker_references") return [makeStickerRow()];
          if (inTx && table === "sticker_references" && forUpdate) return [makeStickerRow()];
          if (inTx && table === "csv_batches" && !forUpdate) return [{ id: BATCH_ID_VAL }];
          if (inTx && table === "csv_batches" && forUpdate) {
            return [{ id: BATCH_ID_VAL, batchCode: "SKU-VAL-2026" }];
          }
          if (inTx && table === "imported_products") {
            return [{ maxRowNumber: 0, total: 1, valid: 1, invalid: 0 }];
          }
          if (inTx && table === "match_results") {
            return [{ total: 1, confirmed: 1, needsReview: 0, conflicts: 0, unmatched: 0 }];
          }
          return [];
        },
        onInsert: ({ table }) => {
          if (table === "imported_products") return [{ id: PRODUCT_ID_VALID }];
          if (table === "match_results") return [{ id: MATCH_ID_VALID }];
          return [];
        },
      });

      vi.resetModules();
      vi.doMock("@/db", () => ({ db }));
      vi.doMock("@/server/auth", async () => {
        const actual = await vi.importActual<typeof import("@/server/auth")>("@/server/auth");
        return { ...actual, requireUser: vi.fn(async () => ADMIN_USER) };
      });

      const { POST } = await import("@/app/api/sku-matches/route");
      const res = await POST(
        new NextRequest("http://localhost:3000/api/sku-matches", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ productCode: "FR-VALID-01", quantity: 2 }),
        })
      );

      expect(res.status).toBe(201);
      const body = (await res.json()) as { matchId: string; batchCode: string; status: string };
      expect(body.matchId).toBe(MATCH_ID_VALID);
      expect(body.batchCode).toBe("SKU-VAL-2026");

      const prodInsert = ops.find((o) => o.kind === "insert" && o.table === "imported_products");
      expect((prodInsert?.values as Record<string, unknown>).rowKind).toBe("sku_validation_row");
      expect(ops.some((o) => o.kind === "insert" && o.table === "match_results")).toBe(true);
      expect(ops.some((o) => o.kind === "commit")).toBe(true);
    });
  });

  describe("2. recordReviewDecision() & bulkApproveMatches() invalid-row enforcement", () => {
    it("blocks individual approval of an invalid sku_validation_row with 422 INVALID_PRODUCT_CANNOT_APPROVE and rolls back cleanly", async () => {
      const { db, ops } = createScriptedDb({
        onSelect: ({ table, forUpdate }) => {
          if (table === "match_results" && !forUpdate) {
            return [{ id: MATCH_ID_INVALID_VAL, stickerId: STICKER_ID_1 }];
          }
          if (table === "sticker_references" && forUpdate) {
            return [makeStickerRow()];
          }
          if (table === "match_results" && forUpdate) {
            return [
              {
                id: MATCH_ID_INVALID_VAL,
                batchId: BATCH_ID_VAL,
                productId: PRODUCT_ID_INVALID_VAL,
                stickerId: STICKER_ID_1,
                candidateStickerIds: [STICKER_ID_1],
                status: "needs_review",
                reviewReason: "Historical invalid row",
              },
            ];
          }
          if (table === "csv_batches" && forUpdate) {
            return [{ id: BATCH_ID_VAL, batchCode: "SKU-VAL-2026", batchType: "sku_validation" }];
          }
          if (table === "imported_products") {
            return [
              {
                id: PRODUCT_ID_INVALID_VAL,
                productCode: "FR-BAD-VAL",
                scanIdentifier: null,
                rowKind: "sku_validation_row",
                isValid: false,
                validationIssues: ["Missing Dimensions"],
              },
            ];
          }
          return [];
        },
      });

      await expect(
        recordReviewDecision({
          matchId: MATCH_ID_INVALID_VAL,
          user: ADMIN_USER,
          action: "approve",
          dbInstance: db,
        })
      ).rejects.toMatchObject({
        status: 422,
        details: {
          code: "INVALID_PRODUCT_CANNOT_APPROVE",
          productCode: "FR-BAD-VAL",
          rowKind: "sku_validation_row",
          batchType: "sku_validation",
        },
      });

      // Verified Tier 3 -> Tier 4 -> Tier 5 locks were held before check, zero mutations occurred
      const tier3Idx = ops.findIndex((o) => o.kind === "select" && o.table === "sticker_references" && o.forUpdate);
      const tier4Idx = ops.findIndex((o) => o.kind === "select" && o.table === "match_results" && o.forUpdate);
      const tier5Idx = ops.findIndex((o) => o.kind === "select" && o.table === "csv_batches" && o.forUpdate);
      expect(tier3Idx).toBeLessThan(tier4Idx);
      expect(tier4Idx).toBeLessThan(tier5Idx);
      expect(ops.some((o) => o.kind === "update")).toBe(false);
      expect(ops.some((o) => o.kind === "insert")).toBe(false);
      expect(ops.some((o) => o.kind === "rollback")).toBe(true);
    });

    it("blocks individual approval of an invalid csv_import_row while distinguishing rowKind/batchType", async () => {
      const { db, ops } = createScriptedDb({
        onSelect: ({ table, forUpdate }) => {
          if (table === "match_results" && !forUpdate) {
            return [{ id: MATCH_ID_INVALID_CSV, stickerId: STICKER_ID_1 }];
          }
          if (table === "sticker_references" && forUpdate) return [makeStickerRow()];
          if (table === "match_results" && forUpdate) {
            return [
              {
                id: MATCH_ID_INVALID_CSV,
                batchId: BATCH_ID_CSV,
                productId: PRODUCT_ID_INVALID_CSV,
                stickerId: STICKER_ID_1,
                candidateStickerIds: [STICKER_ID_1],
                status: "needs_review",
              },
            ];
          }
          if (table === "csv_batches" && forUpdate) {
            return [{ id: BATCH_ID_CSV, batchCode: "BATCH-2026-041", batchType: "csv_import" }];
          }
          if (table === "imported_products") {
            return [
              {
                id: PRODUCT_ID_INVALID_CSV,
                productCode: "FR-BAD-CSV",
                rowKind: "csv_import_row",
                isValid: false,
                validationIssues: ["Missing MRP"],
              },
            ];
          }
          return [];
        },
      });

      await expect(
        recordReviewDecision({
          matchId: MATCH_ID_INVALID_CSV,
          user: ADMIN_USER,
          action: "approve",
          dbInstance: db,
        })
      ).rejects.toMatchObject({
        status: 422,
        details: {
          code: "INVALID_PRODUCT_CANNOT_APPROVE",
          productCode: "FR-BAD-CSV",
          rowKind: "csv_import_row",
          batchType: "csv_import",
        },
      });

      expect(ops.some((o) => o.kind === "update")).toBe(false);
      expect(ops.some((o) => o.kind === "insert")).toBe(false);
    });

    it("allows reject, defer, and mark_unmatched on historical invalid rows", async () => {
      for (const action of ["reject", "defer", "mark_unmatched"] as const) {
        const { db, ops } = createScriptedDb({
          onSelect: ({ table, forUpdate }) => {
            if (table === "match_results" && forUpdate) {
              return [
                {
                  id: MATCH_ID_INVALID_VAL,
                  batchId: BATCH_ID_VAL,
                  productId: PRODUCT_ID_INVALID_VAL,
                  stickerId: STICKER_ID_1,
                  candidateStickerIds: [STICKER_ID_1],
                  status: "needs_review",
                  reviewReason: "Verify",
                },
              ];
            }
            if (table === "csv_batches" && forUpdate) {
              return [{ id: BATCH_ID_VAL, batchCode: "SKU-VAL-2026", batchType: "sku_validation" }];
            }
            if (table === "imported_products") {
              return [
                {
                  id: PRODUCT_ID_INVALID_VAL,
                  productCode: "FR-BAD-VAL",
                  rowKind: "sku_validation_row",
                  isValid: false,
                  validationIssues: ["Invalid dimensions"],
                },
              ];
            }
            if (table === "match_results" && !forUpdate) {
              return [{ confirmed: 0, needsReview: 0, conflicts: 0, unmatched: 1 }];
            }
            return [];
          },
          onUpdate: ({ table }) => {
            if (table === "match_results") {
              return [
                {
                  id: MATCH_ID_INVALID_VAL,
                  status: action === "defer" ? "needs_review" : "unmatched",
                  reviewState: action === "defer" ? "deferred" : "rejected",
                },
              ];
            }
            return [];
          },
        });

        const res = await recordReviewDecision({
          matchId: MATCH_ID_INVALID_VAL,
          user: ADMIN_USER,
          action,
          note: "Cleanup invalid historical match",
          dbInstance: db,
        });

        expect(res.reviewState).toBe(action === "defer" ? "deferred" : "rejected");
        expect(ops.some((o) => o.kind === "insert" && o.table === "review_decisions")).toBe(true);
        expect(ops.some((o) => o.kind === "commit")).toBe(true);
      }
    });

    it("bulkApproveMatches skips invalid rows in pre-check AND catches concurrent invalid state inside tx while approving valid rows", async () => {
      const { db, ops } = createScriptedDb({
        onSelect: ({ inTx, table, forUpdate, whereParams }) => {
          // 1. Pre-check read sees MATCH_ID_INVALID_VAL as invalid (fast skip)
          if (!inTx && table === "match_results" && whereParams.includes(MATCH_ID_INVALID_VAL)) {
            return [
              {
                match: { id: MATCH_ID_INVALID_VAL, status: "needs_review", stickerId: STICKER_ID_1 },
                productIsValid: false,
                productRowKind: "sku_validation_row",
              },
            ];
          }
          // 2. Concurrent race simulation: pre-check sees stale valid for MATCH_ID_INVALID_CSV,
          //    but locked tx read inside recordReviewDecision sees product.isValid === false
          if (!inTx && table === "match_results" && whereParams.includes(MATCH_ID_INVALID_CSV)) {
            return [
              {
                match: { id: MATCH_ID_INVALID_CSV, status: "needs_review", stickerId: STICKER_ID_1 },
                productIsValid: true,
                productRowKind: "csv_import_row",
              },
            ];
          }
          // 3. Valid row passes both pre-check and locked tx
          if (!inTx && table === "match_results" && whereParams.includes(MATCH_ID_VALID)) {
            return [
              {
                match: { id: MATCH_ID_VALID, status: "needs_review", stickerId: STICKER_ID_1 },
                productIsValid: true,
                productRowKind: "csv_import_row",
              },
            ];
          }

          // Inside tx queries
          if (inTx && table === "match_results" && !forUpdate && whereParams.includes(MATCH_ID_INVALID_CSV)) {
            return [{ id: MATCH_ID_INVALID_CSV, stickerId: STICKER_ID_1 }];
          }
          if (inTx && table === "match_results" && !forUpdate && whereParams.includes(MATCH_ID_VALID)) {
            return [{ id: MATCH_ID_VALID, stickerId: STICKER_ID_1 }];
          }
          if (inTx && table === "sticker_references" && forUpdate) return [makeStickerRow()];
          if (inTx && table === "match_results" && forUpdate && whereParams.includes(MATCH_ID_INVALID_CSV)) {
            return [
              {
                id: MATCH_ID_INVALID_CSV,
                batchId: BATCH_ID_CSV,
                productId: PRODUCT_ID_INVALID_CSV,
                stickerId: STICKER_ID_1,
                candidateStickerIds: [STICKER_ID_1],
                status: "needs_review",
              },
            ];
          }
          if (inTx && table === "match_results" && forUpdate && whereParams.includes(MATCH_ID_VALID)) {
            return [
              {
                id: MATCH_ID_VALID,
                batchId: BATCH_ID_CSV,
                productId: PRODUCT_ID_VALID,
                stickerId: STICKER_ID_1,
                candidateStickerIds: [STICKER_ID_1],
                status: "needs_review",
              },
            ];
          }
          if (inTx && table === "csv_batches" && forUpdate) {
            return [{ id: BATCH_ID_CSV, batchCode: "BATCH-2026-041", batchType: "csv_import" }];
          }
          if (inTx && table === "imported_products" && whereParams.includes(PRODUCT_ID_INVALID_CSV)) {
            return [
              {
                id: PRODUCT_ID_INVALID_CSV,
                productCode: "FR-RACE-BAD",
                rowKind: "csv_import_row",
                isValid: false,
                validationIssues: ["Invalid dimensions"],
              },
            ];
          }
          if (inTx && table === "imported_products" && whereParams.includes(PRODUCT_ID_VALID)) {
            return [
              {
                id: PRODUCT_ID_VALID,
                productCode: "FR-VALID-01",
                rowKind: "csv_import_row",
                isValid: true,
                validationIssues: [],
              },
            ];
          }
          if (inTx && table === "match_results" && !forUpdate && whereParams.includes(BATCH_ID_CSV)) {
            return [{ confirmed: 1, needsReview: 1, conflicts: 0, unmatched: 0 }];
          }
          return [];
        },
        onUpdate: ({ table }) => {
          if (table === "match_results") {
            return [{ id: MATCH_ID_VALID, status: "confirmed", reviewState: "approved" }];
          }
          return [];
        },
      });

      const summary = await bulkApproveMatches(
        [MATCH_ID_INVALID_VAL, MATCH_ID_INVALID_CSV, MATCH_ID_VALID],
        ADMIN_USER,
        db
      );

      expect(summary.approved).toBe(1);
      expect(summary.results).toEqual([
        {
          matchId: MATCH_ID_INVALID_VAL,
          approved: false,
          reason: "Invalid SKU validation row failed validation — bulk approval skipped",
        },
        {
          matchId: MATCH_ID_INVALID_CSV,
          approved: false,
          reason: 'Cannot approve match: CSV import row for "FR-RACE-BAD" failed validation.',
        },
        {
          matchId: MATCH_ID_VALID,
          approved: true,
        },
      ]);

      // Only 1 review_decision inserted (for MATCH_ID_VALID)
      const insertedDecisions = ops.filter((o) => o.kind === "insert" && o.table === "review_decisions");
      expect(insertedDecisions).toHaveLength(1);
    });
  });

  describe("3. Historical invalid match & batch preservation", () => {
    it("hydrateMatchRows and getBatchInvalidProducts still read historical invalid rows untouched", async () => {
      const { db } = createScriptedDb({
        onSelect: ({ table }) => {
          if (table === "review_decisions") return [];
          if (table === "sticker_references") {
            return [{ sticker: makeStickerRow(), documentName: "valid.docx", documentSource: "uploaded" }];
          }
          if (table === "master_products") return [];
          if (table === "csv_batches") {
            return [
              {
                batch: {
                  id: BATCH_ID_VAL,
                  batchCode: "SKU-VAL-2026",
                  filename: "SKU_Validation_Queue",
                  fileSize: 0,
                  rawCsv: null,
                  uploadedBy: ADMIN_USER.id,
                  uploadedAt: new Date("2026-12-01T10:00:00Z"),
                  processingStatus: "completed",
                  batchType: "sku_validation",
                  engineVersion: "1.0.0",
                  totalRows: 6,
                  validRows: 0,
                  invalidRows: 6,
                  confirmedCount: 0,
                  needsReviewCount: 6,
                  conflictCount: 0,
                  unmatchedCount: 0,
                  notes: null,
                  errorMessage: null,
                },
                uploaderName: "Ops Admin",
              },
            ];
          }
          if (table === "imported_products") {
            return [
              {
                id: PRODUCT_ID_INVALID_VAL,
                rowNumber: 1,
                productCode: "FR-HIST-BAD",
                name: "",
                mrp: null,
                isValid: false,
                issues: ["Missing Name"],
                raw: {},
              },
            ];
          }
          return [];
        },
      });

      const hydrated = await hydrateMatchRows(
        [
          {
            matchId: MATCH_ID_INVALID_VAL,
            status: "needs_review",
            matchType: "attribute_candidate",
            ruleId: "R4",
            ruleApplied: "Historical match",
            engineVersion: "1.0.0",
            reviewReason: null,
            conflictWarnings: [],
            evidence: [],
            attributeComparisons: [],
            reviewState: "pending",
            reviewedAt: null,
            lastUpdated: new Date("2026-12-01T10:00:00Z"),
            batchCode: "SKU-VAL-2026",
            stickerId: STICKER_ID_1,
            candidateStickerIds: [STICKER_ID_1],
            product: {
              id: PRODUCT_ID_INVALID_VAL,
              batchId: BATCH_ID_VAL,
              rowNumber: 1,
              rowKind: "sku_validation_row",
              categoryCode: null,
              productCode: "FR-HIST-BAD",
              name: "",
              description: null,
              scanIdentifier: null,
              brand: "Frido",
              color: null,
              size: null,
              lengthCm: null,
              widthCm: null,
              heightCm: null,
              weightG: null,
              basePrice: null,
              costPrice: null,
              mrp: null,
              enabled: true,
              type: "simple",
              componentProductCode: null,
              catalogCategory: null,
              rawData: {},
              isValid: false,
              validationIssues: ["Missing Name"],
            },
            reviewerName: null,
            sticker: makeStickerRow() as never,
            stickerDocumentName: "valid.docx",
            stickerDocumentSource: "uploaded",
          },
        ],
        db
      );

      expect(hydrated).toHaveLength(1);
      expect(hydrated[0].product.productCode).toBe("FR-HIST-BAD");
      expect(hydrated[0].status).toBe("needs_review");
      expect(hydrated[0].batchId).toBe("SKU-VAL-2026");

      vi.resetModules();
      vi.doMock("@/db", () => ({ db }));
      const repo = await import("@/server/repository");
      const invalidBatch = await repo.getBatchInvalidProducts("SKU-VAL-2026");
      expect(invalidBatch.invalidProducts).toHaveLength(1);
      expect(invalidBatch.invalidProducts[0].productCode).toBe("FR-HIST-BAD");
      expect(invalidBatch.invalidProducts[0].isValid).toBe(false);
    });
  });

  describe("4. Stage 2B-5 — POST /api/sku-matches TOCTOU & Tier 6 Lock Enforcement", () => {
    function makeMasterProduct(overrides: Record<string, unknown> = {}) {
      return {
        id: "mp-valid",
        productCode: "FR-VALID-01",
        name: "Frido Valid Product",
        scanIdentifier: "890123",
        categoryCode: "FOOT",
        brand: "Frido",
        color: "Black",
        size: "M",
        lengthMm: "300",
        widthMm: "200",
        heightMm: "100",
        weightG: "400",
        basePrice: "1000",
        costPrice: "500",
        mrp: "1499.00",
        enabled: true,
        type: "simple",
        catalogCategory: "Footwear",
        cmlNumber: null,
        isStandard: null,
        complianceType: null,
        complianceYear: null,
        complianceCategory: null,
        rawData: {},
        isValid: true,
        validationIssues: [] as string[],
        ...overrides,
      };
    }

    async function callSkuMatchesPost(db: typeof appDb, payload: Record<string, unknown>) {
      vi.resetModules();
      vi.doMock("@/db", () => ({ db }));
      vi.doMock("@/server/auth", async () => {
        const actual = await vi.importActual<typeof import("@/server/auth")>("@/server/auth");
        return { ...actual, requireUser: vi.fn(async () => ADMIN_USER) };
      });
      const { POST } = await import("@/app/api/sku-matches/route");
      return POST(
        new NextRequest("http://localhost:3000/api/sku-matches", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        })
      );
    }

    it("rejects product invalidated concurrently between initial read and transaction, rolls back, and inserts zero matching rows", async () => {
      const preTxProduct = makeMasterProduct({ isValid: true });
      const lockedInvalidProduct = makeMasterProduct({
        isValid: false,
        validationIssues: ["Missing MRP after concurrent CSV sync"],
      });

      const { db, ops } = createScriptedDb({
        onSelect: ({ inTx, table, forUpdate }) => {
          if (!inTx && table === "master_products") return [preTxProduct];
          if (!inTx && table === "product_family_mappings") return [];
          if (!inTx && table === "sticker_references") return [makeStickerRow()];
          if (inTx && table === "sticker_references" && forUpdate) return [makeStickerRow()];
          if (inTx && table === "csv_batches" && !forUpdate) return [{ id: BATCH_ID_VAL }];
          if (inTx && table === "csv_batches" && forUpdate) {
            return [{ id: BATCH_ID_VAL, batchCode: "SKU-VAL-2026" }];
          }
          if (inTx && table === "master_products" && forUpdate) return [lockedInvalidProduct];
          return [];
        },
      });

      const res = await callSkuMatchesPost(db, { productCode: "FR-VALID-01", quantity: 1 });
      expect(res.status).toBe(422);

      const body = (await res.json()) as {
        ok: boolean;
        details: { code: string; productCode: string; validationIssues: string[] };
      };
      expect(body.ok).toBe(false);
      expect(body.details.code).toBe("INVALID_PRODUCT_CANNOT_MATCH");
      expect(body.details.productCode).toBe("FR-VALID-01");
      expect(body.details.validationIssues).toEqual(["Missing MRP after concurrent CSV sync"]);

      // Strict Tier 3 -> Tier 5 -> Tier 6 lock order acquired before authoritative check
      const lockOps = ops
        .filter((o) => o.kind === "select" && o.forUpdate)
        .map((o) => o.table);
      expect(lockOps).toEqual(["sticker_references", "csv_batches", "master_products"]);

      // Zero matching/audit writes and clean rollback
      expect(ops.some((o) => o.kind === "insert" && o.table === "imported_products")).toBe(false);
      expect(ops.some((o) => o.kind === "insert" && o.table === "match_results")).toBe(false);
      expect(ops.some((o) => o.kind === "insert" && o.table === "audit_events")).toBe(false);
      expect(ops.some((o) => o.kind === "update")).toBe(false);
      expect(ops.some((o) => o.kind === "rollback")).toBe(true);
      expect(ops.some((o) => o.kind === "commit")).toBe(false);
    });

    it("rejects with 404 and rolls back cleanly if master_products row disappears before Tier 6 lock", async () => {
      const { db, ops } = createScriptedDb({
        onSelect: ({ inTx, table, forUpdate }) => {
          if (!inTx && table === "master_products") return [makeMasterProduct()];
          if (!inTx && table === "product_family_mappings") return [];
          if (!inTx && table === "sticker_references") return [makeStickerRow()];
          if (inTx && table === "sticker_references" && forUpdate) return [makeStickerRow()];
          if (inTx && table === "csv_batches" && !forUpdate) return [{ id: BATCH_ID_VAL }];
          if (inTx && table === "csv_batches" && forUpdate) {
            return [{ id: BATCH_ID_VAL, batchCode: "SKU-VAL-2026" }];
          }
          if (inTx && table === "master_products" && forUpdate) return [];
          return [];
        },
      });

      const res = await callSkuMatchesPost(db, { productCode: "FR-VALID-01" });
      expect(res.status).toBe(404);
      expect(ops.some((o) => o.kind === "rollback")).toBe(true);
      expect(ops.some((o) => o.kind === "insert" && o.table === "imported_products")).toBe(false);
      expect(ops.some((o) => o.kind === "insert" && o.table === "match_results")).toBe(false);
    });

    it("uses the locked in-transaction product snapshot instead of stale pre-tx product data for inserts and match status", async () => {
      const stalePreTxProduct = makeMasterProduct({
        name: "Stale Pre-Tx Name",
        mrp: "1499.00", // Matches sticker MRP -> would have been confirmed
      });
      const authoritativeLockedProduct = makeMasterProduct({
        name: "Authoritative Locked Name",
        mrp: "1999.00", // Differs from sticker MRP 1499.00 -> must recompute as conflict
      });

      const { db, ops } = createScriptedDb({
        onSelect: ({ inTx, table, forUpdate }) => {
          if (!inTx && table === "master_products") return [stalePreTxProduct];
          if (!inTx && table === "product_family_mappings") return [];
          if (!inTx && table === "sticker_references") return [makeStickerRow()];
          if (inTx && table === "sticker_references" && forUpdate) return [makeStickerRow()];
          if (inTx && table === "csv_batches" && !forUpdate) return [{ id: BATCH_ID_VAL }];
          if (inTx && table === "csv_batches" && forUpdate) {
            return [{ id: BATCH_ID_VAL, batchCode: "SKU-VAL-2026" }];
          }
          if (inTx && table === "master_products" && forUpdate) {
            return [authoritativeLockedProduct];
          }
          if (inTx && table === "imported_products") {
            return [{ maxRowNumber: 0, total: 1, valid: 1, invalid: 0 }];
          }
          if (inTx && table === "match_results") {
            return [{ total: 1, confirmed: 0, needsReview: 0, conflicts: 1, unmatched: 0 }];
          }
          return [];
        },
        onInsert: ({ table }) => {
          if (table === "imported_products") return [{ id: PRODUCT_ID_VALID }];
          if (table === "match_results") return [{ id: MATCH_ID_VALID }];
          return [];
        },
      });

      const res = await callSkuMatchesPost(db, { productCode: "FR-VALID-01", quantity: 3 });
      expect(res.status).toBe(201);
      const body = (await res.json()) as { matchId: string; status: string };
      expect(body.status).toBe("conflict");

      // Strict Tier 3 -> Tier 5 -> Tier 6 lock order and NO lower-tier locks after Tier 6
      const tier3Idx = ops.findIndex((o) => o.kind === "select" && o.table === "sticker_references" && o.forUpdate);
      const tier5Idx = ops.findIndex((o) => o.kind === "select" && o.table === "csv_batches" && o.forUpdate);
      const tier6Idx = ops.findIndex((o) => o.kind === "select" && o.table === "master_products" && o.forUpdate);
      expect(tier3Idx).toBeGreaterThan(-1);
      expect(tier3Idx).toBeLessThan(tier5Idx);
      expect(tier5Idx).toBeLessThan(tier6Idx);
      const locksAfterTier6 = ops.slice(tier6Idx + 1).filter((o) => o.forUpdate);
      expect(locksAfterTier6).toHaveLength(0);

      // Inserted imported_products & match_results use authoritative locked data
      const prodInsert = ops.find((o) => o.kind === "insert" && o.table === "imported_products");
      const prodValues = prodInsert?.values as Record<string, unknown>;
      expect(prodValues.name).toBe("Authoritative Locked Name");
      expect(prodValues.mrp).toBe("1999.00");

      const matchInsert = ops.find((o) => o.kind === "insert" && o.table === "match_results");
      const matchValues = matchInsert?.values as {
        status: string;
        attributeComparisons: Array<{ attribute: string; csvValue: string | null; alignment: string }>;
      };
      expect(matchValues.status).toBe("conflict");
      const mrpComp = matchValues.attributeComparisons.find((c) => c.attribute === "MRP");
      expect(mrpComp?.csvValue).toContain("1999");
      expect(mrpComp?.alignment).toBe("conflict");
      expect(ops.some((o) => o.kind === "commit")).toBe(true);
    });

    it("rejects with 409 CONCURRENT_PRODUCT_CHANGE without acquiring lower-tier locks after Tier 6 if selected candidate drifts", async () => {
      const preTxProduct = makeMasterProduct({
        productCode: "FR-DRIFT-01",
        name: "Original",
        brand: "Frido",
      });
      // Concurrent edit changes productCode/scanIdentifier? No: suppose initial had no candidate (null),
      // or mapping/scanIdentifier changed so authoritative product selects STICKER_ID_1 when pre-tx selected null.
      const driftedProduct = makeMasterProduct({
        productCode: "FR-DRIFT-01",
        scanIdentifier: "FR-VALID-01",
      });

      const { db, ops } = createScriptedDb({
        onSelect: ({ inTx, table, forUpdate }) => {
          if (!inTx && table === "master_products") return [{ ...preTxProduct, scanIdentifier: null, categoryCode: "OTHER", name: "Unmatched Something" }];
          if (!inTx && table === "product_family_mappings") {
            return [
              {
                id: "map-1",
                familyKey: "FR-VALID",
                stickerIdentifier: "FR-VALID-01",
                csvPattern: "FR-VALID-01",
                matchField: "scan_identifier",
                isActive: true,
              },
            ];
          }
          if (!inTx && table === "sticker_references") return [makeStickerRow()];
          if (inTx && table === "csv_batches" && !forUpdate) return [{ id: BATCH_ID_VAL }];
          if (inTx && table === "csv_batches" && forUpdate) {
            return [{ id: BATCH_ID_VAL, batchCode: "SKU-VAL-2026" }];
          }
          if (inTx && table === "master_products" && forUpdate) return [driftedProduct];
          return [];
        },
      });

      const res = await callSkuMatchesPost(db, { productCode: "FR-DRIFT-01" });
      expect(res.status).toBe(409);
      const body = (await res.json()) as { details: { code: string } };
      expect(body.details.code).toBe("CONCURRENT_PRODUCT_CHANGE");

      // Only Tier 5 -> Tier 6 locks were acquired; never Tier 3 after Tier 6
      const lockOps = ops.filter((o) => o.kind === "select" && o.forUpdate).map((o) => o.table);
      expect(lockOps).toEqual(["csv_batches", "master_products"]);
      expect(ops.some((o) => o.kind === "rollback")).toBe(true);
    });
  });
});
