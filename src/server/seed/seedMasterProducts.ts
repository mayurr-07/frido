/**
 * Legacy optional master_products backfill from official `csv_import_row` records.
 *
 * Strictly restricted to verified local targets with `--confirm-seed-products`.
 * Normal production & staging product syncing uses `syncMasterProductsFromCsv()`.
 *
 * Run locally with:
 *   npx tsx src/server/seed/seedMasterProducts.ts --confirm-seed-products
 */

import path from "node:path";
import { inArray, sql } from "drizzle-orm";
import type { db as appDb, pool as appPool } from "@/db";
import { auditEvents, masterProducts } from "@/db/schema";
import {
  lockMasterProductsForUpdate,
  normalizeIdentifierKeys,
  withAppTransaction,
  type DbLike,
} from "@/server/dbLocks";
import { ApiError } from "@/server/errors";
import { assertSafeSeedGuard, verifySeedDatabaseIdentity } from "@/server/seed/seedGuard";

function pickRaw(raw: Record<string, string> | null | undefined, ...keys: string[]): string | null {
  if (!raw) return null;
  for (const key of keys) {
    const val = raw[key];
    if (val !== undefined && val !== null && String(val).trim() !== "") {
      return String(val).trim();
    }
  }
  return null;
}

type OfficialCsvSourceRow = Record<string, unknown> & {
  id: string;
  product_code: string;
  name: string | null;
  scan_identifier: string | null;
  category_code: string | null;
  brand: string | null;
  color: string | null;
  size: string | null;
  length_cm: string | null;
  width_cm: string | null;
  height_cm: string | null;
  weight_g: string | null;
  base_price: string | null;
  cost_price: string | null;
  mrp: string | null;
  enabled: boolean | null;
  type: string | null;
  catalog_category: string | null;
  raw_data: Record<string, string>;
  batch_id: string;
  is_valid: boolean;
  validation_issues: string[];
  source_uploaded_at: Date | string;
};

function buildSeedRowValues(r: OfficialCsvSourceRow, rowVersion: number, syncedAt: Date) {
  const raw = r.raw_data ?? {};
  return {
    productCode: r.product_code,
    name: r.name ?? pickRaw(raw, "Name"),
    scanIdentifier: r.scan_identifier ?? pickRaw(raw, "Scan Identifier", "EAN", "UPC"),
    categoryCode: r.category_code ?? pickRaw(raw, "Category Code"),
    brand: r.brand ?? pickRaw(raw, "Brand"),
    color: r.color ?? pickRaw(raw, "Color", "Colour"),
    size: r.size ?? pickRaw(raw, "Size"),
    lengthMm: r.length_cm ?? pickRaw(raw, "Length (mm)", "Length", "Length (cm)"),
    widthMm: r.width_cm ?? pickRaw(raw, "Width (mm)", "Width", "Width (cm)"),
    heightMm: r.height_cm ?? pickRaw(raw, "Height (mm)", "Height", "Height (cm)"),
    weightG: r.weight_g ?? pickRaw(raw, "Weight (gms)", "Weight", "Weight (g)"),
    basePrice: r.base_price,
    costPrice: r.cost_price,
    mrp: r.mrp,
    enabled: r.enabled,
    type: r.type ?? pickRaw(raw, "Type"),
    catalogCategory: r.catalog_category ?? pickRaw(raw, "Catalog Category Full Name", "Category Name"),
    rawData: raw,
    isValid: Boolean(r.is_valid),
    validationIssues: Array.isArray(r.validation_issues) ? r.validation_issues : [],
    importedFromBatchId: r.batch_id,
    lastSyncedAt: syncedAt,
    rowVersion,
  };
}

export async function runSeedMasterProducts(options?: {
  argv?: string[];
  env?: Record<string, string | undefined>;
  cwd?: string;
  dbInstance?: typeof appDb & DbLike;
  poolInstance?: Pick<typeof appPool, "end">;
}): Promise<{ upserted: number; inserted: number; updated: number; skippedStale: number }> {
  const argv = options?.argv ?? process.argv.slice(2);
  const env = options?.env ?? process.env;

  const resolved = assertSafeSeedGuard({
    scriptName: "src/server/seed/seedMasterProducts.ts",
    requiredFlag: "--confirm-seed-products",
    argv,
    env,
    cwd: options?.cwd,
    allowRemoteIfAuthorized: false,
  });

  if (!options?.dbInstance) {
    process.env.DATABASE_URL = resolved.databaseUrl;
  }

  const dbModule = options?.dbInstance ? null : await import("@/db");
  const db = options?.dbInstance ?? dbModule!.db;
  const pool = options?.poolInstance ?? dbModule?.pool;

  try {
    const identity = await verifySeedDatabaseIdentity(db, resolved.target);
    console.log(
      `[seed] Verified local target: source=${resolved.source} host=${resolved.target.host} db=${identity.databaseName} user=${identity.connectedUser}`
    );

    // Single transaction with explicit bounded timeouts so all chunks commit or roll back atomically
    return await withAppTransaction(
      {
        op: "seed_master_products",
        statementTimeoutMs: 15000,
        lockTimeoutMs: 10000,
        dbInstance: db,
      },
      async (tx) => {
        console.log("[seed] Fetching latest official csv_import_row per product_code…");

        const result = await tx.execute<OfficialCsvSourceRow>(sql`
          SELECT DISTINCT ON (UPPER(TRIM(ip.product_code)))
            ip.id,
            UPPER(TRIM(ip.product_code)) AS product_code,
            ip.name,
            ip.scan_identifier,
            ip.category_code,
            ip.brand,
            ip.color,
            ip.size,
            ip.length_cm,
            ip.width_cm,
            ip.height_cm,
            ip.weight_g,
            ip.base_price,
            ip.cost_price,
            ip.mrp,
            ip.enabled,
            ip.type,
            ip.catalog_category,
            ip.raw_data,
            ip.batch_id,
            ip.is_valid,
            ip.validation_issues,
            cb.uploaded_at AS source_uploaded_at
          FROM imported_products ip
          INNER JOIN csv_batches cb ON cb.id = ip.batch_id
          WHERE ip.product_code IS NOT NULL
            AND TRIM(ip.product_code) <> ''
            AND ip.row_kind = 'csv_import_row'
            AND cb.batch_type = 'csv_import'
          ORDER BY UPPER(TRIM(ip.product_code)), ip.is_valid DESC, cb.uploaded_at DESC, ip.row_number ASC
        `);

        const bySku = new Map<string, OfficialCsvSourceRow>();
        for (const r of result.rows) {
          const normalized = r.product_code.trim().toUpperCase();
          if (!normalized) continue;
          bySku.set(normalized, { ...r, product_code: normalized });
        }

        const sortedSkus = normalizeIdentifierKeys(bySku.keys());
        const orderedRows = sortedSkus.map((sku) => bySku.get(sku)!);

        if (orderedRows.length === 0) {
          console.log("[seed] No official csv_import_row products found. Aborting without writes.");
          return { upserted: 0, inserted: 0, updated: 0, skippedStale: 0 };
        }

        const CHUNK_SIZE = 400;
        let insertedCount = 0;
        let updatedCount = 0;
        let skippedStale = 0;

        // Pass 1a: Unlocked existence discovery across globally sorted chunks
        const discoveredExistingSkus = new Set<string>();
        for (let i = 0; i < sortedSkus.length; i += CHUNK_SIZE) {
          const chunkSkus = sortedSkus.slice(i, i + CHUNK_SIZE);
          const existingCodeRows = await tx
            .select({ productCode: masterProducts.productCode })
            .from(masterProducts)
            .where(inArray(masterProducts.productCode, chunkSkus));
          for (const r of existingCodeRows) {
            discoveredExistingSkus.add(r.productCode);
          }
        }

        // Pass 1b: Insert missing SKUs cleanly in globally sorted chunks before any FOR UPDATE locks
        const insertedByThisTx = new Set<string>();
        const globalMissingRows = orderedRows.filter(
          (r) => !discoveredExistingSkus.has(r.product_code)
        );
        for (let i = 0; i < globalMissingRows.length; i += CHUNK_SIZE) {
          const missingSlice = globalMissingRows.slice(i, i + CHUNK_SIZE);
          const insertValues = missingSlice.map((r) =>
            buildSeedRowValues(r, 1, new Date(r.source_uploaded_at))
          );
          const inserted = await tx
            .insert(masterProducts)
            .values(insertValues)
            .onConflictDoNothing({ target: masterProducts.productCode })
            .returning({ productCode: masterProducts.productCode });

          for (const r of inserted) {
            insertedByThisTx.add(r.productCode);
          }
          insertedCount += inserted.length;
        }

        // Pass 2: Acquire Tier 6 FOR UPDATE row locks across ALL target SKUs in global ascending order
        const existingBySku = new Map<string, typeof masterProducts.$inferSelect>();
        for (let i = 0; i < sortedSkus.length; i += CHUNK_SIZE) {
          const chunkSkus = sortedSkus.slice(i, i + CHUNK_SIZE);
          const lockedChunk = await lockMasterProductsForUpdate(tx, chunkSkus);
          for (const row of lockedChunk) {
            existingBySku.set(row.productCode, row);
          }
        }

        // Pass 3: Update locked pre-existing / raced rows using authoritative snapshots
        const allUpdateValues: Array<ReturnType<typeof buildSeedRowValues>> = [];
        for (const r of orderedRows) {
          if (insertedByThisTx.has(r.product_code)) continue;
          const existing = existingBySku.get(r.product_code);
          if (!existing) continue;

          const sourceTimestamp = new Date(r.source_uploaded_at);
          if (
            existing.lastSyncedAt &&
            !Number.isNaN(sourceTimestamp.getTime()) &&
            sourceTimestamp.getTime() < existing.lastSyncedAt.getTime()
          ) {
            skippedStale += 1;
            continue;
          }

          const effectiveSyncedAt = Number.isNaN(sourceTimestamp.getTime())
            ? new Date()
            : sourceTimestamp;
          allUpdateValues.push(buildSeedRowValues(r, existing.rowVersion, effectiveSyncedAt));
        }

        for (let i = 0; i < allUpdateValues.length; i += CHUNK_SIZE) {
          const updateSlice = allUpdateValues.slice(i, i + CHUNK_SIZE);
          const updatedRows = await tx
            .insert(masterProducts)
            .values(updateSlice)
            .onConflictDoUpdate({
              target: masterProducts.productCode,
              setWhere: sql`${masterProducts.rowVersion} = excluded.row_version`,
              set: {
                name: sql`excluded.name`,
                scanIdentifier: sql`excluded.scan_identifier`,
                categoryCode: sql`excluded.category_code`,
                brand: sql`excluded.brand`,
                color: sql`excluded.color`,
                size: sql`excluded.size`,
                lengthMm: sql`excluded.length_mm`,
                widthMm: sql`excluded.width_mm`,
                heightMm: sql`excluded.height_mm`,
                weightG: sql`excluded.weight_g`,
                basePrice: sql`excluded.base_price`,
                costPrice: sql`excluded.cost_price`,
                mrp: sql`excluded.mrp`,
                enabled: sql`excluded.enabled`,
                type: sql`excluded.type`,
                catalogCategory: sql`excluded.catalog_category`,
                rawData: sql`excluded.raw_data`,
                isValid: sql`excluded.is_valid`,
                validationIssues: sql`excluded.validation_issues`,
                importedFromBatchId: sql`excluded.imported_from_batch_id`,
                lastSyncedAt: sql`excluded.last_synced_at`,
                rowVersion: sql`${masterProducts.rowVersion} + 1`,
              },
            })
            .returning({ productCode: masterProducts.productCode });

          if (updatedRows.length !== updateSlice.length) {
            throw new ApiError(
              409,
              "Concurrent modification detected during master product seed backfill.",
              {
                code: "STALE_PRODUCT_VERSION",
                expectedCount: updateSlice.length,
                actualUpdatedCount: updatedRows.length,
              }
            );
          }

          updatedCount += updatedRows.length;
        }

        await tx.insert(auditEvents).values({
          actorName: "CLI seedMasterProducts",
          type: "master_products_seeded",
          title: "Master products backfilled from official CSV imports",
          description: `Inserted ${insertedCount}, updated ${updatedCount}, skipped stale ${skippedStale}.`,
        });

        console.log(
          `[seed] Done — inserted=${insertedCount}, updated=${updatedCount}, skippedStale=${skippedStale}.`
        );
        return {
          upserted: insertedCount + updatedCount,
          inserted: insertedCount,
          updated: updatedCount,
          skippedStale,
        };
      }
    );
  } finally {
    if (pool) {
      await pool.end();
    }
  }
}

const isDirectEntry =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  typeof process.argv[1] === "string" &&
  path.basename(process.argv[1]).toLowerCase() === "seedmasterproducts.ts";

if (isDirectEntry) {
  runSeedMasterProducts().catch((err) => {
    console.error("[seed] Fatal error:", err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
