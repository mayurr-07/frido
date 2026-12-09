import { desc, eq, inArray, sql } from "drizzle-orm";
import { db as defaultDb } from "@/db";
import {
  attributeEditHistory,
  auditEvents,
  csvBatches,
  importedProducts,
  masterProducts,
  matchResults,
  processingRuns,
  vendorCmlRecords,
  workbookImportSessions,
} from "@/db/schema";
import {
  buildWorkbookReconciliationCsv,
  computeExistingProductDiffs,
  parseWorkbookBuffer,
  reconcileWorkbookRows,
  XlsxStructureError,
  type ExistingProductSnapshot,
  type ReconciledWorkbookRow,
  type ReconciliationSummary,
  type VendorSheetRow,
} from "@/lib/xlsxImport";
import type { SessionUser } from "@/server/auth";
import {
  assertValidUuid,
  lockMasterProductsForUpdate,
  normalizeIdentifierKeys,
  withAppTransaction,
} from "@/server/dbLocks";
import { ApiError } from "@/server/errors";
import { buildMasterUpsertRow, computeMergedComplianceFields } from "@/server/masterProductSync";
import { matchBatch, ENGINE_VERSION, type EngineProduct } from "@/server/matching/engine";
import { fetchEngineMappings, fetchEngineStickers } from "@/server/repository";

export async function sha256Hex(buffer: Uint8Array): Promise<string> {
  const copy = new Uint8Array(buffer.byteLength);
  copy.set(buffer);
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function isMissingTableError(error: unknown): boolean {
  const err = error as { code?: string; cause?: { code?: string }; message?: string };
  const code = err?.code ?? err?.cause?.code;
  return (
    code === "42P01" ||
    (typeof err?.message === "string" &&
      /relation "(workbook_import_sessions|attention_queue_resolutions)" does not exist/i.test(
        err.message
      ))
  );
}

async function fetchExistingSnapshotsBySkus(
  exec: typeof defaultDb,
  skus: string[]
): Promise<Map<string, ExistingProductSnapshot>> {
  const map = new Map<string, ExistingProductSnapshot>();
  const uniqueSkus = Array.from(new Set(skus.map((s) => s.trim().toUpperCase()).filter(Boolean)));
  const CHUNK_SIZE = 400;

  for (let i = 0; i < uniqueSkus.length; i += CHUNK_SIZE) {
    const chunk = uniqueSkus.slice(i, i + CHUNK_SIZE);
    const existingRows = await exec
      .select({
        productCode: masterProducts.productCode,
        name: masterProducts.name,
        scanIdentifier: masterProducts.scanIdentifier,
        categoryCode: masterProducts.categoryCode,
        brand: masterProducts.brand,
        color: masterProducts.color,
        size: masterProducts.size,
        mrp: masterProducts.mrp,
        type: masterProducts.type,
        catalogCategory: masterProducts.catalogCategory,
        cmlNumber: masterProducts.cmlNumber,
        isStandard: masterProducts.isStandard,
        complianceType: masterProducts.complianceType,
        complianceYear: masterProducts.complianceYear,
        complianceCategory: masterProducts.complianceCategory,
        manualEditedFields: masterProducts.manualEditedFields,
        isValid: masterProducts.isValid,
      })
      .from(masterProducts)
      .where(inArray(masterProducts.productCode, chunk));

    for (const row of existingRows) {
      map.set(row.productCode.toUpperCase(), row);
    }
  }

  return map;
}

export async function previewExcelImport(options: {
  fileBuffer: Uint8Array;
  filename: string;
  fileSize: number;
  user: SessionUser;
  dbInstance?: typeof defaultDb;
}) {
  const db = options.dbInstance ?? defaultDb;
  let parsed;
  try {
    parsed = await parseWorkbookBuffer(options.fileBuffer, options.filename);
  } catch (error) {
    if (error instanceof XlsxStructureError) {
      throw new ApiError(422, error.message);
    }
    throw error;
  }

  const fileHash = await sha256Hex(options.fileBuffer);
  const allSkus = parsed.rows.map((r) => r.data.productCode).filter(Boolean);
  const existingMap = await fetchExistingSnapshotsBySkus(db, allSkus);
  const reconciled = reconcileWorkbookRows(parsed.rows, existingMap, parsed.vendorRows.length);

  try {
    const priorSessions = await db
      .select()
      .from(workbookImportSessions)
      .where(eq(workbookImportSessions.fileHash, fileHash))
      .orderBy(desc(workbookImportSessions.updatedAt))
      .limit(1);

    const prior = priorSessions[0];
    if (prior && (prior.status === "in_progress" || prior.status === "failed" || prior.status === "preview")) {
      const processedSet = new Set(prior.processedSkus ?? []);
      return {
        sessionId: prior.id,
        resumedFromSessionId: prior.id,
        fileHash,
        filename: prior.filename,
        status: prior.status,
        sheets: parsed.sheets,
        productSheetName: parsed.productSheetName,
        vendorSheetName: parsed.vendorSheetName,
        columnMappings: parsed.columnMappings,
        unknownColumns: parsed.unknownColumns,
        summary: reconciled.summary,
        rows: reconciled.rows,
        vendorRows: parsed.vendorRows,
        resolutions: prior.resolutions ?? {},
        processedSkus: Array.from(processedSet),
        importedCount: prior.importedCount,
        updatedCount: prior.updatedCount,
        skippedCount: prior.skippedCount,
        errorCount: prior.errorCount,
      };
    }

    const [created] = await db
      .insert(workbookImportSessions)
      .values({
        fileHash,
        filename: options.filename,
        fileSize: options.fileSize,
        status: "preview",
        sheetSummary: parsed.sheets,
        columnMappings: parsed.columnMappings,
        unknownColumns: parsed.unknownColumns,
        parsedRows: reconciled.rows as unknown as Array<Record<string, unknown>>,
        vendorRows: parsed.vendorRows as unknown as Array<Record<string, unknown>>,
        reconciliationSummary: reconciled.summary as unknown as Record<string, unknown>,
        resolutions: {},
        processedSkus: [],
        createdBy: options.user.id,
        createdByName: options.user.displayName,
      })
      .returning();

    return {
      sessionId: created.id,
      resumedFromSessionId: null,
      fileHash,
      filename: created.filename,
      status: created.status,
      sheets: parsed.sheets,
      productSheetName: parsed.productSheetName,
      vendorSheetName: parsed.vendorSheetName,
      columnMappings: parsed.columnMappings,
      unknownColumns: parsed.unknownColumns,
      summary: reconciled.summary,
      rows: reconciled.rows,
      vendorRows: parsed.vendorRows,
      resolutions: {},
      processedSkus: [] as string[],
      importedCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      errorCount: 0,
    };
  } catch (error) {
    if (isMissingTableError(error)) {
      throw new ApiError(
        503,
        "Workbook import session table is not initialized yet. Apply migration 17 first.",
        { code: "MIGRATION_REQUIRED" }
      );
    }
    throw error;
  }
}

export async function getExcelImportSession(options: {
  sessionId: string;
  dbInstance?: typeof defaultDb;
}) {
  const db = options.dbInstance ?? defaultDb;
  const sessionId = assertValidUuid(options.sessionId, "session ID");

  try {
    const rows = await db
      .select()
      .from(workbookImportSessions)
      .where(eq(workbookImportSessions.id, sessionId))
      .limit(1);

    if (rows.length === 0) {
      throw new ApiError(404, "Workbook import session not found");
    }

    const session = rows[0];
    return {
      sessionId: session.id,
      fileHash: session.fileHash,
      filename: session.filename,
      fileSize: session.fileSize,
      status: session.status,
      sheets: session.sheetSummary,
      columnMappings: session.columnMappings,
      unknownColumns: session.unknownColumns,
      summary: session.reconciliationSummary as unknown as ReconciliationSummary,
      rows: session.parsedRows as unknown as ReconciledWorkbookRow[],
      vendorRows: session.vendorRows as unknown as VendorSheetRow[],
      resolutions: session.resolutions ?? {},
      processedSkus: session.processedSkus ?? [],
      importedCount: session.importedCount,
      updatedCount: session.updatedCount,
      skippedCount: session.skippedCount,
      errorCount: session.errorCount,
      lastError: session.lastError,
      batchId: session.batchId,
      createdAt: session.createdAt.toISOString(),
      updatedAt: session.updatedAt.toISOString(),
    };
  } catch (error) {
    if (isMissingTableError(error)) {
      throw new ApiError(
        503,
        "Workbook import session table is not initialized yet. Apply migration 17 first.",
        { code: "MIGRATION_REQUIRED" }
      );
    }
    throw error;
  }
}

export async function buildExcelSessionCsvReport(options: {
  sessionId: string;
  dbInstance?: typeof defaultDb;
}): Promise<{ filename: string; csv: string }> {
  const session = await getExcelImportSession(options);
  const csv = buildWorkbookReconciliationCsv(session.rows, session.resolutions);
  const base = session.filename.replace(/\.xlsx?$/i, "");
  return {
    filename: `${base}-reconciliation-report.csv`,
    csv,
  };
}

export async function confirmExcelImportChunk(options: {
  sessionId: string;
  resolutions?: Record<string, "skip" | "use_incoming">;
  chunkSize?: number;
  user: SessionUser;
  dbInstance?: typeof defaultDb;
}) {
  const db = options.dbInstance ?? defaultDb;
  const sessionId = assertValidUuid(options.sessionId, "session ID");
  const chunkSize = Math.min(250, Math.max(10, Math.trunc(options.chunkSize ?? 120)));

  let session;
  try {
    const found = await db
      .select()
      .from(workbookImportSessions)
      .where(eq(workbookImportSessions.id, sessionId))
      .limit(1);
    session = found[0];
  } catch (error) {
    if (isMissingTableError(error)) {
      throw new ApiError(
        503,
        "Workbook import session table is not initialized yet. Apply migration 17 first.",
        { code: "MIGRATION_REQUIRED" }
      );
    }
    throw error;
  }

  if (!session) {
    throw new ApiError(404, "Workbook import session not found");
  }

  if (session.status === "completed") {
    return {
      ok: true,
      sessionId: session.id,
      batchId: session.batchId,
      batchCode: null,
      status: session.status,
      remainingCount: 0,
      processedCount: (session.processedSkus ?? []).length,
      importedCount: session.importedCount,
      updatedCount: session.updatedCount,
      skippedCount: session.skippedCount,
      errorCount: session.errorCount,
    };
  }

  const mergedResolutions: Record<string, "skip" | "use_incoming"> = {
    ...(session.resolutions ?? {}),
    ...(options.resolutions ?? {}),
  };

  const reconciledRows = session.parsedRows as unknown as ReconciledWorkbookRow[];
  const vendorRows = session.vendorRows as unknown as VendorSheetRow[];
  const processedSet = new Set(session.processedSkus ?? []);

  // Determine exact rows to persist: only 'new' OR 'conflict' explicitly resolved as 'use_incoming'
  const actionableRows = reconciledRows.filter((row) => {
    if (!row.productCode || processedSet.has(row.productCode)) return false;
    if (row.group === "new") return true;
    if (row.group === "conflict" && row.conflictSource === "existing_database") {
      return mergedResolutions[row.productCode] === "use_incoming";
    }
    return false;
  });

  const nonActionableSkus = reconciledRows
    .filter(
      (row) =>
        row.productCode &&
        !processedSet.has(row.productCode) &&
        !(row.group === "new" || (row.group === "conflict" && row.conflictSource === "existing_database" && mergedResolutions[row.productCode] === "use_incoming"))
    )
    .map((row) => row.productCode);

  const slice = actionableRows.slice(0, chunkSize);
  const now = new Date();

  try {
    const result = await withAppTransaction(
      {
        op: "excel_import_chunk",
        statementTimeoutMs: 15000,
        lockTimeoutMs: 10000,
        dbInstance: db,
      },
      async (tx) => {
        // Ensure a parent csvBatches record exists for audit & matching linkage
        let batchId = session.batchId;
        let batchCode: string | null = null;
        if (!batchId) {
          const countRows = await tx
            .select({ count: sql<number>`count(*)::int` })
            .from(csvBatches);
          const seq = (countRows[0]?.count ?? 0) + 1;
          batchCode = `XLSX-${now.getFullYear()}-${String(seq).padStart(4, "0")}-${Math.floor(Math.random() * 900 + 100)}`;
          const [batch] = await tx
            .insert(csvBatches)
            .values({
              batchCode,
              filename: session.filename,
              fileSize: session.fileSize,
              rawCsv: null,
              uploadedBy: options.user.id,
              uploadedAt: now,
              processingStatus: "processing",
              batchType: "csv_import",
              engineVersion: ENGINE_VERSION,
              totalRows: reconciledRows.length,
              validRows: reconciledRows.filter((r) => r.hardIssues.length === 0).length,
              invalidRows: reconciledRows.filter((r) => r.group === "invalid_incomplete").length,
              notes: `Excel workbook import session ${session.id}`,
              createdAt: now,
            })
            .returning({ id: csvBatches.id, batchCode: csvBatches.batchCode });
          batchId = batch.id;
          batchCode = batch.batchCode;
        } else {
          const [existingBatch] = await tx
            .select({ batchCode: csvBatches.batchCode })
            .from(csvBatches)
            .where(eq(csvBatches.id, batchId))
            .limit(1);
          batchCode = existingBatch?.batchCode ?? null;
        }

        const chunkSkus = normalizeIdentifierKeys(slice.map((r) => r.productCode));
        let chunkInserted = 0;
        let chunkUpdated = 0;
        let chunkSkipped = 0;
        const importedForMatch: EngineProduct[] = [];

        if (chunkSkus.length > 0) {
          const existingSnap = await lockMasterProductsForUpdate(tx, chunkSkus);
          const existingBySku = new Map(existingSnap.map((r) => [r.productCode.toUpperCase(), r]));
          const detectedSet = new Set(Object.keys(session.columnMappings ?? {}));

          for (const row of slice) {
            const existing = existingBySku.get(row.productCode.toUpperCase());

            if (!existing) {
              const merged = computeMergedComplianceFields(null, row.data, detectedSet);
              const insertPayload = buildMasterUpsertRow(
                {
                  rowNumber: row.rowNumber,
                  data: row.data,
                  raw: row.raw,
                  isValid: true,
                  issues: [],
                  warnings: row.uncertainFlags,
                },
                merged.values,
                batchId,
                now,
                [],
                1
              );

              const inserted = await tx
                .insert(masterProducts)
                .values(insertPayload)
                .onConflictDoNothing({ target: masterProducts.productCode })
                .returning({ productCode: masterProducts.productCode });

              if (inserted.length === 1) {
                chunkInserted++;
                const [ipRow] = await tx
                  .insert(importedProducts)
                  .values({
                    batchId,
                    rowNumber: row.rowNumber,
                    categoryCode: row.data.categoryCode,
                    productCode: row.productCode,
                    name: row.data.name,
                    description: row.data.description,
                    scanIdentifier: row.data.scanIdentifier,
                    brand: row.data.brand,
                    color: row.data.color,
                    size: row.data.size,
                    lengthCm: row.data.lengthCm,
                    widthCm: row.data.widthCm,
                    heightCm: row.data.heightCm,
                    weightG: row.data.weightG,
                    basePrice: row.data.basePrice !== null ? String(row.data.basePrice) : null,
                    costPrice: row.data.costPrice !== null ? String(row.data.costPrice) : null,
                    mrp: row.data.mrp !== null ? String(row.data.mrp) : null,
                    enabled: row.data.enabled,
                    type: row.data.type,
                    componentProductCode: row.data.componentProductCode,
                    catalogCategory: row.data.catalogCategory,
                    rawData: row.raw,
                    isValid: true,
                    validationIssues: [],
                  })
                  .returning({ id: importedProducts.id });

                if (ipRow) {
                  importedForMatch.push({
                    id: ipRow.id,
                    rowNumber: row.rowNumber,
                    categoryCode: row.data.categoryCode,
                    productCode: row.productCode,
                    name: row.data.name,
                    description: row.data.description,
                    scanIdentifier: row.data.scanIdentifier,
                    brand: row.data.brand,
                    color: row.data.color,
                    size: row.data.size,
                    lengthCm: row.data.lengthCm,
                    widthCm: row.data.widthCm,
                    heightCm: row.data.heightCm,
                    weightG: row.data.weightG,
                    mrp: row.data.mrp,
                    type: row.data.type,
                    catalogCategory: row.data.catalogCategory,
                    cmlNumber: row.data.cmlNumber,
                    isStandard: row.data.isStandard,
                    complianceType: row.data.complianceType,
                    complianceYear: row.data.complianceYear,
                    complianceCategory: row.data.complianceCategory,
                  });
                }
              } else {
                chunkSkipped++;
              }
            } else if (mergedResolutions[row.productCode] === "use_incoming") {
              const diffs = computeExistingProductDiffs(existing, row.data);
              const nextName = row.data.name || existing.name;
              const nextScan = row.data.scanIdentifier ?? existing.scanIdentifier;
              const nextColor = row.data.color ?? existing.color;
              const nextSize = row.data.size ?? existing.size;
              const nextMrp = row.data.mrp !== null ? String(row.data.mrp) : existing.mrp;
              const nextCat = row.data.catalogCategory ?? existing.catalogCategory;
              const nextCml = row.data.cmlNumber ?? existing.cmlNumber;
              const nextStd = row.data.isStandard ?? existing.isStandard;
              const nextYear = row.data.complianceYear ?? existing.complianceYear;

              await tx
                .update(masterProducts)
                .set({
                  name: nextName,
                  scanIdentifier: nextScan,
                  color: nextColor,
                  size: nextSize,
                  mrp: nextMrp,
                  catalogCategory: nextCat,
                  cmlNumber: nextCml,
                  isStandard: nextStd,
                  complianceYear: nextYear,
                  rawData: row.raw,
                  importedFromBatchId: batchId,
                  updatedBy: options.user.id,
                  lastSyncedAt: now,
                  updatedAt: now,
                  rowVersion: existing.rowVersion + 1,
                })
                .where(eq(masterProducts.productCode, existing.productCode));

              for (const diff of diffs) {
                await tx.insert(attributeEditHistory).values({
                  entityType: "master_product",
                  entityKey: existing.productCode,
                  fieldName: diff.field,
                  oldValue: diff.existingValue,
                  newValue: diff.incomingValue,
                  source: "csv_import",
                  editedBy: options.user.id,
                  editedByName: `${options.user.displayName} (Excel reconciliation)`,
                  editedAt: now,
                });
              }

              chunkUpdated++;
            } else {
              // Concurrent row exists and was not explicitly approved for overwrite -> never silently overwrite
              chunkSkipped++;
            }
          }
        }

        // Persist newly imported matches for this chunk
        if (importedForMatch.length > 0) {
          const stickers = await fetchEngineStickers(tx);
          const mappings = await fetchEngineMappings(tx);
          const results = matchBatch(importedForMatch, stickers, mappings);
          if (results.length > 0) {
            await tx.insert(matchResults).values(
              results.map((r) => ({
                batchId: batchId!,
                productId: r.productId,
                stickerId: r.stickerId,
                candidateStickerIds: r.candidateStickerIds,
                status: r.status,
                matchType: r.matchType,
                ruleId: r.ruleId,
                ruleApplied: r.ruleApplied,
                engineVersion: ENGINE_VERSION,
                reviewReason: r.reviewReason,
                conflictWarnings: r.conflictWarnings,
                evidence: r.evidence,
                attributeComparisons: r.attributeComparisons,
                reviewState: "pending",
                lastUpdated: now,
              }))
            );
          }
        }

        const nextProcessed: string[] = Array.from(
          new Set<string>([...Array.from(processedSet), ...slice.map((r) => r.productCode)])
        );
        const remainingActionable = actionableRows.length - slice.length;
        const done = remainingActionable <= 0;

        let totalSkipped = session.skippedCount + chunkSkipped;
        if (done) {
          // Account for non-actionable rows (unchanged / exact duplicate / skipped conflicts)
          const nonActionableCount = nonActionableSkus.length;
          totalSkipped = session.skippedCount + chunkSkipped + nonActionableCount;

          // Safely process unambiguous new Vendor List rows without overwriting existing conflicts
          if (vendorRows.length > 0) {
            const existingVendors = await tx
              .select({
                serialNo: vendorCmlRecords.serialNo,
                vendorName: vendorCmlRecords.vendorName,
                cmlNumber: vendorCmlRecords.cmlNumber,
              })
              .from(vendorCmlRecords);

            let maxSerial = existingVendors.reduce(
              (m, v) => (v.serialNo > m ? v.serialNo : m),
              0
            );
            for (const vr of vendorRows) {
              if (!vr.vendorName || !vr.cmlNumber) continue;
              const match = existingVendors.find(
                (ev) => ev.vendorName.toLowerCase() === vr.vendorName.toLowerCase()
              );
              if (!match) {
                maxSerial += 1;
                await tx
                  .insert(vendorCmlRecords)
                  .values({
                    serialNo: maxSerial,
                    vendorName: vr.vendorName,
                    cmlNumber: vr.cmlNumber,
                    isStandard: vr.isStandard,
                    complianceYear: vr.complianceYear,
                    sourceLabel: "xlsx_vendor_sheet",
                    verificationStatus: "needs_verification",
                    rawRow: vr.raw,
                  })
                  .onConflictDoNothing();
              }
            }
          }

          await tx
            .update(csvBatches)
            .set({ processingStatus: "completed" })
            .where(eq(csvBatches.id, batchId));

          await tx.insert(processingRuns).values({
            batchId,
            engineVersion: ENGINE_VERSION,
            startedAt: now,
            finishedAt: new Date(),
            status: "completed",
            stats: {
              importedCount: session.importedCount + chunkInserted,
              updatedCount: session.updatedCount + chunkUpdated,
              skippedCount: totalSkipped,
            },
          });

          await tx.insert(auditEvents).values({
            actorId: options.user.id,
            actorName: options.user.displayName,
            type: "csv_uploaded",
            title: "Excel workbook reconciled & imported",
            description: `${session.filename} (${session.importedCount + chunkInserted} new, ${session.updatedCount + chunkUpdated} conflict-resolved, ${totalSkipped} skipped).`,
            batchId,
            createdAt: now,
          });
        }

        const [updatedSession] = await tx
          .update(workbookImportSessions)
          .set({
            status: done ? "completed" : "in_progress",
            resolutions: mergedResolutions,
            processedSkus: nextProcessed,
            importedCount: session.importedCount + chunkInserted,
            updatedCount: session.updatedCount + chunkUpdated,
            skippedCount: totalSkipped,
            errorCount: reconciledRows.filter((r) => r.group === "invalid_incomplete").length,
            batchId,
            lastError: null,
            updatedAt: now,
          })
          .where(eq(workbookImportSessions.id, sessionId))
          .returning();

        return {
          ok: true,
          sessionId: updatedSession.id,
          batchId,
          batchCode,
          status: updatedSession.status,
          remainingCount: Math.max(0, remainingActionable),
          processedCount: nextProcessed.length,
          importedCount: updatedSession.importedCount,
          updatedCount: updatedSession.updatedCount,
          skippedCount: updatedSession.skippedCount,
          errorCount: updatedSession.errorCount,
        };
      }
    );

    return result;
  } catch (error) {
    // Record failure outside the rolled-back transaction so resume picks up cleanly
    await db
      .update(workbookImportSessions)
      .set({
        status: "failed",
        resolutions: mergedResolutions,
        lastError: error instanceof Error ? error.message : String(error),
        updatedAt: new Date(),
      })
      .where(eq(workbookImportSessions.id, sessionId))
      .catch(() => {});
    throw error;
  }
}
