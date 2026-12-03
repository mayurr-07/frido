import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName, type Table } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  EXISTING_TRUNCATE_SQL,
  SEED_AFFECTED_TABLES,
  runFullWorkspaceSeed,
} from "@/db/seed";
import { runSeedMasterProducts } from "@/server/seed/seedMasterProducts";
import {
  assertSafeSeedGuard,
  resolveSeedConnection,
  verifySeedDatabaseIdentity,
} from "@/server/seed/seedGuard";
import type { DbLike } from "@/server/dbLocks";

const pgDialect = new PgDialect();

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "frido-seed-guard-"));
}

function makeMasterRow(overrides: Record<string, unknown> = {}) {
  const baseDate = new Date("2026-12-01T10:00:00Z");
  return {
    id: "99999999-9999-4999-8999-999999999999",
    productCode: "FR-A",
    name: "Old Name",
    scanIdentifier: "8901",
    categoryCode: "CAT",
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
    type: "simple",
    catalogCategory: "Cushions",
    cmlNumber: "MANUAL-CML-99",
    isStandard: "MANUAL-IS",
    complianceType: "MANUAL-TYPE",
    complianceYear: "2026",
    complianceCategory: "MANUAL-CAT",
    manualEditedFields: ["cmlNumber", "isStandard"],
    rawData: {},
    isValid: true,
    validationIssues: [] as string[],
    importedFromBatchId: null,
    updatedBy: null,
    rowVersion: 2,
    dimensionUnitSource: "legacy_unverified",
    lengthUnitSource: "legacy_unverified",
    widthUnitSource: "legacy_unverified",
    heightUnitSource: "legacy_unverified",
    dimensionMigrationVersion: 0,
    dimensionPreMigration: null,
    updatedAt: baseDate,
    lastSyncedAt: new Date("2026-12-02T10:00:00Z"),
    createdAt: baseDate,
    ...overrides,
  };
}

describe("Phase 2B Stage 2B-4 — Seed Safety & Initialization Protection (Mocked Tests)", () => {
  const tempDirs: string[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  describe("1. Environment, Target Host, Env-Precedence & Identity Guards", () => {
    it("unconditionally blocks NODE_ENV, APP_ENV, and VERCEL_ENV when set to production", () => {
      const localUrl = "postgresql://postgres:secretpw@localhost:5432/frido_dev";

      expect(() =>
        assertSafeSeedGuard({
          scriptName: "seed.ts",
          requiredFlag: "--confirm-seed",
          argv: ["--confirm-seed"],
          env: { NODE_ENV: "production", DATABASE_URL: localUrl },
        })
      ).toThrow(/NODE_ENV="production"/);

      expect(() =>
        assertSafeSeedGuard({
          scriptName: "seed.ts",
          requiredFlag: "--confirm-seed",
          argv: ["--confirm-seed"],
          env: { NODE_ENV: "development", APP_ENV: "production", DATABASE_URL: localUrl },
        })
      ).toThrow(/APP_ENV="production"/);

      expect(() =>
        assertSafeSeedGuard({
          scriptName: "seed.ts",
          requiredFlag: "--confirm-seed",
          argv: ["--confirm-seed"],
          env: { NODE_ENV: "development", VERCEL_ENV: "production", DATABASE_URL: localUrl },
        })
      ).toThrow(/VERCEL_ENV="production"/);
    });

    it("blocks remote database hosts by default and does not let NODE_ENV=development bypass host checks", () => {
      const remoteUrl = "postgresql://user:supersecret@ep-cloud-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require";

      let caughtMessage = "";
      try {
        assertSafeSeedGuard({
          scriptName: "seed.ts",
          requiredFlag: "--confirm-seed",
          argv: ["--confirm-seed"],
          env: { NODE_ENV: "development", DATABASE_URL: remoteUrl },
        });
      } catch (err) {
        caughtMessage = err instanceof Error ? err.message : String(err);
      }

      expect(caughtMessage).toContain("Refusing to seed non-local database host");
      expect(caughtMessage).not.toContain("supersecret");
      expect(caughtMessage).not.toContain("postgresql://");
    });

    it("prevents .env.local from silently overriding an explicit --env-file, SEED_DATABASE_URL, or STAGING_DATABASE_URL", () => {
      const dir = makeTempDir();
      tempDirs.push(dir);
      fs.writeFileSync(
        path.join(dir, ".env.local"),
        "DATABASE_URL=postgresql://postgres:localpw@127.0.0.1:5432/wrong_local_db\n"
      );
      fs.writeFileSync(
        path.join(dir, ".env.explicit"),
        "DATABASE_URL=postgresql://postgres:pw@127.0.0.1:5432/explicit_dev_db\n"
      );
      fs.writeFileSync(path.join(dir, ".env.empty"), "OTHER_KEY=1\n");

      // Explicit --env-file wins over .env.local
      const fromCli = resolveSeedConnection({
        cwd: dir,
        argv: ["--env-file=.env.explicit"],
        env: {},
      });
      expect(fromCli.target.database).toBe("explicit_dev_db");
      expect(fromCli.source).toBe("cli_env_file:.env.explicit");

      // Explicit --env-file missing DATABASE_URL fails closed instead of falling back to .env.local
      expect(() =>
        resolveSeedConnection({
          cwd: dir,
          argv: ["--env-file=.env.empty"],
          env: {},
        })
      ).toThrow(/refusing to fall back to \.env\.local/);

      // SEED_DATABASE_URL wins over .env.local
      const fromSeedEnv = resolveSeedConnection({
        cwd: dir,
        argv: [],
        env: { SEED_DATABASE_URL: "postgresql://postgres:pw@localhost:5432/seed_db" },
      });
      expect(fromSeedEnv.target.database).toBe("seed_db");
      expect(fromSeedEnv.source).toBe("SEED_DATABASE_URL");

      // STAGING_DATABASE_URL present without DATABASE_URL fails closed instead of loading .env.local
      expect(() =>
        resolveSeedConnection({
          cwd: dir,
          argv: [],
          env: { STAGING_DATABASE_URL: "postgresql://u:p@staging.host/neondb" },
        })
      ).toThrow(/refusing silent \.env\.local fallback/);
    });

    it("requires confirmation flags and aborts on database identity mismatch before any writes", async () => {
      expect(() =>
        assertSafeSeedGuard({
          scriptName: "seed.ts",
          requiredFlag: "--confirm-seed",
          argv: [],
          env: { DATABASE_URL: "postgresql://postgres:pw@127.0.0.1:5432/frido_dev" },
        })
      ).toThrow(/--confirm-seed/);

      await expect(
        verifySeedDatabaseIdentity(
          {
            execute: async () => ({
              rows: [{ database_name: "wrong_db", connected_user: "postgres" }],
            }),
          },
          { protocol: "postgresql:", host: "127.0.0.1", port: "5432", database: "frido_dev" }
        )
      ).rejects.toThrow(/identity mismatch/);
    });
  });

  describe("2. Destructive Reset Guards (src/db/seed.ts)", () => {
    it("aborts if SEED_FORCE=1 is set without --confirm-destructive-reset and writes zero statements", async () => {
      const executed: string[] = [];
      const endSpy = vi.fn(async () => {});

      const fakeDb = {
        execute: vi.fn(async (q: unknown) => {
          const text = pgDialect.sqlToQuery(q as Parameters<PgDialect["sqlToQuery"]>[0]).sql;
          executed.push(text);
          if (text.includes("current_database")) {
            return { rows: [{ database_name: "frido_dev", connected_user: "postgres" }] };
          }
          return { rows: [] };
        }),
        select: vi.fn(() => {
          const b = {
            from: () => b,
            where: () => b,
            limit: () => Promise.resolve([{ count: 2 }]),
            then: (res: (v: unknown[]) => unknown) => Promise.resolve([{ count: 2 }]).then(res),
          };
          return b;
        }),
        insert: vi.fn(),
      };

      await expect(
        runFullWorkspaceSeed({
          argv: ["--confirm-seed"],
          env: {
            NODE_ENV: "development",
            DATABASE_URL: "postgresql://postgres:pw@localhost:5432/frido_dev",
            SEED_FORCE: "1",
          },
          dbInstance: fakeDb as never,
          poolInstance: { end: endSpy },
        })
      ).rejects.toThrow(/SEED_FORCE=1 is set without --confirm-destructive-reset/);

      expect(executed.some((s) => s.toUpperCase().includes("TRUNCATE"))).toBe(false);
      expect(fakeDb.insert).not.toHaveBeenCalled();
      expect(endSpy).toHaveBeenCalledTimes(1);
    });

    it("keeps EXISTING_TRUNCATE_SQL unchanged and requires both SEED_FORCE=1 and --confirm-destructive-reset", async () => {
      expect(EXISTING_TRUNCATE_SQL.trim()).toBe(
        `TRUNCATE TABLE audit_events, review_decisions, match_results, imported_products,
      processing_runs, reports, csv_batches, product_family_mappings,
      sticker_references, sticker_documents, sessions, users
    RESTART IDENTITY CASCADE`
      );

      // Aborts safely if DB row count cannot be verified instead of assuming empty
      const unreadableDb = {
        execute: vi.fn(async () => ({
          rows: [{ database_name: "frido_dev", connected_user: "postgres" }],
        })),
        select: vi.fn(() => {
          const b = {
            from: () => b,
            then: (res: (v: unknown[]) => unknown) => Promise.resolve([{}]).then(res),
          };
          return b;
        }),
      };
      const endSpy = vi.fn(async () => {});

      await expect(
        runFullWorkspaceSeed({
          argv: ["--confirm-seed"],
          env: {
            DATABASE_URL: "postgresql://postgres:pw@127.0.0.1:5432/frido_dev",
          },
          dbInstance: unreadableDb as never,
          poolInstance: { end: endSpy },
        })
      ).rejects.toThrow(/Unable to safely determine row count/);
      expect(endSpy).toHaveBeenCalledTimes(1);
    });

    it("queries all 15 affected tables and treats non-primary or transitive CASCADE data as populated", async () => {
      expect(SEED_AFFECTED_TABLES.map(([name]) => name)).toEqual([
        "audit_events",
        "review_decisions",
        "match_results",
        "imported_products",
        "processing_runs",
        "reports",
        "csv_batches",
        "product_family_mappings",
        "sticker_references",
        "sticker_documents",
        "sessions",
        "users",
        "master_products",
        "custom_sticker_templates",
        "attribute_edit_history",
      ]);

      const makeTableCountDb = (overrides: Record<string, unknown>) => {
        const queriedTables: string[] = [];
        const executedSql: string[] = [];
        const endSpy = vi.fn(async () => {});

        const fakeDb = {
          execute: vi.fn(async (q: unknown) => {
            const text = pgDialect.sqlToQuery(q as Parameters<PgDialect["sqlToQuery"]>[0]).sql;
            executedSql.push(text);
            if (text.includes("current_database")) {
              return { rows: [{ database_name: "frido_dev", connected_user: "postgres" }] };
            }
            return { rows: [] };
          }),
          select: vi.fn(() => {
            let tblName = "";
            const b = {
              from(t: Table) {
                tblName = getTableName(t);
                queriedTables.push(tblName);
                return b;
              },
              where: () => b,
              limit: () => Promise.resolve([{ count: tblName in overrides ? overrides[tblName] : 0 }]),
              then: (res: (v: unknown[]) => unknown) => {
                const countVal = tblName in overrides ? overrides[tblName] : 0;
                return Promise.resolve([{ count: countVal }]).then(res);
              },
            };
            return b;
          }),
          insert: vi.fn(() => {
            const b = {
              values: (vals: unknown) => ({
                onConflictDoNothing: () => Promise.resolve([]),
                returning: () =>
                  Promise.resolve(
                    Array.isArray(vals)
                      ? vals.map((row, idx) => ({ id: `id-${idx + 1}`, ...(row as Record<string, unknown>) }))
                      : [{ id: "id-1", ...(vals as Record<string, unknown>) }]
                  ),
                then: (res: (v: unknown[]) => unknown) => Promise.resolve([]).then(res),
              }),
            };
            return b;
          }),
        };

        return { fakeDb, queriedTables, executedSql, endSpy };
      };

      // Case A: Data only in non-primary explicit TRUNCATE table (reports = 3)
      const nonPrimary = makeTableCountDb({ reports: 3 });
      const resNonPrimary = await runFullWorkspaceSeed({
        argv: ["--confirm-seed"],
        env: { DATABASE_URL: "postgresql://postgres:pw@127.0.0.1:5432/frido_dev" },
        dbInstance: nonPrimary.fakeDb as never,
        poolInstance: { end: nonPrimary.endSpy },
      });
      expect(resNonPrimary).toEqual({ skippedBecausePopulated: true, truncated: false });
      expect(nonPrimary.queriedTables).toHaveLength(15);
      expect(nonPrimary.fakeDb.insert).not.toHaveBeenCalled();

      // Case B: Data only in transitive CASCADE table (custom_sticker_templates = 1)
      const cascadeOnly = makeTableCountDb({ custom_sticker_templates: 1 });
      const resCascade = await runFullWorkspaceSeed({
        argv: ["--confirm-seed"],
        env: { DATABASE_URL: "postgresql://postgres:pw@127.0.0.1:5432/frido_dev" },
        dbInstance: cascadeOnly.fakeDb as never,
        poolInstance: { end: cascadeOnly.endSpy },
      });
      expect(resCascade).toEqual({ skippedBecausePopulated: true, truncated: false });
      expect(cascadeOnly.queriedTables).toHaveLength(15);
      expect(cascadeOnly.fakeDb.insert).not.toHaveBeenCalled();

      // Also aborts if --confirm-destructive-reset is passed without SEED_FORCE=1
      await expect(
        runFullWorkspaceSeed({
          argv: ["--confirm-seed", "--confirm-destructive-reset"],
          env: { DATABASE_URL: "postgresql://postgres:pw@127.0.0.1:5432/frido_dev" },
          dbInstance: makeTableCountDb({ attribute_edit_history: 2 }).fakeDb as never,
        })
      ).rejects.toThrow(/--confirm-destructive-reset requires SEED_FORCE=1/);

      // Case C: Unreadable count on 15th table (attribute_edit_history returns null)
      const unreadableLast = makeTableCountDb({ attribute_edit_history: null });
      await expect(
        runFullWorkspaceSeed({
          argv: ["--confirm-seed"],
          env: { DATABASE_URL: "postgresql://postgres:pw@127.0.0.1:5432/frido_dev" },
          dbInstance: unreadableLast.fakeDb as never,
          poolInstance: { end: unreadableLast.endSpy },
        })
      ).rejects.toThrow(/Unable to safely determine row count for "attribute_edit_history"/);
      expect(unreadableLast.endSpy).toHaveBeenCalledTimes(1);

      // Case D: All 15 tables verified empty -> proceeds cleanly without TRUNCATE
      const allEmpty = makeTableCountDb({});
      const resEmpty = await runFullWorkspaceSeed({
        argv: ["--confirm-seed"],
        env: { DATABASE_URL: "postgresql://postgres:pw@localhost:5432/frido_dev" },
        dbInstance: allEmpty.fakeDb as never,
        poolInstance: { end: allEmpty.endSpy },
        createBatchFn: vi.fn(async () => ({ batchCode: "BATCH-SEED", matchCount: 1 })),
        createReportFn: vi.fn(async () => ({} as never)),
        recordReviewFn: vi.fn(async () => ({} as never)),
      });
      expect(resEmpty).toEqual({ skippedBecausePopulated: false, truncated: false });
      expect(allEmpty.queriedTables.slice(0, 15)).toHaveLength(15);
      expect(allEmpty.executedSql.some((s) => s.toUpperCase().includes("TRUNCATE"))).toBe(false);
      expect(allEmpty.endSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe("3. Master Product Seed Safety (src/server/seed/seedMasterProducts.ts)", () => {
    function createSeedMasterMockDb(hooks: {
      sourceRows: Array<Record<string, unknown>>;
      existingProducts: Map<string, ReturnType<typeof makeMasterRow>>;
      failAuditInsert?: boolean;
    }) {
      let committedProducts = new Map(
        Array.from(hooks.existingProducts.entries()).map(([k, v]) => [k, structuredClone(v)])
      );
      const logs: Array<{
        kind: string;
        sql?: string;
        params?: unknown[];
        table?: string;
        forUpdate?: boolean;
        doUpdateSetKeys?: string[];
      }> = [];

      function render(expr: unknown) {
        try {
          return pgDialect.sqlToQuery(expr as Parameters<PgDialect["sqlToQuery"]>[0]);
        } catch {
          return { sql: "", params: [] };
        }
      }

      const db = {
        execute: vi.fn(async (q: unknown) => {
          const r = render(q);
          logs.push({ kind: "root_execute", sql: r.sql });
          if (r.sql.includes("current_database")) {
            return { rows: [{ database_name: "frido_dev", connected_user: "postgres" }] };
          }
          return { rows: [] };
        }),
        transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
          logs.push({ kind: "begin" });
          const staged = new Map(
            Array.from(committedProducts.entries()).map(([k, v]) => [k, structuredClone(v)])
          );

          const tx = {
            execute: vi.fn(async (q: unknown) => {
              const r = render(q);
              logs.push({ kind: "tx_execute", sql: r.sql, params: r.params });
              if (r.sql.includes("imported_products")) {
                return { rows: hooks.sourceRows };
              }
              return { rows: [] };
            }),
            select: vi.fn(() => {
              const st = { table: "", whereExpr: null as unknown, orderExpr: [] as unknown[], forUpdate: false };
              const b = {
                from(t: Table) {
                  st.table = getTableName(t);
                  return b;
                },
                where(e: unknown) {
                  st.whereExpr = e;
                  return b;
                },
                orderBy(...e: unknown[]) {
                  st.orderExpr = e;
                  return b;
                },
                for(m: string) {
                  if (m === "update") st.forUpdate = true;
                  return b;
                },
                then(res: (v: unknown[]) => unknown) {
                  const w = render(st.whereExpr);
                  logs.push({ kind: "select", table: st.table, forUpdate: st.forUpdate, params: w.params });
                  const req = new Set(w.params.map(String));
                  const matched = Array.from(staged.values())
                    .filter((p) => req.has(p.productCode))
                    .sort((a, b2) => (a.productCode < b2.productCode ? -1 : 1));
                  return Promise.resolve(matched).then(res);
                },
              };
              return b;
            }),
            insert: vi.fn((t: Table) => {
              const table = getTableName(t);
              let vals: unknown;
              let conflictMode: "nothing" | "update" | undefined;
              let setKeys: string[] = [];
              const b = {
                values(v: unknown) {
                  vals = v;
                  return b;
                },
                onConflictDoNothing() {
                  conflictMode = "nothing";
                  return b;
                },
                onConflictDoUpdate(cfg: { set: Record<string, unknown> }) {
                  conflictMode = "update";
                  setKeys = Object.keys(cfg.set);
                  return b;
                },
                returning() {
                  return b;
                },
                then(res: (v: unknown[]) => unknown, rej?: (e: unknown) => unknown) {
                  logs.push({ kind: "insert", table, doUpdateSetKeys: setKeys });
                  if (table === "audit_events" && hooks.failAuditInsert) {
                    return Promise.reject(new Error("Simulated audit error")).then(res, rej);
                  }
                  const arr = (Array.isArray(vals) ? vals : [vals]) as Array<Record<string, unknown>>;
                  if (table === "master_products" && conflictMode === "nothing") {
                    const out: Array<{ productCode: string }> = [];
                    for (const r of arr) {
                      const code = String(r.productCode);
                      if (!staged.has(code)) {
                        staged.set(code, makeMasterRow({ ...r, productCode: code }));
                        out.push({ productCode: code });
                      }
                    }
                    return Promise.resolve(out).then(res);
                  }
                  if (table === "master_products" && conflictMode === "update") {
                    const out: Array<{ productCode: string }> = [];
                    for (const r of arr) {
                      const code = String(r.productCode);
                      const cur = staged.get(code);
                      if (cur && cur.rowVersion === r.rowVersion) {
                        staged.set(code, {
                          ...cur,
                          ...r,
                          cmlNumber: cur.cmlNumber,
                          isStandard: cur.isStandard,
                          complianceType: cur.complianceType,
                          complianceYear: cur.complianceYear,
                          complianceCategory: cur.complianceCategory,
                          manualEditedFields: cur.manualEditedFields,
                          rowVersion: cur.rowVersion + 1,
                        });
                        out.push({ productCode: code });
                      }
                    }
                    return Promise.resolve(out).then(res);
                  }
                  return Promise.resolve([]).then(res);
                },
              };
              return b;
            }),
          };

          try {
            const out = await cb(tx);
            committedProducts = staged;
            logs.push({ kind: "commit" });
            return out;
          } catch (err) {
            logs.push({ kind: "rollback" });
            throw err;
          }
        }),
      };

      return { db, logs, getCommitted: () => committedProducts };
    }

    it("restricts source SQL to csv_import_row, uses sorted Tier 6 FOR UPDATE, skips stale rows, preserves compliance fields, and bumps rowVersion", async () => {
      const endSpy = vi.fn(async () => {});
      const state = createSeedMasterMockDb({
        existingProducts: new Map([
          ["FR-A", makeMasterRow({ productCode: "FR-A", rowVersion: 2, lastSyncedAt: new Date("2026-12-02T00:00:00Z") })],
          ["FR-STALE", makeMasterRow({ productCode: "FR-STALE", name: "Keep Newer Name", rowVersion: 5, lastSyncedAt: new Date("2026-12-03T10:00:00Z") })],
        ]),
        sourceRows: [
          {
            id: "ip-z",
            product_code: "FR-Z",
            name: "New Z",
            batch_id: "b1",
            is_valid: true,
            validation_issues: [],
            raw_data: {},
            source_uploaded_at: new Date("2026-12-03T01:00:00Z"),
          },
          {
            id: "ip-stale",
            product_code: "FR-STALE",
            name: "Old Stale Name",
            batch_id: "b1",
            is_valid: true,
            validation_issues: [],
            raw_data: {},
            source_uploaded_at: new Date("2026-12-01T00:00:00Z"),
          },
          {
            id: "ip-a",
            product_code: "FR-A",
            name: "Updated Official A",
            batch_id: "b2",
            is_valid: true,
            validation_issues: [],
            raw_data: {},
            source_uploaded_at: new Date("2026-12-03T01:00:00Z"),
          },
        ],
      });

      const res = await runSeedMasterProducts({
        argv: ["--confirm-seed-products"],
        env: {
          NODE_ENV: "development",
          DATABASE_URL: "postgresql://postgres:pw@localhost:5432/frido_dev",
        },
        dbInstance: state.db as unknown as typeof import("@/db").db & DbLike,
        poolInstance: { end: endSpy },
      });

      expect(res).toEqual({ upserted: 2, inserted: 1, updated: 1, skippedStale: 1 });
      expect(endSpy).toHaveBeenCalledTimes(1);

      const fetchSql = state.logs.find((l) => l.kind === "tx_execute" && l.sql?.includes("imported_products"));
      expect(fetchSql?.sql).toContain("ip.row_kind = 'csv_import_row'");
      expect(fetchSql?.sql).toContain("cb.batch_type = 'csv_import'");

      const lockSelect = state.logs.find((l) => l.kind === "select" && l.table === "master_products" && l.forUpdate);
      expect(lockSelect?.params).toEqual(["FR-A", "FR-STALE", "FR-Z"]);

      const doUpdateLog = state.logs.find((l) => l.kind === "insert" && (l.doUpdateSetKeys?.length ?? 0) > 0);
      expect(doUpdateLog?.doUpdateSetKeys).toContain("rowVersion");
      expect(doUpdateLog?.doUpdateSetKeys).not.toContain("cmlNumber");
      expect(doUpdateLog?.doUpdateSetKeys).not.toContain("manualEditedFields");

      const committed = state.getCommitted();
      expect(committed.get("FR-A")?.name).toBe("Updated Official A");
      expect(committed.get("FR-A")?.rowVersion).toBe(3);
      expect(committed.get("FR-A")?.cmlNumber).toBe("MANUAL-CML-99");
      expect(committed.get("FR-STALE")?.name).toBe("Keep Newer Name");
      expect(committed.get("FR-STALE")?.rowVersion).toBe(5);
      expect(committed.get("FR-Z")?.rowVersion).toBe(1);
    });

    it("rolls back complete transaction and cleans up pool on mid-run failure", async () => {
      const endSpy = vi.fn(async () => {});
      const state = createSeedMasterMockDb({
        existingProducts: new Map([
          ["FR-A", makeMasterRow({ productCode: "FR-A", name: "Original A", rowVersion: 1, lastSyncedAt: new Date("2026-12-01T00:00:00Z") })],
        ]),
        sourceRows: [
          {
            id: "ip-a",
            product_code: "FR-A",
            name: "Should Rollback",
            batch_id: "b1",
            is_valid: true,
            validation_issues: [],
            raw_data: {},
            source_uploaded_at: new Date("2026-12-03T01:00:00Z"),
          },
        ],
        failAuditInsert: true,
      });

      await expect(
        runSeedMasterProducts({
          argv: ["--confirm-seed-products"],
          env: {
            DATABASE_URL: "postgresql://postgres:pw@127.0.0.1:5432/frido_dev",
          },
          dbInstance: state.db as unknown as typeof import("@/db").db & DbLike,
          poolInstance: { end: endSpy },
        })
      ).rejects.toThrow("Simulated audit error");

      expect(state.getCommitted().get("FR-A")?.name).toBe("Original A");
      expect(state.getCommitted().get("FR-A")?.rowVersion).toBe(1);
      expect(state.logs.some((l) => l.kind === "rollback")).toBe(true);
      expect(state.logs.some((l) => l.kind === "commit")).toBe(false);
      expect(endSpy).toHaveBeenCalledTimes(1);
    });
  });
});
