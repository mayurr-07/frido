-- M1-C_indexes.sql (STRICT AUTOCOMMIT ONLY — Run Each Statement Outside Transaction Block)
CREATE INDEX CONCURRENTLY IF NOT EXISTS match_results_batch_status_idx ON public.match_results (batch_id, status);
CREATE INDEX CONCURRENTLY IF NOT EXISTS match_results_batch_product_idx ON public.match_results (batch_id, product_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS match_results_sticker_id_idx ON public.match_results (sticker_id) WHERE sticker_id IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS review_decisions_selected_sticker_idx ON public.review_decisions (selected_sticker_id) WHERE selected_sticker_id IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS sticker_refs_status_identifier_idx ON public.sticker_references (status, sticker_identifier);
CREATE INDEX CONCURRENTLY IF NOT EXISTS sticker_docs_superseded_by_idx ON public.sticker_documents (superseded_by_document_id) WHERE superseded_by_document_id IS NOT NULL;

CREATE UNIQUE INDEX CONCURRENTLY sticker_docs_content_hash_unique
  ON public.sticker_documents (content_hash)
  WHERE content_hash IS NOT NULL AND superseded_by_document_id IS NULL;

CREATE UNIQUE INDEX CONCURRENTLY imported_products_valid_csv_sku_unique
  ON public.imported_products (batch_id, pg_catalog.upper(pg_catalog.btrim(product_code)))
  WHERE is_valid = true AND row_kind = 'csv_import_row';
