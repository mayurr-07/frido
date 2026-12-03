import { resolveSeedConnection } from "@/server/seed/seedGuard";

/**
 * Resolves the seed database URL using explicit non-production precedence and populates
 * `process.env.DATABASE_URL` when unset so `@/db` binds to the verified local target.
 */
export function loadExplicitSeedEnv(argv: string[] = process.argv.slice(2)): void {
  const resolved = resolveSeedConnection({ argv });
  if (!process.env.DATABASE_URL) {
    process.env.DATABASE_URL = resolved.databaseUrl;
  }
}
