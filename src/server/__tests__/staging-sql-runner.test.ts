import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertIsolatedStagingTarget,
  findUnresolvedPlaceholders,
  splitPgSqlStatements,
} from "@/lib/sqlScriptParser";

describe("Staging SQL Runner Fail-Closed Safety & Script Parsing", () => {
  it("blocks missing staging URL, forbidden .env.local host matches, and unconfirmed writes", () => {
    expect(() =>
      assertIsolatedStagingTarget({
        stagingUrl: undefined,
        forbiddenUrls: ["postgresql://u:p@ep-prod-123.aws.neon.tech/neondb"],
        isReadonlyFile: true,
        allowWrite: false,
        confirmStaging: false,
      })
    ).toThrow(/STAGING_DATABASE_URL is required/);

    expect(() =>
      assertIsolatedStagingTarget({
        stagingUrl: "postgresql://u:p@ep-prod-123.aws.neon.tech/neondb?sslmode=require",
        forbiddenUrls: ["postgresql://other:pw@ep-prod-123.aws.neon.tech/neondb"],
        isReadonlyFile: true,
        allowWrite: false,
        confirmStaging: false,
      })
    ).toThrow(/Refusing to execute against forbidden host/);

    expect(() =>
      assertIsolatedStagingTarget({
        stagingUrl: "postgresql://u:p@ep-staging-999.aws.neon.tech/neondb?sslmode=require",
        forbiddenUrls: ["postgresql://u:p@ep-prod-123.aws.neon.tech/neondb"],
        isReadonlyFile: false,
        allowWrite: true,
        confirmStaging: false,
      })
    ).toThrow(/Non-readonly SQL script blocked/);

    const okTarget = assertIsolatedStagingTarget({
      stagingUrl: "postgresql://u:p@ep-staging-999.aws.neon.tech/neondb?sslmode=require",
      forbiddenUrls: ["postgresql://u:p@ep-prod-123.aws.neon.tech/neondb"],
      isReadonlyFile: true,
      allowWrite: false,
      confirmStaging: false,
    });
    expect(okTarget.host).toBe("ep-staging-999.aws.neon.tech");
    expect(okTarget.database).toBe("neondb");
  });

  it("splits dollar-quoted PL/pgSQL DO blocks and concurrent autocommit index scripts cleanly", () => {
    const ddlSql = fs.readFileSync(
      path.resolve(process.cwd(), "sql/remediation/01_M1-A_ddl.sql"),
      "utf8"
    );
    const ddlStmts = splitPgSqlStatements(ddlSql);
    expect(ddlStmts[0]).toMatch(/^--\s*M1-A_ddl\.sql[\s\S]*BEGIN$/);
    expect(ddlStmts[ddlStmts.length - 1]).toBe("COMMIT");
    expect(ddlStmts.some((s) => s.includes("DO $$") && s.includes("END $$"))).toBe(true);

    const idxSql = fs.readFileSync(
      path.resolve(process.cwd(), "sql/remediation/07_M1-C_indexes.sql"),
      "utf8"
    );
    const idxStmts = splitPgSqlStatements(idxSql);
    expect(idxStmts).toHaveLength(8);
    expect(idxStmts.every((s) => s.includes("CREATE ") && s.includes("CONCURRENTLY"))).toBe(true);

    const m3aSql = fs.readFileSync(
      path.resolve(process.cwd(), "sql/remediation/14b_M3_scenario_a_4groups.sql"),
      "utf8"
    );
    expect(findUnresolvedPlaceholders(m3aSql)).toEqual([
      "<ADMIN_KEEP_UUID_FR_CHTC>",
      "<ADMIN_ARCHIVE_UUID_FR_CHTC>",
      "<ADMIN_KEEP_UUID_FR_WPNC>",
      "<ADMIN_ARCHIVE_UUID_FR_WPNC>",
      "<ADMIN_USER_UUID>",
    ]);
  });
});
