import path from "node:path";
import { sql } from "drizzle-orm";
import type { db as appDb, pool as appPool } from "@/db";
import {
  attributeEditHistory,
  auditEvents,
  csvBatches,
  customStickerTemplates,
  importedProducts,
  masterProducts,
  matchResults,
  processingRuns,
  productFamilyMappings,
  reports,
  reviewDecisions,
  sessions,
  stickerDocuments,
  stickerReferences,
  users,
} from "@/db/schema";
import { hashPassword } from "@/lib/password";
import { parseItemMasterCsv } from "@/lib/csv";
import { DEMO_STICKERS } from "@/server/seed/demoStickers";
import { SEED_MAPPINGS, SEED_USERS, buildSeedBatches } from "@/server/seed/seedData";
import { ENGINE_VERSION } from "@/server/matching/engine";
import { assertSafeSeedGuard, verifySeedDatabaseIdentity } from "@/server/seed/seedGuard";

export const EXISTING_TRUNCATE_SQL = `
    TRUNCATE TABLE audit_events, review_decisions, match_results, imported_products,
      processing_runs, reports, csv_batches, product_family_mappings,
      sticker_references, sticker_documents, sessions, users
    RESTART IDENTITY CASCADE
  `;

export const SEED_AFFECTED_TABLES = [
  ["audit_events", auditEvents],
  ["review_decisions", reviewDecisions],
  ["match_results", matchResults],
  ["imported_products", importedProducts],
  ["processing_runs", processingRuns],
  ["reports", reports],
  ["csv_batches", csvBatches],
  ["product_family_mappings", productFamilyMappings],
  ["sticker_references", stickerReferences],
  ["sticker_documents", stickerDocuments],
  ["sessions", sessions],
  ["users", users],
  // Transitive CASCADE tables referencing users or csv_batches:
  ["master_products", masterProducts],
  ["custom_sticker_templates", customStickerTemplates],
  ["attribute_edit_history", attributeEditHistory],
] as const;

function parseStrictCount(row: { count?: unknown } | undefined, tableName: string): number {
  if (!row || typeof row.count !== "number" || !Number.isInteger(row.count) || row.count < 0) {
    throw new Error(
      `ABORT: Unable to safely determine row count for "${tableName}"; refusing to assume an empty workspace.`
    );
  }
  return row.count;
}

export async function runFullWorkspaceSeed(options?: {
  argv?: string[];
  env?: Record<string, string | undefined>;
  cwd?: string;
  dbInstance?: typeof appDb;
  poolInstance?: Pick<typeof appPool, "end">;
  createBatchFn?: typeof import("@/server/repository").createBatchFromCsv;
  createReportFn?: typeof import("@/server/repository").createReport;
  recordReviewFn?: typeof import("@/server/repository").recordReviewDecision;
}): Promise<{ skippedBecausePopulated: boolean; truncated: boolean }> {
  const argv = options?.argv ?? process.argv.slice(2);
  const env = options?.env ?? process.env;

  const resolved = assertSafeSeedGuard({
    scriptName: "src/db/seed.ts",
    requiredFlag: "--confirm-seed",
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

    const hasForceEnv = env.SEED_FORCE === "1";
    const hasConfirmResetFlag = argv.includes("--confirm-destructive-reset");

    if (hasForceEnv && !hasConfirmResetFlag) {
      throw new Error(
        "ABORT: SEED_FORCE=1 is set without --confirm-destructive-reset. Both controls are required to run a destructive workspace reset."
      );
    }
    if (!hasForceEnv && hasConfirmResetFlag) {
      throw new Error(
        "ABORT: --confirm-destructive-reset requires SEED_FORCE=1 as a dual safety confirmation."
      );
    }

    const tableCounts = await Promise.all(
      SEED_AFFECTED_TABLES.map(async ([tableName, tableObj]) => {
        const rows = await db
          .select({ count: sql<number>`count(*)::int` })
          .from(tableObj);
        return [tableName, parseStrictCount(rows[0], tableName)] as const;
      })
    );

    const populatedTables = tableCounts.filter(([, count]) => count > 0);
    const isPopulated = populatedTables.length > 0;

    if (isPopulated && !(hasForceEnv && hasConfirmResetFlag)) {
      const summaryText = populatedTables
        .map(([name, count]) => `${name}=${count}`)
        .join(", ");
      console.log(
        `[seed] Workspace already contains data (${summaryText}) — nothing to do. Only run SEED_FORCE=1 with --confirm-destructive-reset on an intentional local dev reset.`
      );
      return { skippedBecausePopulated: true, truncated: false };
    }

    let truncated = false;
    if (hasForceEnv && hasConfirmResetFlag) {
      console.warn(
        "[seed] WARNING: Destructive reset authorized for LOCAL development database ONLY (NOT safe for staging or production)."
      );
      console.warn(
        "[seed] WARNING: TRUNCATE ... CASCADE will permanently wipe: audit_events, review_decisions, match_results, imported_products, processing_runs, reports, csv_batches, product_family_mappings, sticker_references, sticker_documents, sessions, users — AND transitively CASCADE to master_products, custom_sticker_templates, and attribute_edit_history."
      );
      console.log("[seed] clearing existing workspace data…");
      await db.execute(sql`
    TRUNCATE TABLE audit_events, review_decisions, match_results, imported_products,
      processing_runs, reports, csv_batches, product_family_mappings,
      sticker_references, sticker_documents, sessions, users
    RESTART IDENTITY CASCADE
  `);
      truncated = true;
    }

    const repoModule =
      options?.createBatchFn && options?.createReportFn && options?.recordReviewFn
        ? null
        : await import("@/server/repository");
    const createBatchFromCsv = options?.createBatchFn ?? repoModule!.createBatchFromCsv;
    const createReport = options?.createReportFn ?? repoModule!.createReport;
    const recordReviewDecision = options?.recordReviewFn ?? repoModule!.recordReviewDecision;

    console.log("[seed] creating users…");
    const insertedUsers = await db
      .insert(users)
      .values(
        SEED_USERS.map((user) => ({
          email: user.email,
          passwordHash: hashPassword(user.password),
          displayName: user.displayName,
          jobTitle: user.jobTitle,
          role: user.role,
          preferences: {},
        }))
      )
      .returning();

    const admin = insertedUsers.find((user) => user.role === "super_admin");
    const ops = insertedUsers.find((user) => user.role === "employee");
    if (!admin || !ops) throw new Error("Seed users were not created correctly");

    console.log("[seed] importing demonstration sticker references…");
    for (const sticker of DEMO_STICKERS) {
      const missingFields: string[] = [];
      if (!sticker.netQuantity) missingFields.push("Net Quantity");
      if (!sticker.dimensions) missingFields.push("Dimensions");
      if (sticker.mrp === undefined) missingFields.push("MRP");

      const [document] = await db
        .insert(stickerDocuments)
        .values({
          filename: sticker.documentName,
          source: "seed_demo",
          uploadedBy: admin.id,
          extractionStatus: sticker.extractionStatus,
          extractionNote:
            sticker.extractionNote ??
            (missingFields.length > 0
              ? `Missing field(s): ${missingFields.join(", ")}.`
              : "Demonstration reference row — replace with the official DOCX upload."),
          extractedAt: new Date(sticker.lastUpdated),
          createdAt: new Date(sticker.lastUpdated),
        })
        .returning();

      await db
        .insert(stickerReferences)
        .values({
          documentId: document.id,
          stickerIdentifier: sticker.stickerIdentifier,
          productName: sticker.productName,
          commonName: sticker.commonName ?? null,
          netQuantity: sticker.netQuantity ?? null,
          dimensions: sticker.dimensions ?? null,
          mrp: sticker.mrp !== undefined ? String(sticker.mrp) : null,
          customerCare: sticker.customerCareDetails ?? null,
          colorVariant: sticker.colorVariant ?? null,
          sizeVariant: sticker.sizeVariant ?? null,
          category: sticker.stickerIdentifier.split("-")[1] ?? null,
          missingFields,
          extractionStatus: sticker.extractionStatus,
          extractionNote: sticker.extractionNote ?? null,
          familyKey: sticker.stickerIdentifier.split("-").slice(0, 3).join("-"),
          updatedAt: new Date(sticker.lastUpdated),
          createdAt: new Date(sticker.lastUpdated),
        })
        .onConflictDoNothing();
    }

    console.log("[seed] approving explicit product-family mappings…");
    for (const mapping of SEED_MAPPINGS) {
      await db.insert(productFamilyMappings).values({
        familyKey: mapping.familyKey,
        stickerIdentifier: mapping.stickerIdentifier,
        csvPattern: mapping.csvPattern,
        matchField: mapping.matchField,
        note: mapping.note,
        approvedBy: admin.id,
      });
    }

    console.log("[seed] importing CSV batches through the production pipeline…");
    const userByEmail = new Map(insertedUsers.map((user) => [user.email, user]));
    for (const batch of buildSeedBatches()) {
      const user = userByEmail.get(batch.uploadedByEmail) ?? admin;
      const parsed = parseItemMasterCsv(batch.csv, batch.filename);
      const sessionUser = {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        jobTitle: user.jobTitle,
        role: user.role,
        preferences: {},
      };
      const result = await createBatchFromCsv({
        parsed,
        rawCsv: batch.csv,
        fileSize: Buffer.byteLength(batch.csv, "utf8"),
        user: sessionUser,
        uploadedAt: batch.uploadedAt,
        notes: batch.notes,
        batchCode: batch.batchCode,
      });
      console.log(
        `[seed]   ${result.batchCode}: ${parsed.validRows} valid / ${parsed.invalidRows} invalid, ${result.matchCount} matches`
      );
    }

    console.log("[seed] recording demonstration review decisions…");
    const latestBatch = await db
      .select()
      .from(csvBatches)
      .where(sql`${csvBatches.batchCode} = 'BATCH-2026-041'`)
      .limit(1);

    if (latestBatch[0]) {
      const reviewable = await db
        .select({ id: matchResults.id, status: matchResults.status })
        .from(matchResults)
        .where(
          sql`${matchResults.batchId} = ${latestBatch[0].id} AND ${matchResults.status} = 'needs_review'`
        )
        .limit(3);

      const adminSession = {
        id: admin.id,
        email: admin.email,
        displayName: admin.displayName,
        jobTitle: admin.jobTitle,
        role: admin.role,
        preferences: {},
      };

      if (reviewable[0]) {
        await recordReviewDecision({
          matchId: reviewable[0].id,
          user: adminSession,
          action: "approve",
          note: "Confirmed variant colour against approved sticker artwork.",
        });
      }
      if (reviewable[1]) {
        await recordReviewDecision({
          matchId: reviewable[1].id,
          user: adminSession,
          action: "defer",
          note: "Awaiting packaging team confirmation of the revised cover copy.",
        });
      }
    }

    console.log("[seed] generating demonstration reports…");
    const adminSession = {
      id: admin.id,
      email: admin.email,
      displayName: admin.displayName,
      jobTitle: admin.jobTitle,
      role: admin.role,
      preferences: {},
    };
    await createReport({
      batchCodeOrId: "BATCH-2026-041",
      reportType: "complete_report",
      user: adminSession,
    });
    await createReport({
      batchCodeOrId: "BATCH-2026-038",
      reportType: "approved_only",
      user: adminSession,
    });

    const summary = await db
      .select({
        batches: sql<number>`(select count(*) from ${csvBatches})::int`,
        matches: sql<number>`(select count(*) from ${matchResults})::int`,
        stickers: sql<number>`(select count(*) from ${stickerReferences})::int`,
      })
      .from(csvBatches)
      .limit(1);

    console.log(`[seed] complete with engine ${ENGINE_VERSION}.`, summary[0]);
    console.log(
      "[seed] logins: admin@myfrido.com / Frido@2026 (SUPER_ADMIN), ops@myfrido.com / Frido@2026 (EMPLOYEE)"
    );

    return { skippedBecausePopulated: false, truncated };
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
  path.basename(process.argv[1]).toLowerCase() === "seed.ts";

if (isDirectEntry) {
  runFullWorkspaceSeed().catch((error) => {
    console.error("[seed] failed", error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
