import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName, type Table } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { parseItemMasterCsv } from "@/lib/csv";
import type { SessionUser } from "@/server/auth";
import { MAX_LOCK_ATTEMPTS } from "@/server/dbLocks";
import { createBatchFromCsv } from "@/server/repository";

const pgDialect = new PgDialect();

const ADMIN_USER: SessionUser = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  email: "admin@myfrido.com",
  displayName: "Ops Admin",
  jobTitle: null,
  role: "super_admin",
  preferences: {},
};

function makeStickerRow(overrides: Record<string, unknown> = {}) {
  const now = new Date("2026-12-01T10:00:00Z");
  return {
    id: "11111111-1111-4111-8111-111111111111",
    documentId: "22222222-2222-4222-8222-222222222222",
    stickerIdentifier: "FR-CUSH-01",
    productName: "Frido Seat Cushion",
    commonName: "Cushion",
    netQuantity: "1 N",
    dimensions: "300 x 200 x 100 mm",
    manufacturingMonthYear: "06/2026",
    batchNumber: null,
    packagedBy: "Arcatron",
    marketedBy: "Arcatron",
    countryOfOrigin: "India",
    mrp: "1499.00",
    customerCare: "support@myfrido.com",
    colorVariant: "Black",
    sizeVariant: "Standard",
    category: "CUSH",
    manufacturerName: "Arcatron",
    bisCertificationUrl: null,
    sourcePage: 1,
    extractionSequence: 1,
    defaultPrintCopies: 2,
    duplicateCopiesDetected: 1,
    vendorRecordId: null,
    extendedMetadata: {},
    cmlNumber: "009300122111",
    isStandard: "IS-6721",
    complianceType: "TYPE-1",
    complianceYear: "2025",
    complianceCategory: "Cushion",
    originalExtracted: {},
    familyKey: "FR-CUSH",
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

function makeMasterRow(overrides: Record<string, unknown> = {}) {
  const now = new Date("2026-12-01T10:00:00Z");
  return {
    id: "99999999-9999-4999-8999-999999999999",
    productCode: "FR-SKU-01",
    name: "Frido Seat Cushion",
    scanIdentifier: "8901234567890",
    categoryCode: "CUSH",
    brand: "Frido",
    color: "Black",
    size: "Standard",
    lengthMm: "300",
    widthMm: "200",
    heightMm: "100",
    weightG: "400",
    basePrice: "1000.00",
    costPrice: "500.00",
    mrp: "1499.00",
    enabled: true,
    type: "simple",
    catalogCategory: "Cushions",
    cmlNumber: "009300122111",
    isStandard: "IS-6721",
    complianceType: "TYPE-1",
    complianceYear: "2025",
    complianceCategory: "Cushion",
    manualEditedFields: [] as string[],
    rawData: { Name: "Frido Seat Cushion" },
    isValid: true,
    validationIssues: [] as string[],
    importedFromBatchId: null,
    updatedBy: null,
    rowVersion: 1,
    dimensionUnitSource: "legacy_unverified",
    lengthUnitSource: "legacy_unverified",
    widthUnitSource: "legacy_unverified",
    heightUnitSource: "legacy_unverified",
    dimensionMigrationVersion: 0,
    dimensionPreMigration: null,
    updatedAt: now,
    lastSyncedAt: now,
    createdAt: now,
    ...overrides,
  };
}

function makeMappingRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "77777777-7777-4777-8777-777777777777",
    familyKey: "FR-CUSH",
    stickerIdentifier: "FR-CUSH-01",
    csvPattern: "FR-SKU-*",
    matchField: "product_code",
    isActive: true,
    note: "Verified pattern",
    approvedBy: ADMIN_USER.id,
    createdAt: new Date("2026-12-01T10:00:00Z"),
    ...overrides,
  };
}

interface TxOpLog {
  attempt: number;
  inTx: boolean;
  kind: "begin" | "commit" | "rollback" | "select" | "insert" | "update" | "execute";
  table?: string;
  sql?: string;
  params?: unknown[];
}

function createBatchTestDb(options: {
  initialStickers?: Array<ReturnType<typeof makeStickerRow>>;
  initialMappings?: Array<ReturnType<typeof makeMappingRow>>;
  initialBatches?: Array<Record<string, unknown>>;
  initialProducts?: Array<ReturnType<typeof makeMasterRow>>;
  onBeforeBatchInsert?: (ctx: {
    attempt: number;
    batchCode: string;
    committedBatches: Array<Record<string, unknown>>;
    committedStickers: Array<ReturnType<typeof makeStickerRow>>;
    committedMappings: Array<ReturnType<typeof makeMappingRow>>;
  }) => void;
  onAfterProductsBeforeMatch?: (ctx: {
    attempt: number;
    committedStickers: Array<ReturnType<typeof makeStickerRow>>;
    committedMappings: Array<ReturnType<typeof makeMappingRow>>;
  }) => void;
} = {}) {
  let committedBatches: Array<Record<string, unknown>> = [...(options.initialBatches ?? [])];
  let committedImported: Array<Record<string, unknown>> = [];
  let committedMatches: Array<Record<string, unknown>> = [];
  let committedRuns: Array<Record<string, unknown>> = [];
  let committedAudits: Array<Record<string, unknown>> = [];
  const committedProducts = new Map(
    (options.initialProducts ?? []).map((p) => [p.productCode, structuredClone(p)])
  );
  const committedStickers = [...(options.initialStickers ?? [])];
  const committedMappings = [...(options.initialMappings ?? [])];

  const ops: TxOpLog[] = [];
  let attemptCounter = 0;

  function render(expr: unknown): { sql: string; params: unknown[] } {
    if (!expr) return { sql: "", params: [] };
    try {
      return pgDialect.sqlToQuery(expr as Parameters<PgDialect["sqlToQuery"]>[0]);
    } catch {
      return { sql: "", params: [] };
    }
  }

  function makeExecutor(inTx: boolean, attempt: number, staged: {
    batches: Array<Record<string, unknown>>;
    imported: Array<Record<string, unknown>>;
    matches: Array<Record<string, unknown>>;
    runs: Array<Record<string, unknown>>;
    audits: Array<Record<string, unknown>>;
    products: Map<string, ReturnType<typeof makeMasterRow>>;
  }) {
    return {
      execute: vi.fn(async (q: unknown) => {
        const r = render(q);
        ops.push({ attempt, inTx, kind: "execute", sql: r.sql, params: r.params });
        return { rows: [] };
      }),
      select: vi.fn((cols?: Record<string, unknown>) => {
        const st: { table: string; whereExpr: unknown; forUpdate: boolean } = {
          table: "unknown",
          whereExpr: null,
          forUpdate: false,
        };
        const b = {
          from(tbl: Table) {
            st.table = getTableName(tbl);
            return b;
          },
          where(e: unknown) {
            st.whereExpr = e;
            return b;
          },
          orderBy() {
            return b;
          },
          limit() {
            return b;
          },
          for(mode: string) {
            if (mode === "update") st.forUpdate = true;
            return b;
          },
          then(res: (v: unknown[]) => unknown) {
            const w = render(st.whereExpr);
            ops.push({ attempt, inTx, kind: "select", table: st.table, sql: w.sql, params: w.params });

            if (st.table === "csv_batches") {
              if (cols && "count" in cols) {
                return Promise.resolve([{ count: committedBatches.length }]).then(res);
              }
              if (w.params.length > 0) {
                const code = String(w.params[0]);
                const hit = staged.batches.filter((row) => row.batchCode === code);
                return Promise.resolve(hit.map((row) => ({ id: row.id }))).then(res);
              }
              return Promise.resolve(staged.batches).then(res);
            }

            if (st.table === "sticker_references") {
              const filtered = w.sql.includes("status") && w.params.includes("active")
                ? committedStickers.filter((s) => s.status === "active")
                : committedStickers;
              return Promise.resolve(filtered.map((sticker) => ({ sticker: structuredClone(sticker) }))).then(res);
            }

            if (st.table === "product_family_mappings") {
              return Promise.resolve(committedMappings.map((m) => structuredClone(m))).then(res);
            }

            if (st.table === "master_products") {
              const requested = new Set(w.params.map(String));
              const matched = Array.from(staged.products.values())
                .filter((p) => requested.has(p.productCode))
                .sort((a, b2) => (a.productCode < b2.productCode ? -1 : 1))
                .map((p) => structuredClone(p));
              return Promise.resolve(matched).then(res);
            }

            return Promise.resolve([]).then(res);
          },
        };
        return b;
      }),
      insert: vi.fn((tbl: Table) => {
        const table = getTableName(tbl);
        let vals: unknown;
        let conflictKind: "nothing" | "update" | undefined;
        const b = {
          values(v: unknown) {
            vals = v;
            return b;
          },
          onConflictDoNothing() {
            conflictKind = "nothing";
            return b;
          },
          onConflictDoUpdate() {
            conflictKind = "update";
            return b;
          },
          returning() {
            return b;
          },
          then(res: (v: unknown[]) => unknown, rej?: (err: unknown) => unknown) {
            ops.push({ attempt, inTx, kind: "insert", table });
            const arr = (Array.isArray(vals) ? vals : [vals]) as Array<Record<string, unknown>>;

            if (table === "csv_batches") {
              const code = String(arr[0].batchCode);
              try {
                options.onBeforeBatchInsert?.({
                  attempt,
                  batchCode: code,
                  committedBatches,
                  committedStickers,
                  committedMappings,
                });
              } catch (err) {
                return Promise.reject(err).then(res, rej);
              }
              if (staged.batches.some((row) => row.batchCode === code) || committedBatches.some((row) => row.batchCode === code)) {
                return Promise.reject(
                  Object.assign(new Error(`duplicate key value violates unique constraint "csv_batches_code_unique"`), {
                    code: "23505",
                    constraint: "csv_batches_code_unique",
                  })
                ).then(res, rej);
              }
              const row = { id: `batch-${attempt}-${staged.batches.length + 1}`, ...arr[0] };
              staged.batches.push(row);
              return Promise.resolve([row]).then(res);
            }

            if (table === "imported_products") {
              const rows = arr.map((r, idx) => ({ id: `imp-${attempt}-${idx + 1}`, ...r }));
              staged.imported.push(...rows);
              return Promise.resolve(rows).then(res);
            }

            if (table === "master_products") {
              if (conflictKind === "nothing") {
                const out: Array<{ productCode: string }> = [];
                for (const r of arr) {
                  const sku = String(r.productCode);
                  if (!staged.products.has(sku)) {
                    staged.products.set(sku, makeMasterRow({ ...r, productCode: sku }));
                    out.push({ productCode: sku });
                  }
                }
                return Promise.resolve(out).then(res);
              }
              if (conflictKind === "update") {
                const out: Array<{ productCode: string }> = [];
                for (const r of arr) {
                  const sku = String(r.productCode);
                  const cur = staged.products.get(sku);
                  if (cur && cur.rowVersion === r.rowVersion) {
                    staged.products.set(sku, {
                      ...cur,
                      ...r,
                      manualEditedFields: cur.manualEditedFields,
                      rowVersion: cur.rowVersion + 1,
                    });
                    out.push({ productCode: sku });
                  }
                }
                try {
                  options.onAfterProductsBeforeMatch?.({
                    attempt,
                    committedStickers,
                    committedMappings,
                  });
                } catch (err) {
                  return Promise.reject(err).then(res, rej);
                }
                return Promise.resolve(out).then(res);
              }
              if (staged.products.size > 0) {
                return Promise.resolve([]).then(res);
              }
            }

            if (table === "match_results") {
              staged.matches.push(...arr);
              return Promise.resolve(arr).then(res);
            }
            if (table === "processing_runs") {
              staged.runs.push(...arr);
              return Promise.resolve(arr).then(res);
            }
            if (table === "audit_events") {
              staged.audits.push(...arr);
              return Promise.resolve(arr).then(res);
            }

            return Promise.resolve([]).then(res);
          },
        };
        return b;
      }),
      update: vi.fn((tbl: Table) => {
        const table = getTableName(tbl);
        let setVals: Record<string, unknown> = {};
        const b = {
          set(v: Record<string, unknown>) {
            setVals = v;
            return b;
          },
          where() {
            return b;
          },
          then(res: (v: unknown[]) => unknown) {
            ops.push({ attempt, inTx, kind: "update", table });
            if (table === "csv_batches" && staged.batches.length > 0) {
              Object.assign(staged.batches[staged.batches.length - 1], setVals);
            }
            return Promise.resolve([]).then(res);
          },
        };
        return b;
      }),
    };
  }

  const rootStaged = {
    batches: committedBatches,
    imported: committedImported,
    matches: committedMatches,
    runs: committedRuns,
    audits: committedAudits,
    products: committedProducts,
  };
  const rootExec = makeExecutor(false, 0, rootStaged);

  const db = {
    select: vi.fn((cols?: Record<string, unknown>) => rootExec.select(cols)),
    transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
      const attempt = ++attemptCounter;
      ops.push({ attempt, inTx: true, kind: "begin" });
      const staged = {
        batches: [...committedBatches],
        imported: [...committedImported],
        matches: [...committedMatches],
        runs: [...committedRuns],
        audits: [...committedAudits],
        products: new Map(
          Array.from(committedProducts.entries()).map(([k, v]) => [k, structuredClone(v)])
        ),
      };
      try {
        const res = await cb(makeExecutor(true, attempt, staged));
        committedBatches = staged.batches;
        committedImported = staged.imported;
        committedMatches = staged.matches;
        committedRuns = staged.runs;
        committedAudits = staged.audits;
        committedProducts.clear();
        for (const [k, v] of staged.products.entries()) committedProducts.set(k, v);
        ops.push({ attempt, inTx: true, kind: "commit" });
        return res;
      } catch (err) {
        ops.push({ attempt, inTx: true, kind: "rollback" });
        throw err;
      }
    }),
  };

  return {
    db: db as unknown as typeof import("@/db").db,
    ops,
    getAttemptCount: () => attemptCounter,
    getState: () => ({
      batches: committedBatches,
      imported: committedImported,
      matches: committedMatches,
      runs: committedRuns,
      audits: committedAudits,
      products: committedProducts,
    }),
  };
}

describe("Phase 2B Stage 2B-7 — Batch Code Race Retry & In-Tx Matcher Snapshots", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("1 & 4. retries concurrent csv_batches_code_unique race after full rollback and commits a fresh unique batchCode", async () => {
    const csv = "Product Code,Name,MRP\nFR-SKU-01,Frido Seat Cushion,1499";
    const parsed = parseItemMasterCsv(csv, "race.csv");

    let peerInserted = false;
    const state = createBatchTestDb({
      initialStickers: [makeStickerRow()],
      onBeforeBatchInsert: ({ attempt, batchCode, committedBatches }) => {
        // Simulate a concurrent upload committing BATCH-2026-041 right before our attempt 1 INSERT runs
        if (attempt === 1 && !peerInserted) {
          peerInserted = true;
          committedBatches.push({
            id: "peer-batch-1",
            batchCode,
          });
        }
      },
    });

    const result = await createBatchFromCsv({
      parsed,
      rawCsv: csv,
      fileSize: csv.length,
      user: ADMIN_USER,
      uploadedAt: new Date("2026-12-03T10:00:00Z"),
      dbInstance: state.db,
    });

    expect(state.getAttemptCount()).toBe(2);
    expect(state.ops.filter((o) => o.kind === "rollback")).toHaveLength(1);
    expect(state.ops.filter((o) => o.kind === "commit")).toHaveLength(1);

    // Winner generated a fresh code distinct from the peer's BATCH-2026-041
    expect(result.batchCode).not.toBe("BATCH-2026-041");
    expect(result.batchCode).toMatch(/^BATCH-2026-042-\d{3}$/);

    const committed = state.getState();
    // Peer batch + our single committed batch (zero duplicates, zero leaked rows from attempt 1)
    expect(committed.batches).toHaveLength(2);
    expect(new Set(committed.batches.map((b) => b.batchCode)).size).toBe(2);
    expect(committed.imported).toHaveLength(1);
    expect(committed.matches).toHaveLength(1);
    expect(committed.runs).toHaveLength(1);
    expect(committed.audits).toHaveLength(2);
    expect(String(committed.audits[0].description)).toContain(result.batchCode);
  });

  it("2. enforces MAX_LOCK_ATTEMPTS bound when csv_batches_code_unique repeats on every attempt", async () => {
    const csv = "Product Code,Name,MRP\nFR-SKU-01,Frido Seat Cushion,1499";
    const parsed = parseItemMasterCsv(csv, "exhaust.csv");

    const seenCodes: string[] = [];
    const state = createBatchTestDb({
      onBeforeBatchInsert: ({ batchCode }) => {
        seenCodes.push(batchCode);
        throw Object.assign(new Error("duplicate key csv_batches_code_unique"), {
          code: "23505",
          constraint: "csv_batches_code_unique",
        });
      },
    });

    await expect(
      createBatchFromCsv({
        parsed,
        rawCsv: csv,
        fileSize: csv.length,
        user: ADMIN_USER,
        uploadedAt: new Date("2026-12-03T10:00:00Z"),
        dbInstance: state.db,
      })
    ).rejects.toMatchObject({
      status: 409,
      details: {
        code: "UNIQUE_VIOLATION",
        constraint: "csv_batches_code_unique",
      },
    });

    expect(state.getAttemptCount()).toBe(MAX_LOCK_ATTEMPTS);
    expect(seenCodes).toHaveLength(MAX_LOCK_ATTEMPTS);
    expect(new Set(seenCodes).size).toBe(MAX_LOCK_ATTEMPTS);
    expect(state.ops.filter((o) => o.kind === "rollback")).toHaveLength(MAX_LOCK_ATTEMPTS);
    expect(state.getState().batches).toHaveLength(0);
    expect(state.getState().imported).toHaveLength(0);
    expect(state.getState().audits).toHaveLength(0);
  });

  it("3 & 8. does NOT retry unrelated 23505 unique violations or arbitrary errors and rolls back completely", async () => {
    const csv = "Product Code,Name,MRP\nFR-SKU-01,Frido Seat Cushion,1499";
    const parsed = parseItemMasterCsv(csv, "unrelated-error.csv");

    for (const err of [
      Object.assign(new Error("duplicate valid csv sku"), {
        code: "23505",
        constraint: "imported_products_valid_csv_sku_unique",
      }),
      Object.assign(new Error("other unique index"), {
        code: "23505",
        constraint: "some_other_unique_idx",
      }),
      new Error("Unexpected I/O failure"),
    ]) {
      const state = createBatchTestDb({
        onBeforeBatchInsert: () => {
          throw err;
        },
      });

      await expect(
        createBatchFromCsv({
          parsed,
          rawCsv: csv,
          fileSize: csv.length,
          user: ADMIN_USER,
          uploadedAt: new Date("2026-12-03T10:00:00Z"),
          dbInstance: state.db,
        })
      ).rejects.toThrow();

      expect(state.getAttemptCount()).toBe(1);
      expect(state.ops.filter((o) => o.kind === "rollback")).toHaveLength(1);
      expect(state.getState().batches).toHaveLength(0);
      expect(state.getState().imported).toHaveLength(0);
      expect(state.getState().audits).toHaveLength(0);
    }
  });

  it("5, 6, 7 & 10. loads stickers (active-only) and mappings inside tx on EVERY retry without reusing stale pre-tx snapshots", async () => {
    const csv = "Product Code,Name,MRP\nFR-SKU-01,Frido Seat Cushion,1499";
    const parsed = parseItemMasterCsv(csv, "fresh-snapshots.csv");

    // Attempt 1 sees NO mappings and an archived sticker + starts with unmatched state,
    // then hits a deadlock after product sync. Before Attempt 2 runs, a peer commits
    // a new active sticker + active family mapping. Attempt 2 MUST reload fresh snapshots
    // inside tx and classify the row as confirmed (never reusing Attempt 1's empty snapshots).
    let injectedNewSnapshots = false;
    const state = createBatchTestDb({
      initialStickers: [
        makeStickerRow({
          id: "00000000-0000-4000-8000-000000000099",
          stickerIdentifier: "FR-OLD-ARCHIVED",
          status: "archived",
        }),
      ],
      initialMappings: [],
      initialProducts: [makeMasterRow({ rowVersion: 1 })],
      onAfterProductsBeforeMatch: ({ attempt, committedStickers, committedMappings }) => {
        if (attempt === 1 && !injectedNewSnapshots) {
          injectedNewSnapshots = true;
          // Commit fresh active sticker & family mapping before retry Attempt 2 starts
          committedStickers.push(
            makeStickerRow({
              netQuantity: null,
              dimensions: null,
              colorVariant: null,
              sizeVariant: null,
              cmlNumber: null,
              isStandard: null,
              complianceType: null,
              complianceYear: null,
              complianceCategory: null,
            })
          );
          committedMappings.push(makeMappingRow());
          throw Object.assign(new Error("deadlock detected"), { code: "40P01" });
        }
      },
    });

    const res = await createBatchFromCsv({
      parsed,
      rawCsv: csv,
      fileSize: csv.length,
      user: ADMIN_USER,
      uploadedAt: new Date("2026-12-03T10:00:00Z"),
      dbInstance: state.db,
    });

    expect(state.getAttemptCount()).toBe(2);
    expect(state.ops.filter((o) => o.kind === "rollback")).toHaveLength(1);
    expect(state.ops.filter((o) => o.kind === "commit")).toHaveLength(1);

    // Zero pre-tx sticker/mapping selects occurred outside transactions (inTx === false)
    const preTxMatcherReads = state.ops.filter(
      (o) =>
        !o.inTx &&
        (o.table === "sticker_references" || o.table === "product_family_mappings")
    );
    expect(preTxMatcherReads).toHaveLength(0);

    // Both Attempt 1 and Attempt 2 read sticker_references (with status = 'active' filter) & product_family_mappings inside tx
    const attempt1StickerRead = state.ops.find(
      (o) => o.attempt === 1 && o.inTx && o.kind === "select" && o.table === "sticker_references"
    );
    const attempt2StickerRead = state.ops.find(
      (o) => o.attempt === 2 && o.inTx && o.kind === "select" && o.table === "sticker_references"
    );
    expect(attempt1StickerRead?.sql).toContain('"sticker_references"."status" = $');
    expect(attempt1StickerRead?.params).toContain("active");
    expect(attempt2StickerRead?.sql).toContain('"sticker_references"."status" = $');

    const mappingReads = state.ops.filter(
      (o) => o.inTx && o.kind === "select" && o.table === "product_family_mappings"
    );
    expect(mappingReads).toHaveLength(2);

    // Attempt 1's rollback left no master product version drift or partial batch; Attempt 2 matched with refreshed snapshots
    const finalState = state.getState();
    expect(finalState.products.get("FR-SKU-01")?.rowVersion).toBe(2);
    expect(finalState.matches).toHaveLength(1);
    expect(finalState.matches[0].status).toBe("confirmed");
    expect(finalState.matches[0].stickerId).toBe("11111111-1111-4111-8111-111111111111");
    expect(res.matchCount).toBe(1);
  });

  it("9. two concurrent auto-generated uploads racing on csv_batches_code_unique resolve cleanly without duplicate batchCodes", async () => {
    const csv = "Product Code,Name,MRP\nFR-SKU-01,Frido Seat Cushion,1499";
    const parsed = parseItemMasterCsv(csv, "concurrent-a.csv");

    let sharedBatches: Array<Record<string, unknown>> = [];
    // Simulate Upload A finishing commit BATCH-2026-041 while Upload B was entering INSERT with BATCH-2026-041
    const uploadA = createBatchTestDb({ initialStickers: [makeStickerRow()] });
    const resA = await createBatchFromCsv({
      parsed,
      rawCsv: csv,
      fileSize: csv.length,
      user: ADMIN_USER,
      uploadedAt: new Date("2026-12-03T10:00:00Z"),
      dbInstance: uploadA.db,
    });
    sharedBatches = uploadA.getState().batches;

    // Upload B initially read count=0 (BATCH-2026-041) pre-commit in mock, collides on BATCH-2026-041 insert, retries & succeeds
    let raceInjected = false;
    const uploadB = createBatchTestDb({
      initialStickers: [makeStickerRow()],
      onBeforeBatchInsert: ({ attempt, committedBatches }) => {
        if (attempt === 1 && !raceInjected) {
          raceInjected = true;
          committedBatches.push(...sharedBatches);
        }
      },
    });

    const resB = await createBatchFromCsv({
      parsed,
      rawCsv: csv,
      fileSize: csv.length,
      user: ADMIN_USER,
      uploadedAt: new Date("2026-12-03T10:00:00Z"),
      dbInstance: uploadB.db,
    });

    expect(resA.batchCode).toBe("BATCH-2026-041");
    expect(resB.batchCode).not.toBe(resA.batchCode);
    expect(uploadB.getAttemptCount()).toBe(2);
    expect(uploadB.getState().batches.map((b) => b.batchCode)).toContain(resB.batchCode);
  });
});
