import { relations, sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/* ------------------------------------------------------------------ enums */
export const userRoleEnum = pgEnum("user_role", ["super_admin", "employee"]);
export const matchStatusEnum = pgEnum("match_status", [
  "confirmed",
  "needs_review",
  "conflict",
  "unmatched",
]);
export const extractionStatusEnum = pgEnum("extraction_status", [
  "extracted",
  "needs_attention",
  "conflicted",
]);
export const batchStatusEnum = pgEnum("batch_status", [
  "queued",
  "processing",
  "completed",
  "failed",
]);
export const reviewActionEnum = pgEnum("review_action", [
  "approve",
  "reject",
  "defer",
  "mark_unmatched",
  "reassign_candidate",
]);
export const reportTypeEnum = pgEnum("report_type", [
  "approved_only",
  "complete_report",
  "batch_summary",
  "conflict_report",
  "review_report",
]);

/* ------------------------------------------------------------------ users */
export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    passwordHash: text("password_hash").notNull(),
    displayName: text("display_name").notNull(),
    jobTitle: text("job_title"),
    role: userRoleEnum("role").notNull().default("employee"),
    isActive: boolean("is_active").notNull().default(true),
    preferences: jsonb("preferences")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("users_email_unique").on(t.email)]
);

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("sessions_token_hash_unique").on(t.tokenHash),
    index("sessions_user_idx").on(t.userId),
  ]
);

/* -------------------------------------------------------- sticker library */
export const stickerDocuments = pgTable(
  "sticker_documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    filename: text("filename").notNull(),
    source: text("source").notNull().default("uploaded"), // uploaded | seed_demo
    contentHash: text("content_hash"),
    fileSize: integer("file_size"),
    uploadedBy: uuid("uploaded_by").references(() => users.id, {
      onDelete: "set null",
    }),
    supersededByDocumentId: uuid("superseded_by_document_id").references(
      (): AnyPgColumn => stickerDocuments.id,
      { onDelete: "set null" }
    ),
    version: integer("version").notNull().default(1),
    extractionStatus: extractionStatusEnum("extraction_status")
      .notNull()
      .default("needs_attention"),
    extractionNote: text("extraction_note"),
    extractedAt: timestamp("extracted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("sticker_documents_filename_idx").on(t.filename),
    index("sticker_docs_superseded_by_idx").on(t.supersededByDocumentId),
    check(
      "sticker_docs_no_self_supersede_check",
      sql`${t.supersededByDocumentId} IS NULL OR ${t.supersededByDocumentId} <> ${t.id}`
    ),
  ]
);

export const vendorCmlRecords = pgTable(
  "vendor_cml_records",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    serialNo: integer("serial_no").notNull(),
    vendorName: text("vendor_name").notNull(),
    cmlNumber: text("cml_number"),
    complianceType: text("compliance_type"),
    isStandard: text("is_standard"),
    complianceYear: text("compliance_year"),
    complianceCategory: text("compliance_category"),
    sourceLabel: text("source_label").notNull().default("vendor_cml_table"),
    verificationStatus: text("verification_status").notNull().default("verified"),
    verificationNote: text("verification_note"),
    rawRow: jsonb("raw_row").$type<Record<string, string>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("vendor_cml_source_serial_unique").on(t.sourceLabel, t.serialNo),
    index("vendor_cml_vendor_name_idx").on(t.vendorName),
    index("vendor_cml_number_idx").on(t.cmlNumber),
  ]
);

export const stickerReferences = pgTable(
  "sticker_references",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => stickerDocuments.id, { onDelete: "cascade" }),
    stickerIdentifier: text("sticker_identifier").notNull(),
    productName: text("product_name").notNull(),
    commonName: text("common_name"),
    netQuantity: text("net_quantity"),
    dimensions: text("dimensions"),
    manufacturingMonthYear: text("manufacturing_month_year"),
    batchNumber: text("batch_number"),
    packagedBy: text("packaged_by"),
    marketedBy: text("marketed_by"),
    manufacturerName: text("manufacturer_name"),
    countryOfOrigin: text("country_of_origin"),
    mrp: numeric("mrp", { precision: 12, scale: 2 }),
    customerCare: text("customer_care"),
    colorVariant: text("color_variant"),
    sizeVariant: text("size_variant"),
    category: text("category"),
    cmlNumber: text("cml_number"),
    isStandard: text("is_standard"),
    bisCertificationUrl: text("bis_certification_url"),
    complianceType: text("compliance_type"),
    complianceYear: text("compliance_year"),
    complianceCategory: text("compliance_category"),
    sourcePage: integer("source_page"),
    extractionSequence: integer("extraction_sequence"),
    defaultPrintCopies: integer("default_print_copies").notNull().default(2),
    duplicateCopiesDetected: integer("duplicate_copies_detected").notNull().default(1),
    vendorRecordId: uuid("vendor_record_id").references(() => vendorCmlRecords.id, {
      onDelete: "set null",
    }),
    extendedMetadata: jsonb("extended_metadata")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    originalExtracted: jsonb("original_extracted").$type<Record<string, string | number | null>>(),
    missingFields: jsonb("missing_fields").$type<string[]>().notNull().default([]),
    extractionStatus: extractionStatusEnum("extraction_status")
      .notNull()
      .default("needs_attention"),
    extractionNote: text("extraction_note"),
    familyKey: text("family_key"),
    status: text("status").notNull().default("active"),
    archivedReason: text("archived_reason"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    archivedBy: uuid("archived_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("sticker_refs_identifier_idx").on(t.stickerIdentifier),
    index("sticker_refs_document_idx").on(t.documentId),
    index("sticker_refs_vendor_idx").on(t.vendorRecordId),
    index("sticker_refs_status_identifier_idx").on(t.status, t.stickerIdentifier),
    check("sticker_references_status_check", sql`${t.status} IN ('active', 'archived')`),
  ]
);

/** Explicit, human-approved mapping layer. Never inferred automatically. */
export const productFamilyMappings = pgTable(
  "product_family_mappings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    familyKey: text("family_key").notNull(),
    stickerIdentifier: text("sticker_identifier").notNull(),
    matchField: text("match_field").notNull().default("product_code"), // product_code | scan_identifier
    csvPattern: text("csv_pattern").notNull(),
    note: text("note"),
    approvedBy: uuid("approved_by").references(() => users.id, { onDelete: "set null" }),
    approvedAt: timestamp("approved_at", { withTimezone: true }).notNull().defaultNow(),
    isActive: boolean("is_active").notNull().default(true),
  },
  (t) => [index("family_mappings_family_idx").on(t.familyKey)]
);

/* ------------------------------------------------------------- csv batches */
export const csvBatches = pgTable(
  "csv_batches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    batchCode: text("batch_code").notNull(),
    filename: text("filename").notNull(),
    fileSize: integer("file_size"),
    rawCsv: text("raw_csv"),
    uploadedBy: uuid("uploaded_by").references(() => users.id, { onDelete: "set null" }),
    uploadedAt: timestamp("uploaded_at", { withTimezone: true }).notNull().defaultNow(),
    processingStatus: batchStatusEnum("processing_status").notNull().default("processing"),
    engineVersion: text("engine_version").notNull(),
    totalRows: integer("total_rows").notNull().default(0),
    validRows: integer("valid_rows").notNull().default(0),
    invalidRows: integer("invalid_rows").notNull().default(0),
    confirmedCount: integer("confirmed_count").notNull().default(0),
    needsReviewCount: integer("needs_review_count").notNull().default(0),
    conflictCount: integer("conflict_count").notNull().default(0),
    unmatchedCount: integer("unmatched_count").notNull().default(0),
    notes: text("notes"),
    errorMessage: text("error_message"),
    batchType: text("batch_type").notNull().default("csv_import"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("csv_batches_code_unique").on(t.batchCode),
    index("csv_batches_uploaded_at_idx").on(t.uploadedAt),
    check("csv_batches_batch_type_check", sql`${t.batchType} IN ('csv_import', 'sku_validation')`),
  ]
);

export const importedProducts = pgTable(
  "imported_products",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    batchId: uuid("batch_id")
      .notNull()
      .references(() => csvBatches.id, { onDelete: "cascade" }),
    rowNumber: integer("row_number").notNull(),
    categoryCode: text("category_code"),
    productCode: text("product_code").notNull(),
    name: text("name"),
    description: text("description"),
    scanIdentifier: text("scan_identifier"),
    brand: text("brand"),
    color: text("color"),
    size: text("size"),
    lengthCm: text("length_cm"),
    widthCm: text("width_cm"),
    heightCm: text("height_cm"),
    weightG: text("weight_g"),
    basePrice: numeric("base_price", { precision: 12, scale: 2 }),
    costPrice: numeric("cost_price", { precision: 12, scale: 2 }),
    mrp: numeric("mrp", { precision: 12, scale: 2 }),
    enabled: boolean("enabled"),
    type: text("type"),
    componentProductCode: text("component_product_code"),
    catalogCategory: text("catalog_category"),
    rawData: jsonb("raw_data").$type<Record<string, string>>().notNull().default({}),
    isValid: boolean("is_valid").notNull().default(true),
    validationIssues: jsonb("validation_issues").$type<string[]>().notNull().default([]),
    rowKind: text("row_kind").notNull().default("csv_import_row"),
  },
  (t) => [
    index("imported_products_batch_idx").on(t.batchId),
    index("imported_products_code_idx").on(t.productCode),
    check(
      "imported_products_row_kind_check",
      sql`${t.rowKind} IN ('csv_import_row', 'sku_validation_row')`
    ),
  ]
);

export const matchResults = pgTable(
  "match_results",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    batchId: uuid("batch_id")
      .notNull()
      .references(() => csvBatches.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => importedProducts.id, { onDelete: "cascade" }),
    stickerId: uuid("sticker_id").references(() => stickerReferences.id, {
      onDelete: "set null",
    }),
    candidateStickerIds: jsonb("candidate_sticker_ids")
      .$type<string[]>()
      .notNull()
      .default([]),
    status: matchStatusEnum("status").notNull(),
    matchType: text("match_type").notNull(),
    ruleId: text("rule_id").notNull(),
    ruleApplied: text("rule_applied").notNull(),
    engineVersion: text("engine_version").notNull(),
    reviewReason: text("review_reason"),
    conflictWarnings: jsonb("conflict_warnings").$type<string[]>().notNull().default([]),
    evidence: jsonb("evidence")
      .$type<Array<{ code: string; type: string; title: string; detail: string }>>()
      .notNull()
      .default([]),
    attributeComparisons: jsonb("attribute_comparisons")
      .$type<Array<{ attribute: string; csvValue: string | null; stickerValue: string | null; alignment: string }>>()
      .notNull()
      .default([]),
    reviewState: text("review_state").notNull().default("pending"), // pending | approved | rejected | deferred
    reviewedBy: uuid("reviewed_by").references(() => users.id, { onDelete: "set null" }),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    lastUpdated: timestamp("last_updated", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("match_results_batch_idx").on(t.batchId),
    index("match_results_status_idx").on(t.status),
  ]
);

export const reviewDecisions = pgTable(
  "review_decisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    matchId: uuid("match_id")
      .notNull()
      .references(() => matchResults.id, { onDelete: "cascade" }),
    reviewerId: uuid("reviewer_id").references(() => users.id, { onDelete: "set null" }),
    reviewerName: text("reviewer_name").notNull(),
    action: reviewActionEnum("action").notNull(),
    previousStatus: matchStatusEnum("previous_status").notNull(),
    newStatus: matchStatusEnum("new_status").notNull(),
    selectedStickerId: uuid("selected_sticker_id").references(() => stickerReferences.id, {
      onDelete: "set null",
    }),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("review_decisions_match_idx").on(t.matchId)]
);

export const auditEvents = pgTable(
  "audit_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    actorName: text("actor_name").notNull(),
    type: text("type").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    batchId: uuid("batch_id").references(() => csvBatches.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("audit_events_created_idx").on(t.createdAt)]
);

export const reports = pgTable(
  "reports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    reportCode: text("report_code").notNull(),
    batchId: uuid("batch_id")
      .notNull()
      .references(() => csvBatches.id, { onDelete: "cascade" }),
    reportType: reportTypeEnum("report_type").notNull(),
    generatedBy: uuid("generated_by").references(() => users.id, { onDelete: "set null" }),
    generatedByName: text("generated_by_name").notNull(),
    generatedAt: timestamp("generated_at", { withTimezone: true }).notNull().defaultNow(),
    productCount: integer("product_count").notNull().default(0),
    status: text("status").notNull().default("ready"),
    r2Key: text("r2_key"),
    fileSize: integer("file_size"),
    jobId: uuid("job_id"),
    attemptCount: integer("attempt_count").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    workerLeaseId: uuid("worker_lease_id"),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    errorMessage: text("error_message"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("reports_code_unique").on(t.reportCode),
    index("reports_batch_idx").on(t.batchId),
    check("reports_status_check", sql`${t.status} IN ('ready', 'queued', 'processing', 'failed')`),
  ]
);

export const processingRuns = pgTable(
  "processing_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    batchId: uuid("batch_id")
      .notNull()
      .references(() => csvBatches.id, { onDelete: "cascade" }),
    engineVersion: text("engine_version").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    status: text("status").notNull().default("completed"),
    stats: jsonb("stats").$type<Record<string, number>>().notNull().default({}),
  },
  (t) => [index("processing_runs_batch_idx").on(t.batchId)]
);

/* --------------------------------------------------------------- relations */
export const stickerDocumentRelations = relations(stickerDocuments, ({ one, many }) => ({
  references: many(stickerReferences),
  supersededByDocument: one(stickerDocuments, {
    fields: [stickerDocuments.supersededByDocumentId],
    references: [stickerDocuments.id],
  }),
}));

export const vendorCmlRelations = relations(vendorCmlRecords, ({ many }) => ({
  stickers: many(stickerReferences),
}));

export const stickerReferenceRelations = relations(stickerReferences, ({ one }) => ({
  document: one(stickerDocuments, {
    fields: [stickerReferences.documentId],
    references: [stickerDocuments.id],
  }),
  vendor: one(vendorCmlRecords, {
    fields: [stickerReferences.vendorRecordId],
    references: [vendorCmlRecords.id],
  }),
  archivedByUser: one(users, {
    fields: [stickerReferences.archivedBy],
    references: [users.id],
  }),
}));

export const matchResultRelations = relations(matchResults, ({ one, many }) => ({
  batch: one(csvBatches, {
    fields: [matchResults.batchId],
    references: [csvBatches.id],
  }),
  product: one(importedProducts, {
    fields: [matchResults.productId],
    references: [importedProducts.id],
  }),
  sticker: one(stickerReferences, {
    fields: [matchResults.stickerId],
    references: [stickerReferences.id],
  }),
  decisions: many(reviewDecisions),
}));

export const csvBatchRelations = relations(csvBatches, ({ many }) => ({
  products: many(importedProducts),
  matches: many(matchResults),
  reports: many(reports),
}));

/* -------------------------------------------------------- master products */
/**
 * Canonical, deduplicated product catalogue.
 * Populated by the seed script from the latest imported_products record
 * per unique product_code. Never batch-scoped — provides fast SKU lookup.
 */
export const masterProducts = pgTable(
  "master_products",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    productCode: text("product_code").notNull(),
    name: text("name"),
    scanIdentifier: text("scan_identifier"),
    categoryCode: text("category_code"),
    brand: text("brand"),
    color: text("color"),
    size: text("size"),
    lengthMm: text("length_mm"),
    widthMm: text("width_mm"),
    heightMm: text("height_mm"),
    weightG: text("weight_g"),
    basePrice: numeric("base_price", { precision: 12, scale: 2 }),
    costPrice: numeric("cost_price", { precision: 12, scale: 2 }),
    mrp: numeric("mrp", { precision: 12, scale: 2 }),
    enabled: boolean("enabled"),
    type: text("type"),
    catalogCategory: text("catalog_category"),
    cmlNumber: text("cml_number"),
    isStandard: text("is_standard"),
    complianceType: text("compliance_type"),
    complianceYear: text("compliance_year"),
    complianceCategory: text("compliance_category"),
    manualEditedFields: jsonb("manual_edited_fields").$type<string[]>().notNull().default([]),
    rawData: jsonb("raw_data").$type<Record<string, string>>().notNull().default({}),
    isValid: boolean("is_valid").notNull().default(true),
    validationIssues: jsonb("validation_issues").$type<string[]>().notNull().default([]),
    importedFromBatchId: uuid("imported_from_batch_id").references(() => csvBatches.id, {
      onDelete: "set null",
    }),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
    rowVersion: integer("row_version").notNull().default(1),
    dimensionUnitSource: text("dimension_unit_source").notNull().default("legacy_unverified"),
    lengthUnitSource: text("length_unit_source").notNull().default("legacy_unverified"),
    widthUnitSource: text("width_unit_source").notNull().default("legacy_unverified"),
    heightUnitSource: text("height_unit_source").notNull().default("legacy_unverified"),
    dimensionMigrationVersion: integer("dimension_migration_version").notNull().default(0),
    dimensionPreMigration: jsonb("dimension_pre_migration").$type<Record<string, unknown> | null>(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("master_products_code_unique").on(t.productCode),
    index("master_products_scan_id_idx").on(t.scanIdentifier),
    index("master_products_category_idx").on(t.categoryCode),
  ]
);

/* -------------------------------------------------- custom sticker templates */
export const customStickerTemplates = pgTable(
  "custom_sticker_templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    /** JSON layout descriptor: { width_mm, height_mm, fields: [...] } */
    layoutConfig: jsonb("layout_config").$type<Record<string, unknown>>().notNull().default({}),
    /** JSON field config: mapping of fieldKey → { label, x, y, fontSize, fontWeight, align } */
    fieldConfig: jsonb("field_config").$type<Record<string, unknown>>().notNull().default({}),
    isPublished: boolean("is_published").notNull().default(false),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("custom_sticker_templates_created_by_idx").on(t.createdBy),
    index("custom_sticker_templates_created_at_idx").on(t.createdAt),
  ]
);

/* -------------------------------------------------- attribute edit history */
export const attributeEditHistory = pgTable(
  "attribute_edit_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    entityType: text("entity_type").notNull(), // "master_product" | "sticker_reference"
    entityKey: text("entity_key").notNull(), // productCode or stickerReference.id
    fieldName: text("field_name").notNull(),
    oldValue: text("old_value"),
    newValue: text("new_value"),
    source: text("source").notNull().default("manual_edit"), // "manual_edit" | "csv_import" | "csv_reimport_skipped" | "docx_extract"
    editedBy: uuid("edited_by").references(() => users.id, { onDelete: "set null" }),
    editedByName: text("edited_by_name").notNull(),
    editedAt: timestamp("edited_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("attribute_edit_history_entity_idx").on(t.entityType, t.entityKey, t.editedAt),
  ]
);

/* ------------------------------------------- workbook import & queue tables */
export const workbookImportSessions = pgTable(
  "workbook_import_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    fileHash: text("file_hash").notNull(),
    filename: text("filename").notNull(),
    fileSize: integer("file_size").notNull(),
    status: text("status").notNull().default("preview"), // preview | in_progress | completed | failed
    sheetSummary: jsonb("sheet_summary")
      .$type<Array<{ name: string; rowCount: number; headers: string[]; role: string }>>()
      .notNull()
      .default([]),
    columnMappings: jsonb("column_mappings")
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    unknownColumns: jsonb("unknown_columns").$type<string[]>().notNull().default([]),
    parsedRows: jsonb("parsed_rows")
      .$type<Array<Record<string, unknown>>>()
      .notNull()
      .default([]),
    vendorRows: jsonb("vendor_rows")
      .$type<Array<Record<string, unknown>>>()
      .notNull()
      .default([]),
    reconciliationSummary: jsonb("reconciliation_summary")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    resolutions: jsonb("resolutions")
      .$type<Record<string, "skip" | "use_incoming">>()
      .notNull()
      .default({}),
    processedSkus: jsonb("processed_skus").$type<string[]>().notNull().default([]),
    importedCount: integer("imported_count").notNull().default(0),
    updatedCount: integer("updated_count").notNull().default(0),
    skippedCount: integer("skipped_count").notNull().default(0),
    errorCount: integer("error_count").notNull().default(0),
    lastError: text("last_error"),
    batchId: uuid("batch_id").references(() => csvBatches.id, { onDelete: "set null" }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdByName: text("created_by_name").notNull().default("System"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("workbook_import_sessions_hash_idx").on(t.fileHash),
    index("workbook_import_sessions_status_idx").on(t.status, t.updatedAt),
  ]
);

export const attentionQueueResolutions = pgTable(
  "attention_queue_resolutions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    issueKey: text("issue_key").notNull(),
    issueType: text("issue_type").notNull(),
    entityType: text("entity_type").notNull(),
    entityKey: text("entity_key").notNull(),
    status: text("status").notNull().default("open"), // open | deferred | resolved
    note: text("note"),
    resolvedBy: uuid("resolved_by").references(() => users.id, { onDelete: "set null" }),
    resolvedByName: text("resolved_by_name"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("attention_queue_issue_key_unique").on(t.issueKey),
    index("attention_queue_status_idx").on(t.status, t.issueType),
  ]
);

export type UserRow = typeof users.$inferSelect;
export type VendorCmlRecordRow = typeof vendorCmlRecords.$inferSelect;
export type StickerDocumentRow = typeof stickerDocuments.$inferSelect;
export type StickerReferenceRow = typeof stickerReferences.$inferSelect;
export type CsvBatchRow = typeof csvBatches.$inferSelect;
export type ImportedProductRow = typeof importedProducts.$inferSelect;
export type MatchResultRow = typeof matchResults.$inferSelect;
export type ReviewDecisionRow = typeof reviewDecisions.$inferSelect;
export type AuditEventRow = typeof auditEvents.$inferSelect;
export type ReportRow = typeof reports.$inferSelect;
export type MasterProductRow = typeof masterProducts.$inferSelect;
export type CustomStickerTemplateRow = typeof customStickerTemplates.$inferSelect;
export type AttributeEditHistoryRow = typeof attributeEditHistory.$inferSelect;
export type WorkbookImportSessionRow = typeof workbookImportSessions.$inferSelect;
export type AttentionQueueResolutionRow = typeof attentionQueueResolutions.$inferSelect;
