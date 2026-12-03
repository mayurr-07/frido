import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db as defaultDb } from "@/db";
import {
  csvBatches,
  masterProducts,
  matchResults,
  stickerDocuments,
  stickerReferences,
} from "@/db/schema";
import { ApiError } from "@/server/errors";

export const LOCK_NAMESPACE_STICKER_ID = 19402;
export const LOCK_NAMESPACE_DOC_HASH = 19403;
export const DEFAULT_STATEMENT_TIMEOUT_MS = 5000;
export const DEFAULT_LOCK_TIMEOUT_MS = 5000;
export const MAX_LOCK_ATTEMPTS = 3;

export const M1A_EXPECTED_COLUMNS: ReadonlyArray<readonly [table: string, column: string]> = [
  ["master_products", "row_version"],
  ["master_products", "dimension_unit_source"],
  ["master_products", "length_unit_source"],
  ["master_products", "width_unit_source"],
  ["master_products", "height_unit_source"],
  ["master_products", "dimension_migration_version"],
  ["master_products", "dimension_pre_migration"],
  ["sticker_documents", "superseded_by_document_id"],
  ["sticker_references", "status"],
  ["sticker_references", "archived_reason"],
  ["sticker_references", "archived_at"],
  ["sticker_references", "archived_by"],
  ["csv_batches", "batch_type"],
  ["imported_products", "row_kind"],
  ["reports", "status"],
  ["reports", "r2_key"],
  ["reports", "file_size"],
  ["reports", "job_id"],
  ["reports", "attempt_count"],
  ["reports", "max_attempts"],
  ["reports", "worker_lease_id"],
  ["reports", "locked_at"],
  ["reports", "error_message"],
  ["reports", "completed_at"],
] as const;

export class RetryableLockCoverageError extends Error {
  readonly requiredKeys: string[];
  readonly lockedKeys: string[];

  constructor(message: string, details: { requiredKeys: string[]; lockedKeys: string[] }) {
    super(message);
    this.name = "RetryableLockCoverageError";
    this.requiredKeys = details.requiredKeys;
    this.lockedKeys = details.lockedKeys;
  }
}

export interface PgErrorDetails {
  code?: string;
  constraint?: string;
  detail?: string;
}

export interface RuntimeMetadata {
  env: string;
  gitSha: string;
  gitShaShort: string;
  dbPoolType: "neon_pooler" | "direct" | "unconfigured";
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function assertValidUuid(value: string, label = "ID"): string {
  const trimmed = value.trim();
  if (!UUID_REGEX.test(trimmed)) {
    throw new ApiError(400, `Invalid ${label}`);
  }
  return trimmed;
}

export function getRuntimeMetadata(): RuntimeMetadata {
  const rawEnv =
    process.env.APP_ENV ??
    process.env.CF_PAGES_BRANCH ??
    process.env.VERCEL_ENV ??
    process.env.NODE_ENV ??
    "development";
  const env = rawEnv.trim().toLowerCase().replace(/[^a-z0-9._-]/g, "_") || "development";

  const rawSha =
    process.env.APP_GIT_SHA ??
    process.env.CF_PAGES_COMMIT_SHA ??
    process.env.GITHUB_SHA ??
    "dev";
  const gitSha = rawSha.trim().replace(/[^a-zA-Z0-9._-]/g, "") || "dev";
  const gitShaShort = gitSha.slice(0, 8);

  let dbPoolType: RuntimeMetadata["dbPoolType"] = "unconfigured";
  const dbUrl = process.env.DATABASE_URL?.trim();
  if (dbUrl) {
    try {
      const host = new URL(dbUrl).hostname.toLowerCase();
      dbPoolType = host.includes("-pooler") ? "neon_pooler" : "direct";
    } catch {
      dbPoolType = "direct";
    }
  }

  return { env, gitSha, gitShaShort, dbPoolType };
}

export function formatApplicationName(op: string, meta = getRuntimeMetadata()): string {
  const cleanOp = op.trim().toLowerCase().replace(/[^a-z0-9._-]/g, "_") || "tx";
  return `frido:${meta.env}:${meta.gitShaShort}:${cleanOp}`.slice(0, 63);
}

export function extractPgError(error: unknown): PgErrorDetails | null {
  let cursor: unknown = error;
  for (let depth = 0; depth < 6 && cursor && typeof cursor === "object"; depth++) {
    const obj = cursor as Record<string, unknown>;
    if (typeof obj.code === "string") {
      return {
        code: obj.code,
        constraint: typeof obj.constraint === "string" ? obj.constraint : undefined,
        detail: typeof obj.detail === "string" ? obj.detail : undefined,
      };
    }
    cursor = obj.cause;
  }
  return null;
}

export function mapPgErrorToApiError(error: unknown): ApiError | null {
  if (error instanceof ApiError) return error;

  const pgErr = extractPgError(error);
  if (!pgErr?.code) return null;

  if (pgErr.code === "23505") {
    switch (pgErr.constraint) {
      case "sticker_docs_content_hash_unique":
        return new ApiError(409, "A sticker document with this exact content hash already exists", {
          code: "DUPLICATE_CONTENT_HASH",
          constraint: pgErr.constraint,
        });
      case "imported_products_valid_csv_sku_unique":
        return new ApiError(409, "Duplicate valid SKU found inside the CSV batch", {
          code: "DUPLICATE_CSV_SKU",
          constraint: pgErr.constraint,
        });
      case "master_products_code_unique":
        return new ApiError(409, "Master product SKU already exists", {
          code: "DUPLICATE_PRODUCT_CODE",
          constraint: pgErr.constraint,
        });
      case "sticker_refs_active_identifier_upper_unique":
        return new ApiError(
          409,
          "An active sticker reference with this identifier already exists",
          {
            code: "DUPLICATE_ACTIVE_STICKER_IDENTIFIER",
            constraint: pgErr.constraint,
          }
        );
      default:
        return new ApiError(409, "Duplicate record conflict", {
          code: "UNIQUE_VIOLATION",
          constraint: pgErr.constraint ?? null,
        });
    }
  }

  if (pgErr.code === "40P01") {
    return new ApiError(409, "Concurrent transaction deadlock detected; please retry", {
      code: "DEADLOCK_RETRY_EXHAUSTED",
      pgCode: "40P01",
    });
  }

  if (pgErr.code === "55P03") {
    return new ApiError(
      409,
      "Resource is currently locked by another operation; please retry shortly",
      { code: "LOCK_TIMEOUT", pgCode: "55P03" }
    );
  }

  if (pgErr.code === "57014") {
    return new ApiError(504, "Database operation timed out", {
      code: "STATEMENT_TIMEOUT",
      pgCode: "57014",
    });
  }

  return null;
}

export function normalizeIdentifierKeys(
  keys: Iterable<string | null | undefined>
): string[] {
  const deduped = new Set<string>();
  for (const key of keys) {
    if (typeof key !== "string") continue;
    const normalized = key.trim().toUpperCase();
    if (normalized.length > 0) deduped.add(normalized);
  }
  return Array.from(deduped).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function assertStickerLockCoverage(
  lockedKeys: Iterable<string>,
  requiredKeys: Iterable<string | null | undefined>
): void {
  const locked = normalizeIdentifierKeys(lockedKeys);
  const lockedSet = new Set(locked);
  const required = normalizeIdentifierKeys(requiredKeys);

  for (const key of required) {
    if (!lockedSet.has(key)) {
      throw new RetryableLockCoverageError(
        `Sticker identifier drifted past locked advisory keys (missing "${key}")`,
        { requiredKeys: required, lockedKeys: locked }
      );
    }
  }
}

export type DbLike = Pick<typeof defaultDb, "transaction">;
export type TxExecutor = Parameters<Parameters<typeof defaultDb.transaction>[0]>[0];

export interface AppTransactionOptions {
  op: string;
  statementTimeoutMs?: number;
  lockTimeoutMs?: number;
  dbInstance?: DbLike;
}

export async function withAppTransaction<T>(
  options: AppTransactionOptions,
  fn: (tx: TxExecutor) => Promise<T>
): Promise<T> {
  const dbInstance = options.dbInstance ?? defaultDb;
  const statementTimeoutMs = Math.max(100, Math.floor(options.statementTimeoutMs ?? DEFAULT_STATEMENT_TIMEOUT_MS));
  const lockTimeoutMs = Math.max(100, Math.floor(options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS));
  const appName = formatApplicationName(options.op);

  try {
    return await dbInstance.transaction(async (tx) => {
      await tx.execute(sql.raw(`SET LOCAL statement_timeout = ${statementTimeoutMs}`));
      await tx.execute(sql.raw(`SET LOCAL lock_timeout = ${lockTimeoutMs}`));
      await tx.execute(sql`SELECT pg_catalog.set_config('application_name', ${appName}, true)`);
      return fn(tx);
    });
  } catch (error) {
    // Error is mapped strictly outside dbInstance.transaction() after PostgreSQL has already rolled back.
    const mapped = mapPgErrorToApiError(error);
    if (mapped) throw mapped;
    throw error;
  }
}

export interface BoundedRetryOptions extends AppTransactionOptions {
  maxAttempts?: number;
  allowDeadlockRetry?: boolean;
  sleepFn?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function isDeadlockError(error: unknown): boolean {
  const pgErr = extractPgError(error);
  if (pgErr?.code === "40P01") return true;
  if (error instanceof ApiError && error.details && typeof error.details === "object") {
    return (error.details as { pgCode?: unknown }).pgCode === "40P01";
  }
  return false;
}

export async function runWithBoundedLockRetry<T>(
  options: BoundedRetryOptions,
  fn: (tx: TxExecutor, attempt: number) => Promise<T>
): Promise<T> {
  const maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? MAX_LOCK_ATTEMPTS));
  const allowDeadlockRetry = options.allowDeadlockRetry ?? true;
  const sleep = options.sleepFn ?? defaultSleep;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await withAppTransaction(options, (tx) => fn(tx, attempt));
    } catch (error) {
      const isCoverageDrift = error instanceof RetryableLockCoverageError;
      const isRetryableDeadlock = allowDeadlockRetry && isDeadlockError(error);

      if ((isCoverageDrift || isRetryableDeadlock) && attempt < maxAttempts) {
        const jitterMs = 15 + Math.floor(Math.random() * 36);
        await sleep(jitterMs);
        continue;
      }

      if (isCoverageDrift) {
        throw new ApiError(
          409,
          "Concurrent sticker identifier change detected; please retry",
          {
            code: "LOCK_COVERAGE_RETRY_EXHAUSTED",
            attempts: attempt,
          }
        );
      }

      const mapped = mapPgErrorToApiError(error);
      if (mapped) throw mapped;
      throw error;
    }
  }

  throw new ApiError(409, "Concurrent transaction retry limit reached");
}

/**
 * Tier 0: Transaction-scoped advisory lock on normalized document SHA-256 contentHash.
 */
export async function acquireDocHashLock19403(
  tx: Pick<TxExecutor, "execute">,
  contentHash: string
): Promise<string> {
  const normalized = contentHash.trim().toLowerCase();
  if (!normalized) {
    throw new ApiError(422, "Missing document content hash");
  }
  await tx.execute(
    sql`SELECT pg_catalog.pg_advisory_xact_lock(${LOCK_NAMESPACE_DOC_HASH}, pg_catalog.hashtext(${normalized}))`
  );
  return normalized;
}

/**
 * Tier 1: Batch transaction-scoped advisory locks across sticker identifiers in global
 * deterministic (hashtext(gid), gid) order. Must execute upfront BEFORE any FOR UPDATE row locks.
 */
export async function acquireStickerIdentifierLocks19402(
  tx: Pick<TxExecutor, "execute">,
  identifiers: Iterable<string | null | undefined>
): Promise<string[]> {
  const sortedKeys = normalizeIdentifierKeys(identifiers);
  if (sortedKeys.length === 0) return [];

  const pgArray = sql`ARRAY[${sql.join(
    sortedKeys.map((gid) => sql`${gid}`),
    sql`, `
  )}]::text[]`;

  await tx.execute(
    sql`SELECT pg_catalog.pg_advisory_xact_lock(${LOCK_NAMESPACE_STICKER_ID}, pg_catalog.hashtext(k.gid))
        FROM pg_catalog.unnest(${pgArray}) AS k(gid)
        GROUP BY k.gid
        ORDER BY pg_catalog.hashtext(k.gid) ASC, k.gid ASC`
  );

  return sortedKeys;
}

/**
 * Tier 2: Lock active (unsuperseded) sticker_documents rows in deterministic UUID order.
 */
export async function lockStickerDocumentsForUpdate(
  tx: TxExecutor,
  contentHash: string
) {
  const normalizedHash = contentHash.trim().toLowerCase();
  if (!normalizedHash) return [];
  return tx
    .select()
    .from(stickerDocuments)
    .where(
      and(
        eq(stickerDocuments.contentHash, normalizedHash),
        isNull(stickerDocuments.supersededByDocumentId)
      )
    )
    .orderBy(asc(stickerDocuments.id))
    .for("update");
}

/**
 * Tier 3: Lock candidate sticker_references rows in deterministic ascending UUID order.
 */
export async function lockStickerReferencesForUpdate(
  tx: TxExecutor,
  options: { ids?: string[]; identifiers?: string[]; documentId?: string }
) {
  const cleanIds = Array.from(
    new Set((options.ids ?? []).map((id) => id.trim()).filter(Boolean))
  );
  const normalizedIdentifiers = normalizeIdentifierKeys(options.identifiers ?? []);
  const clauses = [];

  if (cleanIds.length > 0) {
    clauses.push(inArray(stickerReferences.id, cleanIds));
  }
  if (normalizedIdentifiers.length > 0) {
    const pgIdArray = sql`ARRAY[${sql.join(
      normalizedIdentifiers.map((gid) => sql`${gid}`),
      sql`, `
    )}]::text[]`;
    clauses.push(
      sql`pg_catalog.upper(pg_catalog.btrim(${stickerReferences.stickerIdentifier})) = ANY(${pgIdArray})`
    );
  }
  if (options.documentId?.trim()) {
    clauses.push(eq(stickerReferences.documentId, options.documentId.trim()));
  }

  if (clauses.length === 0) return [];

  return tx
    .select()
    .from(stickerReferences)
    .where(clauses.length === 1 ? clauses[0] : or(...clauses))
    .orderBy(asc(stickerReferences.id))
    .for("update");
}

/**
 * Tier 4: Lock match_results rows in deterministic ascending UUID order.
 */
export async function lockMatchResultsForUpdate(tx: TxExecutor, matchIds: string[]) {
  const cleanIds = Array.from(new Set(matchIds.map((id) => id.trim()).filter(Boolean)));
  if (cleanIds.length === 0) return [];
  return tx
    .select()
    .from(matchResults)
    .where(inArray(matchResults.id, cleanIds))
    .orderBy(asc(matchResults.id))
    .for("update");
}

/**
 * Tier 5: Lock csv_batches rows in deterministic ascending UUID order.
 */
export async function lockCsvBatchesForUpdate(tx: TxExecutor, batchIds: string[]) {
  const cleanIds = Array.from(new Set(batchIds.map((id) => id.trim()).filter(Boolean)));
  if (cleanIds.length === 0) return [];
  return tx
    .select()
    .from(csvBatches)
    .where(inArray(csvBatches.id, cleanIds))
    .orderBy(asc(csvBatches.id))
    .for("update");
}

/**
 * Tier 6 (orthogonal product row lock): Lock master_products rows in canonical ascending
 * product_code order. Never acquire Tiers 0-5 after locking master_products.
 */
export async function lockMasterProductsForUpdate(
  tx: TxExecutor,
  productCodes: Iterable<string | null | undefined>
) {
  const cleanCodes = normalizeIdentifierKeys(productCodes);
  if (cleanCodes.length === 0) return [];
  return tx
    .select()
    .from(masterProducts)
    .where(inArray(masterProducts.productCode, cleanCodes))
    .orderBy(asc(masterProducts.productCode))
    .for("update");
}
