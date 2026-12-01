-- M1-B_backfill.sql (Transactional Backfill — Increments row_version ONLY on modified rows, preserves updated_at)
BEGIN;
SET LOCAL search_path = pg_catalog, public;

CREATE OR REPLACE FUNCTION pg_temp.classify_raw_mm_axis(stored_val text, raw_json jsonb, raw_key text)
RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE v_jtype text; v_raw_clean text; v_sto_clean text; v_num_re CONSTANT text := '^[0-9]+(\.[0-9]+)?$';
BEGIN
  IF raw_json IS NULL OR NOT (raw_json ? raw_key) THEN RETURN 'no_raw_mm_key'; END IF;
  v_jtype := pg_catalog.jsonb_typeof(raw_json -> raw_key);
  IF v_jtype = 'null' OR v_jtype NOT IN ('string', 'number') THEN RETURN 'raw_mm_json_null_or_nonscalar'; END IF;
  v_raw_clean := NULLIF(pg_catalog.btrim(raw_json ->> raw_key), '');
  IF v_raw_clean IS NULL THEN RETURN 'raw_mm_blank'; END IF;
  v_sto_clean := NULLIF(pg_catalog.btrim(stored_val), '');
  IF v_sto_clean IS NULL THEN RETURN 'stored_blank_with_raw_mm'; END IF;
  IF v_raw_clean !~ v_num_re OR v_sto_clean !~ v_num_re THEN
    RETURN CASE WHEN v_sto_clean = v_raw_clean THEN 'raw_mm_exact_nonnumeric_text' ELSE 'raw_mm_malformed_mismatch' END;
  END IF;
  IF v_sto_clean::numeric = v_raw_clean::numeric THEN RETURN 'raw_mm_verified'; END IF;
  RETURN 'raw_mm_value_mismatch';
END;
$$;

DO $$
DECLARE
  v_present_ok integer; v_bad_cols text; v_batches integer; v_rows integer;
  v_mp_updated_cnt integer; v_full_raw_mm_cnt integer; v_partial_mm_cnt integer;
  v_partial_sample text; v_sku_val_rows integer; v_valid_csv_dups integer;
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

  SELECT count(*) INTO v_batches FROM public.csv_batches WHERE batch_code LIKE 'SKU-VAL-%';
  SELECT count(*) INTO v_rows FROM public.imported_products ip JOIN public.csv_batches cb ON ip.batch_id = cb.id WHERE cb.batch_code LIKE 'SKU-VAL-%';
  IF v_batches <> 1 OR v_rows <> 6 THEN RAISE EXCEPTION 'ABORT M1-B SKU-VAL=%/%', v_batches, v_rows; END IF;

  UPDATE public.csv_batches SET batch_type = 'sku_validation'
  WHERE batch_code LIKE 'SKU-VAL-%' AND batch_type IS DISTINCT FROM 'sku_validation';

  UPDATE public.imported_products ip SET row_kind = 'sku_validation_row'
  FROM public.csv_batches cb WHERE ip.batch_id = cb.id AND cb.batch_type = 'sku_validation' AND ip.row_kind IS DISTINCT FROM 'sku_validation_row';

  PERFORM 1 FROM public.master_products
  WHERE raw_data ? 'Length (mm)' OR raw_data ? 'Width (mm)' OR raw_data ? 'Height (mm)'
  ORDER BY id FOR UPDATE;

  WITH evaluated AS (
    SELECT id,
      pg_temp.classify_raw_mm_axis(length_mm, raw_data, 'Length (mm)') AS l_state,
      pg_temp.classify_raw_mm_axis(width_mm,  raw_data, 'Width (mm)')  AS w_state,
      pg_temp.classify_raw_mm_axis(height_mm, raw_data, 'Height (mm)') AS h_state
    FROM public.master_products
    WHERE dimension_migration_version = 0
      AND (raw_data ? 'Length (mm)' OR raw_data ? 'Width (mm)' OR raw_data ? 'Height (mm)')
  ),
  computed AS (
    SELECT ev.id,
      CASE WHEN ev.l_state = 'raw_mm_verified' THEN 'raw_mm' ELSE ev.l_state END AS next_l_src,
      CASE WHEN ev.w_state = 'raw_mm_verified' THEN 'raw_mm' ELSE ev.w_state END AS next_w_src,
      CASE WHEN ev.h_state = 'raw_mm_verified' THEN 'raw_mm' ELSE ev.h_state END AS next_h_src,
      CASE WHEN ev.l_state = 'raw_mm_verified' AND ev.w_state = 'raw_mm_verified' AND ev.h_state = 'raw_mm_verified'
           THEN 'raw_mm' ELSE 'partial_raw_mm_needs_review' END AS next_dim_src,
      CASE WHEN ev.l_state = 'raw_mm_verified' AND ev.w_state = 'raw_mm_verified' AND ev.h_state = 'raw_mm_verified'
           THEN 1 ELSE 0 END AS next_mig_ver
    FROM evaluated ev
  )
  UPDATE public.master_products mp
  SET length_unit_source = c.next_l_src, width_unit_source = c.next_w_src, height_unit_source = c.next_h_src,
      dimension_unit_source = c.next_dim_src, dimension_migration_version = c.next_mig_ver,
      row_version = mp.row_version + 1
  FROM computed c
  WHERE mp.id = c.id
    AND (mp.length_unit_source IS DISTINCT FROM c.next_l_src OR mp.width_unit_source IS DISTINCT FROM c.next_w_src
      OR mp.height_unit_source IS DISTINCT FROM c.next_h_src OR mp.dimension_unit_source IS DISTINCT FROM c.next_dim_src
      OR mp.dimension_migration_version IS DISTINCT FROM c.next_mig_ver);

  GET DIAGNOSTICS v_mp_updated_cnt = ROW_COUNT;

  SELECT count(*) INTO v_partial_mm_cnt FROM public.master_products WHERE dimension_unit_source = 'partial_raw_mm_needs_review';
  IF v_partial_mm_cnt > 0 THEN
    SELECT coalesce(pg_catalog.string_agg(item, '; '), '') INTO v_partial_sample FROM (
      SELECT product_code || ' [' || length_unit_source || ',' || width_unit_source || ',' || height_unit_source || ']' AS item
      FROM public.master_products WHERE dimension_unit_source = 'partial_raw_mm_needs_review' ORDER BY product_code LIMIT 20
    ) s;
    RAISE EXCEPTION 'ABORT M1-B: % partial/mixed rows (sample: %)', v_partial_mm_cnt, v_partial_sample;
  END IF;

  SELECT count(*) INTO v_full_raw_mm_cnt FROM public.master_products WHERE dimension_migration_version = 1 AND dimension_unit_source = 'raw_mm';
  IF v_full_raw_mm_cnt <> 20012 THEN RAISE EXCEPTION 'ABORT M1-B: expected 20012, got %', v_full_raw_mm_cnt; END IF;

  SELECT count(*) INTO v_sku_val_rows FROM public.imported_products WHERE row_kind = 'sku_validation_row';
  IF v_sku_val_rows <> 6 THEN RAISE EXCEPTION 'ABORT M1-B: sku_validation_row=%', v_sku_val_rows; END IF;

  SELECT count(*) INTO v_valid_csv_dups FROM (
    SELECT batch_id, pg_catalog.upper(pg_catalog.btrim(product_code)) FROM public.imported_products
    WHERE is_valid = true AND row_kind = 'csv_import_row' GROUP BY batch_id, pg_catalog.upper(pg_catalog.btrim(product_code)) HAVING count(*) > 1
  ) dups;
  IF v_valid_csv_dups > 0 THEN RAISE EXCEPTION 'ABORT M1-B: % valid csv dup groups', v_valid_csv_dups; END IF;

  RAISE NOTICE 'M1-B OK: updated % rows (+1 row_version, updated_at preserved).', v_mp_updated_cnt;
END $$;

COMMIT;
