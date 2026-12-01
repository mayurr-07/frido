-- M2_rollback_6rows.sql
BEGIN;
SET LOCAL search_path = pg_catalog, public;

DO $$
DECLARE
  v_target_ids uuid[] := ARRAY[
    '89a3293c-95ec-4553-897e-c1387ad8b109'::uuid,'4fde51f3-432a-4171-bec7-51e5e91915ec'::uuid,
    'a33d014f-d255-4aec-a38c-b41c01dc77d9'::uuid,'6650bfaf-86b4-40b5-82cd-fc96f2a3eccf'::uuid,
    'e4d7a97c-2b06-4a15-b852-73b96330e80a'::uuid,'1502a915-abaa-4bd5-b608-3a930d9c5bf2'::uuid
  ];
  v_locked_cnt integer; v_already_restored integer; v_divergent_restored integer;
  v_ready_to_restore integer; v_post_edit_count integer; v_updated_cnt integer; v_post_restored integer;
  v_rollback_ts timestamptz := pg_catalog.clock_timestamp();
BEGIN
  PERFORM 1 FROM public.master_products WHERE id = ANY(v_target_ids) ORDER BY id FOR UPDATE;
  GET DIAGNOSTICS v_locked_cnt = ROW_COUNT;
  IF v_locked_cnt <> 6 THEN RAISE EXCEPTION 'ABORT M2 Rollback Lock: %', v_locked_cnt; END IF;

  WITH expected(id, code, pre_l, pre_w, pre_h) AS (
    VALUES ('89a3293c-95ec-4553-897e-c1387ad8b109'::uuid,'FRD-INS-DG-M','27.5','9.2','1.4'),
           ('4fde51f3-432a-4171-bec7-51e5e91915ec'::uuid,'FRD-INS-DG-M-26','27.5','9.2','1.4'),
           ('a33d014f-d255-4aec-a38c-b41c01dc77d9'::uuid,'FRD-SIT-CX-BLK','45','36','8'),
           ('6650bfaf-86b4-40b5-82cd-fc96f2a3eccf'::uuid,'FRD-SIT-CX-BLK-26','45','36','8'),
           ('e4d7a97c-2b06-4a15-b852-73b96330e80a'::uuid,'FRD-SLP-CRV-STD','60','35','11.5'),
           ('1502a915-abaa-4bd5-b608-3a930d9c5bf2'::uuid,'FRD-WALK-RECOVERY-SLIDE-M','28','11','5.5')
  )
  SELECT
    count(*) FILTER (WHERE mp.id IS NOT NULL AND mp.product_code = e.code AND mp.dimension_migration_version = 0
      AND mp.dimension_unit_source = 'legacy_unverified' AND mp.length_unit_source = 'legacy_unverified'
      AND mp.width_unit_source = 'legacy_unverified' AND mp.height_unit_source = 'legacy_unverified'
      AND mp.length_mm = e.pre_l AND mp.width_mm = e.pre_w AND mp.height_mm = e.pre_h
      AND mp.dimension_pre_migration ? 'rollback_row_version'
      AND mp.row_version = (mp.dimension_pre_migration->>'rollback_row_version')::integer
      AND mp.row_version = (mp.dimension_pre_migration->>'migration_row_version')::integer + 1
      AND mp.updated_at IS NOT DISTINCT FROM (mp.dimension_pre_migration->>'updated_at')::timestamptz
      AND mp.last_synced_at IS NOT DISTINCT FROM (mp.dimension_pre_migration->>'last_synced_at')::timestamptz
      AND mp.manual_edited_fields IS NOT DISTINCT FROM (mp.dimension_pre_migration->'manual_edited_fields')
      AND mp.imported_from_batch_id IS NOT DISTINCT FROM (mp.dimension_pre_migration->>'imported_from_batch_id')::uuid),
    count(*) FILTER (WHERE mp.id IS NOT NULL AND mp.dimension_migration_version = 0 AND (mp.dimension_pre_migration ? 'rollback_row_version')
      AND NOT (mp.product_code = e.code AND mp.dimension_unit_source = 'legacy_unverified'
        AND mp.length_unit_source = 'legacy_unverified' AND mp.width_unit_source = 'legacy_unverified' AND mp.height_unit_source = 'legacy_unverified'
        AND mp.length_mm = e.pre_l AND mp.width_mm = e.pre_w AND mp.height_mm = e.pre_h
        AND mp.row_version = (mp.dimension_pre_migration->>'rollback_row_version')::integer
        AND mp.row_version = (mp.dimension_pre_migration->>'migration_row_version')::integer + 1
        AND mp.updated_at IS NOT DISTINCT FROM (mp.dimension_pre_migration->>'updated_at')::timestamptz
        AND mp.last_synced_at IS NOT DISTINCT FROM (mp.dimension_pre_migration->>'last_synced_at')::timestamptz
        AND mp.manual_edited_fields IS NOT DISTINCT FROM (mp.dimension_pre_migration->'manual_edited_fields')
        AND mp.imported_from_batch_id IS NOT DISTINCT FROM (mp.dimension_pre_migration->>'imported_from_batch_id')::uuid))
  INTO v_already_restored, v_divergent_restored FROM expected e LEFT JOIN public.master_products mp ON mp.id = e.id;

  IF v_divergent_restored > 0 OR (v_already_restored > 0 AND v_already_restored < 6) THEN
    RAISE EXCEPTION 'ABORT M2 Rollback Idempotency: ok=%, divergent=%', v_already_restored, v_divergent_restored;
  END IF;
  IF v_already_restored = 6 THEN RETURN; END IF;

  WITH expected(id, code, post_l, post_w, post_h) AS (
    VALUES ('89a3293c-95ec-4553-897e-c1387ad8b109'::uuid,'FRD-INS-DG-M','275','92','14'),
           ('4fde51f3-432a-4171-bec7-51e5e91915ec'::uuid,'FRD-INS-DG-M-26','275','92','14'),
           ('a33d014f-d255-4aec-a38c-b41c01dc77d9'::uuid,'FRD-SIT-CX-BLK','450','360','80'),
           ('6650bfaf-86b4-40b5-82cd-fc96f2a3eccf'::uuid,'FRD-SIT-CX-BLK-26','450','360','80'),
           ('e4d7a97c-2b06-4a15-b852-73b96330e80a'::uuid,'FRD-SLP-CRV-STD','600','350','115'),
           ('1502a915-abaa-4bd5-b608-3a930d9c5bf2'::uuid,'FRD-WALK-RECOVERY-SLIDE-M','280','110','55')
  )
  SELECT
    count(*) FILTER (WHERE mp.id IS NOT NULL AND mp.product_code = e.code AND mp.dimension_migration_version = 1
      AND mp.dimension_unit_source = 'migrated_cm_to_mm' AND mp.length_mm = e.post_l AND mp.width_mm = e.post_w AND mp.height_mm = e.post_h
      AND mp.updated_at IS NOT DISTINCT FROM (mp.dimension_pre_migration->>'migration_updated_at')::timestamptz
      AND mp.last_synced_at IS NOT DISTINCT FROM (mp.dimension_pre_migration->>'last_synced_at')::timestamptz
      AND mp.imported_from_batch_id IS NOT DISTINCT FROM (mp.dimension_pre_migration->>'imported_from_batch_id')::uuid
      AND mp.manual_edited_fields IS NOT DISTINCT FROM (mp.dimension_pre_migration->'manual_edited_fields')
      AND mp.row_version = (mp.dimension_pre_migration->>'migration_row_version')::integer),
    count(*) FILTER (WHERE mp.id IS NULL OR mp.updated_at IS DISTINCT FROM (mp.dimension_pre_migration->>'migration_updated_at')::timestamptz
      OR mp.last_synced_at IS DISTINCT FROM (mp.dimension_pre_migration->>'last_synced_at')::timestamptz
      OR mp.manual_edited_fields IS DISTINCT FROM (mp.dimension_pre_migration->'manual_edited_fields')
      OR mp.imported_from_batch_id IS DISTINCT FROM (mp.dimension_pre_migration->>'imported_from_batch_id')::uuid
      OR mp.row_version IS DISTINCT FROM (mp.dimension_pre_migration->>'migration_row_version')::integer)
  INTO v_ready_to_restore, v_post_edit_count FROM expected e LEFT JOIN public.master_products mp ON mp.id = e.id;
  IF v_post_edit_count > 0 OR v_ready_to_restore <> 6 THEN RAISE EXCEPTION 'ABORT M2 Rollback Ready=% Changed=%', v_ready_to_restore, v_post_edit_count; END IF;

  UPDATE public.master_products mp SET
    length_mm = mp.dimension_pre_migration->>'length_mm', width_mm = mp.dimension_pre_migration->>'width_mm', height_mm = mp.dimension_pre_migration->>'height_mm',
    updated_at = (mp.dimension_pre_migration->>'updated_at')::timestamptz,
    length_unit_source = 'legacy_unverified', width_unit_source = 'legacy_unverified', height_unit_source = 'legacy_unverified',
    dimension_unit_source = 'legacy_unverified', dimension_migration_version = 0, row_version = mp.row_version + 1,
    dimension_pre_migration = mp.dimension_pre_migration || pg_catalog.jsonb_build_object('rollback_row_version', mp.row_version + 1, 'rollback_at', v_rollback_ts)
  WHERE mp.id = ANY(v_target_ids) AND mp.dimension_migration_version = 1 AND mp.dimension_unit_source = 'migrated_cm_to_mm';
  GET DIAGNOSTICS v_updated_cnt = ROW_COUNT;
  IF v_updated_cnt <> 6 THEN RAISE EXCEPTION 'ABORT M2 Rollback Update: %', v_updated_cnt; END IF;

  SELECT count(*) INTO v_post_restored FROM public.master_products mp
  WHERE mp.id = ANY(v_target_ids) AND mp.dimension_migration_version = 0 AND mp.dimension_unit_source = 'legacy_unverified'
    AND mp.updated_at IS NOT DISTINCT FROM (mp.dimension_pre_migration->>'updated_at')::timestamptz
    AND mp.row_version = (mp.dimension_pre_migration->>'rollback_row_version')::integer
    AND mp.row_version = (mp.dimension_pre_migration->>'migration_row_version')::integer + 1;
  IF v_post_restored <> 6 THEN RAISE EXCEPTION 'ABORT M2 Rollback Postcondition: %', v_post_restored; END IF;
END $$;

COMMIT;
