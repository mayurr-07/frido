import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName, type Table } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { parseItemMasterCsv } from "@/lib/csv";
import type { SessionUser } from "@/server/auth";
import type { TxExecutor } from "@/server/dbLocks";
import { syncMasterProductsFromCsv } from "@/server/masterProductSync";
import { createBatchFromCsv } from "@/server/repository";
import { updateMasterProductAttributes } from "@/server/productMutations";

const pgDialect = new PgDialect();

const ADMIN_USER: SessionUser = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  email: "admin@myfrido.com",
  displayName: "Ops Admin",
  jobTitle: null,
  role: "super_admin",
  preferences: {},
};

function makeProductRow(overrides: Record<string, unknown> = {}) {
  const baseDate = new Date("2026-12-01T10:00:00Z");
  return {
    id: "99999999-9999-4999-8999-999999999999",
    productCode: "FR-A",
    name: "Frido Product A",
    scanIdentifier: "8901234567890",
    categoryCode: "FOOT",
    brand: "Frido",
    color: "Black",
    size: "M",
    lengthMm: "300",
    widthMm: "200",
    heightMm: "100",
    weightG: "400",
    basePrice: "1000.00",
    costPrice: "500.00",
    mrp: "1499.00",
    enabled: true,
    type: "SIMPLE",
    catalogCategory: "Footwear",
    cmlNumber: "009300122111",
    isStandard: "IS-6721",
    complianceType: "TYPE-1",
    complianceYear: "2024",
    complianceCategory: "Footwear",
    manualEditedFields: [] as string[],
    rawData: { Name: "Frido Product A" },
    isValid: true,
    validationIssues: [] as string[],
    importedFromBatchId: null as string | null,
    updatedBy: null as string | null,
    rowVersion: 1,
    dimensionUnitSource: "legacy_unverified",
    lengthUnitSource: "legacy_unverified",
    widthUnitSource: "legacy_unverified",
    heightUnitSource: "legacy_unverified",
    dimensionMigrationVersion: 0,
    dimensionPreMigration: null,
    updatedAt: baseDate,
    lastSyncedAt: baseDate,
    createdAt: baseDate,
    ...overrides,
  };
}

interface QueryLog {
  kind: string;
  table?: string;
  sql?: string;
  params?: unknown[];
  forUpdate?: boolean;
  onConflictKind?: "nothing" | "update";
}

function createStatefulSyncDb(
  initialProducts: Array<ReturnType<typeof makeProductRow>> = [],
  hooks: {
    beforeFirstLockSelect?: (products: Map<string, ReturnType<typeof makeProductRow>>) => void;
    beforeMissingInsert?: (products: Map<string, ReturnType<typeof makeProductRow>>) => void;
    failOnInsertTable?: string;
    forceZeroDoUpdateReturn?: boolean;
    failAttempt1WithDeadlock?: boolean;
  } = {}
) {
  let committedProducts = new Map(
    initialProducts.map((p) => [p.productCode, structuredClone(p)])
  );
  let committedHistory: Array<Record<string, unknown>> = [];
  let committedBatches: Array<Record<string, unknown>> = [];
  let committedMatches: Array<Record<string, unknown>> = [];
  let committedAudits: Array<Record<string, unknown>> = [];

  const logs: QueryLog[] = [];
  let attemptCount = 0;
  let firstLockRan = false;

  function renderExpr(expr: unknown): { sql: string; params: unknown[] } {
    if (!expr) return { sql: "", params: [] };
    try {
      return pgDialect.sqlToQuery(expr as Parameters<PgDialect["sqlToQuery"]>[0]);
    } catch {
      return { sql: "", params: [] };
    }
  }

  function makeExecutor(inTx: boolean, txState: {
    products: Map<string, ReturnType<typeof makeProductRow>>;
    history: Array<Record<string, unknown>>;
    batches: Array<Record<string, unknown>>;
    matches: Array<Record<string, unknown>>;
    audits: Array<Record<string, unknown>>;
  }) {
    return {
      execute: vi.fn(async (query: unknown) => {
        const rendered = renderExpr(query);
        logs.push({ kind: "execute", sql: rendered.sql, params: rendered.params });
        return { rows: [] };
      }),
      select: vi.fn(() => {
        const state: {
          table: string;
          whereExpr: unknown;
          orderExpr: unknown;
          forUpdate: boolean;
        } = {
          table: "unknown",
          whereExpr: null,
          orderExpr: null,
          forUpdate: false,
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
          orderBy(...exprs: unknown[]) {
            state.orderExpr = exprs;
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
            const o = Array.isArray(state.orderExpr)
              ? state.orderExpr.map((e) => renderExpr(e).sql).join(", ")
              : "";
            logs.push({
              kind: "select",
              table: state.table,
              forUpdate: state.forUpdate,
              sql: `${w.sql}${o ? ` ORDER BY ${o}` : ""}`,
              params: w.params,
            });

            if (state.table === "master_products") {
              if (inTx && state.forUpdate && !firstLockRan) {
                firstLockRan = true;
                if (hooks.beforeFirstLockSelect) {
                  hooks.beforeFirstLockSelect(committedProducts);
                  txState.products = new Map(
                    Array.from(committedProducts.entries()).map(([k, v]) => [k, structuredClone(v)])
                  );
                }
              }
              const requestedCodes = new Set(w.params.map((v) => String(v)));
              const matched = Array.from(txState.products.values())
                .filter((p) => requestedCodes.size === 0 || requestedCodes.has(p.productCode))
                .sort((a, b) => (a.productCode < b.productCode ? -1 : a.productCode > b.productCode ? 1 : 0))
                .map((p) => structuredClone(p));
              return Promise.resolve(matched).then(resolve);
            }

            if (state.table === "csv_batches") {
              return Promise.resolve([{ count: txState.batches.length }]).then(resolve);
            }

            if (state.table === "attribute_edit_history") {
              return Promise.resolve([...txState.history]).then(resolve);
            }

            return Promise.resolve([]).then(resolve);
          },
        };
        return builder;
      }),
      insert: vi.fn((tbl: Table) => {
        const table = getTableName(tbl);
        let vals: unknown;
        let conflictKind: "nothing" | "update" | undefined;
        const builder = {
          values(v: unknown) {
            vals = v;
            return builder;
          },
          onConflictDoNothing() {
            conflictKind = "nothing";
            return builder;
          },
          onConflictDoUpdate() {
            conflictKind = "update";
            return builder;
          },
          returning() {
            return builder;
          },
          then(resolve: (val: unknown[]) => unknown, reject?: (err: unknown) => unknown) {
            logs.push({
              kind: "insert",
              table,
              onConflictKind: conflictKind,
              params: Array.isArray(vals)
                ? vals.map((r) => (r as { productCode?: string }).productCode ?? null)
                : undefined,
            });

            if (hooks.failOnInsertTable === table) {
              return Promise.reject(new Error(`Simulated insert failure on ${table}`)).then(resolve, reject);
            }

            if (
              table === "master_products" &&
              hooks.failAttempt1WithDeadlock &&
              attemptCount === 1
            ) {
              return Promise.reject(
                Object.assign(new Error("deadlock detected"), { code: "40P01" })
              ).then(resolve, reject);
            }

            const rows = (Array.isArray(vals) ? vals : [vals]) as Array<Record<string, unknown>>;

            if (table === "csv_batches") {
              const id = `batch-${txState.batches.length + 1}`;
              const batch = { id, ...rows[0] };
              txState.batches.push(batch);
              return Promise.resolve([batch]).then(resolve);
            }

            if (table === "imported_products") {
              const created = rows.map((r, idx) => ({
                id: `imp-${idx + 1}`,
                rowNumber: r.rowNumber,
                ...r,
              }));
              return Promise.resolve(created).then(resolve);
            }

            if (table === "match_results") {
              txState.matches.push(...rows);
              return Promise.resolve(rows).then(resolve);
            }

            if (table === "attribute_edit_history") {
              txState.history.push(...rows);
              return Promise.resolve(rows).then(resolve);
            }

            if (table === "audit_events") {
              txState.audits.push(...rows);
              return Promise.resolve(rows).then(resolve);
            }

            if (table === "master_products") {
              if (conflictKind === "nothing") {
                if (hooks.beforeMissingInsert) {
                  hooks.beforeMissingInsert(committedProducts);
                  for (const [k, v] of committedProducts.entries()) {
                    if (!txState.products.has(k)) {
                      txState.products.set(k, structuredClone(v));
                    }
                  }
                }
                const inserted: Array<{ productCode: string }> = [];
                for (const r of rows) {
                  const code = String(r.productCode);
                  if (!txState.products.has(code)) {
                    const created = makeProductRow({ ...r, productCode: code });
                    txState.products.set(code, created);
                    inserted.push({ productCode: code });
                  }
                }
                return Promise.resolve(inserted).then(resolve);
              }

              if (conflictKind === "update") {
                if (hooks.forceZeroDoUpdateReturn) {
                  return Promise.resolve([]).then(resolve);
                }
                const updated: Array<{ productCode: string }> = [];
                for (const r of rows) {
                  const code = String(r.productCode);
                  const current = txState.products.get(code);
                  if (current && current.rowVersion === r.rowVersion) {
                    const next = {
                      ...current,
                      ...r,
                      manualEditedFields: current.manualEditedFields,
                      rowVersion: current.rowVersion + 1,
                    };
                    txState.products.set(code, next);
                    updated.push({ productCode: code });
                  }
                }
                return Promise.resolve(updated).then(resolve);
              }
            }

            return Promise.resolve([]).then(resolve);
          },
        };
        return builder;
      }),
      update: vi.fn((tbl: Table) => {
        const table = getTableName(tbl);
        let setVals: Record<string, unknown> = {};
        let whereExpr: unknown = null;
        const builder = {
          set(v: Record<string, unknown>) {
            setVals = v;
            return builder;
          },
          where(expr: unknown) {
            whereExpr = expr;
            return builder;
          },
          returning() {
            return builder;
          },
          then(resolve: (val: unknown[]) => unknown) {
            const w = renderExpr(whereExpr);
            logs.push({ kind: "update", table, sql: w.sql, params: w.params });
            if (table === "master_products") {
              const sku = String(w.params[0]);
              const expectedVer = Number(w.params[1]);
              const cur = txState.products.get(sku);
              if (!cur || cur.rowVersion !== expectedVer) return Promise.resolve([]).then(resolve);
              const next = {
                ...cur,
                ...setVals,
                rowVersion: cur.rowVersion + 1,
              };
              txState.products.set(sku, next);
              return Promise.resolve([structuredClone(next)]).then(resolve);
            }
            return Promise.resolve([]).then(resolve);
          },
        };
        return builder;
      }),
    };
  }

  const rootState = {
    products: committedProducts,
    history: committedHistory,
    batches: committedBatches,
    matches: committedMatches,
    audits: committedAudits,
  };
  const rootExec = makeExecutor(false, rootState);

  const db = {
    select: vi.fn((cols?: unknown) => {
      void cols;
      return rootExec.select();
    }),
    transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
      attemptCount++;
      logs.push({ kind: "begin" });
      const staged = {
        products: new Map(Array.from(committedProducts.entries()).map(([k, v]) => [k, structuredClone(v)])),
        history: [...committedHistory],
        batches: [...committedBatches],
        matches: [...committedMatches],
        audits: [...committedAudits],
      };
      try {
        const res = await cb(makeExecutor(true, staged));
        committedProducts = staged.products;
        committedHistory = staged.history;
        committedBatches = staged.batches;
        committedMatches = staged.matches;
        committedAudits = staged.audits;
        logs.push({ kind: "commit" });
        return res;
      } catch (err) {
        logs.push({ kind: "rollback" });
        throw err;
      }
    }),
  };

  return {
    db,
    makeTxOnly: () =>
      makeExecutor(true, {
        products: committedProducts,
        history: committedHistory,
        batches: committedBatches,
        matches: committedMatches,
        audits: committedAudits,
      }) as unknown as TxExecutor,
    commitSnapshots: () => ({
      products: committedProducts,
      history: committedHistory,
      batches: committedBatches,
      matches: committedMatches,
      audits: committedAudits,
    }),
    logs,
    getAttemptCount: () => attemptCount,
  };
}

describe("Phase 2B Stage 2B-2 — Master Product CSV Sync Concurrency (Mocked Transactions)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("1. requires a transaction executor and removes direct @/db fallback from masterProductSync.ts", async () => {
    const source = fs.readFileSync(
      path.resolve(process.cwd(), "src/server/masterProductSync.ts"),
      "utf8"
    );
    expect(source).not.toContain('from "@/db"');

    const parsed = parseItemMasterCsv(
      "Product Code,Name,MRP\nFR-A,Test,999",
      "test.csv"
    );

    await expect(
      syncMasterProductsFromCsv({
        executor: undefined as unknown as TxExecutor,
        parsed,
        batchId: "b1111111-1111-4111-8111-111111111111",
        user: ADMIN_USER,
      })
    ).rejects.toMatchObject({ status: 500 });
  });

  it("2. globally deduplicates and locks SKUs in deterministic ascending order via Tier 6 FOR UPDATE", async () => {
    const state = createStatefulSyncDb([
      makeProductRow({ productCode: "FR-A", rowVersion: 1 }),
      makeProductRow({ productCode: "FR-M", rowVersion: 2 }),
      makeProductRow({ productCode: "FR-Z", rowVersion: 1 }),
    ]);

    const csv = [
      "Product Code,Name,MRP,CML Number",
      "fr-z,Product Z,999,1111111111",
      "fr-a,Product A Old,500,2222222222",
      "FR-M,Product M,750,3333333333",
    ].join("\n");
    const parsed = parseItemMasterCsv(csv, "unsorted.csv");
    // Exercise syncMasterProductsFromCsv internal deduplication directly on duplicate valid rows
    parsed.rows.push({
      ...parsed.rows[1],
      rowNumber: 4,
      isValid: true,
      data: {
        ...parsed.rows[1].data,
        productCode: " fr-a ",
        name: "Product A Latest",
        mrp: 1200,
        cmlNumber: "4444444444",
      },
    });

    const stats = await syncMasterProductsFromCsv({
      executor: state.makeTxOnly(),
      parsed,
      batchId: "b1111111-1111-4111-8111-111111111111",
      user: ADMIN_USER,
      syncedAt: new Date("2026-12-03T01:00:00Z"),
    });

    expect(stats.insertedOrUpdated).toBe(3);

    const lockSelect = state.logs.find(
      (l) => l.kind === "select" && l.table === "master_products" && l.forUpdate
    );
    expect(lockSelect).toBeDefined();
    expect(lockSelect!.params).toEqual(["FR-A", "FR-M", "FR-Z"]);
    expect(lockSelect!.sql?.toLowerCase()).toContain('"master_products"."product_code" asc');

    const snapshot = state.commitSnapshots().products;
    expect(snapshot.get("FR-A")?.name).toBe("Product A Latest");
    expect(snapshot.get("FR-A")?.rowVersion).toBe(2);
    expect(snapshot.get("FR-M")?.rowVersion).toBe(3);
    expect(snapshot.get("FR-Z")?.rowVersion).toBe(2);
  });

  it("3. concurrent PATCH + CSV sync reads post-PATCH locked row, preserves manualEditedFields, and increments rowVersion", async () => {
    const state = createStatefulSyncDb([
      makeProductRow({
        productCode: "FR-A",
        cmlNumber: "009300122111",
        isStandard: "IS-6721",
        manualEditedFields: [],
        rowVersion: 1,
        lastSyncedAt: new Date("2026-12-01T10:00:00Z"),
      }),
    ]);

    // Simulate PATCH finishing right before CSV sync's FOR UPDATE acquires the row lock
    await updateMasterProductAttributes({
      sku: "FR-A",
      user: ADMIN_USER,
      rawBody: { cmlNumber: "9300888888", rowVersion: 1 },
      dbInstance: state.db as never,
    });

    const csv = [
      "Product Code,Name,MRP,CML Number,IS Standard",
      "FR-A,Frido Product A Synced,1599,1111111111,IS-9999",
    ].join("\n");
    const parsed = parseItemMasterCsv(csv, "sync-after-patch.csv");

    const batchRes = await createBatchFromCsv({
      parsed,
      rawCsv: csv,
      fileSize: csv.length,
      user: ADMIN_USER,
      uploadedAt: new Date("2026-12-03T01:00:00Z"),
      dbInstance: state.db as never,
    });

    expect(batchRes.matchCount).toBe(1);
    const finalRow = state.commitSnapshots().products.get("FR-A");
    expect(finalRow?.cmlNumber).toBe("9300888888"); // Preserved from PATCH
    expect(finalRow?.isStandard).toBe("IS-9999"); // Updated from CSV
    expect(finalRow?.manualEditedFields).toEqual(["cmlNumber"]);
    expect(finalRow?.rowVersion).toBe(3); // 1 (seed) -> 2 (PATCH) -> 3 (CSV sync)

    const hist = state.commitSnapshots().history;
    expect(hist.some((h) => h.fieldName === "cmlNumber" && h.source === "csv_reimport_skipped")).toBe(true);
    expect(hist.some((h) => h.fieldName === "isStandard" && h.source === "csv_import")).toBe(true);
  });

  it("4. handles concurrent missing-SKU insert race via ON CONFLICT DO NOTHING + re-lock FOR UPDATE", async () => {
    const state = createStatefulSyncDb([], {
      beforeMissingInsert: (products) => {
        // Peer inserts FR-RACE with manual edit before our INSERT ON CONFLICT DO NOTHING runs
        products.set(
          "FR-RACE",
          makeProductRow({
            productCode: "FR-RACE",
            cmlNumber: "PEER-CML",
            manualEditedFields: ["cmlNumber"],
            rowVersion: 1,
            lastSyncedAt: new Date("2026-12-01T10:00:00Z"),
          })
        );
      },
    });

    const csv = [
      "Product Code,Name,MRP,CML Number,IS Standard",
      "FR-NEW,Brand New Product,999,NEW-CML,IS-1000",
      "FR-RACE,Raced Product Updated,1299,CSV-CML,IS-2000",
    ].join("\n");
    const parsed = parseItemMasterCsv(csv, "concurrent-insert.csv");

    const res = await createBatchFromCsv({
      parsed,
      rawCsv: csv,
      fileSize: csv.length,
      user: ADMIN_USER,
      uploadedAt: new Date("2026-12-03T01:00:00Z"),
      dbInstance: state.db as never,
    });

    expect(res.matchCount).toBe(2);
    const snapshot = state.commitSnapshots().products;
    expect(snapshot.get("FR-NEW")?.rowVersion).toBe(1);
    expect(snapshot.get("FR-RACE")?.cmlNumber).toBe("PEER-CML"); // Re-locked & respected peer's manual edit
    expect(snapshot.get("FR-RACE")?.isStandard).toBe("IS-2000");
    expect(snapshot.get("FR-RACE")?.rowVersion).toBe(2); // Updated from peer's 1 -> 2

    const lockSelects = state.logs.filter(
      (l) => l.kind === "select" && l.table === "master_products" && l.forUpdate
    );
    expect(lockSelects.some((s) => s.params?.includes("FR-RACE"))).toBe(true);
  });

  it("5. skips stale rows where syncedAt < existing.lastSyncedAt while syncing fresher rows", async () => {
    const state = createStatefulSyncDb([
      makeProductRow({
        productCode: "FR-FRESH",
        name: "Older Name",
        rowVersion: 1,
        lastSyncedAt: new Date("2026-12-01T10:00:00Z"),
      }),
      makeProductRow({
        productCode: "FR-STALE",
        name: "Newer Committed Name",
        rowVersion: 5,
        lastSyncedAt: new Date("2026-12-03T05:00:00Z"),
      }),
    ]);

    const csv = [
      "Product Code,Name,MRP",
      "FR-FRESH,Updated Fresh Name,999",
      "FR-STALE,Stale Out-Of-Order Name,499",
    ].join("\n");
    const parsed = parseItemMasterCsv(csv, "mixed-freshness.csv");

    const stats = await syncMasterProductsFromCsv({
      executor: state.makeTxOnly(),
      parsed,
      batchId: "b1111111-1111-4111-8111-111111111111",
      user: ADMIN_USER,
      syncedAt: new Date("2026-12-03T02:00:00Z"),
    });

    expect(stats).toEqual({
      insertedOrUpdated: 1,
      skippedManualOverrides: 0,
      skippedStaleRows: 1,
    });

    const snapshot = state.commitSnapshots().products;
    expect(snapshot.get("FR-FRESH")?.name).toBe("Updated Fresh Name");
    expect(snapshot.get("FR-FRESH")?.rowVersion).toBe(2);
    expect(snapshot.get("FR-STALE")?.name).toBe("Newer Committed Name");
    expect(snapshot.get("FR-STALE")?.rowVersion).toBe(5);
  });

  it("6. rolls back entire batch when history insert fails or conditional ON CONFLICT returns 0 rows", async () => {
    const failingHistoryState = createStatefulSyncDb(
      [makeProductRow({ productCode: "FR-A", isStandard: "IS-OLD", rowVersion: 1 })],
      { failOnInsertTable: "attribute_edit_history" }
    );

    const csv = [
      "Product Code,Name,MRP,IS Standard",
      "FR-A,Changed Name,999,IS-NEW",
    ].join("\n");
    const parsed = parseItemMasterCsv(csv, "rollback.csv");

    await expect(
      createBatchFromCsv({
        parsed,
        rawCsv: csv,
        fileSize: csv.length,
        user: ADMIN_USER,
        uploadedAt: new Date("2026-12-03T01:00:00Z"),
        dbInstance: failingHistoryState.db as never,
      })
    ).rejects.toThrow("Simulated insert failure on attribute_edit_history");

    expect(failingHistoryState.commitSnapshots().products.get("FR-A")?.rowVersion).toBe(1);
    expect(failingHistoryState.commitSnapshots().products.get("FR-A")?.isStandard).toBe("IS-OLD");
    expect(failingHistoryState.commitSnapshots().batches).toHaveLength(0);
    expect(failingHistoryState.logs.some((l) => l.kind === "rollback")).toBe(true);
    expect(failingHistoryState.logs.some((l) => l.kind === "commit")).toBe(false);

    // Conditional version predicate zero-row guard -> 409 STALE_PRODUCT_VERSION + full rollback
    const staleDoUpdateState = createStatefulSyncDb(
      [makeProductRow({ productCode: "FR-A", rowVersion: 1 })],
      { forceZeroDoUpdateReturn: true }
    );
    await expect(
      createBatchFromCsv({
        parsed,
        rawCsv: csv,
        fileSize: csv.length,
        user: ADMIN_USER,
        uploadedAt: new Date("2026-12-03T01:00:00Z"),
        dbInstance: staleDoUpdateState.db as never,
      })
    ).rejects.toMatchObject({
      status: 409,
      details: { code: "STALE_PRODUCT_VERSION" },
    });
    expect(staleDoUpdateState.commitSnapshots().batches).toHaveLength(0);
  });

  it("7. retries createBatchFromCsv once after deadlock rollback with explicit bounded timeouts", async () => {
    const state = createStatefulSyncDb(
      [makeProductRow({ productCode: "FR-A", rowVersion: 1 })],
      { failAttempt1WithDeadlock: true }
    );

    const csv = "Product Code,Name,MRP\nFR-A,After Retry Name,1099";
    const parsed = parseItemMasterCsv(csv, "deadlock-retry.csv");

    const res = await createBatchFromCsv({
      parsed,
      rawCsv: csv,
      fileSize: csv.length,
      user: ADMIN_USER,
      uploadedAt: new Date("2026-12-03T01:00:00Z"),
      dbInstance: state.db as never,
    });

    expect(res.matchCount).toBe(1);
    expect(state.getAttemptCount()).toBe(2);
    expect(state.logs.filter((l) => l.kind === "rollback")).toHaveLength(1);
    expect(state.logs.filter((l) => l.kind === "commit")).toHaveLength(1);
    expect(state.commitSnapshots().products.get("FR-A")?.rowVersion).toBe(2);
    expect(state.commitSnapshots().batches).toHaveLength(1);

    const stmtTimeoutSql = state.logs.find(
      (l) => l.kind === "execute" && l.sql?.includes("SET LOCAL statement_timeout = 15000")
    );
    const lockTimeoutSql = state.logs.find(
      (l) => l.kind === "execute" && l.sql?.includes("SET LOCAL lock_timeout = 10000")
    );
    expect(stmtTimeoutSql).toBeDefined();
    expect(lockTimeoutSql).toBeDefined();
  });

  it("8. Stage 2B-6: >400 SKUs preserves global sorted missing-insert -> sorted FOR UPDATE -> sorted update without chunk-boundary lock inversion", async () => {
    // Seed a mix of existing SKUs across both >400 chunks:
    // Chunk 1 (SKU-001..SKU-400) has existing SKUs (including manual edits and stale timestamps)
    // mixed with missing SKUs (e.g., SKU-005, SKU-399).
    // Chunk 2 (SKU-401..SKU-460) ALSO has existing SKUs (SKU-410, SKU-450) and missing SKUs (SKU-420).
    // Previously, locking SKU-010..SKU-400 FOR UPDATE before inserting SKU-005 & SKU-420 caused
    // FOR UPDATE -> INSERT lock-order inversions across concurrent >400-SKU imports.
    const initialExisting: Array<ReturnType<typeof makeProductRow>> = [];
    for (let idx = 1; idx <= 460; idx++) {
      const code = `SKU-${String(idx).padStart(3, "0")}`;
      // Leave every 5th SKU missing (~92 missing across both chunks, plus SKU-005, SKU-420 missing)
      if (idx % 5 === 0) continue;
      if (idx === 411) {
        initialExisting.push(
          makeProductRow({
            productCode: code,
            cmlNumber: "MANUAL-411-CML",
            manualEditedFields: ["cmlNumber"],
            rowVersion: 2,
            lastSyncedAt: new Date("2026-12-01T10:00:00Z"),
          })
        );
      } else if (idx === 451) {
        initialExisting.push(
          makeProductRow({
            productCode: code,
            name: "Newer Committed 451",
            rowVersion: 7,
            lastSyncedAt: new Date("2026-12-05T00:00:00Z"), // Newer than sync -> stale skip
          })
        );
      } else {
        initialExisting.push(
          makeProductRow({
            productCode: code,
            rowVersion: 1,
            lastSyncedAt: new Date("2026-12-01T10:00:00Z"),
          })
        );
      }
    }

    // Also simulate a peer concurrently inserting SKU-005 in Chunk 1 AND SKU-420 in Chunk 2
    // right as Pass 1b runs ON CONFLICT DO NOTHING.
    const state = createStatefulSyncDb(initialExisting, {
      beforeMissingInsert: (products) => {
        if (!products.has("SKU-005")) {
          products.set(
            "SKU-005",
            makeProductRow({
              productCode: "SKU-005",
              cmlNumber: "PEER-005-CML",
              manualEditedFields: ["cmlNumber"],
              rowVersion: 1,
              lastSyncedAt: new Date("2026-12-01T10:00:00Z"),
            })
          );
        }
        if (!products.has("SKU-420")) {
          products.set(
            "SKU-420",
            makeProductRow({
              productCode: "SKU-420",
              cmlNumber: "PEER-420-CML",
              manualEditedFields: ["cmlNumber"],
              rowVersion: 1,
              lastSyncedAt: new Date("2026-12-01T10:00:00Z"),
            })
          );
        }
      },
    });

    // Reverse the CSV order to stress global normalization + sorting across chunks
    const csvLines = ["Product Code,Name,MRP,CML Number,IS Standard"];
    for (let idx = 460; idx >= 1; idx--) {
      const code = idx % 2 === 0
        ? `sku-${String(idx).padStart(3, "0")}`
        : ` SKU-${String(idx).padStart(3, "0")} `;
      csvLines.push(`${code},Product ${idx},1599,CSV-CML-${idx},IS-NEW-${idx}`);
    }
    const parsed = parseItemMasterCsv(csvLines.join("\n"), "large-unsorted.csv");

    const stats = await syncMasterProductsFromCsv({
      executor: state.makeTxOnly(),
      parsed,
      batchId: "b2222222-2222-4222-8222-222222222222",
      user: ADMIN_USER,
      syncedAt: new Date("2026-12-03T12:00:00Z"),
    });

    // 460 total unique SKUs; SKU-451 skipped stale -> 459 insertedOrUpdated; 3 manual edits skipped (SKU-005, SKU-411, SKU-420)
    expect(stats.skippedStaleRows).toBe(1);
    expect(stats.skippedManualOverrides).toBe(3);
    expect(stats.insertedOrUpdated).toBe(459);

    // Inspect exact execution phase ordering in logs:
    // Phase 1a (discovery selects, forUpdate=false)
    //   -> Phase 1b (insert onConflictDoNothing across all chunks)
    //   -> Phase 2 (select FOR UPDATE across all sorted chunks)
    //   -> Phase 3 (insert onConflictDoUpdate across all sorted chunks)
    //   -> attribute_edit_history inserts
    const masterOps = state.logs.filter((l) => l.table === "master_products");
    const firstNothingIdx = masterOps.findIndex(
      (l) => l.kind === "insert" && l.onConflictKind === "nothing"
    );
    const lastNothingIdx = masterOps.findLastIndex(
      (l) => l.kind === "insert" && l.onConflictKind === "nothing"
    );
    const firstForUpdateIdx = masterOps.findIndex(
      (l) => l.kind === "select" && l.forUpdate === true
    );
    const lastForUpdateIdx = masterOps.findLastIndex(
      (l) => l.kind === "select" && l.forUpdate === true
    );
    const firstDoUpdateIdx = masterOps.findIndex(
      (l) => l.kind === "insert" && l.onConflictKind === "update"
    );

    expect(firstNothingIdx).toBeGreaterThan(-1);
    expect(firstForUpdateIdx).toBeGreaterThan(lastNothingIdx);
    expect(firstDoUpdateIdx).toBeGreaterThan(lastForUpdateIdx);

    // Zero FOR UPDATE operations interleaved inside Pass 1 (before lastMissingInsert)
    const anyForUpdateBeforeAllMissingInserts = masterOps
      .slice(0, lastNothingIdx)
      .some((l) => l.kind === "select" && l.forUpdate === true);
    expect(anyForUpdateBeforeAllMissingInserts).toBe(false);

    // Verify FOR UPDATE spans all 460 SKUs strictly in ascending sorted chunk order (400 then 60)
    const lockSelects = masterOps.filter((l) => l.kind === "select" && l.forUpdate === true);
    expect(lockSelects).toHaveLength(2);
    expect(lockSelects[0].params).toHaveLength(400);
    expect(lockSelects[0].params?.[0]).toBe("SKU-001");
    expect(lockSelects[0].params?.[399]).toBe("SKU-400");
    expect(lockSelects[1].params).toHaveLength(60);
    expect(lockSelects[1].params?.[0]).toBe("SKU-401");
    expect(lockSelects[1].params?.[59]).toBe("SKU-460");

    // Missing SKUs inserted in Pass 1b stay at rowVersion 1; raced SKUs & existing SKUs bump cleanly
    const snapshot = state.commitSnapshots().products;
    expect(snapshot.get("SKU-010")?.rowVersion).toBe(1); // Created in Pass 1b -> NOT double-updated in Pass 3
    expect(snapshot.get("SKU-015")?.rowVersion).toBe(1);
    expect(snapshot.get("SKU-460")?.rowVersion).toBe(1);

    // Raced Chunk 1 & Chunk 2 SKUs were locked in Pass 2 & updated safely preserving manual edits
    expect(snapshot.get("SKU-005")?.cmlNumber).toBe("PEER-005-CML");
    expect(snapshot.get("SKU-005")?.isStandard).toBe("IS-NEW-5");
    expect(snapshot.get("SKU-005")?.rowVersion).toBe(2);

    expect(snapshot.get("SKU-420")?.cmlNumber).toBe("PEER-420-CML");
    expect(snapshot.get("SKU-420")?.isStandard).toBe("IS-NEW-420");
    expect(snapshot.get("SKU-420")?.rowVersion).toBe(2);

    expect(snapshot.get("SKU-411")?.cmlNumber).toBe("MANUAL-411-CML");
    expect(snapshot.get("SKU-411")?.rowVersion).toBe(3);

    expect(snapshot.get("SKU-451")?.name).toBe("Newer Committed 451");
    expect(snapshot.get("SKU-451")?.rowVersion).toBe(7);
  });
});
