import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { getTableName, type Table } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { NextRequest } from "next/server";
import type { SessionUser } from "@/server/auth";
import {
  lockMasterProductsForUpdate,
  withAppTransaction,
  type DbLike,
  type TxExecutor,
} from "@/server/dbLocks";
import {
  serializeMasterProduct,
  updateMasterProductAttributes,
} from "@/server/productMutations";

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
  const now = new Date("2026-12-01T10:00:00Z");
  return {
    id: "99999999-9999-4999-8999-999999999999",
    productCode: "FR-TEST-01",
    name: "Frido Test Product",
    scanIdentifier: "8901234567890",
    categoryCode: "TEST",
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
    cmlNumber: "9300122111",
    isStandard: "IS-6721",
    complianceType: "TYPE-1",
    complianceYear: "2025",
    complianceCategory: "Footwear",
    manualEditedFields: [] as string[],
    rawData: { Name: "Frido Test Product" },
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

function createStatefulProductDb(
  initialRow: ReturnType<typeof makeProductRow> | null,
  options: { failAuditInsert?: boolean; forceZeroUpdateRows?: boolean } = {}
) {
  let committedRow = initialRow ? structuredClone(initialRow) : null;
  let committedHistory: Array<Record<string, unknown>> = [];
  let committedAudits: Array<Record<string, unknown>> = [];

  const ops: Array<{
    kind: string;
    table?: string;
    forUpdate?: boolean;
    whereSql?: string;
    whereParams?: unknown[];
    setKeys?: string[];
  }> = [];

  function renderExpr(expr: unknown): { sql: string; params: unknown[] } {
    if (!expr) return { sql: "", params: [] };
    try {
      return pgDialect.sqlToQuery(expr as Parameters<PgDialect["sqlToQuery"]>[0]);
    } catch {
      return { sql: "", params: [] };
    }
  }

  const db: DbLike = {
    transaction: vi.fn(async (cb) => {
      ops.push({ kind: "begin" });
      let stagedRow = committedRow ? structuredClone(committedRow) : null;
      const stagedHistory = [...committedHistory];
      const stagedAudits = [...committedAudits];

      const tx = {
        execute: vi.fn(async (query: unknown) => {
          const r = renderExpr(query);
          ops.push({ kind: "execute", whereSql: r.sql, whereParams: r.params });
          return { rows: [] };
        }),
        select: vi.fn(() => {
          const state: { table: string; whereExpr: unknown; forUpdate: boolean } = {
            table: "unknown",
            whereExpr: null,
            forUpdate: false,
          };
          const builder = {
            from(tbl: Table) {
              state.table = getTableName(tbl);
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
              const rendered = renderExpr(state.whereExpr);
              ops.push({
                kind: "select",
                table: state.table,
                forUpdate: state.forUpdate,
                whereSql: rendered.sql,
                whereParams: rendered.params,
              });
              if (state.table === "master_products") {
                if (!stagedRow) return Promise.resolve([]).then(resolve);
                const matches =
                  rendered.params.length === 0 ||
                  rendered.params.includes(stagedRow.productCode);
                return Promise.resolve(matches ? [structuredClone(stagedRow)] : []).then(resolve);
              }
              if (state.table === "attribute_edit_history") {
                return Promise.resolve([...stagedHistory].reverse()).then(resolve);
              }
              return Promise.resolve([]).then(resolve);
            },
          };
          return builder;
        }),
        update: vi.fn((tbl: Table) => {
          const table = getTableName(tbl);
          let setObj: Record<string, unknown> = {};
          let whereExpr: unknown = null;
          const builder = {
            set(v: Record<string, unknown>) {
              setObj = v;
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
              const rendered = renderExpr(whereExpr);
              ops.push({
                kind: "update",
                table,
                whereSql: rendered.sql,
                whereParams: rendered.params,
                setKeys: Object.keys(setObj),
              });
              if (options.forceZeroUpdateRows || !stagedRow) {
                return Promise.resolve([]).then(resolve);
              }
              const expectedVer = rendered.params[1];
              if (stagedRow.productCode !== rendered.params[0] || stagedRow.rowVersion !== expectedVer) {
                return Promise.resolve([]).then(resolve);
              }
              const next = { ...stagedRow };
              for (const [k, v] of Object.entries(setObj)) {
                if (k === "rowVersion") {
                  next.rowVersion = stagedRow.rowVersion + 1;
                } else if (v !== undefined) {
                  (next as Record<string, unknown>)[k] = v;
                }
              }
              stagedRow = next;
              return Promise.resolve([structuredClone(next)]).then(resolve);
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
            returning() {
              return builder;
            },
            then(resolve: (val: unknown[]) => unknown, reject?: (err: unknown) => unknown) {
              ops.push({ kind: "insert", table });
              if (table === "audit_events" && options.failAuditInsert) {
                return Promise.reject(new Error("Simulated audit insert failure")).then(resolve, reject);
              }
              if (table === "attribute_edit_history") {
                const rows = Array.isArray(vals) ? vals : [vals];
                for (const row of rows) {
                  stagedHistory.push({
                    id: `hist-${stagedHistory.length + 1}`,
                    ...(row as Record<string, unknown>),
                  });
                }
              }
              if (table === "audit_events") {
                const rows = Array.isArray(vals) ? vals : [vals];
                for (const row of rows) stagedAudits.push(row as Record<string, unknown>);
              }
              return Promise.resolve([]).then(resolve);
            },
          };
          return builder;
        }),
      };

      try {
        const res = await cb(tx as never);
        committedRow = stagedRow;
        committedHistory = stagedHistory;
        committedAudits = stagedAudits;
        ops.push({ kind: "commit" });
        return res;
      } catch (err) {
        ops.push({ kind: "rollback" });
        throw err;
      }
    }),
  };

  return {
    db,
    ops,
    getCommittedRow: () => committedRow,
    getCommittedHistory: () => committedHistory,
    getCommittedAudits: () => committedAudits,
  };
}

describe("Phase 2B Stage 2B-1 — Product Attribute PATCH & Optimistic Concurrency", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("1. increments row_version from 1 to 2 using conditional WHERE predicate on successful PATCH", async () => {
    const state = createStatefulProductDb(makeProductRow({ rowVersion: 1 }));

    const result = await updateMasterProductAttributes({
      sku: "fr-test-01",
      user: ADMIN_USER,
      rawBody: {
        cmlNumber: "9300999999",
        rowVersion: 1,
      },
      dbInstance: state.db,
    });

    expect(result.changedCount).toBe(1);
    expect(result.updated.rowVersion).toBe(2);
    expect(result.updated.cmlNumber).toBe("9300999999");
    expect(result.updated.manualEditedFields).toContain("cmlNumber");

    const serialized = serializeMasterProduct(result.updated);
    expect(serialized.rowVersion).toBe(2);

    const updateOp = state.ops.find((o) => o.kind === "update" && o.table === "master_products");
    expect(updateOp).toBeDefined();
    expect(updateOp!.whereSql).toContain('"master_products"."product_code" = $');
    expect(updateOp!.whereSql).toContain('"master_products"."row_version" = $');
    expect(updateOp!.whereParams).toEqual(["FR-TEST-01", 1]);
  });

  it("2. accepts first update and rejects second update using same stale rowVersion with 409 STALE_PRODUCT_VERSION", async () => {
    const state = createStatefulProductDb(makeProductRow({ rowVersion: 1 }));

    const first = await updateMasterProductAttributes({
      sku: "FR-TEST-01",
      user: ADMIN_USER,
      rawBody: { cmlNumber: "9300111111", rowVersion: 1 },
      dbInstance: state.db,
    });
    expect(first.updated.rowVersion).toBe(2);

    await expect(
      updateMasterProductAttributes({
        sku: "FR-TEST-01",
        user: ADMIN_USER,
        rawBody: { cmlNumber: "9300222222", rowVersion: 1 },
        dbInstance: state.db,
      })
    ).rejects.toMatchObject({
      status: 409,
      details: {
        code: "STALE_PRODUCT_VERSION",
        expectedRowVersion: 1,
        currentRowVersion: 2,
      },
    });

    expect(state.getCommittedRow()?.cmlNumber).toBe("9300111111");
    expect(state.getCommittedRow()?.rowVersion).toBe(2);

    // Belt-and-suspenders: conditional UPDATE returning 0 rows also yields 409
    const zeroRowState = createStatefulProductDb(makeProductRow({ rowVersion: 1 }), {
      forceZeroUpdateRows: true,
    });
    await expect(
      updateMasterProductAttributes({
        sku: "FR-TEST-01",
        user: ADMIN_USER,
        rawBody: { cmlNumber: "9300333333", rowVersion: 1 },
        dbInstance: zeroRowState.db,
      })
    ).rejects.toMatchObject({
      status: 409,
      details: { code: "STALE_PRODUCT_VERSION" },
    });
  });

  it("3. rejects missing rowVersion with 422 before opening transaction", async () => {
    const state = createStatefulProductDb(makeProductRow({ rowVersion: 1 }));

    await expect(
      updateMasterProductAttributes({
        sku: "FR-TEST-01",
        user: ADMIN_USER,
        rawBody: { cmlNumber: "9300999999" },
        dbInstance: state.db,
      })
    ).rejects.toMatchObject({
      status: 422,
      details: { code: "ROW_VERSION_REQUIRED" },
    });

    expect(state.ops).toHaveLength(0);
  });

  it("4. rejects invalid rowVersion values (0, negative, float, string) with 422", async () => {
    const state = createStatefulProductDb(makeProductRow({ rowVersion: 1 }));

    for (const invalidVersion of [0, -2, 1.5, "1", {}, true]) {
      await expect(
        updateMasterProductAttributes({
          sku: "FR-TEST-01",
          user: ADMIN_USER,
          rawBody: { cmlNumber: "9300999999", rowVersion: invalidVersion },
          dbInstance: state.db,
        })
      ).rejects.toMatchObject({
        status: 422,
        details: { code: "INVALID_ROW_VERSION" },
      });
    }

    expect(state.ops).toHaveLength(0);
  });

  it("5. returns 404 when SKU does not exist in master_products", async () => {
    const state = createStatefulProductDb(null);

    await expect(
      updateMasterProductAttributes({
        sku: "FR-MISSING-99",
        user: ADMIN_USER,
        rawBody: { cmlNumber: "9300999999", rowVersion: 1 },
        dbInstance: state.db,
      })
    ).rejects.toMatchObject({ status: 404 });
  });

  it("6. keeps immutable identifier fields protected (422)", async () => {
    const state = createStatefulProductDb(makeProductRow({ rowVersion: 1 }));

    for (const field of ["productCode", "product_code", "sku", "id", "stickerIdentifier"]) {
      await expect(
        updateMasterProductAttributes({
          sku: "FR-TEST-01",
          user: ADMIN_USER,
          rawBody: { [field]: "HACKED", rowVersion: 1 },
          dbInstance: state.db,
        })
      ).rejects.toMatchObject({ status: 422 });
    }

    expect(state.ops).toHaveLength(0);
  });

  it("7. rolls back master_products mutation and version bump when audit insertion fails", async () => {
    const state = createStatefulProductDb(makeProductRow({ rowVersion: 1 }), {
      failAuditInsert: true,
    });

    await expect(
      updateMasterProductAttributes({
        sku: "FR-TEST-01",
        user: ADMIN_USER,
        rawBody: { cmlNumber: "9300555555", rowVersion: 1 },
        dbInstance: state.db,
      })
    ).rejects.toThrow("Simulated audit insert failure");

    expect(state.getCommittedRow()?.cmlNumber).toBe("9300122111");
    expect(state.getCommittedRow()?.rowVersion).toBe(1);
    expect(state.getCommittedHistory()).toHaveLength(0);
    expect(state.getCommittedAudits()).toHaveLength(0);
    expect(state.ops.some((o) => o.kind === "rollback")).toBe(true);
    expect(state.ops.some((o) => o.kind === "commit")).toBe(false);
  });

  it("8. does not increment row_version or write audit rows on a genuine no-op update", async () => {
    const state = createStatefulProductDb(
      makeProductRow({
        rowVersion: 3,
        cmlNumber: "9300122111",
        manualEditedFields: ["cmlNumber"],
      })
    );

    const res = await updateMasterProductAttributes({
      sku: "FR-TEST-01",
      user: ADMIN_USER,
      rawBody: { cmlNumber: "9300122111", rowVersion: 3 },
      dbInstance: state.db,
    });

    expect(res.changedCount).toBe(0);
    expect(res.updated.rowVersion).toBe(3);
    expect(state.ops.some((o) => o.kind === "update")).toBe(false);
    expect(state.ops.some((o) => o.kind === "insert")).toBe(false);
    expect(state.getCommittedRow()?.rowVersion).toBe(3);
  });

  it("9. sequential updates preserve prior manualEditedFields and unrelated attributes", async () => {
    const state = createStatefulProductDb(
      makeProductRow({
        rowVersion: 1,
        manualEditedFields: ["complianceYear"],
        name: "Original Name",
        mrp: "1499.00",
      })
    );

    const res1 = await updateMasterProductAttributes({
      sku: "FR-TEST-01",
      user: ADMIN_USER,
      rawBody: { cmlNumber: "9300777777", rowVersion: 1 },
      dbInstance: state.db,
    });
    expect(res1.updated.rowVersion).toBe(2);

    const res2 = await updateMasterProductAttributes({
      sku: "FR-TEST-01",
      user: ADMIN_USER,
      rawBody: { isStandard: "IS-9999", rowVersion: 2 },
      dbInstance: state.db,
    });

    expect(res2.updated.rowVersion).toBe(3);
    expect(res2.updated.manualEditedFields).toEqual(["complianceYear", "cmlNumber", "isStandard"]);
    expect(res2.updated.name).toBe("Original Name");
    expect(res2.updated.mrp).toBe("1499.00");
  });

  it("10. lockMasterProductsForUpdate emits canonical ORDER BY product_code ASC FOR UPDATE and GET routes expose rowVersion", async () => {
    const wireLog: Array<{ sql: string; values?: unknown[] }> = [];
    const fakeClient = {
      query: vi.fn(async (arg: string | { text: string; values?: unknown[] }, values?: unknown[]) => {
        const text = typeof arg === "string" ? arg : arg.text;
        const vals = values ?? (typeof arg === "string" ? undefined : arg.values);
        wireLog.push({ sql: text, values: vals });
        return { rows: [], fields: [], command: "SELECT", rowCount: 0 };
      }),
      release: vi.fn(),
    };
    const drizzleFake = drizzle(fakeClient as never);

    await withAppTransaction(
      { op: "product_lock_test", dbInstance: drizzleFake as unknown as DbLike },
      async (tx: TxExecutor) => {
        await lockMasterProductsForUpdate(tx, [" fr-b ", "FR-A", "FR-B", null]);
      }
    );

    const lockQuery = wireLog.find((w) => w.sql.includes("master_products"));
    expect(lockQuery).toBeDefined();
    expect(lockQuery!.sql.toLowerCase()).toContain('order by "master_products"."product_code" asc for update');
    expect(lockQuery!.values).toEqual(["FR-A", "FR-B"]);

    // Verify GET routes expose rowVersion cleanly
    const mockRow = makeProductRow({ rowVersion: 4 });
    const mockDb = {
      select: vi.fn(() => {
        let tblName = "";
        const b = {
          from(t: Table) {
            tblName = getTableName(t);
            return b;
          },
          where() {
            return b;
          },
          orderBy() {
            return b;
          },
          limit() {
            return Promise.resolve(tblName === "master_products" ? [mockRow] : []);
          },
        };
        return b;
      }),
    };

    vi.resetModules();
    vi.doMock("@/db", () => ({ db: mockDb }));
    vi.doMock("@/server/auth", async () => {
      const actual = await vi.importActual<typeof import("@/server/auth")>("@/server/auth");
      return {
        ...actual,
        requireUser: vi.fn(async () => ADMIN_USER),
        requireAdmin: vi.fn(async () => ADMIN_USER),
      };
    });

    const { GET: getProduct } = await import("@/app/api/products/[sku]/route");
    const { GET: getAttrs } = await import("@/app/api/products/[sku]/attributes/route");
    const { GET: validateProduct } = await import("@/app/api/products/validate/route");

    const r1 = await getProduct(new NextRequest("http://localhost:3000/api/products/FR-TEST-01"), {
      params: Promise.resolve({ sku: "FR-TEST-01" }),
    });
    expect(r1.status).toBe(200);
    expect(((await r1.json()) as { rowVersion?: number }).rowVersion).toBe(4);

    const r2 = await getAttrs(
      new NextRequest("http://localhost:3000/api/products/FR-TEST-01/attributes"),
      { params: Promise.resolve({ sku: "FR-TEST-01" }) }
    );
    expect(r2.status).toBe(200);
    expect(((await r2.json()) as { product: { rowVersion?: number } }).product.rowVersion).toBe(4);

    const r3 = await validateProduct(
      new NextRequest("http://localhost:3000/api/products/validate?sku=FR-TEST-01")
    );
    expect(r3.status).toBe(200);
    expect(((await r3.json()) as { product: { rowVersion?: number } }).product.rowVersion).toBe(4);

    vi.doUnmock("@/db");
    vi.doUnmock("@/server/auth");
  });
});
