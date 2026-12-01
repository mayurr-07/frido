-- M1-B_rollback.sql (Requires M2 rolled back AND M1-C unique CSV index dropped AND Phase 2B drained)
BEGIN;
SET LOCAL search_path = pg_catalog, public;

DO $$
DECLARE v_m2 integer; v_csv_idx integer; v_left_mp integer; v_left_b integer; v_left_ip integer;
BEGIN
  SELECT count(*) INTO v_m2 FROM public.master_products WHERE dimension_unit_source = 'migrated_cm_to_mm';
  IF v_m2 > 0 THEN RAISE EXCEPTION 'ABORT M1-B Rollback: % M2 rows still migrated — roll back M2 first!', v_m2; END IF;

  -- Prevent unique violation when resetting sku_validation_row -> csv_import_row
  SELECT count(*) INTO v_csv_idx
  FROM pg_catalog.pg_class idx JOIN pg_catalog.pg_namespace n ON n.oid = idx.relnamespace
  WHERE n.nspname = 'public' AND idx.relname = 'imported_products_valid_csv_sku_unique';
  IF v_csv_idx > 0 THEN
    RAISE EXCEPTION 'ABORT M1-B Rollback: drop M1-C index imported_products_valid_csv_sku_unique CONCURRENTLY before resetting row_kind!';
  END IF;

  PERFORM 1 FROM public.master_products
  WHERE dimension_unit_source <> 'legacy_unverified' OR dimension_migration_version <> 0
  ORDER BY id FOR UPDATE;

  UPDATE public.master_products
  SET length_unit_source = 'legacy_unverified', width_unit_source = 'legacy_unverified', height_unit_source = 'legacy_unverified',
      dimension_unit_source = 'legacy_unverified', dimension_migration_version = 0, row_version = row_version + 1
  WHERE dimension_unit_source <> 'legacy_unverified' OR dimension_migration_version <> 0;

  UPDATE public.imported_products SET row_kind = 'csv_import_row' WHERE row_kind <> 'csv_import_row';
  UPDATE public.csv_batches SET batch_type = 'csv_import' WHERE batch_type <> 'csv_import';

  SELECT count(*) INTO v_left_mp FROM public.master_products WHERE dimension_unit_source <> 'legacy_unverified' OR dimension_migration_version <> 0;
  SELECT count(*) INTO v_left_b  FROM public.csv_batches WHERE batch_type <> 'csv_import';
  SELECT count(*) INTO v_left_ip FROM public.imported_products WHERE row_kind <> 'csv_import_row';
  IF v_left_mp > 0 OR v_left_b > 0 OR v_left_ip > 0 THEN
    RAISE EXCEPTION 'ABORT M1-B Rollback Postcheck: mp=%, batches=%, rows=%', v_left_mp, v_left_b, v_left_ip;
  END IF;
END $$;

COMMIT;
