import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { getTableName, type Table } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { NextRequest } from "next/server";
import type { db as appDb } from "@/db";
import type { SessionUser } from "@/server/auth";
import type { DbLike } from "@/server/dbLocks";
import {
  addFamilyMapping,
  addStickerDocx,
  bulkApproveMatches,
  fetchEngineStickers,
  hydrateMatchRows,
  recordReviewDecision,
} from "@/server/repository";
import {
  archiveStickerReference,
  restoreStickerReference,
  updateStickerAttributes,
} from "@/server/stickerMutations";
import { confirmSpecialStickerImport } from "@/server/specialImport";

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
const STICKER_ID_2 = "22222222-2222-4222-8222-222222222222";
const DOC_ID_1 = "33333333-3333-4333-8333-333333333333";
const DOC_ID_2 = "44444444-4444-4444-8444-444444444444";
const MATCH_ID_1 = "55555555-5555-4555-8555-555555555555";
const MATCH_ID_2 = "66666666-6666-4666-8666-666666666666";
const BATCH_ID_1 = "77777777-7777-4777-8777-777777777777";
const PRODUCT_ID_1 = "88888888-8888-4888-8888-888888888888";

function makeStickerRow(overrides: Record<string, unknown> = {}) {
  const now = new Date("2026-12-01T10:00:00Z");
  return {
    id: STICKER_ID_1,
    documentId: DOC_ID_1,
    stickerIdentifier: "FR-WPNC-0626",
    productName: "Frido Ultimate Neck Pillow",
    commonName: "Neck Pillow",
    netQuantity: "1 N",
    dimensions: "30 x 28 x 12 cm",
    manufacturingMonthYear: "06/2026",
    batchNumber: null,
    packagedBy: null,
    marketedBy: "Arcatron Mobility Pvt. Ltd.",
    countryOfOrigin: "India",
    mrp: "1499.00",
    customerCare: "support@myfrido.com",
    colorVariant: "Black",
    sizeVariant: "Standard",
    category: "WPNC",
    manufacturerName: "Arcatron Mobility",
    bisCertificationUrl: null,
    sourcePage: 1,
    extractionSequence: 1,
    defaultPrintCopies: 2,
    duplicateCopiesDetected: 1,
    vendorRecordId: null,
    extendedMetadata: {},
    cmlNumber: "CM/L-1234567",
    isStandard: "IS 1234",
    complianceType: "BIS",
    complianceYear: "2026",
    complianceCategory: "Footwear",
    originalExtracted: {},
    familyKey: "WPNC",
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

interface OpEvent {
  kind: "begin" | "commit" | "rollback" | "execute" | "select" | "insert" | "update";
  table?: string;
  sql?: string;
  params?: unknown[];
  forUpdate?: boolean;
  values?: unknown;
}

interface ScriptedHandlers {
  onSelect?: (ctx: {
    attempt: number;
    inTx: boolean;
    table: string;
    forUpdate: boolean;
    whereSql: string;
    whereParams: unknown[];
  }) => unknown[];
  onInsert?: (ctx: { attempt: number; table: string; values: unknown }) => unknown[];
  onUpdate?: (ctx: { attempt: number; table: string; values: unknown }) => unknown[];
}

function createScriptedDb(handlers: ScriptedHandlers = {}) {
  const ops: OpEvent[] = [];
  let attempt = 0;

  function renderExpr(expr: unknown): { sql: string; params: unknown[] } {
    if (!expr) return { sql: "", params: [] };
    try {
      return pgDialect.sqlToQuery(expr as Parameters<PgDialect["sqlToQuery"]>[0]);
    } catch {
      return { sql: "", params: [] };
    }
  }

  function makeExecutor(inTx: boolean, txAttempt: number) {
    const exec = {
      execute: vi.fn(async (query: unknown) => {
        const rendered = renderExpr(query);
        ops.push({ kind: "execute", sql: rendered.sql, params: rendered.params });
        return { rows: [] };
      }),
      select: vi.fn(() => {
        const state: { table: string; whereExpr: unknown; forUpdate: boolean } = {
          table: "unknown",
          whereExpr: null,
          forUpdate: false,
        };
        const run = async () => {
          const renderedWhere = renderExpr(state.whereExpr);
          ops.push({
            kind: "select",
            table: state.table,
            forUpdate: state.forUpdate,
            sql: renderedWhere.sql,
            params: renderedWhere.params,
          });
          return (
            handlers.onSelect?.({
              attempt: inTx ? txAttempt : 0,
              inTx,
              table: state.table,
              forUpdate: state.forUpdate,
              whereSql: renderedWhere.sql,
              whereParams: renderedWhere.params,
            }) ?? []
          );
        };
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
          then(resolve: (val: unknown[]) => unknown, reject?: (err: unknown) => unknown) {
            return run().then(resolve, reject);
          },
        };
        return builder;
      }),
      insert: vi.fn((tbl: Table) => {
        const table = getTableName(tbl);
        let vals: unknown;
        const run = async () => {
          ops.push({ kind: "insert", table, values: vals });
          return (
            handlers.onInsert?.({
              attempt: inTx ? txAttempt : 0,
              table,
              values: vals,
            }) ?? []
          );
        };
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
          then(resolve: (val: unknown[]) => unknown, reject?: (err: unknown) => unknown) {
            return run().then(resolve, reject);
          },
        };
        return builder;
      }),
      update: vi.fn((tbl: Table) => {
        const table = getTableName(tbl);
        let vals: unknown;
        const run = async () => {
          ops.push({ kind: "update", table, values: vals });
          return (
            handlers.onUpdate?.({
              attempt: inTx ? txAttempt : 0,
              table,
              values: vals,
            }) ?? []
          );
        };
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
          then(resolve: (val: unknown[]) => unknown, reject?: (err: unknown) => unknown) {
            return run().then(resolve, reject);
          },
        };
        return builder;
      }),
    };
    return exec;
  }

  const root = makeExecutor(false, 0);
  const db = {
    transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
      const currentAttempt = ++attempt;
      ops.push({ kind: "begin" });
      try {
        const res = await cb(makeExecutor(true, currentAttempt));
        ops.push({ kind: "commit" });
        return res;
      } catch (err) {
        ops.push({ kind: "rollback" });
        throw err;
      }
    }),
    select: root.select,
  } as unknown as typeof appDb & DbLike;

  return { db, ops };
}

vi.mock("@/server/docx/extract", () => ({
  extractStickerFromDocx: vi.fn(),
  extractMultiVariantDocx: vi.fn(),
}));

describe("Phase 2B Stage 2A — Sticker, Archive/Restore, Mapping & Review Writers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("1. Duplicate sticker rejection & zero conflicted rows", () => {
    it("addStickerDocx acquires 19403 -> 19402 -> FOR UPDATE and rejects active duplicate identifier with 409", async () => {
      const { extractStickerFromDocx } = await import("@/server/docx/extract");
      vi.mocked(extractStickerFromDocx).mockResolvedValue({
        stickerIdentifier: "fr-wpnc-0626",
        productName: "Neck Pillow",
        commonName: "Pillow",
        netQuantity: "1 N",
        dimensions: "30x20x10 cm",
        manufacturingMonthYear: "06/2026",
        batchNumber: null,
        packagedBy: null,
        marketedBy: "Arcatron",
        countryOfOrigin: "India",
        mrp: 1499,
        customerCare: "support@myfrido.com",
        colorVariant: "Black",
        sizeVariant: "Standard",
        cmlNumber: null,
        isStandard: null,
        complianceType: null,
        complianceYear: null,
        complianceCategory: null,
        familyKey: "WPNC",
        missingFields: [],
        extractionStatus: "extracted",
        extractionNote: null,
        rawText: "",
      });

      const { db, ops } = createScriptedDb({
        onSelect: ({ table, forUpdate }) => {
          if (table === "sticker_documents" && forUpdate) return [];
          if (table === "sticker_references" && forUpdate) {
            return [makeStickerRow({ id: STICKER_ID_1, status: "active" })];
          }
          return [];
        },
      });

      await expect(
        addStickerDocx({
          buffer: Buffer.from("fake-docx-binary"),
          filename: "wpnc.docx",
          fileSize: 16,
          user: ADMIN_USER,
          dbInstance: db,
        })
      ).rejects.toMatchObject({ status: 409 });

      const execSqls = ops.filter((o) => o.kind === "execute").map((o) => o.sql ?? "");
      expect(execSqls.some((s) => s.includes("pg_advisory_xact_lock"))).toBe(true);
      const lock19403Idx = ops.findIndex((o) => o.params?.[0] === 19403);
      const lock19402Idx = ops.findIndex((o) => o.params?.[0] === 19402);
      const docForUpdateIdx = ops.findIndex((o) => o.kind === "select" && o.table === "sticker_documents" && o.forUpdate);
      const refForUpdateIdx = ops.findIndex((o) => o.kind === "select" && o.table === "sticker_references" && o.forUpdate);
      expect(lock19403Idx).toBeGreaterThan(-1);
      expect(lock19402Idx).toBeGreaterThan(lock19403Idx);
      expect(docForUpdateIdx).toBeGreaterThan(lock19402Idx);
      expect(refForUpdateIdx).toBeGreaterThan(docForUpdateIdx);

      expect(ops.some((o) => o.kind === "insert")).toBe(false);
      expect(ops.some((o) => o.kind === "rollback")).toBe(true);
    });

    it("addStickerDocx allows uploading a replacement DOCX when prior reference with same identifier is archived", async () => {
      const { extractStickerFromDocx } = await import("@/server/docx/extract");
      vi.mocked(extractStickerFromDocx).mockResolvedValue({
        stickerIdentifier: "FR-WPNC-0626",
        productName: "Neck Pillow V2",
        commonName: "Pillow",
        netQuantity: "1 N",
        dimensions: "30x20x10 cm",
        manufacturingMonthYear: "07/2026",
        batchNumber: null,
        packagedBy: "Arcatron",
        marketedBy: "Arcatron",
        countryOfOrigin: "India",
        mrp: 1599,
        customerCare: "support@myfrido.com",
        colorVariant: "Black",
        sizeVariant: "Standard",
        cmlNumber: null,
        isStandard: null,
        complianceType: null,
        complianceYear: null,
        complianceCategory: null,
        familyKey: "WPNC",
        missingFields: [],
        extractionStatus: "extracted",
        extractionNote: null,
        rawText: "",
      });

      const { db, ops } = createScriptedDb({
        onSelect: ({ table, forUpdate }) => {
          if (table === "sticker_documents" && forUpdate) return [];
          if (table === "sticker_references" && forUpdate) {
            return [makeStickerRow({ id: STICKER_ID_1, status: "archived" })];
          }
          return [];
        },
        onInsert: ({ table }) => {
          if (table === "sticker_documents") return [{ id: DOC_ID_2 }];
          if (table === "sticker_references") return [{ id: STICKER_ID_2 }];
          return [];
        },
      });

      const res = await addStickerDocx({
        buffer: Buffer.from("replacement-docx-binary"),
        filename: "wpnc-v2.docx",
        fileSize: 23,
        user: ADMIN_USER,
        dbInstance: db,
      });

      expect(res.stickerId).toBe(STICKER_ID_2);
      expect(res.extractionStatus).toBe("extracted");

      const insertedRef = ops.find((o) => o.kind === "insert" && o.table === "sticker_references");
      expect(insertedRef).toBeDefined();
      expect((insertedRef!.values as Record<string, unknown>).status).toBe("active");
      expect((insertedRef!.values as Record<string, unknown>).extractionStatus).toBe("extracted");
      expect(ops.some((o) => o.kind === "insert" && o.table === "audit_events")).toBe(true);
      expect(ops.some((o) => o.kind === "commit")).toBe(true);
    });

    it("confirmSpecialStickerImport rejects missing contentHash (422) and cross-document active duplicate (409)", async () => {
      const { db: dbMissingHash } = createScriptedDb();
      await expect(
        confirmSpecialStickerImport({
          user: ADMIN_USER,
          dbInstance: dbMissingHash,
          body: {
            filename: "special.docx",
            contentHash: "",
            fileSize: 100,
            pagesProcessed: 1,
            duplicateCopiesDetected: 0,
            vendors: [],
            variants: [
              {
                stickerIdentifier: "FR-SP-01",
                productName: "Special Item",
                commonName: null,
                netQuantity: "1 N",
                dimensions: "10x10x10 cm",
                manufacturingMonthYear: null,
                batchNumber: null,
                packagedBy: null,
                marketedBy: "Arcatron",
                countryOfOrigin: "India",
                mrp: 999,
                customerCare: null,
                colorVariant: null,
                sizeVariant: null,
                sourcePage: 1,
                sequence: 1,
                cmlNumber: null,
                isStandard: null,
                complianceType: null,
                complianceYear: null,
                complianceCategory: null,
                missingFields: [],
                extractionStatus: "extracted",
                extractionNote: null,
              } as unknown as import("@/server/docx/extract").ExtractedStickerVariant,
            ],
          },
        })
      ).rejects.toMatchObject({ status: 422 });

      const { db: dbCollision, ops } = createScriptedDb({
        onSelect: ({ table, forUpdate }) => {
          if (table === "sticker_documents" && forUpdate) return [];
          if (table === "sticker_references" && forUpdate) {
            return [
              makeStickerRow({
                id: STICKER_ID_1,
                documentId: DOC_ID_2,
                stickerIdentifier: "FR-SP-01",
                status: "active",
              }),
            ];
          }
          return [];
        },
      });

      await expect(
        confirmSpecialStickerImport({
          user: ADMIN_USER,
          dbInstance: dbCollision,
          body: {
            filename: "special.docx",
            contentHash: "a".repeat(64),
            fileSize: 100,
            pagesProcessed: 1,
            duplicateCopiesDetected: 0,
            vendors: [],
            variants: [
              {
                stickerIdentifier: "FR-SP-01",
                productName: "Special Item",
                commonName: null,
                netQuantity: "1 N",
                dimensions: "10x10x10 cm",
                manufacturingMonthYear: null,
                batchNumber: null,
                packagedBy: null,
                marketedBy: "Arcatron",
                countryOfOrigin: "India",
                mrp: 999,
                customerCare: null,
                colorVariant: null,
                sizeVariant: null,
                sourcePage: 1,
                sequence: 1,
                cmlNumber: null,
                isStandard: null,
                complianceType: null,
                complianceYear: null,
                complianceCategory: null,
                missingFields: [],
                extractionStatus: "extracted",
                extractionNote: null,
              } as unknown as import("@/server/docx/extract").ExtractedStickerVariant,
            ],
          },
        })
      ).rejects.toMatchObject({ status: 409 });

      expect(ops.some((o) => o.kind === "insert")).toBe(false);
    });
  });

  describe("2. Serialized Archive vs addFamilyMapping & recordReviewDecision", () => {
    it("addFamilyMapping acquires 19402 -> FOR UPDATE and rejects archived sticker with 409", async () => {
      const { db, ops } = createScriptedDb({
        onSelect: ({ table, forUpdate }) => {
          if (table === "sticker_references" && forUpdate) {
            return [makeStickerRow({ status: "archived" })];
          }
          return [];
        },
      });

      await expect(
        addFamilyMapping({
          user: ADMIN_USER,
          familyKey: "WPNC",
          stickerIdentifier: "fr-wpnc-0626",
          csvPattern: "FR-WPNC-*",
          matchField: "product_code",
          dbInstance: db,
        })
      ).rejects.toMatchObject({ status: 409 });

      const lock19402 = ops.find((o) => o.kind === "execute" && o.params?.[0] === 19402);
      const refForUpdate = ops.find((o) => o.kind === "select" && o.table === "sticker_references" && o.forUpdate);
      expect(lock19402).toBeDefined();
      expect(refForUpdate).toBeDefined();
      expect(ops.some((o) => o.kind === "insert")).toBe(false);
    });

    it("addFamilyMapping inserts mapping and audit_event atomically when locked reference is active", async () => {
      const { db, ops } = createScriptedDb({
        onSelect: ({ table, forUpdate }) => {
          if (table === "sticker_references" && forUpdate) {
            return [makeStickerRow({ status: "active" })];
          }
          return [];
        },
        onInsert: ({ table }) => {
          if (table === "product_family_mappings") {
            return [{ id: "99999999-9999-4999-8999-999999999999", stickerIdentifier: "FR-WPNC-0626" }];
          }
          return [];
        },
      });

      const mapping = await addFamilyMapping({
        user: ADMIN_USER,
        familyKey: "WPNC",
        stickerIdentifier: " fr-wpnc-0626 ",
        csvPattern: "FR-WPNC-*",
        matchField: "product_code",
        dbInstance: db,
      });

      expect(mapping.stickerIdentifier).toBe("FR-WPNC-0626");
      expect(ops.some((o) => o.kind === "insert" && o.table === "product_family_mappings")).toBe(true);
      expect(ops.some((o) => o.kind === "insert" && o.table === "audit_events")).toBe(true);
      expect(ops.some((o) => o.kind === "commit")).toBe(true);
    });

    it("recordReviewDecision(approve) locks Tier 3 -> Tier 4 and aborts with 409 if selected sticker is archived", async () => {
      const { db, ops } = createScriptedDb({
        onSelect: ({ table, forUpdate }) => {
          if (table === "match_results" && !forUpdate) {
            return [{ id: MATCH_ID_1, stickerId: STICKER_ID_1 }];
          }
          if (table === "sticker_references" && forUpdate) {
            return [makeStickerRow({ id: STICKER_ID_1, status: "archived" })];
          }
          if (table === "match_results" && forUpdate) {
            return [
              {
                id: MATCH_ID_1,
                batchId: BATCH_ID_1,
                productId: PRODUCT_ID_1,
                stickerId: STICKER_ID_1,
                candidateStickerIds: [STICKER_ID_1],
                status: "needs_review",
                reviewReason: "Verify",
              },
            ];
          }
          return [];
        },
      });

      await expect(
        recordReviewDecision({
          matchId: MATCH_ID_1,
          user: ADMIN_USER,
          action: "approve",
          dbInstance: db,
        })
      ).rejects.toMatchObject({ status: 409 });

      const tier3Idx = ops.findIndex((o) => o.kind === "select" && o.table === "sticker_references" && o.forUpdate);
      const tier4Idx = ops.findIndex((o) => o.kind === "select" && o.table === "match_results" && o.forUpdate);
      expect(tier3Idx).toBeGreaterThan(-1);
      expect(tier4Idx).toBeGreaterThan(tier3Idx);
      expect(ops.some((o) => o.kind === "update")).toBe(false);
      expect(ops.some((o) => o.kind === "rollback")).toBe(true);
    });

    it("recordReviewDecision retries outside rolled-back tx when stickerId drifts before FOR UPDATE and succeeds atomically", async () => {
      const { db, ops } = createScriptedDb({
        onSelect: ({ attempt, table, forUpdate, whereParams }) => {
          if (table === "match_results" && !forUpdate && whereParams.includes(MATCH_ID_1)) {
            return [{ id: MATCH_ID_1, stickerId: attempt === 1 ? STICKER_ID_1 : STICKER_ID_2 }];
          }
          if (table === "sticker_references" && forUpdate) {
            return [makeStickerRow({ id: attempt === 1 ? STICKER_ID_1 : STICKER_ID_2, status: "active" })];
          }
          if (table === "match_results" && forUpdate) {
            return [
              {
                id: MATCH_ID_1,
                batchId: BATCH_ID_1,
                productId: PRODUCT_ID_1,
                stickerId: STICKER_ID_2, // Concurrently reassigned before Tier 4 lock
                candidateStickerIds: [STICKER_ID_1, STICKER_ID_2],
                status: "needs_review",
                reviewReason: "Verify",
              },
            ];
          }
          if (table === "csv_batches" && forUpdate) {
            return [{ id: BATCH_ID_1, batchCode: "BATCH-2026-041" }];
          }
          if (table === "imported_products") {
            return [{ id: PRODUCT_ID_1, productCode: "FR-WPNC-01", scanIdentifier: "890123" }];
          }
          if (table === "match_results" && !forUpdate && whereParams.includes(BATCH_ID_1)) {
            return [{ confirmed: 1, needsReview: 0, conflicts: 0, unmatched: 0 }];
          }
          return [];
        },
        onUpdate: ({ table }) => {
          if (table === "match_results") {
            return [{ id: MATCH_ID_1, status: "confirmed", reviewState: "approved" }];
          }
          return [];
        },
      });

      const res = await recordReviewDecision({
        matchId: MATCH_ID_1,
        user: ADMIN_USER,
        action: "approve",
        note: "Confirmed active replacement",
        dbInstance: db,
      });

      expect(res).toEqual({
        matchId: MATCH_ID_1,
        status: "confirmed",
        reviewState: "approved",
        batchId: "BATCH-2026-041",
      });

      expect(ops.filter((o) => o.kind === "begin")).toHaveLength(2);
      expect(ops.filter((o) => o.kind === "rollback")).toHaveLength(1);
      expect(ops.filter((o) => o.kind === "commit")).toHaveLength(1);
      const tier3Idx = ops.findLastIndex((o) => o.kind === "select" && o.table === "sticker_references" && o.forUpdate);
      const tier4Idx = ops.findLastIndex((o) => o.kind === "select" && o.table === "match_results" && o.forUpdate);
      const tier5Idx = ops.findLastIndex((o) => o.kind === "select" && o.table === "csv_batches" && o.forUpdate);
      expect(tier3Idx).toBeLessThan(tier4Idx);
      expect(tier4Idx).toBeLessThan(tier5Idx);
      expect(ops.some((o) => o.kind === "insert" && o.table === "review_decisions")).toBe(true);
      expect(ops.some((o) => o.kind === "update" && o.table === "csv_batches")).toBe(true);
      expect(ops.some((o) => o.kind === "insert" && o.table === "audit_events")).toBe(true);
    });
  });

  describe("3. Sticker Rename Drift, ME-04 missingFields, Archive/Restore & Archived Edit Protection", () => {
    it("updateStickerAttributes blocks editing archived sticker (409) and recomputes missingFields cleanly (ME-04)", async () => {
      const { db: archivedDb, ops: archivedOps } = createScriptedDb({
        onSelect: ({ table, forUpdate }) => {
          if (table === "sticker_references" && !forUpdate) {
            return [{ id: STICKER_ID_1, stickerIdentifier: "FR-WPNC-0626" }];
          }
          if (table === "sticker_references" && forUpdate) {
            return [makeStickerRow({ id: STICKER_ID_1, status: "archived" })];
          }
          return [];
        },
      });

      await expect(
        updateStickerAttributes({
          id: STICKER_ID_1,
          rawBody: { mrp: 1699 },
          user: ADMIN_USER,
          dbInstance: archivedDb,
        })
      ).rejects.toMatchObject({ status: 409 });
      expect(archivedOps.some((o) => o.kind === "update")).toBe(false);

      // ME-04 test: updating marketedBy clears "Packaged & Marketed By" from missingFields
      const { db: me04Db, ops: me04Ops } = createScriptedDb({
        onSelect: ({ table, forUpdate }) => {
          if (table === "sticker_references" && !forUpdate) {
            return [{ id: STICKER_ID_1, stickerIdentifier: "FR-WPNC-0626" }];
          }
          if (table === "sticker_references" && forUpdate) {
            return [
              makeStickerRow({
                id: STICKER_ID_1,
                status: "active",
                packagedBy: null,
                marketedBy: null,
                missingFields: ["Packaged & Marketed By"],
              }),
            ];
          }
          if (table === "sticker_documents") {
            return [{ filename: "wpnc.docx", source: "uploaded" }];
          }
          return [];
        },
        onUpdate: ({ table, values }) => {
          if (table === "sticker_references") {
            return [makeStickerRow({ ...(values as Record<string, unknown>), id: STICKER_ID_1 })];
          }
          return [];
        },
      });

      const result = await updateStickerAttributes({
        id: STICKER_ID_1,
        rawBody: { marketedBy: "Arcatron Mobility Pvt. Ltd." },
        user: ADMIN_USER,
        dbInstance: me04Db,
      });

      expect(result.updated.missingFields).toEqual([]);
      const updateOp = me04Ops.find((o) => o.kind === "update" && o.table === "sticker_references");
      expect((updateOp!.values as Record<string, unknown>).missingFields).toEqual([]);
    });

    it("updateStickerAttributes retries identifier drift and returns 409 after 3 consecutive drifts", async () => {
      const { db, ops } = createScriptedDb({
        onSelect: ({ table, forUpdate }) => {
          if (table === "sticker_references" && !forUpdate) {
            return [{ id: STICKER_ID_1, stickerIdentifier: "FR-OLD-01" }];
          }
          if (table === "sticker_references" && forUpdate) {
            return [makeStickerRow({ id: STICKER_ID_1, stickerIdentifier: "FR-RENAMED-BY-PEER" })];
          }
          return [];
        },
      });

      await expect(
        updateStickerAttributes({
          id: STICKER_ID_1,
          rawBody: { productName: "Updated Name" },
          user: ADMIN_USER,
          dbInstance: db,
        })
      ).rejects.toMatchObject({ status: 409 });

      expect(ops.filter((o) => o.kind === "begin")).toHaveLength(3);
      expect(ops.filter((o) => o.kind === "rollback")).toHaveLength(3);
      expect(ops.some((o) => o.kind === "update")).toBe(false);
    });

    it("archiveStickerReference and restoreStickerReference enforce active uniqueness and audit trails", async () => {
      const { db: restoreConflictDb, ops: restoreOps } = createScriptedDb({
        onSelect: ({ table, forUpdate }) => {
          if (table === "sticker_references" && !forUpdate) {
            return [{ id: STICKER_ID_1, stickerIdentifier: "FR-WPNC-0626" }];
          }
          if (table === "sticker_references" && forUpdate) {
            return [
              makeStickerRow({ id: STICKER_ID_1, status: "archived" }),
              makeStickerRow({ id: STICKER_ID_2, status: "active" }),
            ];
          }
          return [];
        },
      });

      await expect(
        restoreStickerReference({
          id: STICKER_ID_1,
          user: ADMIN_USER,
          dbInstance: restoreConflictDb,
        })
      ).rejects.toMatchObject({ status: 409 });
      expect(restoreOps.some((o) => o.kind === "update")).toBe(false);

      const { db: archiveDb, ops: archiveOps } = createScriptedDb({
        onSelect: ({ table, forUpdate }) => {
          if (table === "sticker_references" && !forUpdate) {
            return [{ id: STICKER_ID_1, stickerIdentifier: "FR-WPNC-0626" }];
          }
          if (table === "sticker_references" && forUpdate) {
            return [makeStickerRow({ id: STICKER_ID_1, status: "active" })];
          }
          if (table === "sticker_documents") {
            return [{ filename: "wpnc.docx", source: "uploaded" }];
          }
          return [];
        },
        onUpdate: ({ table, values }) => {
          if (table === "sticker_references") {
            return [makeStickerRow({ ...(values as Record<string, unknown>), id: STICKER_ID_1 })];
          }
          return [];
        },
      });

      const archived = await archiveStickerReference({
        id: STICKER_ID_1,
        reason: "Gate B duplicate cleanup",
        user: ADMIN_USER,
        dbInstance: archiveDb,
      });

      expect(archived.status).toBe("archived");
      expect(archived.archivedReason).toBe("Gate B duplicate cleanup");
      expect(archiveOps.some((o) => o.kind === "insert" && o.table === "attribute_edit_history")).toBe(true);
      expect(archiveOps.some((o) => o.kind === "insert" && o.table === "audit_events")).toBe(true);
    });
  });

  describe("4. Bulk review, active filtering, historical audit reads & route handlers", () => {
    it("bulkApproveMatches validates UUIDs up front and safely skips archived-sticker matches", async () => {
      const { db: emptyDb } = createScriptedDb();
      await expect(bulkApproveMatches(["bad-uuid"], ADMIN_USER, emptyDb)).rejects.toMatchObject({
        status: 400,
      });

      const { db } = createScriptedDb({
        onSelect: ({ inTx, table, forUpdate, whereParams }) => {
          if (!inTx && table === "match_results" && whereParams.includes(MATCH_ID_1)) {
            return [{ match: { id: MATCH_ID_1, status: "needs_review", stickerId: STICKER_ID_1 } }];
          }
          if (!inTx && table === "match_results" && whereParams.includes(MATCH_ID_2)) {
            return [{ match: { id: MATCH_ID_2, status: "needs_review", stickerId: null } }];
          }
          if (inTx && table === "match_results" && !forUpdate && whereParams.includes(MATCH_ID_1)) {
            return [{ id: MATCH_ID_1, stickerId: STICKER_ID_1 }];
          }
          if (inTx && table === "sticker_references" && forUpdate) {
            return [makeStickerRow({ id: STICKER_ID_1, status: "archived" })];
          }
          if (inTx && table === "match_results" && forUpdate) {
            return [
              {
                id: MATCH_ID_1,
                batchId: BATCH_ID_1,
                productId: PRODUCT_ID_1,
                stickerId: STICKER_ID_1,
                candidateStickerIds: [STICKER_ID_1],
                status: "needs_review",
              },
            ];
          }
          return [];
        },
      });

      const summary = await bulkApproveMatches([MATCH_ID_1, MATCH_ID_2], ADMIN_USER, db);
      expect(summary.approved).toBe(0);
      expect(summary.results).toEqual([
        {
          matchId: MATCH_ID_1,
          approved: false,
          reason: "Cannot approve match: selected sticker reference is archived",
        },
        {
          matchId: MATCH_ID_2,
          approved: false,
          reason: "No verified sticker reference — approval requires a sticker selection",
        },
      ]);
    });

    it("fetchEngineStickers filters status = 'active' while historical hydrateMatchRows preserves archived sticker info", async () => {
      const capturedQueries: Array<{ sql: string; values?: unknown[] }> = [];
      const mockClient = {
        query: vi.fn(async (arg: string | { text: string; values?: unknown[] }, values?: unknown[]) => {
          const text = typeof arg === "string" ? arg : arg.text;
          const vals = values ?? (typeof arg === "string" ? undefined : arg.values);
          capturedQueries.push({ sql: text, values: vals });
          return { rows: [], fields: [], command: "SELECT", rowCount: 0 };
        }),
        release: vi.fn(),
      };
      const drizzleFake = drizzle(mockClient as never);
      await fetchEngineStickers(drizzleFake as unknown as typeof appDb);

      expect(capturedQueries).toHaveLength(1);
      expect(capturedQueries[0].sql).toContain('"sticker_references"."status" = $1');
      expect(capturedQueries[0].values).toEqual(["active"]);

      const archivedSticker = makeStickerRow({
        id: STICKER_ID_1,
        status: "archived",
        archivedReason: "Superseded by v2",
        archivedAt: new Date("2026-12-01T12:00:00Z"),
      });

      const { db: hydrateDb } = createScriptedDb({
        onSelect: ({ table }) => {
          if (table === "review_decisions") return [];
          if (table === "sticker_references") {
            return [{ sticker: archivedSticker, documentName: "wpnc.docx", documentSource: "uploaded" }];
          }
          if (table === "master_products") return [];
          return [];
        },
      });

      const hydrated = await hydrateMatchRows(
        [
          {
            matchId: MATCH_ID_1,
            status: "confirmed",
            matchType: "exact_identifier",
            ruleId: "R2",
            ruleApplied: "R2",
            engineVersion: "1.0.0",
            reviewReason: null,
            conflictWarnings: [],
            evidence: [],
            attributeComparisons: [],
            reviewState: "approved",
            reviewedAt: new Date("2026-12-01T11:00:00Z"),
            lastUpdated: new Date("2026-12-01T11:00:00Z"),
            batchCode: "BATCH-2026-041",
            stickerId: STICKER_ID_1,
            candidateStickerIds: [STICKER_ID_1],
            product: {
              id: PRODUCT_ID_1,
              batchId: BATCH_ID_1,
              rowNumber: 1,
              rowKind: "csv_import_row",
              categoryCode: "WPNC",
              productCode: "FR-WPNC-0626",
              name: "Frido Neck Pillow",
              description: null,
              scanIdentifier: "890123",
              brand: "Frido",
              color: "Black",
              size: "Standard",
              lengthCm: "30",
              widthCm: "28",
              heightCm: "12",
              weightG: "350",
              basePrice: "1000",
              costPrice: "500",
              mrp: "1499",
              enabled: true,
              type: "simple",
              componentProductCode: null,
              catalogCategory: null,
              rawData: {},
              isValid: true,
              validationIssues: [],
            },
            reviewerName: "Ops Admin",
            sticker: archivedSticker as never,
            stickerDocumentName: "wpnc.docx",
            stickerDocumentSource: "uploaded",
          },
        ],
        hydrateDb
      );

      expect(hydrated).toHaveLength(1);
      expect(hydrated[0].matchedSticker?.status).toBe("archived");
      expect(hydrated[0].matchedSticker?.archivedReason).toBe("Superseded by v2");
      expect(hydrated[0].candidateStickers[0]?.status).toBe("archived");
    });

    it("GET /api/stickers defaults to active status, rejects invalid status param, and preview preserves archived reads", async () => {
      const capturedSql: Array<{ sql: string; values?: unknown[] }> = [];
      const mockClient = {
        query: vi.fn(async (arg: string | { text: string; values?: unknown[] }, values?: unknown[]) => {
          const text = typeof arg === "string" ? arg : arg.text;
          const vals = values ?? (typeof arg === "string" ? undefined : arg.values);
          capturedSql.push({ sql: text, values: vals });
          return { rows: [], fields: [], command: "SELECT", rowCount: 0 };
        }),
        release: vi.fn(),
      };

      vi.resetModules();
      vi.doMock("@/db", () => ({ db: drizzle(mockClient as never) }));
      vi.doMock("@/server/auth", async () => {
        const actual = await vi.importActual<typeof import("@/server/auth")>("@/server/auth");
        return {
          ...actual,
          requireUser: vi.fn(async () => ADMIN_USER),
          requireAdmin: vi.fn(async () => ADMIN_USER),
        };
      });

      const { GET: getStickers } = await import("@/app/api/stickers/route");
      const { GET: getPreview } = await import("@/app/api/stickers/[id]/preview/route");

      const badFilterRes = await getStickers(new Request("http://localhost:3000/api/stickers?status=invalid"));
      expect(badFilterRes.status).toBe(400);

      const defaultRes = await getStickers(new Request("http://localhost:3000/api/stickers"));
      expect(defaultRes.status).toBe(200);
      expect(capturedSql[0].sql).toContain('"sticker_references"."status" = $1');
      expect(capturedSql[0].values?.[0]).toBe("active");

      const allRes = await getStickers(new Request("http://localhost:3000/api/stickers?status=all"));
      expect(allRes.status).toBe(200);
      expect(capturedSql[1].sql).not.toContain('"sticker_references"."status" =');

      const badPreviewRes = await getPreview(
        new NextRequest("http://localhost:3000/api/stickers/not-a-uuid/preview"),
        { params: Promise.resolve({ id: "not-a-uuid" }) }
      );
      expect(badPreviewRes.status).toBe(400);

      vi.doUnmock("@/db");
      vi.doUnmock("@/server/auth");
    });
  });
});
