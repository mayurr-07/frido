-- M1-C_rollback.sql
-- Step 1 (STRICT AUTOCOMMIT ONLY): Concurrent drops outside transactions
DROP INDEX CONCURRENTLY IF EXISTS public.imported_products_valid_csv_sku_unique;
DROP INDEX CONCURRENTLY IF EXISTS public.sticker_docs_content_hash_unique;
DROP INDEX CONCURRENTLY IF EXISTS public.sticker_docs_superseded_by_idx;
DROP INDEX CONCURRENTLY IF EXISTS public.sticker_refs_status_identifier_idx;
DROP INDEX CONCURRENTLY IF EXISTS public.review_decisions_selected_sticker_idx;
DROP INDEX CONCURRENTLY IF EXISTS public.match_results_sticker_id_idx;
DROP INDEX CONCURRENTLY IF EXISTS public.match_results_batch_product_idx;
DROP INDEX CONCURRENTLY IF EXISTS public.match_results_batch_status_idx;

-- Step 2 (Executable Post-Rollback Verify): Must return remaining_m1c_indexes = 0
SELECT count(*)::int AS remaining_m1c_indexes
FROM pg_catalog.pg_class idx
JOIN pg_catalog.pg_namespace n ON n.oid = idx.relnamespace
WHERE n.nspname = 'public'
  AND idx.relname IN (
    'imported_products_valid_csv_sku_unique', 'sticker_docs_content_hash_unique', 'sticker_docs_superseded_by_idx',
    'sticker_refs_status_identifier_idx', 'review_decisions_selected_sticker_idx', 'match_results_sticker_id_idx',
    'match_results_batch_product_idx', 'match_results_batch_status_idx'
  );
-- Note: Non-destructive M1-C supersede undo (if needed ONLY after dropping sticker_docs_content_hash_unique):
--   BEGIN; SET LOCAL search_path = pg_catalog, public;
--   UPDATE public.sticker_documents SET superseded_by_document_id = NULL WHERE id = ANY(ARRAY['<DUP_DOC_UUID>'::uuid]); COMMIT;
