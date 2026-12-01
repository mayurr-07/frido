-- M1-C_preflight_readonly.sql (Read-Only)
WITH dup_docs AS (
  SELECT sd.content_hash, count(*)::int AS doc_count,
    pg_catalog.array_agg(sd.id ORDER BY sd.created_at, sd.id) AS document_ids,
    pg_catalog.array_agg(sd.filename ORDER BY sd.created_at, sd.id) AS filenames,
    pg_catalog.array_agg(sd.created_at ORDER BY sd.created_at, sd.id) AS created_timestamps
  FROM public.sticker_documents sd
  WHERE sd.content_hash IS NOT NULL AND sd.superseded_by_document_id IS NULL
  GROUP BY sd.content_hash HAVING count(*) > 1
),
ref_counts AS (
  SELECT d.content_hash,
    count(DISTINCT sr.id)::int AS linked_total_sticker_refs,
    count(DISTINCT sr.id) FILTER (WHERE sr.status = 'active')::int AS linked_active_sticker_refs,
    count(DISTINCT sr.id) FILTER (WHERE sr.status = 'archived')::int AS linked_archived_sticker_refs,
    count(DISTINCT mr.id)::int AS linked_match_results,
    count(DISTINCT rd.id)::int AS linked_review_decisions
  FROM dup_docs d
  LEFT JOIN public.sticker_references sr ON sr.document_id = ANY(d.document_ids)
  LEFT JOIN public.match_results mr ON mr.sticker_id = sr.id
  LEFT JOIN public.review_decisions rd ON rd.selected_sticker_id = sr.id
  GROUP BY d.content_hash
)
SELECT d.*, rc.linked_total_sticker_refs, rc.linked_active_sticker_refs, rc.linked_archived_sticker_refs,
       rc.linked_match_results, rc.linked_review_decisions
FROM dup_docs d JOIN ref_counts rc USING (content_hash)
ORDER BY d.doc_count DESC, d.content_hash;

-- Verify zero invalid or cyclic supersede chains
SELECT child.id AS superseded_doc_id, child.content_hash AS child_hash,
       child.superseded_by_document_id AS target_doc_id, parent.content_hash AS target_hash,
       parent.superseded_by_document_id AS target_superseded_by
FROM public.sticker_documents child
LEFT JOIN public.sticker_documents parent ON parent.id = child.superseded_by_document_id
WHERE child.superseded_by_document_id IS NOT NULL
  AND (parent.id IS NULL OR parent.superseded_by_document_id IS NOT NULL OR parent.content_hash IS DISTINCT FROM child.content_hash);

-- Mandatory Zero Gate
SELECT
  (SELECT count(*)::int FROM (
     SELECT content_hash FROM public.sticker_documents
     WHERE content_hash IS NOT NULL AND superseded_by_document_id IS NULL
     GROUP BY content_hash HAVING count(*) > 1
   ) h) AS duplicate_content_hash_groups,
  (SELECT count(*)::int FROM (
     SELECT batch_id, pg_catalog.upper(pg_catalog.btrim(product_code)) FROM public.imported_products
     WHERE is_valid = true AND row_kind = 'csv_import_row'
     GROUP BY batch_id, pg_catalog.upper(pg_catalog.btrim(product_code)) HAVING count(*) > 1
   ) c) AS duplicate_valid_csv_sku_groups;
