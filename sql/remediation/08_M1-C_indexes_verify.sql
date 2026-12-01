-- M1-C_indexes_verify.sql (Read-Only Catalog Verification: AM, Flags, Expressions & Partial Predicates Across All 8 M1-C Indexes)
DO $$
DECLARE v_bad text;
BEGIN
  WITH expected_idx(tbl, iname, req_unique, exp_pred_norms) AS (
    VALUES
      ('match_results',      'match_results_batch_status_idx',         false, ARRAY['']),
      ('match_results',      'match_results_batch_product_idx',        false, ARRAY['']),
      ('match_results',      'match_results_sticker_id_idx',           false, ARRAY['(sticker_idISNOTNULL)', 'sticker_idISNOTNULL']),
      ('review_decisions',   'review_decisions_selected_sticker_idx',  false, ARRAY['(selected_sticker_idISNOTNULL)', 'selected_sticker_idISNOTNULL']),
      ('sticker_references', 'sticker_refs_status_identifier_idx',     false, ARRAY['']),
      ('sticker_documents',  'sticker_docs_superseded_by_idx',         false, ARRAY['(superseded_by_document_idISNOTNULL)', 'superseded_by_document_idISNOTNULL']),
      ('sticker_documents',  'sticker_docs_content_hash_unique',       true,  ARRAY['((content_hashISNOTNULL)AND(superseded_by_document_idISNULL))', '(content_hashISNOTNULLANDsuperseded_by_document_idISNULL)']),
      ('imported_products',  'imported_products_valid_csv_sku_unique', true,  ARRAY['((is_valid=true)AND(row_kind=''csv_import_row''))', '(is_valid=trueANDrow_kind=''csv_import_row'')', '(is_validAND(row_kind=''csv_import_row''))'])
  ),
  checked AS (
    SELECT e.*, am.amname, i.indisvalid, i.indisready, i.indislive, i.indisunique,
      pg_catalog.replace(pg_catalog.regexp_replace(coalesce(pg_catalog.pg_get_expr(i.indpred, i.indrelid), ''), '\s+', '', 'g'), '::text', '') AS pred_norm,
      pg_catalog.regexp_replace(coalesce(pg_catalog.pg_get_expr(i.indexprs, i.indrelid), ''), '\s+', '', 'g') AS expr_norm
    FROM expected_idx e
    LEFT JOIN pg_catalog.pg_namespace n ON n.nspname = 'public'
    LEFT JOIN pg_catalog.pg_class tbl ON tbl.relname = e.tbl AND tbl.relnamespace = n.oid
    LEFT JOIN pg_catalog.pg_class idx ON idx.relname = e.iname AND idx.relnamespace = n.oid
    LEFT JOIN pg_catalog.pg_am am ON am.oid = idx.relam
    LEFT JOIN pg_catalog.pg_index i ON i.indexrelid = idx.oid AND i.indrelid = tbl.oid
  )
  SELECT pg_catalog.string_agg(iname || '(valid=' || coalesce(indisvalid::text,'MISSING') || ',am=' || coalesce(amname,'NULL') || ',pred=' || pred_norm || ')', '; ')
  INTO v_bad
  FROM checked
  WHERE indisvalid IS DISTINCT FROM true OR indisready IS DISTINCT FROM true OR indislive IS DISTINCT FROM true
     OR indisunique IS DISTINCT FROM req_unique OR amname IS DISTINCT FROM 'btree'
     OR NOT (pred_norm = ANY(exp_pred_norms))
     OR (iname = 'imported_products_valid_csv_sku_unique' AND expr_norm NOT IN ('upper(btrim(product_code))', 'upper(trim(product_code))'));

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'ABORT M1-C Index Verify: invalid/missing/mismatched indexes [%]', v_bad;
  END IF;
END $$;
