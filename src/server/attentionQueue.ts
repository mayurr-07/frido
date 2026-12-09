import { desc, eq } from "drizzle-orm";
import { db as defaultDb } from "@/db";
import {
  attentionQueueResolutions,
  auditEvents,
  csvBatches,
  masterProducts,
  stickerDocuments,
  stickerReferences,
  vendorCmlRecords,
  workbookImportSessions,
} from "@/db/schema";
import {
  classifyCanonicalProductCategory,
  cleanCmlValue,
  extractRawCmlList,
} from "@/lib/productCategories";
import type { ReconciledWorkbookRow } from "@/lib/xlsxImport";
import type { SessionUser } from "@/server/auth";
import { withAppTransaction } from "@/server/dbLocks";
import { ApiError } from "@/server/errors";

export type AttentionIssueType =
  | "uncategorized_product"
  | "missing_required_fields"
  | "conflicting_sku_values"
  | "duplicate_sticker_identifier"
  | "unresolved_vendor_cml_conflict";

export type AttentionResolutionStatus = "open" | "deferred" | "resolved";

export interface AttentionQueueItem {
  issueKey: string;
  issueType: AttentionIssueType;
  severity: "high" | "medium";
  entityType: "master_product" | "sticker_reference" | "workbook_session" | "vendor_cml";
  entityKey: string;
  title: string;
  source: string;
  reason: string;
  details: string[];
  linkHref: string;
  linkLabel: string;
  recommendedAction: string;
  resolutionStatus: AttentionResolutionStatus;
  resolutionNote: string | null;
  resolvedByName: string | null;
  updatedAt: string | null;
}

export interface AttentionQueueResponse {
  items: AttentionQueueItem[];
  counts: {
    allOpen: number;
    deferred: number;
    resolved: number;
    uncategorized_product: number;
    missing_required_fields: number;
    conflicting_sku_values: number;
    duplicate_sticker_identifier: number;
    unresolved_vendor_cml_conflict: number;
  };
}

function isMissingResolutionTableError(error: unknown): boolean {
  const err = error as { code?: string; cause?: { code?: string }; message?: string };
  const code = err?.code ?? err?.cause?.code;
  return (
    code === "42P01" ||
    (typeof err?.message === "string" &&
      /relation "(attention_queue_resolutions|workbook_import_sessions)" does not exist/i.test(
        err.message
      ))
  );
}

export function buildAttentionQueueItems(input: {
  products: Array<{
    productCode: string;
    name: string | null;
    mrp: string | number | null;
    scanIdentifier: string | null;
    categoryCode: string | null;
    catalogCategory: string | null;
    complianceCategory: string | null;
    type: string | null;
    cmlNumber: string | null;
    isStandard: string | null;
    isValid: boolean;
    validationIssues: string[] | null;
    rawData: Record<string, string> | null;
    batchCode: string | null;
  }>;
  stickers: Array<{
    id: string;
    stickerIdentifier: string;
    productName: string;
    documentId: string;
    documentName: string;
    sourcePage: number | null;
    status: string;
    extractionStatus: string;
    missingFields: string[] | null;
    cmlNumber: string | null;
    isStandard: string | null;
  }>;
  vendors: Array<{
    id: string;
    serialNo: number;
    vendorName: string;
    cmlNumber: string | null;
    isStandard: string | null;
    sourceLabel: string;
    verificationStatus: string;
    verificationNote: string | null;
  }>;
  workbookSessions: Array<{
    id: string;
    filename: string;
    status: string;
    parsedRows: unknown;
  }>;
  resolutionsByKey: Map<
    string,
    {
      status: AttentionResolutionStatus;
      note: string | null;
      resolvedByName: string | null;
      updatedAt: Date | null;
    }
  >;
}): AttentionQueueResponse {
  const rawItems: Omit<
    AttentionQueueItem,
    "resolutionStatus" | "resolutionNote" | "resolvedByName" | "updatedAt"
  >[] = [];

  // 1. Uncategorized products & 2. Missing required fields & SKU multi-CM/L conflicts
  for (const product of input.products) {
    const sku = product.productCode;
    const batchSource = product.batchCode ? `Batch ${product.batchCode}` : "master_products";

    const catResult = classifyCanonicalProductCategory({
      catalogCategory: product.catalogCategory,
      complianceCategory: product.complianceCategory,
      categoryCode: product.categoryCode,
      type: product.type,
      rawData: product.rawData,
    });

    if (catResult.isUncategorized) {
      rawItems.push({
        issueKey: `uncategorized:${sku}`,
        issueType: "uncategorized_product",
        severity: "medium",
        entityType: "master_product",
        entityKey: sku,
        title: `${sku} — ${product.name || "Unnamed product"}`,
        source: batchSource,
        reason:
          catResult.reason === "conflicting_category_fields"
            ? `Conflicting canonical category sources (${catResult.sourceField}: "${catResult.rawValue ?? ""}")`
            : catResult.rawValue
              ? `Category value "${catResult.rawValue}" does not map cleanly to Slippers, Sandals, Shoes, Sneakers, or Slides`
              : "Canonical product category is missing; SKU text is never guessed",
        details: [
          `Catalog Category: ${product.catalogCategory || "—"}`,
          `Compliance Category: ${product.complianceCategory || "—"}`,
          `Category Code: ${product.categoryCode || "—"}`,
        ],
        linkHref: `/products/${encodeURIComponent(sku)}`,
        linkLabel: "Open Product Details",
        recommendedAction: "Inspect product source attributes and assign canonical category.",
      });
    }

    const missingReasons: string[] = [...(product.validationIssues ?? [])];
    const numMrp =
      product.mrp === null || product.mrp === undefined || product.mrp === ""
        ? null
        : Number(product.mrp);
    if (numMrp === null || !Number.isFinite(numMrp) || numMrp <= 0) {
      if (!missingReasons.some((r) => /mrp/i.test(r))) {
        missingReasons.push("Missing or non-positive MRP");
      }
    }
    const cleanCml = cleanCmlValue(product.cmlNumber);
    const rawCmls = extractRawCmlList(product.rawData);
    if (!cleanCml && rawCmls.length === 0) {
      missingReasons.push("Missing CM/L compliance number");
    }
    if (!product.isStandard?.trim()) {
      missingReasons.push("Missing BIS IS Standard");
    }

    if (!product.isValid || missingReasons.length > 0) {
      rawItems.push({
        issueKey: `missing_fields:product:${sku}`,
        issueType: "missing_required_fields",
        severity: !product.isValid || numMrp === null ? "high" : "medium",
        entityType: "master_product",
        entityKey: sku,
        title: `${sku} — ${product.name || "Product missing attributes"}`,
        source: batchSource,
        reason: Array.from(new Set(missingReasons)).join("; "),
        details: [
          `Valid flag: ${product.isValid ? "Valid" : "Invalid"}`,
          `MRP: ${numMrp !== null ? `Rs. ${numMrp}` : "Missing"}`,
          `CM/L: ${cleanCml ?? "Missing"}`,
        ],
        linkHref: `/products/${encodeURIComponent(sku)}`,
        linkLabel: "Inspect SKU",
        recommendedAction: "Verify source sheet or update compliance fields with audit note.",
      });
    }

    if (rawCmls.length > 1) {
      rawItems.push({
        issueKey: `vendor_cml_multi:sku:${sku}`,
        issueType: "unresolved_vendor_cml_conflict",
        severity: "high",
        entityType: "master_product",
        entityKey: sku,
        title: `${sku} — Multiple CM/L candidates (${rawCmls.join(", ")})`,
        source: `${batchSource} (CM/L 1..4)`,
        reason: `Product row lists ${rawCmls.length} distinct CM/L values (${rawCmls.join(", ")}); no authoritative manufacturer is auto-selected.`,
        details: rawCmls.map((c, idx) => `Candidate ${idx + 1}: CM/L ${c}`),
        linkHref: `/products/${encodeURIComponent(sku)}`,
        linkLabel: "Select authoritative CM/L",
        recommendedAction: "Confirm active vendor/CM/L from Product Details before printing BIS labels.",
      });
    }
  }

  // Missing required fields on active stickers
  for (const sticker of input.stickers) {
    if (sticker.status !== "active") continue;
    const missing = sticker.missingFields ?? [];
    if (sticker.extractionStatus === "needs_attention" || missing.length > 0) {
      rawItems.push({
        issueKey: `missing_fields:sticker:${sticker.id}`,
        issueType: "missing_required_fields",
        severity: "medium",
        entityType: "sticker_reference",
        entityKey: sticker.id,
        title: `Sticker ${sticker.stickerIdentifier} (${sticker.productName})`,
        source: `${sticker.documentName}${sticker.sourcePage ? ` · Page ${sticker.sourcePage}` : ""}`,
        reason:
          missing.length > 0
            ? `Missing extracted fields: ${missing.join(", ")}`
            : `Sticker extraction flagged as ${sticker.extractionStatus}`,
        details: [
          `Sticker ID: ${sticker.stickerIdentifier}`,
          `CM/L: ${sticker.cmlNumber ?? "Missing"} · IS Standard: ${sticker.isStandard ?? "Missing"}`,
        ],
        linkHref: `/sticker-library`,
        linkLabel: "Open Sticker Library",
        recommendedAction: "Inspect DOCX source and update missing sticker compliance attributes.",
      });
    }
  }

  // 3. Conflicting SKU values from workbook reconciliation sessions
  for (const session of input.workbookSessions) {
    const rows = Array.isArray(session.parsedRows)
      ? (session.parsedRows as ReconciledWorkbookRow[])
      : [];
    for (const row of rows) {
      if (row.group !== "conflict" || !row.productCode) continue;
      const diffText = row.diffs
        .map((d) => `${d.label}: "${d.existingValue ?? "empty"}" vs "${d.incomingValue ?? "empty"}"`)
        .join("; ");
      rawItems.push({
        issueKey: `sku_conflict:${session.id}:${row.productCode}:${row.rowNumber}`,
        issueType: "conflicting_sku_values",
        severity: "high",
        entityType: "workbook_session",
        entityKey: `${session.id}:${row.productCode}`,
        title: `SKU conflict ${row.productCode} (${session.filename})`,
        source: `Excel import "${session.filename}" · Row ${row.rowNumber}`,
        reason:
          row.conflictSource === "within_workbook"
            ? `Duplicate SKU within workbook with conflicting values (${diffText || "differs from earlier row"})`
            : `Incoming workbook differs from existing product (${diffText || "field mismatch"})`,
        details: [
          `Conflict source: ${row.conflictSource ?? "workbook"}`,
          `Session status: ${session.status}`,
        ],
        linkHref: `/products/${encodeURIComponent(row.productCode)}`,
        linkLabel: "Compare Product & History",
        recommendedAction:
          "Review both values in Upload Item Master or Product Details; never overwrite silently.",
      });
    }
  }

  // 4. Duplicate active sticker identifiers
  const stickersByIdent = new Map<string, typeof input.stickers>();
  for (const sticker of input.stickers) {
    if (sticker.status !== "active") continue;
    const key = sticker.stickerIdentifier.trim().toUpperCase();
    if (!key) continue;
    const list = stickersByIdent.get(key) ?? [];
    list.push(sticker);
    stickersByIdent.set(key, list);
  }

  for (const [ident, dupList] of stickersByIdent.entries()) {
    if (dupList.length <= 1) continue;
    rawItems.push({
      issueKey: `dup_sticker:${ident}`,
      issueType: "duplicate_sticker_identifier",
      severity: "high",
      entityType: "sticker_reference",
      entityKey: ident,
      title: `Duplicate active sticker identifier: ${ident} (${dupList.length} records)`,
      source: dupList.map((d) => d.documentName).join(", "),
      reason: `${dupList.length} active sticker records share identifier "${ident}". Auto-selection is disabled.`,
      details: dupList.map(
        (d) =>
          `${d.documentName} (page ${d.sourcePage ?? "?"}) — ${d.productName} · CM/L ${d.cmlNumber ?? "none"}`
      ),
      linkHref: `/sticker-library`,
      linkLabel: "Review in Sticker Library",
      recommendedAction: "Archive superseded duplicate sticker versions intentionally.",
    });
  }

  // 5. Unresolved vendor CM/L conflicts
  const vendorsByName = new Map<string, typeof input.vendors>();
  const vendorsByCml = new Map<string, typeof input.vendors>();
  for (const v of input.vendors) {
    const vKey = v.vendorName.trim().toLowerCase();
    const list = vendorsByName.get(vKey) ?? [];
    list.push(v);
    vendorsByName.set(vKey, list);

    const cleanedCml = cleanCmlValue(v.cmlNumber);
    if (cleanedCml) {
      const cList = vendorsByCml.get(cleanedCml) ?? [];
      cList.push(v);
      vendorsByCml.set(cleanedCml, cList);
    }

    if (v.verificationStatus !== "verified" || !cleanedCml) {
      rawItems.push({
        issueKey: `vendor_unverified:${v.id}`,
        issueType: "unresolved_vendor_cml_conflict",
        severity: "medium",
        entityType: "vendor_cml",
        entityKey: v.id,
        title: `Vendor "${v.vendorName}" (Serial #${v.serialNo})`,
        source: `vendor_cml_records (${v.sourceLabel})`,
        reason: !cleanedCml
          ? "Vendor record is missing a valid CM/L number"
          : `Vendor verification status is "${v.verificationStatus}"${v.verificationNote ? `: ${v.verificationNote}` : ""}`,
        details: [`CM/L: ${v.cmlNumber ?? "Missing"}`, `IS Standard: ${v.isStandard ?? "Missing"}`],
        linkHref: `/sticker-library`,
        linkLabel: "Open Vendor Registry",
        recommendedAction: "Verify BIS/CM-L registration before linking to SKUs.",
      });
    }
  }

  for (const [vKey, group] of vendorsByName.entries()) {
    const distinctCmls = Array.from(
      new Set(group.map((g) => cleanCmlValue(g.cmlNumber)).filter((c): c is string => Boolean(c)))
    );
    if (distinctCmls.length > 1) {
      rawItems.push({
        issueKey: `vendor_multi_cml:${vKey}`,
        issueType: "unresolved_vendor_cml_conflict",
        severity: "high",
        entityType: "vendor_cml",
        entityKey: group[0].vendorName,
        title: `Vendor "${group[0].vendorName}" has ${distinctCmls.length} distinct CM/L numbers`,
        source: "vendor_cml_records",
        reason: `Multiple CM/L numbers (${distinctCmls.join(", ")}) exist for "${group[0].vendorName}" without an authoritative override.`,
        details: group.map(
          (g) => `#${g.serialNo} CM/L ${g.cmlNumber ?? "Missing"} · ${g.isStandard ?? "No std"} (${g.sourceLabel})`
        ),
        linkHref: `/sticker-library`,
        linkLabel: "Inspect Vendor CM/L Table",
        recommendedAction: "Confirm which CM/L applies to each SKU instead of assuming one vendor license.",
      });
    }
  }

  for (const [cml, group] of vendorsByCml.entries()) {
    const distinctVendors = Array.from(new Set(group.map((g) => g.vendorName.trim())));
    if (distinctVendors.length > 1) {
      rawItems.push({
        issueKey: `vendor_shared_cml:${cml}`,
        issueType: "unresolved_vendor_cml_conflict",
        severity: "high",
        entityType: "vendor_cml",
        entityKey: cml,
        title: `Shared CM/L ${cml} across ${distinctVendors.length} vendors`,
        source: `vendor_cml_records`,
        reason: `CM/L "${cml}" is assigned to multiple vendor entries (${distinctVendors.join(", ")}); neither is assumed authoritative.`,
        details: group.map(
          (g) => `#${g.serialNo} ${g.vendorName} · ${g.isStandard ?? "No std"} (${g.sourceLabel})`
        ),
        linkHref: `/sticker-library`,
        linkLabel: "Inspect Vendor CM/L Table",
        recommendedAction: "Confirm vendor/CM-L ownership and mark resolved after verification.",
      });
    }
  }

  // Merge saved review decisions cleanly
  const items: AttentionQueueItem[] = rawItems.map((item) => {
    const saved = input.resolutionsByKey.get(item.issueKey);
    return {
      ...item,
      resolutionStatus: saved?.status ?? "open",
      resolutionNote: saved?.note ?? null,
      resolvedByName: saved?.resolvedByName ?? null,
      updatedAt: saved?.updatedAt?.toISOString() ?? null,
    };
  });

  items.sort((a, b) => {
    const statusRank = (s: AttentionResolutionStatus) =>
      s === "open" ? 0 : s === "deferred" ? 1 : 2;
    const diff = statusRank(a.resolutionStatus) - statusRank(b.resolutionStatus);
    if (diff !== 0) return diff;
    const sevRank = (sev: "high" | "medium") => (sev === "high" ? 0 : 1);
    return sevRank(a.severity) - sevRank(b.severity) || a.title.localeCompare(b.title);
  });

  const openItems = items.filter((i) => i.resolutionStatus === "open");
  return {
    items,
    counts: {
      allOpen: openItems.length,
      deferred: items.filter((i) => i.resolutionStatus === "deferred").length,
      resolved: items.filter((i) => i.resolutionStatus === "resolved").length,
      uncategorized_product: openItems.filter((i) => i.issueType === "uncategorized_product").length,
      missing_required_fields: openItems.filter((i) => i.issueType === "missing_required_fields")
        .length,
      conflicting_sku_values: openItems.filter((i) => i.issueType === "conflicting_sku_values")
        .length,
      duplicate_sticker_identifier: openItems.filter(
        (i) => i.issueType === "duplicate_sticker_identifier"
      ).length,
      unresolved_vendor_cml_conflict: openItems.filter(
        (i) => i.issueType === "unresolved_vendor_cml_conflict"
      ).length,
    },
  };
}

export async function getAttentionQueueData(dbInstance: typeof defaultDb = defaultDb) {
  const [productRows, batchRows, stickerRows, docRows, vendorRows] = await Promise.all([
    dbInstance
      .select({
        productCode: masterProducts.productCode,
        name: masterProducts.name,
        mrp: masterProducts.mrp,
        scanIdentifier: masterProducts.scanIdentifier,
        categoryCode: masterProducts.categoryCode,
        catalogCategory: masterProducts.catalogCategory,
        complianceCategory: masterProducts.complianceCategory,
        type: masterProducts.type,
        cmlNumber: masterProducts.cmlNumber,
        isStandard: masterProducts.isStandard,
        isValid: masterProducts.isValid,
        validationIssues: masterProducts.validationIssues,
        rawData: masterProducts.rawData,
        importedFromBatchId: masterProducts.importedFromBatchId,
      })
      .from(masterProducts),
    dbInstance
      .select({ id: csvBatches.id, batchCode: csvBatches.batchCode })
      .from(csvBatches),
    dbInstance
      .select({
        id: stickerReferences.id,
        stickerIdentifier: stickerReferences.stickerIdentifier,
        productName: stickerReferences.productName,
        documentId: stickerReferences.documentId,
        sourcePage: stickerReferences.sourcePage,
        status: stickerReferences.status,
        extractionStatus: stickerReferences.extractionStatus,
        missingFields: stickerReferences.missingFields,
        cmlNumber: stickerReferences.cmlNumber,
        isStandard: stickerReferences.isStandard,
      })
      .from(stickerReferences),
    dbInstance
      .select({ id: stickerDocuments.id, filename: stickerDocuments.filename })
      .from(stickerDocuments),
    dbInstance
      .select({
        id: vendorCmlRecords.id,
        serialNo: vendorCmlRecords.serialNo,
        vendorName: vendorCmlRecords.vendorName,
        cmlNumber: vendorCmlRecords.cmlNumber,
        isStandard: vendorCmlRecords.isStandard,
        sourceLabel: vendorCmlRecords.sourceLabel,
        verificationStatus: vendorCmlRecords.verificationStatus,
        verificationNote: vendorCmlRecords.verificationNote,
      })
      .from(vendorCmlRecords),
  ]);

  let sessions: Array<{
    id: string;
    filename: string;
    status: string;
    parsedRows: unknown;
  }> = [];
  const resolutionsByKey = new Map<
    string,
    {
      status: AttentionResolutionStatus;
      note: string | null;
      resolvedByName: string | null;
      updatedAt: Date | null;
    }
  >();

  try {
    sessions = await dbInstance
      .select({
        id: workbookImportSessions.id,
        filename: workbookImportSessions.filename,
        status: workbookImportSessions.status,
        parsedRows: workbookImportSessions.parsedRows,
      })
      .from(workbookImportSessions)
      .orderBy(desc(workbookImportSessions.updatedAt))
      .limit(10);
  } catch (error) {
    if (!isMissingResolutionTableError(error)) throw error;
  }

  try {
    const savedRows = await dbInstance.select().from(attentionQueueResolutions);
    for (const r of savedRows) {
      resolutionsByKey.set(r.issueKey, {
        status: r.status as AttentionResolutionStatus,
        note: r.note,
        resolvedByName: r.resolvedByName,
        updatedAt: r.updatedAt,
      });
    }
  } catch (error) {
    if (!isMissingResolutionTableError(error)) throw error;
  }

  const batchCodeById = new Map<string, string>(batchRows.map((b) => [b.id, b.batchCode]));
  const docNameById = new Map<string, string>(docRows.map((d) => [d.id, d.filename]));

  return buildAttentionQueueItems({
    products: productRows.map((p) => ({
      ...p,
      batchCode: p.importedFromBatchId ? (batchCodeById.get(p.importedFromBatchId) ?? null) : null,
    })),
    stickers: stickerRows.map((s) => ({
      ...s,
      documentName: docNameById.get(s.documentId) ?? "Sticker Document",
    })),
    vendors: vendorRows,
    workbookSessions: sessions,
    resolutionsByKey,
  });
}

export async function updateAttentionQueueResolution(options: {
  issueKey: string;
  issueType: AttentionIssueType;
  entityType: "master_product" | "sticker_reference" | "workbook_session" | "vendor_cml";
  entityKey: string;
  status: AttentionResolutionStatus;
  note?: string;
  user: SessionUser;
  dbInstance?: typeof defaultDb;
}) {
  const db = options.dbInstance ?? defaultDb;
  const now = new Date();
  try {
    return await withAppTransaction({ op: "attention_queue_update", dbInstance: db }, async (tx) => {
      const [row] = await tx
        .insert(attentionQueueResolutions)
        .values({
          issueKey: options.issueKey,
          issueType: options.issueType,
          entityType: options.entityType,
          entityKey: options.entityKey,
          status: options.status,
          note: options.note?.trim() || null,
          resolvedBy: options.user.id,
          resolvedByName: options.user.displayName,
          resolvedAt: options.status === "resolved" ? now : null,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: attentionQueueResolutions.issueKey,
          set: {
            status: options.status,
            note: options.note?.trim() || null,
            resolvedBy: options.user.id,
            resolvedByName: options.user.displayName,
            resolvedAt: options.status === "resolved" ? now : null,
            updatedAt: now,
          },
        })
        .returning();

      await tx.insert(auditEvents).values({
        actorId: options.user.id,
        actorName: options.user.displayName,
        type: "review_decision",
        title: `Data queue item marked ${options.status}`,
        description: `${options.issueType} (${options.entityKey}) marked ${options.status}${options.note ? `: ${options.note}` : ""}.`,
        createdAt: now,
      });

      return row;
    });
  } catch (error) {
    if (isMissingResolutionTableError(error)) {
      throw new ApiError(
        503,
        "Attention queue resolution table is not initialized yet. Apply migration 17 first.",
        { code: "MIGRATION_REQUIRED" }
      );
    }
    throw error;
  }
}
