/**
 * Fail-closed PostgreSQL runner for isolated staging verification & rehearsal.
 *
 * Usage:
 *   npx tsx scripts/run-staging-sql.ts <sql-file-path> [--allow-write --confirm-staging] [--allow-placeholders]
 *
 * Security / Isolation guarantees:
 * - Reads connection string strictly from process.env.STAGING_DATABASE_URL (or .env.staging).
 * - NEVER reads or connects to .env.local DATABASE_URL; explicitly checks and blocks any matching host.
 * - Executes 00_verify_db_identity_readonly.sql first before any target script.
 * - Blocks write scripts unless BOTH --allow-write and --confirm-staging flags are provided.
 */
import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { Client } from "pg";
import {
  assertIsolatedStagingTarget,
  findUnresolvedPlaceholders,
  splitPgSqlStatements,
} from "../src/lib/sqlScriptParser";

function loadForbiddenLocalUrls(): string[] {
  const forbidden: string[] = [];
  if (process.env.DATABASE_URL) {
    forbidden.push(process.env.DATABASE_URL);
  }
  const envLocalPath = path.resolve(process.cwd(), ".env.local");
  if (fs.existsSync(envLocalPath)) {
    const parsed = dotenv.parse(fs.readFileSync(envLocalPath, "utf8"));
    if (parsed.DATABASE_URL) forbidden.push(parsed.DATABASE_URL);
    if (parsed.DIRECT_URL) forbidden.push(parsed.DIRECT_URL);
  }
  return forbidden;
}

function resolveStagingUrl(): string | undefined {
  if (process.env.STAGING_DATABASE_URL) {
    return process.env.STAGING_DATABASE_URL;
  }
  const envStagingPath = path.resolve(process.cwd(), ".env.staging");
  if (fs.existsSync(envStagingPath)) {
    const parsed = dotenv.parse(fs.readFileSync(envStagingPath, "utf8"));
    return parsed.STAGING_DATABASE_URL;
  }
  return undefined;
}

async function main() {
  const args = process.argv.slice(2);
  const fileArg = args.find((a) => !a.startsWith("--"));
  const allowWrite = args.includes("--allow-write");
  const confirmStaging = args.includes("--confirm-staging");
  const allowPlaceholders = args.includes("--allow-placeholders");

  if (!fileArg) {
    console.error("Usage: npx tsx scripts/run-staging-sql.ts <sql-file> [--allow-write --confirm-staging]");
    process.exit(1);
  }

  const resolvedFile = path.resolve(process.cwd(), fileArg);
  if (!fs.existsSync(resolvedFile)) {
    console.error(`ABORT: SQL file not found: ${resolvedFile}`);
    process.exit(1);
  }

  const isReadonlyFile = /_readonly\.sql$|verify_valid\.sql$|indexes_verify\.sql$/i.test(
    path.basename(resolvedFile)
  );
  const stagingUrl = resolveStagingUrl();
  const forbiddenUrls = loadForbiddenLocalUrls();

  const target = assertIsolatedStagingTarget({
    stagingUrl,
    forbiddenUrls,
    isReadonlyFile,
    allowWrite,
    confirmStaging,
  });

  const sqlText = fs.readFileSync(resolvedFile, "utf8");
  if (!allowPlaceholders) {
    const unresolved = findUnresolvedPlaceholders(sqlText);
    if (unresolved.length > 0) {
      throw new Error(
        `ABORT: Unresolved SQL placeholder(s) in ${path.basename(resolvedFile)}: ${unresolved.join(", ")}`
      );
    }
  }

  const identityFile = path.resolve(
    process.cwd(),
    "sql/remediation/00_verify_db_identity_readonly.sql"
  );
  const identityStatements = splitPgSqlStatements(fs.readFileSync(identityFile, "utf8"));
  const targetStatements = splitPgSqlStatements(sqlText);

  const client = new Client({
    connectionString: stagingUrl,
    ssl:
      target.host === "localhost" || target.host === "127.0.0.1"
        ? false
        : { rejectUnauthorized: process.env.PGSSL_REJECT_UNAUTHORIZED !== "0" },
  });

  client.on("notice", (msg) => {
    console.log(`[PG NOTICE] ${msg.message}`);
  });

  await client.connect();
  try {
    console.log(`Connected to isolated staging target host=${target.host} db=${target.database}`);
    if (path.resolve(resolvedFile) !== identityFile) {
      console.log("--- Step 0: Database Identity Verification ---");
      for (const stmt of identityStatements) {
        const res = await client.query(stmt);
        if (res.rows.length > 0) {
          console.table(res.rows);
        }
      }
    }

    console.log(`--- Executing ${path.relative(process.cwd(), resolvedFile)} (${targetStatements.length} statement(s)) ---`);
    for (let idx = 0; idx < targetStatements.length; idx++) {
      const stmt = targetStatements[idx];
      const res = await client.query(stmt);
      console.log(
        `[stmt ${idx + 1}/${targetStatements.length}] command=${res.command} rowCount=${res.rowCount ?? 0}`
      );
      if (res.rows.length > 0) {
        console.table(res.rows);
      }
    }
    console.log(`SUCCESS: ${path.relative(process.cwd(), resolvedFile)} completed.`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
