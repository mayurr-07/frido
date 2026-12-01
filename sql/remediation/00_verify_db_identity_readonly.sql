-- 00_verify_db_identity_readonly.sql (Read-Only Database Identity & Remediation Baseline Check)
SELECT
  pg_catalog.current_database() AS database_name,
  pg_catalog.current_user AS connected_user,
  pg_catalog.inet_server_addr()::text AS server_addr,
  pg_catalog.inet_server_port() AS server_port,
  pg_catalog.current_setting('server_version') AS server_version,
  pg_catalog.pg_postmaster_start_time() AS server_started_at,
  pg_catalog.pg_is_in_recovery() AS is_replica;

SELECT
  (SELECT count(*)::int FROM public.users) AS users_count,
  (SELECT count(*)::int FROM public.vendor_cml_records) AS vendor_cml_count,
  (SELECT count(*)::int FROM public.sticker_documents) AS sticker_documents_count,
  (SELECT count(*)::int FROM public.sticker_references) AS sticker_references_count,
  (SELECT count(*)::int FROM public.master_products) AS master_products_count,
  (SELECT count(*)::int FROM public.csv_batches) AS csv_batches_count,
  (SELECT count(*)::int FROM public.imported_products) AS imported_products_count,
  (SELECT count(*)::int FROM public.match_results) AS match_results_count,
  (SELECT count(*)::int FROM public.review_decisions) AS review_decisions_count,
  (SELECT count(*)::int FROM public.reports) AS reports_count,
  (SELECT count(*)::int FROM public.custom_sticker_templates) AS custom_templates_count;

SELECT
  (SELECT count(*)::int FROM information_schema.columns
   WHERE table_schema = 'public'
     AND ((table_name = 'master_products' AND column_name IN ('row_version','dimension_unit_source','length_unit_source','width_unit_source','height_unit_source','dimension_migration_version','dimension_pre_migration'))
       OR (table_name = 'sticker_documents' AND column_name = 'superseded_by_document_id')
       OR (table_name = 'sticker_references' AND column_name IN ('status','archived_reason','archived_at','archived_by'))
       OR (table_name = 'csv_batches' AND column_name = 'batch_type')
       OR (table_name = 'imported_products' AND column_name = 'row_kind')
       OR (table_name = 'reports' AND column_name IN ('status','r2_key','file_size','job_id','attempt_count','max_attempts','worker_lease_id','locked_at','error_message','completed_at')))) AS present_m1a_columns,
  (SELECT count(*)::int FROM pg_catalog.pg_class idx
   JOIN pg_catalog.pg_namespace n ON n.oid = idx.relnamespace
   WHERE n.nspname = 'public'
     AND idx.relname IN (
       'match_results_batch_status_idx', 'match_results_batch_product_idx', 'match_results_sticker_id_idx',
       'review_decisions_selected_sticker_idx', 'sticker_refs_status_identifier_idx', 'sticker_docs_superseded_by_idx',
       'sticker_docs_content_hash_unique', 'imported_products_valid_csv_sku_unique',
       'sticker_refs_active_identifier_upper_unique'
     )) AS present_remediation_indexes;
