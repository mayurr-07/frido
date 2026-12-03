import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { sql } from "drizzle-orm";
import { parsePostgresTargetIdentity, type TargetIdentity } from "@/lib/sqlScriptParser";

export const LOCAL_SEED_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export interface SeedEnvResolution {
  databaseUrl: string;
  source: string;
  target: TargetIdentity;
}

export type SeedEnvMap = Record<string, string | undefined>;

export interface SeedTargetGuardOptions {
  scriptName: string;
  requiredFlag: string;
  argv?: string[];
  env?: SeedEnvMap;
  cwd?: string;
  allowRemoteIfAuthorized?: boolean;
}

export function extractEnvFileArg(argv: string[]): string | null {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--env-file=")) {
      return arg.slice("--env-file=".length).trim() || null;
    }
    if (arg === "--env-file" && i + 1 < argv.length) {
      return argv[i + 1].trim() || null;
    }
  }
  return null;
}

export function assertNonProductionEnvironment(env: SeedEnvMap): void {
  const checks: Array<[string, string | undefined]> = [
    ["NODE_ENV", env.NODE_ENV],
    ["APP_ENV", env.APP_ENV],
    ["VERCEL_ENV", env.VERCEL_ENV],
    ["SEED_ENV", env.SEED_ENV],
  ];

  for (const [name, rawVal] of checks) {
    const val = (rawVal ?? "").trim().toLowerCase();
    if (val === "production" || val === "prod") {
      throw new Error(
        `ABORT: ${name}="${rawVal}" detected. Production seeding is unconditionally blocked.`
      );
    }
  }
}

export function resolveSeedConnection(options: {
  argv?: string[];
  env?: SeedEnvMap;
  cwd?: string;
  requireExplicitLocalOnly?: boolean;
  allowRemoteIfAuthorized?: boolean;
}): SeedEnvResolution {
  const argv = options.argv ?? process.argv.slice(2);
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();

  assertNonProductionEnvironment(env);

  let databaseUrl: string | undefined;
  let source = "";

  const envFileArg = extractEnvFileArg(argv);
  if (envFileArg) {
    const resolvedEnvPath = path.resolve(cwd, envFileArg);
    if (!fs.existsSync(resolvedEnvPath)) {
      throw new Error(`ABORT: Specified --env-file does not exist: ${envFileArg}`);
    }
    const parsed = dotenv.parse(fs.readFileSync(resolvedEnvPath, "utf8"));
    if (!parsed.DATABASE_URL?.trim()) {
      throw new Error(
        `ABORT: Explicit --env-file "${envFileArg}" does not define DATABASE_URL; refusing to fall back to .env.local.`
      );
    }
    databaseUrl = parsed.DATABASE_URL.trim();
    source = `cli_env_file:${envFileArg}`;
  } else if (env.SEED_DATABASE_URL?.trim()) {
    databaseUrl = env.SEED_DATABASE_URL.trim();
    source = "SEED_DATABASE_URL";
  } else if (env.DATABASE_URL?.trim()) {
    databaseUrl = env.DATABASE_URL.trim();
    source = "process_env:DATABASE_URL";
  } else if (env.STAGING_DATABASE_URL?.trim()) {
    throw new Error(
      "ABORT: STAGING_DATABASE_URL is set without DATABASE_URL; refusing silent .env.local fallback against staging."
    );
  } else {
    const envPath = path.resolve(cwd, ".env");
    const envLocalPath = path.resolve(cwd, ".env.local");

    if (fs.existsSync(envPath)) {
      const parsed = dotenv.parse(fs.readFileSync(envPath, "utf8"));
      if (parsed.DATABASE_URL?.trim()) {
        databaseUrl = parsed.DATABASE_URL.trim();
        source = ".env";
      }
    }

    if (!databaseUrl && fs.existsSync(envLocalPath)) {
      const parsed = dotenv.parse(fs.readFileSync(envLocalPath, "utf8"));
      if (parsed.DATABASE_URL?.trim()) {
        databaseUrl = parsed.DATABASE_URL.trim();
        source = ".env.local";
      }
    }
  }

  if (!databaseUrl) {
    throw new Error("ABORT: DATABASE_URL is required to run seed scripts.");
  }

  const target = parsePostgresTargetIdentity(databaseUrl);
  const isLocalHost = LOCAL_SEED_HOSTS.has(target.host);

  if (!isLocalHost) {
    if (!options.allowRemoteIfAuthorized) {
      throw new Error(
        `ABORT: Refusing to seed non-local database host "${target.host}" (db="${target.database}", source=${source}). Seed scripts only permit verified local database targets.`
      );
    }

    const allowRemoteFlag = argv.includes("--allow-remote-seed");
    const allowedHost = (env.SEED_ALLOWED_HOST ?? "").trim().toLowerCase();
    const allowedDb = (env.SEED_ALLOWED_DATABASE ?? "").trim();

    if (
      !allowRemoteFlag ||
      !allowedHost ||
      !allowedDb ||
      target.host !== allowedHost ||
      target.database !== allowedDb
    ) {
      throw new Error(
        `ABORT: Remote database target host="${target.host}" db="${target.database}" is not explicitly allowlisted via --allow-remote-seed, SEED_ALLOWED_HOST, and SEED_ALLOWED_DATABASE.`
      );
    }
  }

  return { databaseUrl, source, target };
}

export function assertSafeSeedGuard(options: SeedTargetGuardOptions): SeedEnvResolution {
  const argv = options.argv ?? process.argv.slice(2);
  const env = options.env ?? process.env;

  const resolved = resolveSeedConnection({
    argv,
    env,
    cwd: options.cwd,
    allowRemoteIfAuthorized: options.allowRemoteIfAuthorized ?? false,
  });

  if (!argv.includes(options.requiredFlag)) {
    throw new Error(
      `ABORT: ${options.scriptName} requires explicit CLI confirmation flag ${options.requiredFlag}.`
    );
  }

  return resolved;
}

export async function verifySeedDatabaseIdentity(
  executor: {
    execute: (query: ReturnType<typeof sql>) => Promise<{
      rows?: Array<{ database_name?: unknown; connected_user?: unknown }>;
    }>;
  },
  expectedTarget: TargetIdentity
): Promise<{ databaseName: string; connectedUser: string }> {
  const result = await executor.execute(
    sql`SELECT pg_catalog.current_database() AS database_name, current_user AS connected_user`
  );
  const row = result.rows?.[0];
  const databaseName =
    typeof row?.database_name === "string" ? row.database_name.trim() : "";
  const connectedUser =
    typeof row?.connected_user === "string" ? row.connected_user.trim() : "";

  if (!databaseName || !connectedUser) {
    throw new Error(
      "ABORT: Could not verify PostgreSQL database identity (current_database / current_user missing)."
    );
  }

  if (databaseName !== expectedTarget.database) {
    throw new Error(
      `ABORT: Connected database identity mismatch (expected="${expectedTarget.database}", actual="${databaseName}").`
    );
  }

  return { databaseName, connectedUser };
}
