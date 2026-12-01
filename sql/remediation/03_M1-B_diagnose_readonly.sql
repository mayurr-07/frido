-- M1-B_diagnose_readonly.sql (Pure Read-Only — Schema, Axis Provenance, SKU-VAL Counts & CSV Dup Preflight)
DO $$
DECLARE v_present_ok integer; v_bad_cols text;
BEGIN
  WITH expected_cols(col_name) AS (VALUES ('length_mm'), ('width_mm'), ('height_mm')),
  actual AS (
    SELECT e.col_name, c.data_type FROM expected_cols e
    LEFT JOIN information_schema.columns c
      ON c.table_schema = 'public' AND c.table_name = 'master_products' AND c.column_name = e.col_name
  )
  SELECT count(*) FILTER (WHERE data_type IN ('text', 'character varying')),
         coalesce(pg_catalog.string_agg(col_name || '=' || coalesce(data_type, 'MISSING'), ', ')
           FILTER (WHERE data_type IS NULL OR data_type NOT IN ('text', 'character varying')), '')
  INTO v_present_ok, v_bad_cols FROM actual;
  IF v_present_ok <> 3 THEN RAISE EXCEPTION 'ABORT M1-B Schema: valid=%, invalid=[%]', v_present_ok, v_bad_cols; END IF;
END $$;

-- 1. Unbounded counts across ALL master_products + SKU-VAL & valid-CSV dup preflight
WITH axis_prep AS (
  SELECT mp.id, mp.product_code, mp.length_mm, mp.width_mm, mp.height_mm,
    (SELECT CASE
      WHEN mp.raw_data IS NULL OR NOT (mp.raw_data ? v.raw_key) THEN 'no_raw_mm_key'
      WHEN pg_catalog.jsonb_typeof(mp.raw_data -> v.raw_key) NOT IN ('string', 'number') THEN 'raw_mm_json_null_or_nonscalar'
      WHEN NULLIF(pg_catalog.btrim(mp.raw_data ->> v.raw_key), '') IS NULL THEN 'raw_mm_blank'
      WHEN NULLIF(pg_catalog.btrim(v.sto_val), '') IS NULL THEN 'stored_blank_with_raw_mm'
      WHEN (pg_catalog.btrim(mp.raw_data ->> v.raw_key) !~ '^[0-9]+(\.[0-9]+)?$' OR pg_catalog.btrim(v.sto_val) !~ '^[0-9]+(\.[0-9]+)?$')
        THEN CASE WHEN pg_catalog.btrim(v.sto_val) = pg_catalog.btrim(mp.raw_data ->> v.raw_key)
                  THEN 'raw_mm_exact_nonnumeric_text' ELSE 'raw_mm_malformed_mismatch' END
      WHEN pg_catalog.btrim(v.sto_val)::numeric = pg_catalog.btrim(mp.raw_data ->> v.raw_key)::numeric THEN 'raw_mm_verified'
      ELSE 'raw_mm_value_mismatch'
    END
    FROM (VALUES (mp.length_mm, 'Length (mm)')) AS v(sto_val, raw_key)) AS l_state,
    (SELECT CASE
      WHEN mp.raw_data IS NULL OR NOT (mp.raw_data ? v.raw_key) THEN 'no_raw_mm_key'
      WHEN pg_catalog.jsonb_typeof(mp.raw_data -> v.raw_key) NOT IN ('string', 'number') THEN 'raw_mm_json_null_or_nonscalar'
      WHEN NULLIF(pg_catalog.btrim(mp.raw_data ->> v.raw_key), '') IS NULL THEN 'raw_mm_blank'
      WHEN NULLIF(pg_catalog.btrim(v.sto_val), '') IS NULL THEN 'stored_blank_with_raw_mm'
      WHEN (pg_catalog.btrim(mp.raw_data ->> v.raw_key) !~ '^[0-9]+(\.[0-9]+)?$' OR pg_catalog.btrim(v.sto_val) !~ '^[0-9]+(\.[0-9]+)?$')
        THEN CASE WHEN pg_catalog.btrim(v.sto_val) = pg_catalog.btrim(mp.raw_data ->> v.raw_key)
                  THEN 'raw_mm_exact_nonnumeric_text' ELSE 'raw_mm_malformed_mismatch' END
      WHEN pg_catalog.btrim(v.sto_val)::numeric = pg_catalog.btrim(mp.raw_data ->> v.raw_key)::numeric THEN 'raw_mm_verified'
      ELSE 'raw_mm_value_mismatch'
    END
    FROM (VALUES (mp.width_mm, 'Width (mm)')) AS v(sto_val, raw_key)) AS w_state,
    (SELECT CASE
      WHEN mp.raw_data IS NULL OR NOT (mp.raw_data ? v.raw_key) THEN 'no_raw_mm_key'
      WHEN pg_catalog.jsonb_typeof(mp.raw_data -> v.raw_key) NOT IN ('string', 'number') THEN 'raw_mm_json_null_or_nonscalar'
      WHEN NULLIF(pg_catalog.btrim(mp.raw_data ->> v.raw_key), '') IS NULL THEN 'raw_mm_blank'
      WHEN NULLIF(pg_catalog.btrim(v.sto_val), '') IS NULL THEN 'stored_blank_with_raw_mm'
      WHEN (pg_catalog.btrim(mp.raw_data ->> v.raw_key) !~ '^[0-9]+(\.[0-9]+)?$' OR pg_catalog.btrim(v.sto_val) !~ '^[0-9]+(\.[0-9]+)?$')
        THEN CASE WHEN pg_catalog.btrim(v.sto_val) = pg_catalog.btrim(mp.raw_data ->> v.raw_key)
                  THEN 'raw_mm_exact_nonnumeric_text' ELSE 'raw_mm_malformed_mismatch' END
      WHEN pg_catalog.btrim(v.sto_val)::numeric = pg_catalog.btrim(mp.raw_data ->> v.raw_key)::numeric THEN 'raw_mm_verified'
      ELSE 'raw_mm_value_mismatch'
    END
    FROM (VALUES (mp.height_mm, 'Height (mm)')) AS v(sto_val, raw_key)) AS h_state
  FROM public.master_products mp
)
SELECT count(*)::int AS total_master_products,
  count(*) FILTER (WHERE l_state = 'raw_mm_verified' AND w_state = 'raw_mm_verified' AND h_state = 'raw_mm_verified')::int AS full_raw_mm_verified_cnt,
  count(*) FILTER (WHERE (l_state <> 'no_raw_mm_key' OR w_state <> 'no_raw_mm_key' OR h_state <> 'no_raw_mm_key')
                     AND NOT (l_state = 'raw_mm_verified' AND w_state = 'raw_mm_verified' AND h_state = 'raw_mm_verified'))::int AS partial_or_mixed_raw_mm_cnt,
  count(*) FILTER (WHERE l_state = 'no_raw_mm_key' AND w_state = 'no_raw_mm_key' AND h_state = 'no_raw_mm_key')::int AS no_raw_mm_keys_cnt,
  (SELECT count(*)::int FROM public.csv_batches WHERE batch_code LIKE 'SKU-VAL-%') AS sku_val_batch_cnt,
  (SELECT count(*)::int FROM public.imported_products ip JOIN public.csv_batches cb ON ip.batch_id = cb.id WHERE cb.batch_code LIKE 'SKU-VAL-%') AS sku_val_row_cnt,
  (SELECT count(*)::int FROM (
     SELECT ip.batch_id, pg_catalog.upper(pg_catalog.btrim(ip.product_code))
     FROM public.imported_products ip JOIN public.csv_batches cb ON ip.batch_id = cb.id
     WHERE ip.is_valid = true AND cb.batch_code NOT LIKE 'SKU-VAL-%'
     GROUP BY ip.batch_id, pg_catalog.upper(pg_catalog.btrim(ip.product_code)) HAVING count(*) > 1
   ) d) AS valid_csv_dup_groups
FROM axis_prep;

-- 2. Diagnostic Sample Only (LIMIT 20 partial/mixed rows; independent of counts above)
WITH axis_prep AS (
  SELECT mp.id, mp.product_code, mp.length_mm, mp.width_mm, mp.height_mm,
    (SELECT CASE
      WHEN mp.raw_data IS NULL OR NOT (mp.raw_data ? v.raw_key) THEN 'no_raw_mm_key'
      WHEN pg_catalog.jsonb_typeof(mp.raw_data -> v.raw_key) NOT IN ('string', 'number') THEN 'raw_mm_json_null_or_nonscalar'
      WHEN NULLIF(pg_catalog.btrim(mp.raw_data ->> v.raw_key), '') IS NULL THEN 'raw_mm_blank'
      WHEN NULLIF(pg_catalog.btrim(v.sto_val), '') IS NULL THEN 'stored_blank_with_raw_mm'
      WHEN (pg_catalog.btrim(mp.raw_data ->> v.raw_key) !~ '^[0-9]+(\.[0-9]+)?$' OR pg_catalog.btrim(v.sto_val) !~ '^[0-9]+(\.[0-9]+)?$')
        THEN CASE WHEN pg_catalog.btrim(v.sto_val) = pg_catalog.btrim(mp.raw_data ->> v.raw_key)
                  THEN 'raw_mm_exact_nonnumeric_text' ELSE 'raw_mm_malformed_mismatch' END
      WHEN pg_catalog.btrim(v.sto_val)::numeric = pg_catalog.btrim(mp.raw_data ->> v.raw_key)::numeric THEN 'raw_mm_verified'
      ELSE 'raw_mm_value_mismatch'
    END FROM (VALUES (mp.length_mm, 'Length (mm)')) AS v(sto_val, raw_key)) AS l_state,
    (SELECT CASE
      WHEN mp.raw_data IS NULL OR NOT (mp.raw_data ? v.raw_key) THEN 'no_raw_mm_key'
      WHEN pg_catalog.jsonb_typeof(mp.raw_data -> v.raw_key) NOT IN ('string', 'number') THEN 'raw_mm_json_null_or_nonscalar'
      WHEN NULLIF(pg_catalog.btrim(mp.raw_data ->> v.raw_key), '') IS NULL THEN 'raw_mm_blank'
      WHEN NULLIF(pg_catalog.btrim(v.sto_val), '') IS NULL THEN 'stored_blank_with_raw_mm'
      WHEN (pg_catalog.btrim(mp.raw_data ->> v.raw_key) !~ '^[0-9]+(\.[0-9]+)?$' OR pg_catalog.btrim(v.sto_val) !~ '^[0-9]+(\.[0-9]+)?$')
        THEN CASE WHEN pg_catalog.btrim(v.sto_val) = pg_catalog.btrim(mp.raw_data ->> v.raw_key)
                  THEN 'raw_mm_exact_nonnumeric_text' ELSE 'raw_mm_malformed_mismatch' END
      WHEN pg_catalog.btrim(v.sto_val)::numeric = pg_catalog.btrim(mp.raw_data ->> v.raw_key)::numeric THEN 'raw_mm_verified'
      ELSE 'raw_mm_value_mismatch'
    END FROM (VALUES (mp.width_mm, 'Width (mm)')) AS v(sto_val, raw_key)) AS w_state,
    (SELECT CASE
      WHEN mp.raw_data IS NULL OR NOT (mp.raw_data ? v.raw_key) THEN 'no_raw_mm_key'
      WHEN pg_catalog.jsonb_typeof(mp.raw_data -> v.raw_key) NOT IN ('string', 'number') THEN 'raw_mm_json_null_or_nonscalar'
      WHEN NULLIF(pg_catalog.btrim(mp.raw_data ->> v.raw_key), '') IS NULL THEN 'raw_mm_blank'
      WHEN NULLIF(pg_catalog.btrim(v.sto_val), '') IS NULL THEN 'stored_blank_with_raw_mm'
      WHEN (pg_catalog.btrim(mp.raw_data ->> v.raw_key) !~ '^[0-9]+(\.[0-9]+)?$' OR pg_catalog.btrim(v.sto_val) !~ '^[0-9]+(\.[0-9]+)?$')
        THEN CASE WHEN pg_catalog.btrim(v.sto_val) = pg_catalog.btrim(mp.raw_data ->> v.raw_key)
                  THEN 'raw_mm_exact_nonnumeric_text' ELSE 'raw_mm_malformed_mismatch' END
      WHEN pg_catalog.btrim(v.sto_val)::numeric = pg_catalog.btrim(mp.raw_data ->> v.raw_key)::numeric THEN 'raw_mm_verified'
      ELSE 'raw_mm_value_mismatch'
    END FROM (VALUES (mp.height_mm, 'Height (mm)')) AS v(sto_val, raw_key)) AS h_state
  FROM public.master_products mp
)
SELECT id, product_code, l_state, w_state, h_state, length_mm, width_mm, height_mm
FROM axis_prep
WHERE (l_state <> 'no_raw_mm_key' OR w_state <> 'no_raw_mm_key' OR h_state <> 'no_raw_mm_key')
  AND NOT (l_state = 'raw_mm_verified' AND w_state = 'raw_mm_verified' AND h_state = 'raw_mm_verified')
ORDER BY product_code LIMIT 20;
