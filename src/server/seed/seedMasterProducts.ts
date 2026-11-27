/**
 * Seed master_products from the latest imported_products record per unique product_code.
 *
 * Run with:
 *   npx tsx src/server/seed/seedMasterProducts.ts
 *
 * Safe to re-run — uses ON CONFLICT (product_code) DO UPDATE.
 */

import "./loadEnv";
import { sql } from "drizzle-orm";
import { db, pool } from "@/db";
import { masterProducts } from "@/db/schema";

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

async function main() {
  console.log("[seed] Fetching latest imported_product per product_code…");
  const t0 = Date.now();

  const rows = await db.execute<{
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
  }>(sql`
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
      ip.validation_issues
    FROM imported_products ip
    INNER JOIN csv_batches cb ON cb.id = ip.batch_id
    WHERE ip.product_code IS NOT NULL AND TRIM(ip.product_code) <> ''
    ORDER BY UPPER(TRIM(ip.product_code)), ip.is_valid DESC, cb.uploaded_at DESC, ip.row_number ASC
  `);

  const elapsed1 = Date.now() - t0;
  console.log(`[seed] Fetched ${rows.rows.length} distinct products in ${elapsed1}ms`);

  if (rows.rows.length === 0) {
    console.log("[seed] No products found. Aborting.");
    await pool.end();
    process.exit(0);
  }

  const CHUNK = 500;
  let upserted = 0;
  const t1 = Date.now();

  for (let i = 0; i < rows.rows.length; i += CHUNK) {
    const chunk = rows.rows.slice(i, i + CHUNK);
    await db
      .insert(masterProducts)
      .values(
        chunk.map((r) => {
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
            lastSyncedAt: new Date(),
          };
        })
      )
      .onConflictDoUpdate({
        target: masterProducts.productCode,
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
          lastSyncedAt: sql`now()`,
        },
      });
    upserted += chunk.length;
    console.log(`[seed] Upserted ${upserted}/${rows.rows.length}…`);
  }

  const elapsed2 = Date.now() - t1;
  console.log(`[seed] Done — ${upserted} master products seeded in ${elapsed2}ms.`);
  await pool.end();
  process.exit(0);
}

main().catch((err) => {
  console.error("[seed] Fatal error:", err);
  process.exit(1);
});
