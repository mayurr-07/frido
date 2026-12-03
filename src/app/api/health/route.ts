import { sql } from "drizzle-orm";
import { db } from "@/db";
import { getRuntimeMetadata, M1A_EXPECTED_COLUMNS } from "@/server/dbLocks";

export const dynamic = "force-dynamic";

export async function GET() {
  const meta = getRuntimeMetadata();
  try {
    await db.execute(sql`select 1`);

    const tupleList = sql.join(
      M1A_EXPECTED_COLUMNS.map(([tbl, col]) => sql`(${tbl}, ${col})`),
      sql`, `
    );

    const schemaCheck = await db.execute<{ present_count: number }>(sql`
      SELECT count(*)::int AS present_count
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND (table_name, column_name) IN (${tupleList})
    `);

    const presentCount = Number(schemaCheck.rows?.[0]?.present_count ?? 0);
    const expectedCount = M1A_EXPECTED_COLUMNS.length;

    return Response.json({
      ok: true,
      database: "connected",
      service: "frido-product-intelligence",
      env: meta.env,
      gitSha: meta.gitSha,
      schemaReady: presentCount === expectedCount,
      m1aColumnsPresent: presentCount,
      m1aColumnsExpected: expectedCount,
      dbPoolType: meta.dbPoolType,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error("[health] database check failed", error instanceof Error ? error.message : String(error));
    return Response.json(
      {
        ok: false,
        database: "unavailable",
        service: "frido-product-intelligence",
        env: meta.env,
        gitSha: meta.gitSha,
        schemaReady: false,
        dbPoolType: meta.dbPoolType,
      },
      { status: 500 }
    );
  }
}
