-- M3_preflight_global_dups_readonly.sql (Read-Only: separates NULL/blank defects from index-consistent active duplicates)
SELECT
  sr.id, sr.document_id, sd.filename, sr.status,
  CASE WHEN sr.sticker_identifier IS NULL THEN 'null_identifier' ELSE 'blank_or_whitespace_identifier' END AS defect_type,
  pg_catalog.length(sr.sticker_identifier) AS raw_len,
  (SELECT count(*)::int FROM public.match_results mr WHERE mr.sticker_id = sr.id) AS linked_match_results,
  (SELECT count(*)::int FROM public.review_decisions rd WHERE rd.selected_sticker_id = sr.id) AS linked_review_decisions
FROM public.sticker_references sr
LEFT JOIN public.sticker_documents sd ON sd.id = sr.document_id
WHERE sr.sticker_identifier IS NULL OR pg_catalog.btrim(sr.sticker_identifier) = ''
ORDER BY sr.status, sr.created_at, sr.id;

WITH dup_ids AS (
  SELECT
    pg_catalog.upper(pg_catalog.btrim(sr.sticker_identifier)) AS norm_id,
    count(*)::int AS active_count,
    (pg_catalog.upper(pg_catalog.btrim(sr.sticker_identifier)) = ANY(ARRAY['FR-ULWC-PL-0626','FR-UPSC-0626','FR-CHTC-0626','FR-WPNC-0626'])) AS is_in_gate_b_4_groups,
    pg_catalog.array_agg(sr.id ORDER BY sr.created_at, sr.id) AS sticker_ids,
    pg_catalog.array_agg(sr.document_id ORDER BY sr.created_at, sr.id) AS document_ids,
    pg_catalog.array_agg(sd.filename ORDER BY sr.created_at, sr.id) AS filenames
  FROM public.sticker_references sr
  LEFT JOIN public.sticker_documents sd ON sd.id = sr.document_id
  WHERE sr.status = 'active'
    AND sr.sticker_identifier IS NOT NULL
    AND pg_catalog.btrim(sr.sticker_identifier) <> ''
  GROUP BY pg_catalog.upper(pg_catalog.btrim(sr.sticker_identifier))
  HAVING count(*) > 1
)
SELECT
  d.norm_id, d.active_count, d.is_in_gate_b_4_groups, d.sticker_ids, d.document_ids, d.filenames,
  (SELECT count(*)::int FROM public.match_results mr WHERE mr.sticker_id = ANY(d.sticker_ids)) AS linked_match_results,
  (SELECT count(*)::int FROM public.review_decisions rd WHERE rd.selected_sticker_id = ANY(d.sticker_ids)) AS linked_review_decisions
FROM dup_ids d
ORDER BY d.is_in_gate_b_4_groups DESC, d.active_count DESC, d.norm_id;

-- Summary Gate (ALL 3 MUST equal 0 prior to M3-B)
SELECT
  (SELECT count(*)::int FROM (
     SELECT pg_catalog.upper(pg_catalog.btrim(sticker_identifier))
     FROM public.sticker_references
     WHERE status = 'active' AND sticker_identifier IS NOT NULL AND pg_catalog.btrim(sticker_identifier) <> ''
     GROUP BY pg_catalog.upper(pg_catalog.btrim(sticker_identifier)) HAVING count(*) > 1
   ) t) AS total_active_dup_groups_tablewide,
  (SELECT count(*)::int FROM (
     SELECT pg_catalog.upper(pg_catalog.btrim(sticker_identifier)) AS norm_id
     FROM public.sticker_references
     WHERE status = 'active' AND sticker_identifier IS NOT NULL AND pg_catalog.btrim(sticker_identifier) <> ''
     GROUP BY pg_catalog.upper(pg_catalog.btrim(sticker_identifier)) HAVING count(*) > 1
   ) o WHERE NOT (o.norm_id = ANY(ARRAY['FR-ULWC-PL-0626','FR-UPSC-0626','FR-CHTC-0626','FR-WPNC-0626']))) AS outside_gate_b_scope_dup_groups,
  (SELECT count(*)::int FROM public.sticker_references
   WHERE status = 'active' AND (sticker_identifier IS NULL OR pg_catalog.btrim(sticker_identifier) = '')) AS active_null_or_blank_identifier_rows;
