-- M2_di01_6rows.sql
BEGIN;
SET LOCAL search_path = pg_catalog, public;

DO $$
DECLARE
  v_target_ids uuid[] := ARRAY[
    '89a3293c-95ec-4553-897e-c1387ad8b109'::uuid,'4fde51f3-432a-4171-bec7-51e5e91915ec'::uuid,
    'a33d014f-d255-4aec-a38c-b41c01dc77d9'::uuid,'6650bfaf-86b4-40b5-82cd-fc96f2a3eccf'::uuid,
    'e4d7a97c-2b06-4a15-b852-73b96330e80a'::uuid,'1502a915-abaa-4bd5-b608-3a930d9c5bf2'::uuid
  ];
  v_locked_cnt integer; v_already_fully_migrated integer; v_divergent_migrated integer;
  v_baseline_ok integer; v_updated_cnt integer; v_post_ok integer; v_migration_ts timestamptz;
BEGIN
  PERFORM 1 FROM public.master_products WHERE id = ANY(v_target_ids) ORDER BY id FOR UPDATE;
  GET DIAGNOSTICS v_locked_cnt = ROW_COUNT;
  IF v_locked_cnt <> 6 THEN RAISE EXCEPTION 'ABORT M2 Lock: %', v_locked_cnt; END IF;
  v_migration_ts := pg_catalog.clock_timestamp();

  WITH expected(id, code, pre_l, pre_w, pre_h, post_l, post_w, post_h) AS (
    VALUES
      ('89a3293c-95ec-4553-897e-c1387ad8b109'::uuid,'FRD-INS-DG-M','27.5','9.2','1.4','275','92','14'),
      ('4fde51f3-432a-4171-bec7-51e5e91915ec'::uuid,'FRD-INS-DG-M-26','27.5','9.2','1.4','275','92','14'),
      ('a33d014f-d255-4aec-a38c-b41c01dc77d9'::uuid,'FRD-SIT-CX-BLK','45','36','8','450','360','80'),
      ('6650bfaf-86b4-40b5-82cd-fc96f2a3eccf'::uuid,'FRD-SIT-CX-BLK-26','45','36','8','450','360','80'),
      ('e4d7a97c-2b06-4a15-b852-73b96330e80a'::uuid,'FRD-SLP-CRV-STD','60','35','11.5','600','350','115'),
      ('1502a915-abaa-4bd5-b608-3a930d9c5bf2'::uuid,'FRD-WALK-RECOVERY-SLIDE-M','28','11','5.5','280','110','55')
  )
  SELECT
    count(*) FILTER (WHERE mp.id IS NOT NULL AND mp.product_code = e.code AND mp.dimension_migration_version = 1
      AND mp.dimension_unit_source = 'migrated_cm_to_mm' AND mp.length_unit_source = 'migrated_cm_to_mm'
      AND mp.width_unit_source = 'migrated_cm_to_mm' AND mp.height_unit_source = 'migrated_cm_to_mm'
      AND mp.length_mm = e.post_l AND mp.width_mm = e.post_w AND mp.height_mm = e.post_h
      AND mp.dimension_pre_migration->>'length_mm' = e.pre_l AND mp.dimension_pre_migration->>'width_mm' = e.pre_w AND mp.dimension_pre_migration->>'height_mm' = e.pre_h
      AND mp.dimension_pre_migration ? 'updated_at' AND mp.dimension_pre_migration ? 'migration_updated_at'
      AND mp.dimension_pre_migration ? 'last_synced_at' AND mp.dimension_pre_migration ? 'manual_edited_fields'
      AND mp.dimension_pre_migration ? 'imported_from_batch_id' AND mp.dimension_pre_migration ? 'migration_row_version'
      AND mp.updated_at IS NOT DISTINCT FROM (mp.dimension_pre_migration->>'migration_updated_at')::timestamptz
      AND mp.last_synced_at IS NOT DISTINCT FROM (mp.dimension_pre_migration->>'last_synced_at')::timestamptz
      AND mp.manual_edited_fields IS NOT DISTINCT FROM (mp.dimension_pre_migration->'manual_edited_fields')
      AND mp.imported_from_batch_id IS NOT DISTINCT FROM (mp.dimension_pre_migration->>'imported_from_batch_id')::uuid
      AND mp.row_version = (mp.dimension_pre_migration->>'migration_row_version')::integer),
    count(*) FILTER (WHERE mp.id IS NOT NULL AND (mp.dimension_migration_version = 1 OR mp.dimension_pre_migration IS NOT NULL)
      AND NOT (mp.product_code = e.code AND mp.dimension_migration_version = 1
        AND mp.dimension_unit_source = 'migrated_cm_to_mm' AND mp.length_unit_source = 'migrated_cm_to_mm'
        AND mp.width_unit_source = 'migrated_cm_to_mm' AND mp.height_unit_source = 'migrated_cm_to_mm'
        AND mp.length_mm = e.post_l AND mp.width_mm = e.post_w AND mp.height_mm = e.post_h
        AND mp.dimension_pre_migration->>'length_mm' = e.pre_l AND mp.dimension_pre_migration->>'width_mm' = e.pre_w AND mp.dimension_pre_migration->>'height_mm' = e.pre_h
        AND mp.dimension_pre_migration ? 'updated_at' AND mp.dimension_pre_migration ? 'migration_updated_at'
        AND mp.dimension_pre_migration ? 'last_synced_at' AND mp.dimension_pre_migration ? 'manual_edited_fields'
        AND mp.dimension_pre_migration ? 'imported_from_batch_id' AND mp.dimension_pre_migration ? 'migration_row_version'
        AND mp.updated_at IS NOT DISTINCT FROM (mp.dimension_pre_migration->>'migration_updated_at')::timestamptz
        AND mp.last_synced_at IS NOT DISTINCT FROM (mp.dimension_pre_migration->>'last_synced_at')::timestamptz
        AND mp.manual_edited_fields IS NOT DISTINCT FROM (mp.dimension_pre_migration->'manual_edited_fields')
        AND mp.imported_from_batch_id IS NOT DISTINCT FROM (mp.dimension_pre_migration->>'imported_from_batch_id')::uuid
        AND mp.row_version = (mp.dimension_pre_migration->>'migration_row_version')::integer))
  INTO v_already_fully_migrated, v_divergent_migrated FROM expected e LEFT JOIN public.master_products mp ON mp.id = e.id;

  IF v_divergent_migrated > 0 OR (v_already_fully_migrated > 0 AND v_already_fully_migrated < 6) THEN
    RAISE EXCEPTION 'ABORT M2 Idempotency: ok=%, divergent=%', v_already_fully_migrated, v_divergent_migrated;
  END IF;
  IF v_already_fully_migrated = 6 THEN RETURN; END IF;

  WITH expected(id, code, pre_l, pre_w, pre_h) AS (
    VALUES ('89a3293c-95ec-4553-897e-c1387ad8b109'::uuid,'FRD-INS-DG-M','27.5','9.2','1.4'),('4fde51f3-432a-4171-bec7-51e5e91915ec'::uuid,'FRD-INS-DG-M-26','27.5','9.2','1.4'),
           ('a33d014f-d255-4aec-a38c-b41c01dc77d9'::uuid,'FRD-SIT-CX-BLK','45','36','8'),('6650bfaf-86b4-40b5-82cd-fc96f2a3eccf'::uuid,'FRD-SIT-CX-BLK-26','45','36','8'),
           ('e4d7a97c-2b06-4a15-b852-73b96330e80a'::uuid,'FRD-SLP-CRV-STD','60','35','11.5'),('1502a915-abaa-4bd5-b608-3a930d9c5bf2'::uuid,'FRD-WALK-RECOVERY-SLIDE-M','28','11','5.5')
  )
  SELECT count(*) INTO v_baseline_ok FROM expected e JOIN public.master_products mp ON mp.id = e.id
  WHERE mp.product_code = e.code AND mp.imported_from_batch_id = '1ef7b2b4-51cc-4670-b9ff-e03b5e2f074f'::uuid
    AND mp.dimension_migration_version = 0 AND mp.dimension_unit_source = 'legacy_unverified'
    AND mp.length_unit_source = 'legacy_unverified' AND mp.width_unit_source = 'legacy_unverified' AND mp.height_unit_source = 'legacy_unverified'
    AND mp.length_mm = e.pre_l AND mp.width_mm = e.pre_w AND mp.height_mm = e.pre_h
    AND NOT (mp.raw_data ? 'Length (mm)' OR mp.raw_data ? 'Width (mm)' OR mp.raw_data ? 'Height (mm)')
    AND (mp.raw_data ? 'Length' AND mp.raw_data ? 'Width' AND mp.raw_data ? 'Height')
    AND NOT (mp.manual_edited_fields ?| ARRAY['lengthMm','widthMm','heightMm']);
  IF v_baseline_ok <> 6 THEN RAISE EXCEPTION 'ABORT M2 Baseline: %', v_baseline_ok; END IF;

  UPDATE public.master_products mp SET
    dimension_pre_migration = pg_catalog.jsonb_build_object(
      'length_mm', mp.length_mm, 'width_mm', mp.width_mm, 'height_mm', mp.height_mm,
      'updated_at', mp.updated_at, 'last_synced_at', mp.last_synced_at, 'manual_edited_fields', mp.manual_edited_fields,
      'imported_from_batch_id', mp.imported_from_batch_id, 'pre_row_version', mp.row_version,
      'migration_row_version', mp.row_version + 1, 'migration_updated_at', v_migration_ts),
    length_mm = pg_catalog.regexp_replace(((mp.length_mm::numeric * 10)::numeric(12,2))::text, '\.?0+$', ''),
    width_mm  = pg_catalog.regexp_replace(((mp.width_mm::numeric  * 10)::numeric(12,2))::text, '\.?0+$', ''),
    height_mm = pg_catalog.regexp_replace(((mp.height_mm::numeric * 10)::numeric(12,2))::text, '\.?0+$', ''),
    length_unit_source = 'migrated_cm_to_mm', width_unit_source = 'migrated_cm_to_mm', height_unit_source = 'migrated_cm_to_mm',
    dimension_unit_source = 'migrated_cm_to_mm', dimension_migration_version = 1, row_version = mp.row_version + 1, updated_at = v_migration_ts
  WHERE mp.id = ANY(v_target_ids) AND mp.dimension_migration_version = 0;
  GET DIAGNOSTICS v_updated_cnt = ROW_COUNT;
  IF v_updated_cnt <> 6 THEN RAISE EXCEPTION 'ABORT M2 Update: %', v_updated_cnt; END IF;

  WITH expected(id, code, post_l, post_w, post_h) AS (
    VALUES ('89a3293c-95ec-4553-897e-c1387ad8b109'::uuid,'FRD-INS-DG-M','275','92','14'),('4fde51f3-432a-4171-bec7-51e5e91915ec'::uuid,'FRD-INS-DG-M-26','275','92','14'),
           ('a33d014f-d255-4aec-a38c-b41c01dc77d9'::uuid,'FRD-SIT-CX-BLK','450','360','80'),('6650bfaf-86b4-40b5-82cd-fc96f2a3eccf'::uuid,'FRD-SIT-CX-BLK-26','450','360','80'),
           ('e4d7a97c-2b06-4a15-b852-73b96330e80a'::uuid,'FRD-SLP-CRV-STD','600','350','115'),('1502a915-abaa-4bd5-b608-3a930d9c5bf2'::uuid,'FRD-WALK-RECOVERY-SLIDE-M','280','110','55')
  )
  SELECT count(*) INTO v_post_ok FROM expected e JOIN public.master_products mp ON mp.id = e.id
  WHERE mp.product_code = e.code AND mp.dimension_migration_version = 1 AND mp.dimension_unit_source = 'migrated_cm_to_mm'
    AND mp.length_mm = e.post_l AND mp.width_mm = e.post_w AND mp.height_mm = e.post_h
    AND mp.row_version = (mp.dimension_pre_migration->>'migration_row_version')::integer;
  IF v_post_ok <> 6 THEN RAISE EXCEPTION 'ABORT M2 Postcondition: %', v_post_ok; END IF;
END $$;

COMMIT;
