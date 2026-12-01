-- M3_M3B_rollback_template.sql
-- Step 1 (AUTOCOMMIT ONLY): Drop unique index BEFORE unarchiving duplicate identifiers
DROP INDEX CONCURRENTLY IF EXISTS public.sticker_refs_active_identifier_upper_unique;

-- Step 2 (TRANSACTION): Restore exact archived UUIDs if rolling back M3
BEGIN;
SET LOCAL search_path = pg_catalog, public;

DO $$
DECLARE
  v_restore_ids uuid[] := ARRAY['<ARCHIVED_UUID_1>'::uuid, '<ARCHIVED_UUID_2>'::uuid]; -- Populate exact M3 archive list (prefer forward repair over unarchiving once live)
  v_admin_uid uuid := '<ADMIN_USER_UUID>'::uuid;
  v_expected_cnt integer; v_distinct_cnt integer; v_cnt integer; v_idx_exists integer; v_lock_keys text[]; v_locked_rows integer; v_drift_cnt integer;
BEGIN
  v_expected_cnt := coalesce(cardinality(v_restore_ids), 0);
  SELECT count(DISTINCT u.val) INTO v_distinct_cnt FROM unnest(v_restore_ids) AS u(val) WHERE u.val IS NOT NULL;
  IF v_expected_cnt < 1 OR v_distinct_cnt <> v_expected_cnt THEN
    RAISE EXCEPTION 'ABORT M3 Rollback: invalid or duplicate v_restore_ids!';
  END IF;

  SELECT count(*) INTO v_idx_exists
  FROM pg_catalog.pg_class idx
  JOIN pg_catalog.pg_namespace n ON n.oid = idx.relnamespace
  WHERE n.nspname = 'public' AND idx.relname = 'sticker_refs_active_identifier_upper_unique';
  IF v_idx_exists > 0 THEN
    RAISE EXCEPTION 'ABORT M3 Rollback: drop sticker_refs_active_identifier_upper_unique CONCURRENTLY before unarchiving duplicates!';
  END IF;

  -- Step 1+2: Capture distinct normalized IDs and acquire Tier 1 19402 advisory locks in global (hashtext, gid) order
  SELECT coalesce(pg_catalog.array_agg(DISTINCT pg_catalog.upper(pg_catalog.btrim(sticker_identifier))), ARRAY[]::text[])
  INTO v_lock_keys
  FROM public.sticker_references
  WHERE id = ANY(v_restore_ids) AND sticker_identifier IS NOT NULL AND pg_catalog.btrim(sticker_identifier) <> '';

  IF coalesce(cardinality(v_lock_keys), 0) > 0 THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(19402, pg_catalog.hashtext(k.gid))
    FROM pg_catalog.unnest(v_lock_keys) AS k(gid)
    ORDER BY pg_catalog.hashtext(k.gid), k.gid;
  END IF;

  -- Step 3: Tier 3 deterministic row locks in ascending UUID order
  PERFORM 1 FROM public.sticker_references
  WHERE id = ANY(v_restore_ids) OR (coalesce(cardinality(v_lock_keys), 0) > 0 AND pg_catalog.upper(pg_catalog.btrim(sticker_identifier)) = ANY(v_lock_keys))
  ORDER BY id ASC FOR UPDATE;

  -- Step 4: Post-row-lock revalidation (fail closed on ID drift rather than post-FOR-UPDATE lock upgrade)
  SELECT count(*) FILTER (WHERE id = ANY(v_restore_ids)),
         count(*) FILTER (WHERE id = ANY(v_restore_ids) AND (sticker_identifier IS NULL OR pg_catalog.btrim(sticker_identifier) = '' OR NOT (pg_catalog.upper(pg_catalog.btrim(sticker_identifier)) = ANY(v_lock_keys))))
  INTO v_locked_rows, v_drift_cnt
  FROM public.sticker_references WHERE id = ANY(v_restore_ids);
  IF v_locked_rows <> v_expected_cnt OR v_drift_cnt > 0 THEN
    RAISE EXCEPTION 'ABORT M3 Rollback Coverage Revalidation: found=%, drifted=%. Retry cleanly!', v_locked_rows, v_drift_cnt;
  END IF;

  UPDATE public.sticker_references
  SET status = 'active', archived_reason = NULL, archived_at = NULL, archived_by = NULL, updated_at = pg_catalog.clock_timestamp()
  WHERE id = ANY(v_restore_ids) AND status = 'archived';
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  IF v_cnt <> v_expected_cnt THEN
    RAISE EXCEPTION 'ABORT M3 Rollback: restored % of % expected archived row(s)!', v_cnt, v_expected_cnt;
  END IF;

  INSERT INTO public.audit_events (actor_id, actor_name, type, title, description)
  VALUES (v_admin_uid, 'Admin M3 Rollback', 'sticker_reference_unarchived_rollback',
          'Rolled back M3 archival on ' || v_cnt || ' row(s)',
          'restored_uuids=' || pg_catalog.array_to_string(v_restore_ids, ','));

  IF (SELECT count(*) FROM public.sticker_references WHERE id = ANY(v_restore_ids) AND status <> 'active') > 0 THEN
    RAISE EXCEPTION 'ABORT M3 Rollback Postcheck: non-active restored rows remain!';
  END IF;
END $$;

COMMIT;
