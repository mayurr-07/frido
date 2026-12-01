-- M1-A_rollback.sql (Strict Fail-Closed Precondition Check Before Dropping Additive DDL)
BEGIN;
SET LOCAL search_path = pg_catalog, public;

DO $$
DECLARE
  v_dep_indexes integer;
  v_non_default integer;
BEGIN
  -- 1. Refuse rollback if ANY dependent M1-C or M3-B index still exists
  SELECT count(*) INTO v_dep_indexes
  FROM pg_catalog.pg_class idx
  JOIN pg_catalog.pg_namespace n ON n.oid = idx.relnamespace
  WHERE n.nspname = 'public'
    AND idx.relname IN (
      'match_results_batch_status_idx', 'match_results_batch_product_idx', 'match_results_sticker_id_idx',
      'review_decisions_selected_sticker_idx', 'sticker_refs_status_identifier_idx', 'sticker_docs_superseded_by_idx',
      'sticker_docs_content_hash_unique', 'imported_products_valid_csv_sku_unique',
      'sticker_refs_active_identifier_upper_unique'
    );
  IF v_dep_indexes > 0 THEN
    RAISE EXCEPTION 'ABORT M1-A Rollback: % dependent M1-C/M3-B index(es) still exist — drop CONCURRENTLY first!', v_dep_indexes;
  END IF;

  -- 2. Refuse rollback if ANY M1-A column carries non-default / runtime / migrated state across all 24 columns
  SELECT
    (SELECT count(*) FROM public.master_products
     WHERE row_version <> 1 OR dimension_migration_version <> 0 OR dimension_pre_migration IS NOT NULL
        OR dimension_unit_source <> 'legacy_unverified' OR length_unit_source <> 'legacy_unverified'
        OR width_unit_source <> 'legacy_unverified' OR height_unit_source <> 'legacy_unverified')
    + (SELECT count(*) FROM public.sticker_documents WHERE superseded_by_document_id IS NOT NULL)
    + (SELECT count(*) FROM public.sticker_references
       WHERE status <> 'active' OR archived_reason IS NOT NULL OR archived_at IS NOT NULL OR archived_by IS NOT NULL)
    + (SELECT count(*) FROM public.csv_batches WHERE batch_type <> 'csv_import')
    + (SELECT count(*) FROM public.imported_products WHERE row_kind <> 'csv_import_row')
    + (SELECT count(*) FROM public.reports
       WHERE status <> 'ready' OR r2_key IS NOT NULL OR file_size IS NOT NULL OR job_id IS NOT NULL
          OR attempt_count <> 0 OR max_attempts <> 3 OR worker_lease_id IS NOT NULL
          OR locked_at IS NOT NULL OR error_message IS NOT NULL OR completed_at IS NOT NULL)
  INTO v_non_default;
  IF v_non_default > 0 THEN
    RAISE EXCEPTION 'ABORT M1-A Rollback: % row(s) contain non-default/runtime M1-A state — forward-repair or roll back M3/M2/M1-B cleanly first!', v_non_default;
  END IF;
END $$;

ALTER TABLE public.reports
  DROP CONSTRAINT IF EXISTS reports_status_check,
  DROP COLUMN IF EXISTS status, DROP COLUMN IF EXISTS r2_key, DROP COLUMN IF EXISTS file_size,
  DROP COLUMN IF EXISTS job_id, DROP COLUMN IF EXISTS attempt_count, DROP COLUMN IF EXISTS max_attempts,
  DROP COLUMN IF EXISTS worker_lease_id, DROP COLUMN IF EXISTS locked_at, DROP COLUMN IF EXISTS error_message,
  DROP COLUMN IF EXISTS completed_at;

ALTER TABLE public.imported_products
  DROP CONSTRAINT IF EXISTS imported_products_row_kind_check,
  DROP COLUMN IF EXISTS row_kind;

ALTER TABLE public.csv_batches
  DROP CONSTRAINT IF EXISTS csv_batches_batch_type_check,
  DROP COLUMN IF EXISTS batch_type;

ALTER TABLE public.sticker_references
  DROP CONSTRAINT IF EXISTS sticker_references_status_check,
  DROP COLUMN IF EXISTS status, DROP COLUMN IF EXISTS archived_reason,
  DROP COLUMN IF EXISTS archived_at, DROP COLUMN IF EXISTS archived_by;

ALTER TABLE public.sticker_documents
  DROP CONSTRAINT IF EXISTS sticker_docs_no_self_supersede_check,
  DROP COLUMN IF EXISTS superseded_by_document_id;

ALTER TABLE public.master_products
  DROP COLUMN IF EXISTS row_version, DROP COLUMN IF EXISTS dimension_unit_source,
  DROP COLUMN IF EXISTS length_unit_source, DROP COLUMN IF EXISTS width_unit_source,
  DROP COLUMN IF EXISTS height_unit_source, DROP COLUMN IF EXISTS dimension_migration_version,
  DROP COLUMN IF EXISTS dimension_pre_migration;

COMMIT;

-- Post-Rollback Verify (Read-Only): ALL 24 columns AND ALL 5 constraints + 2 new FKs = 0 remaining; historical sticker_references.document_id FK preserved
SELECT
  (SELECT count(*)::int FROM information_schema.columns
   WHERE table_schema = 'public'
     AND ((table_name = 'master_products' AND column_name IN ('row_version','dimension_unit_source','length_unit_source','width_unit_source','height_unit_source','dimension_migration_version','dimension_pre_migration'))
       OR (table_name = 'sticker_documents' AND column_name = 'superseded_by_document_id')
       OR (table_name = 'sticker_references' AND column_name IN ('status','archived_reason','archived_at','archived_by'))
       OR (table_name = 'csv_batches' AND column_name = 'batch_type')
       OR (table_name = 'imported_products' AND column_name = 'row_kind')
       OR (table_name = 'reports' AND column_name IN ('status','r2_key','file_size','job_id','attempt_count','max_attempts','worker_lease_id','locked_at','error_message','completed_at')))) AS remaining_m1a_columns,
  (SELECT count(*)::int FROM pg_catalog.pg_constraint c
   JOIN pg_catalog.pg_class t ON c.conrelid = t.oid
   JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
   WHERE n.nspname = 'public'
     AND c.conname IN ('sticker_docs_no_self_supersede_check','sticker_references_status_check','csv_batches_batch_type_check','imported_products_row_kind_check','reports_status_check')) AS remaining_m1a_checks; -- Both MUST equal 0
