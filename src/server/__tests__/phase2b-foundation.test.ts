import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import {
  csvBatches,
  importedProducts,
  masterProducts,
  reports,
  stickerDocuments,
  stickerReferences,
} from "@/db/schema";
import { batchColumns } from "@/server/repository";
import {
  acquireDocHashLock19403,
  acquireStickerIdentifierLocks19402,
  assertStickerLockCoverage,
  assertValidUuid,
  formatApplicationName,
  lockCsvBatchesForUpdate,
  lockMatchResultsForUpdate,
  lockStickerDocumentsForUpdate,
  lockStickerReferencesForUpdate,
  M1A_EXPECTED_COLUMNS,
  mapPgErrorToApiError,
  runWithBoundedLockRetry,
  withAppTransaction,
  type DbLike,
  type TxExecutor,
} from "@/server/dbLocks";
import { ApiError } from "@/server/errors";

const pgDialect = new PgDialect();

function renderSql(query: Parameters<TxExecutor["execute"]>[0]): { sql: string; params: unknown[] } {
  return pgDialect.sqlToQuery(query as Parameters<PgDialect["sqlToQuery"]>[0]);
}

describe("Phase 2B Stage 1 — Schema Parity, Advisory Locks, Retry & Health Foundation", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("matches all 24 M1-A DDL columns, 5 CHECK constraints, FKs, and batchColumns without premature M3-B index", () => {
    const ddlSql = fs.readFileSync(
      path.resolve(process.cwd(), "sql/remediation/01_M1-A_ddl.sql"),
      "utf8"
    );

    const tableMap = new Map<string, ReturnType<typeof getTableConfig>>([
      ["master_products", getTableConfig(masterProducts)],
      ["sticker_documents", getTableConfig(stickerDocuments)],
      ["sticker_references", getTableConfig(stickerReferences)],
      ["csv_batches", getTableConfig(csvBatches)],
      ["imported_products", getTableConfig(importedProducts)],
      ["reports", getTableConfig(reports)],
    ]);

    expect(M1A_EXPECTED_COLUMNS).toHaveLength(24);
    const expectedSpecs: Record<
      string,
      { dataType: string; notNull: boolean; hasDefault: boolean; defaultVal?: unknown }
    > = {
      "master_products.row_version": { dataType: "number", notNull: true, hasDefault: true, defaultVal: 1 },
      "master_products.dimension_unit_source": { dataType: "string", notNull: true, hasDefault: true, defaultVal: "legacy_unverified" },
      "master_products.length_unit_source": { dataType: "string", notNull: true, hasDefault: true, defaultVal: "legacy_unverified" },
      "master_products.width_unit_source": { dataType: "string", notNull: true, hasDefault: true, defaultVal: "legacy_unverified" },
      "master_products.height_unit_source": { dataType: "string", notNull: true, hasDefault: true, defaultVal: "legacy_unverified" },
      "master_products.dimension_migration_version": { dataType: "number", notNull: true, hasDefault: true, defaultVal: 0 },
      "master_products.dimension_pre_migration": { dataType: "json", notNull: false, hasDefault: false },
      "sticker_documents.superseded_by_document_id": { dataType: "string", notNull: false, hasDefault: false },
      "sticker_references.status": { dataType: "string", notNull: true, hasDefault: true, defaultVal: "active" },
      "sticker_references.archived_reason": { dataType: "string", notNull: false, hasDefault: false },
      "sticker_references.archived_at": { dataType: "date", notNull: false, hasDefault: false },
      "sticker_references.archived_by": { dataType: "string", notNull: false, hasDefault: false },
      "csv_batches.batch_type": { dataType: "string", notNull: true, hasDefault: true, defaultVal: "csv_import" },
      "imported_products.row_kind": { dataType: "string", notNull: true, hasDefault: true, defaultVal: "csv_import_row" },
      "reports.status": { dataType: "string", notNull: true, hasDefault: true, defaultVal: "ready" },
      "reports.r2_key": { dataType: "string", notNull: false, hasDefault: false },
      "reports.file_size": { dataType: "number", notNull: false, hasDefault: false },
      "reports.job_id": { dataType: "string", notNull: false, hasDefault: false },
      "reports.attempt_count": { dataType: "number", notNull: true, hasDefault: true, defaultVal: 0 },
      "reports.max_attempts": { dataType: "number", notNull: true, hasDefault: true, defaultVal: 3 },
      "reports.worker_lease_id": { dataType: "string", notNull: false, hasDefault: false },
      "reports.locked_at": { dataType: "date", notNull: false, hasDefault: false },
      "reports.error_message": { dataType: "string", notNull: false, hasDefault: false },
      "reports.completed_at": { dataType: "date", notNull: false, hasDefault: false },
    };

    for (const [tableName, colName] of M1A_EXPECTED_COLUMNS) {
      expect(ddlSql).toContain(colName);
      const cfg = tableMap.get(tableName);
      expect(cfg, `Missing Drizzle table config for ${tableName}`).toBeDefined();
      const col = cfg!.columns.find((c) => c.name === colName);
      expect(col, `Missing column ${tableName}.${colName} in src/db/schema.ts`).toBeDefined();
      const spec = expectedSpecs[`${tableName}.${colName}`];
      expect(spec).toBeDefined();
      expect(col!.dataType).toBe(spec.dataType);
      expect(col!.notNull).toBe(spec.notNull);
      expect(col!.hasDefault).toBe(spec.hasDefault);
      if (spec.hasDefault) {
        expect(col!.default).toBe(spec.defaultVal);
      }
    }

    // FK parity for new FKs
    const docFkCols = tableMap
      .get("sticker_documents")!
      .foreignKeys.map((fk) => ({ cols: fk.reference().columns.map((c) => c.name), foreignTable: fk.reference().foreignTable }));
    expect(
      docFkCols.some(
        (fk) => fk.cols.includes("superseded_by_document_id") && getTableConfig(fk.foreignTable).name === "sticker_documents"
      )
    ).toBe(true);
    const refFkCols = tableMap
      .get("sticker_references")!
      .foreignKeys.map((fk) => ({ cols: fk.reference().columns.map((c) => c.name), foreignTable: fk.reference().foreignTable }));
    expect(
      refFkCols.some(
        (fk) => fk.cols.includes("archived_by") && getTableConfig(fk.foreignTable).name === "users"
      )
    ).toBe(true);

    // Exact CHECK constraint parity
    expect(tableMap.get("sticker_documents")!.checks.map((c) => c.name)).toContain(
      "sticker_docs_no_self_supersede_check"
    );
    expect(tableMap.get("sticker_references")!.checks.map((c) => c.name)).toContain(
      "sticker_references_status_check"
    );
    expect(tableMap.get("csv_batches")!.checks.map((c) => c.name)).toContain(
      "csv_batches_batch_type_check"
    );
    expect(tableMap.get("imported_products")!.checks.map((c) => c.name)).toContain(
      "imported_products_row_kind_check"
    );
    expect(tableMap.get("reports")!.checks.map((c) => c.name)).toContain(
      "reports_status_check"
    );

    // Must NOT assume M3-B unique index exists prior to M3 -> M3-B
    expect(
      tableMap
        .get("sticker_references")!
        .indexes.some((idx) => idx.config.name === "sticker_refs_active_identifier_upper_unique")
    ).toBe(false);

    // batchColumns includes batchType
    expect(batchColumns.batchType).toBe(csvBatches.batchType);
  });

  it("sets transaction timeouts and bounded application_name, and acquires sorted 19402 / 19403 locks", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const fakeTx = {
      execute: vi.fn(async (q: Parameters<TxExecutor["execute"]>[0]) => {
        executed.push(renderSql(q));
        return { rows: [] };
      }),
    } as unknown as TxExecutor;

    const fakeDb: DbLike = {
      transaction: vi.fn(async (cb) => cb(fakeTx)),
    };

    const result = await withAppTransaction(
      { op: "sticker_patch", dbInstance: fakeDb },
      async (tx) => {
        await acquireDocHashLock19403(tx, "ABCDEF");
        const locked = await acquireStickerIdentifierLocks19402(tx, [
          " fr-wpnc-0626 ",
          "FR-CHTC-0626",
          "FR-WPNC-0626",
        ]);
        expect(locked).toEqual(["FR-CHTC-0626", "FR-WPNC-0626"]);
        return "ok";
      }
    );

    expect(result).toBe("ok");
    expect(executed[0].sql).toContain("SET LOCAL statement_timeout = 5000");
    expect(executed[1].sql).toContain("SET LOCAL lock_timeout = 5000");
    expect(executed[2].sql).toContain("pg_catalog.set_config('application_name'");
    expect(executed[2].params[0]).toMatch(/^frido:[a-z0-9._-]+:[a-zA-Z0-9._-]+:sticker_patch$/);
    expect(executed[3].sql).toContain("pg_catalog.pg_advisory_xact_lock($1, pg_catalog.hashtext($2))");
    expect(executed[3].params).toEqual([19403, "abcdef"]);
    expect(executed[4].sql).toContain("pg_catalog.pg_advisory_xact_lock($1, pg_catalog.hashtext(k.gid))");
    expect(executed[4].sql).toContain("ORDER BY pg_catalog.hashtext(k.gid) ASC, k.gid ASC");
    expect(executed[4].params).toEqual([19402, "FR-CHTC-0626", "FR-WPNC-0626"]);

    expect(formatApplicationName("A".repeat(80)).length).toBeLessThanOrEqual(63);
    expect(() => assertValidUuid("not-a-uuid", "match ID")).toThrow(ApiError);
  });

  it("retries identifier drift outside rolled-back transactions up to MAX_LOCK_ATTEMPTS and never retries inside aborted tx", async () => {
    let txCounter = 0;
    const txExecLogs: number[][] = [];

    const mockDb: DbLike = {
      transaction: vi.fn(async (cb) => {
        const currentTx = ++txCounter;
        const queriesOnThisTx: number[] = [];
        txExecLogs.push(queriesOnThisTx);
        const tx = {
          execute: vi.fn(async () => {
            queriesOnThisTx.push(currentTx);
            return { rows: [] };
          }),
        } as unknown as TxExecutor;
        return cb(tx);
      }),
    };

    const okAfterRetry = await runWithBoundedLockRetry(
      { op: "patch_test", dbInstance: mockDb, sleepFn: async () => {} },
      async (_tx, attempt) => {
        if (attempt === 1) {
          assertStickerLockCoverage(["FR-A"], ["FR-A", "FR-B"]);
        }
        return `committed-on-attempt-${attempt}`;
      }
    );

    expect(okAfterRetry).toBe("committed-on-attempt-2");
    expect(txCounter).toBe(2);
    expect(txExecLogs).toHaveLength(2);

    // Exhaustion after 3 consecutive drifts -> 409 Conflict
    txCounter = 0;
    await expect(
      runWithBoundedLockRetry(
        { op: "patch_exhaust", dbInstance: mockDb, maxAttempts: 3, sleepFn: async () => {} },
        async () => {
          assertStickerLockCoverage(["FR-A"], ["FR-Z"]);
        }
      )
    ).rejects.toMatchObject({
      status: 409,
      details: { code: "LOCK_COVERAGE_RETRY_EXHAUSTED", attempts: 3 },
    });
    expect(txCounter).toBe(3);
  });

  it("maps SQLSTATE 23505, 40P01, 55P03, and 57014 deterministically without blindly retrying non-deadlock errors", async () => {
    const wrappedErr = (code: string, constraint?: string) =>
      Object.assign(new Error("DrizzleQueryError"), {
        cause: Object.assign(new Error("pg error"), { code, constraint }),
      });

    expect(mapPgErrorToApiError(wrappedErr("23505", "sticker_docs_content_hash_unique"))).toMatchObject({
      status: 409,
      details: { code: "DUPLICATE_CONTENT_HASH" },
    });
    expect(mapPgErrorToApiError(wrappedErr("23505", "imported_products_valid_csv_sku_unique"))).toMatchObject({
      status: 409,
      details: { code: "DUPLICATE_CSV_SKU" },
    });
    expect(
      mapPgErrorToApiError(wrappedErr("23505", "sticker_refs_active_identifier_upper_unique"))
    ).toMatchObject({
      status: 409,
      details: { code: "DUPLICATE_ACTIVE_STICKER_IDENTIFIER" },
    });
    expect(mapPgErrorToApiError(wrappedErr("55P03"))).toMatchObject({
      status: 409,
      details: { code: "LOCK_TIMEOUT" },
    });
    expect(mapPgErrorToApiError(wrappedErr("57014"))).toMatchObject({
      status: 504,
      details: { code: "STATEMENT_TIMEOUT" },
    });

    // 23505 / 55P03 / 57014 execute only 1 tx (zero retries)
    for (const code of ["23505", "55P03", "57014"]) {
      let calls = 0;
      const singleFailDb: DbLike = {
        transaction: vi.fn(async () => {
          calls++;
          throw wrappedErr(code, "imported_products_valid_csv_sku_unique");
        }),
      };
      await expect(
        runWithBoundedLockRetry(
          { op: "no_retry", dbInstance: singleFailDb, sleepFn: async () => {} },
          async () => {}
        )
      ).rejects.toThrow(ApiError);
      expect(calls).toBe(1);
    }

    // 40P01 retries up to 3 when allowed, or fails after 1 if allowDeadlockRetry=false
    let deadlockCalls = 0;
    const deadlockDb: DbLike = {
      transaction: vi.fn(async () => {
        deadlockCalls++;
        throw wrappedErr("40P01");
      }),
    };
    await expect(
      runWithBoundedLockRetry(
        { op: "dl_retry", dbInstance: deadlockDb, sleepFn: async () => {} },
        async () => {}
      )
    ).rejects.toMatchObject({ status: 409, details: { code: "DEADLOCK_RETRY_EXHAUSTED" } });
    expect(deadlockCalls).toBe(3);

    deadlockCalls = 0;
    await expect(
      runWithBoundedLockRetry(
        { op: "dl_no_retry", dbInstance: deadlockDb, allowDeadlockRetry: false, sleepFn: async () => {} },
        async () => {}
      )
    ).rejects.toMatchObject({ status: 409, details: { code: "DEADLOCK_RETRY_EXHAUSTED" } });
    expect(deadlockCalls).toBe(1);
  });

  it("/api/health reports non-secret schemaReady, env, gitSha, and dbPoolType telemetry", async () => {
    const executeSpy = vi.fn();
    vi.doMock("@/db", () => ({
      db: { execute: executeSpy },
    }));

    const prevDbUrl = process.env.DATABASE_URL;
    const prevEnv = process.env.APP_ENV;
    const prevSha = process.env.APP_GIT_SHA;

    try {
      process.env.DATABASE_URL = "postgresql://user:supersecret@ep-demo-pooler.ap-southeast-1.aws.neon.tech/neondb";
      process.env.APP_ENV = "staging";
      process.env.APP_GIT_SHA = "8e5633cfd68a197b";

      vi.resetModules();
      const { GET } = await import("@/app/api/health/route");

      executeSpy
        .mockResolvedValueOnce({ rows: [{ "?column?": 1 }] })
        .mockResolvedValueOnce({ rows: [{ present_count: 24 }] });

      const resReady = await GET();
      expect(resReady.status).toBe(200);
      const bodyReady = (await resReady.json()) as Record<string, unknown>;
      expect(bodyReady).toMatchObject({
        ok: true,
        database: "connected",
        env: "staging",
        gitSha: "8e5633cfd68a197b",
        schemaReady: true,
        m1aColumnsPresent: 24,
        m1aColumnsExpected: 24,
        dbPoolType: "neon_pooler",
      });
      expect(JSON.stringify(bodyReady)).not.toContain("supersecret");
      expect(JSON.stringify(bodyReady)).not.toContain("ep-demo-pooler");

      executeSpy
        .mockResolvedValueOnce({ rows: [{ "?column?": 1 }] })
        .mockResolvedValueOnce({ rows: [{ present_count: 0 }] });

      const resUnmigrated = await GET();
      const bodyUnmigrated = (await resUnmigrated.json()) as Record<string, unknown>;
      expect(bodyUnmigrated.schemaReady).toBe(false);
      expect(bodyUnmigrated.m1aColumnsPresent).toBe(0);
    } finally {
      process.env.DATABASE_URL = prevDbUrl;
      process.env.APP_ENV = prevEnv;
      process.env.APP_GIT_SHA = prevSha;
      vi.doUnmock("@/db");
    }
  });

  it("emits exact Tier 0-5 FOR UPDATE SQL with single tx boundary and rolls back & maps PG errors directly in withAppTransaction", async () => {
    const wireLog: Array<{ sql: string; values?: unknown[] }> = [];
    let failOnNextSelect = false;
    let failCode = "23505";
    let failConstraint: string | undefined = "sticker_docs_content_hash_unique";

    const fakeClient = {
      query: vi.fn(async (arg: string | { text: string; values?: unknown[] }, values?: unknown[]) => {
        const text = typeof arg === "string" ? arg : arg.text;
        const vals = values ?? (typeof arg === "string" ? undefined : arg.values);
        wireLog.push({ sql: text, values: vals });
        if (failOnNextSelect && text.toLowerCase().includes("sticker_documents")) {
          throw Object.assign(new Error("unique violation"), {
            code: failCode,
            constraint: failConstraint,
          });
        }
        return { rows: [], fields: [], command: "SELECT", rowCount: 0 };
      }),
      release: vi.fn(),
    };

    const mockDrizzleDb = drizzle(fakeClient as never);

    // 1. Happy path through Tier 0 -> 1 -> 2 -> 3 -> 4 -> 5
    await withAppTransaction(
      { op: "tier_verify", dbInstance: mockDrizzleDb as unknown as DbLike },
      async (tx) => {
        await acquireDocHashLock19403(tx, "  AABBCC  ");
        await acquireStickerIdentifierLocks19402(tx, ["fr-wpnc-0626", "FR-CHTC-0626"]);
        await lockStickerDocumentsForUpdate(tx, "  AABBCC ");
        await lockStickerReferencesForUpdate(tx, {
          ids: ["11111111-1111-4111-8111-111111111111", "11111111-1111-4111-8111-111111111111"],
          identifiers: ["fr-chtc-0626"],
          documentId: "22222222-2222-4222-8222-222222222222",
        });
        await lockMatchResultsForUpdate(tx, [
          "33333333-3333-4333-8333-333333333333",
          "33333333-3333-4333-8333-333333333333",
        ]);
        await lockCsvBatchesForUpdate(tx, ["44444444-4444-4444-8444-444444444444"]);
      }
    );

    const beginCount = wireLog.filter((w) => w.sql.trim().toUpperCase() === "BEGIN").length;
    const commitCount = wireLog.filter((w) => w.sql.trim().toUpperCase() === "COMMIT").length;
    const savepointCount = wireLog.filter((w) => w.sql.toUpperCase().includes("SAVEPOINT")).length;
    expect(beginCount).toBe(1);
    expect(commitCount).toBe(1);
    expect(savepointCount).toBe(0);

    expect(wireLog[1].sql).toBe("SET LOCAL statement_timeout = 5000");
    expect(wireLog[2].sql).toBe("SET LOCAL lock_timeout = 5000");
    expect(wireLog[3].sql).toContain("pg_catalog.set_config('application_name', $1, true)");

    const tier2 = wireLog.find((w) => w.sql.includes('"sticker_documents"'));
    expect(tier2?.sql).toContain('"superseded_by_document_id" is null');
    expect(tier2?.sql).toMatch(/order by "sticker_documents"\."id" asc for update$/);
    expect(tier2?.values).toEqual(["aabbcc"]);

    const tier3 = wireLog.find((w) => w.sql.includes('"sticker_references"'));
    expect(tier3?.sql).toContain('upper(pg_catalog.btrim("sticker_references"."sticker_identifier"))');
    expect(tier3?.sql).toMatch(/order by "sticker_references"\."id" asc for update$/);
    expect(tier3?.values).toEqual([
      "11111111-1111-4111-8111-111111111111",
      "FR-CHTC-0626",
      "22222222-2222-4222-8222-222222222222",
    ]);

    const tier4 = wireLog.find((w) => w.sql.includes('"match_results"'));
    expect(tier4?.sql).toMatch(/order by "match_results"\."id" asc for update$/);
    expect(tier4?.values).toEqual(["33333333-3333-4333-8333-333333333333"]);

    const tier5 = wireLog.find((w) => w.sql.includes('"csv_batches"'));
    expect(tier5?.sql).toMatch(/order by "csv_batches"\."id" asc for update$/);
    expect(tier5?.values).toEqual(["44444444-4444-4444-8444-444444444444"]);

    // 2. Direct withAppTransaction() failure: verifies ROLLBACK precedes error mapping & NO query runs on aborted tx
    for (const [code, constraint, expectedStatus] of [
      ["23505", "sticker_docs_content_hash_unique", 409],
      ["40P01", undefined, 409],
      ["55P03", undefined, 409],
      ["57014", undefined, 504],
    ] as const) {
      wireLog.length = 0;
      failOnNextSelect = true;
      failCode = code;
      failConstraint = constraint;

      await expect(
        withAppTransaction(
          { op: "abort_check", dbInstance: mockDrizzleDb as unknown as DbLike },
          async (tx) => {
            await lockStickerDocumentsForUpdate(tx, "deadbeef");
            await lockCsvBatchesForUpdate(tx, ["44444444-4444-4444-8444-444444444444"]);
          }
        )
      ).rejects.toMatchObject({ status: expectedStatus });

      const sqlList = wireLog.map((w) => w.sql.trim());
      expect(sqlList[sqlList.length - 1].toUpperCase()).toBe("ROLLBACK");
      expect(sqlList.some((s) => s.includes('"csv_batches"'))).toBe(false);
    }
  });
});
