-- M3_scenario_b_3groups.sql
BEGIN;
SET LOCAL search_path = pg_catalog, public;

DO $$
DECLARE
  v_keep_ulwc uuid := '8e175ed8-983e-4954-9d24-ce139fbbca3e'::uuid;
  v_arch_ulwc uuid := '14d52d63-fd56-4a51-b324-c46aad61069a'::uuid;
  v_keep_upsc uuid := 'c3ddbac7-274e-442e-90e0-f3add0805de3'::uuid;
  v_arch_upsc uuid := '434840e1-1b29-408b-a7d3-783c08720c4a'::uuid;
  v_keep_chtc uuid := '<ADMIN_KEEP_UUID_FR_CHTC>'::uuid;
  v_arch_chtc uuid := '<ADMIN_ARCHIVE_UUID_FR_CHTC>'::uuid;
  v_keep_wpnc uuid := '2f6393de-5548-4972-b0f0-660bd05e38c0'::uuid; -- FR-WPNC.docx keeper
  v_keep_ussc uuid := '700c1269-05db-41c1-a02e-79cad174e60a'::uuid; -- FR-USSC.docx renamed keeper
  v_expected_renamed_id CONSTANT text := pg_catalog.upper(pg_catalog.btrim('<ADMIN_CONFIRMED_NEW_IDENTIFIER_FOR_700C1269>'));
  v_admin_uid uuid := '<ADMIN_USER_UUID>'::uuid;
  v_expected_3_groups text[] := ARRAY['FR-CHTC-0626','FR-ULWC-PL-0626','FR-UPSC-0626'];
  v_archive_ids uuid[] := ARRAY[v_arch_chtc, v_arch_ulwc, v_arch_upsc];
  v_keep_ids    uuid[] := ARRAY[v_keep_chtc, v_keep_ulwc, v_keep_upsc];
  v_lock_keys text[]; v_distinct_keep integer; v_distinct_arch integer; v_locked_targets integer; v_uncovered_targets integer;
  v_wpnc_ok integer; v_renamed_ok integer;
  v_initial_ready integer; v_idem_ok integer; v_bad_state integer; v_updated_cnt integer; v_post_ok integer;
  v_final_wpnc_ok integer; v_final_renamed_ok integer; v_null_blank_active integer; v_global_rem_dups integer; v_orphans integer;
BEGIN
  IF v_expected_renamed_id IS NULL OR v_expected_renamed_id = '' OR v_expected_renamed_id = 'FR-WPNC-0626'
     OR v_expected_renamed_id = ANY(v_expected_3_groups) OR v_expected_renamed_id LIKE '<%' THEN
    RAISE EXCEPTION 'ABORT M3-B: explicit non-colliding v_expected_renamed_id required!';
  END IF;

  SELECT count(DISTINCT u.val) INTO v_distinct_keep FROM unnest(v_keep_ids || ARRAY[v_keep_wpnc, v_keep_ussc]) AS u(val);
  SELECT count(DISTINCT u.val) INTO v_distinct_arch FROM unnest(v_archive_ids) AS u(val);
  IF v_distinct_keep <> 5 OR v_distinct_arch <> 3 OR EXISTS (SELECT 1 FROM unnest(v_archive_ids) AS a(val) WHERE a.val = ANY(v_keep_ids || ARRAY[v_keep_wpnc, v_keep_ussc])) THEN
    RAISE EXCEPTION 'ABORT M3-B: keep/archive UUID arrays invalid!';
  END IF;

  SELECT pg_catalog.array_agg(DISTINCT u.gid) INTO v_lock_keys FROM pg_catalog.unnest(v_expected_3_groups || ARRAY['FR-WPNC-0626', v_expected_renamed_id]) AS u(gid);
  PERFORM pg_catalog.pg_advisory_xact_lock(19402, pg_catalog.hashtext(k.gid)) FROM pg_catalog.unnest(v_lock_keys) AS k(gid) ORDER BY pg_catalog.hashtext(k.gid), k.gid;

  PERFORM 1 FROM public.sticker_references
  WHERE pg_catalog.upper(pg_catalog.btrim(sticker_identifier)) = ANY(v_lock_keys)
     OR id = ANY(v_keep_ids || v_archive_ids || ARRAY[v_keep_wpnc, v_keep_ussc])
  ORDER BY id ASC FOR UPDATE;

  -- Explicit post-row-lock identifier-coverage check across all 8 fixed UUIDs (never upgrade locks post-FOR UPDATE)
  SELECT count(*),
         count(*) FILTER (WHERE sticker_identifier IS NULL OR pg_catalog.btrim(sticker_identifier) = ''
                             OR NOT (pg_catalog.upper(pg_catalog.btrim(sticker_identifier)) = ANY(v_lock_keys)))
  INTO v_locked_targets, v_uncovered_targets
  FROM public.sticker_references WHERE id = ANY(v_keep_ids || v_archive_ids || ARRAY[v_keep_wpnc, v_keep_ussc]);
  IF v_locked_targets <> 8 OR v_uncovered_targets > 0 THEN
    RAISE EXCEPTION 'ABORT M3-B Lock Coverage: found=%/8 targets, uncovered=%. Never upgrade locks post-FOR UPDATE!',
      v_locked_targets, v_uncovered_targets;
  END IF;

  SELECT count(*) INTO v_wpnc_ok FROM public.sticker_references
  WHERE id = v_keep_wpnc AND status = 'active' AND pg_catalog.upper(pg_catalog.btrim(sticker_identifier)) = 'FR-WPNC-0626'
    AND (SELECT count(*) FROM public.sticker_references WHERE status = 'active' AND pg_catalog.upper(pg_catalog.btrim(sticker_identifier)) = 'FR-WPNC-0626') = 1;
  IF v_wpnc_ok <> 1 THEN RAISE EXCEPTION 'ABORT M3-B Precheck: 2f6393de... is not sole active FR-WPNC-0626!'; END IF;

  SELECT count(*) INTO v_renamed_ok FROM public.sticker_references
  WHERE id = v_keep_ussc AND status = 'active' AND pg_catalog.upper(pg_catalog.btrim(sticker_identifier)) = v_expected_renamed_id
    AND (SELECT count(*) FROM public.sticker_references WHERE status = 'active' AND pg_catalog.upper(pg_catalog.btrim(sticker_identifier)) = v_expected_renamed_id) = 1;
  IF v_renamed_ok <> 1 THEN RAISE EXCEPTION 'ABORT M3-B Precheck: 700c1269... is not sole active "%"', v_expected_renamed_id; END IF;

  WITH pairs(gid, keep_id, arch_id) AS (
    VALUES ('FR-CHTC-0626',v_keep_chtc,v_arch_chtc),('FR-ULWC-PL-0626',v_keep_ulwc,v_arch_ulwc),('FR-UPSC-0626',v_keep_upsc,v_arch_upsc)
  ),
  grp_state AS (
    SELECT p.gid, p.keep_id, p.arch_id,
      count(*) FILTER (WHERE sr.status = 'active') AS active_total,
      count(*) FILTER (WHERE sr.id = p.keep_id AND pg_catalog.upper(pg_catalog.btrim(sr.sticker_identifier)) = p.gid AND sr.status = 'active') AS keep_active,
      count(*) FILTER (WHERE sr.id = p.arch_id AND pg_catalog.upper(pg_catalog.btrim(sr.sticker_identifier)) = p.gid AND sr.status = 'active') AS arch_active,
      count(*) FILTER (WHERE sr.id = p.arch_id AND pg_catalog.upper(pg_catalog.btrim(sr.sticker_identifier)) = p.gid AND sr.status = 'archived') AS arch_archived
    FROM pairs p LEFT JOIN public.sticker_references sr ON pg_catalog.upper(pg_catalog.btrim(sr.sticker_identifier)) = p.gid OR sr.id IN (p.keep_id, p.arch_id)
    GROUP BY p.gid, p.keep_id, p.arch_id
  )
  SELECT count(*) FILTER (WHERE active_total = 2 AND keep_active = 1 AND arch_active = 1),
         count(*) FILTER (WHERE active_total = 1 AND keep_active = 1 AND arch_archived = 1),
         count(*) FILTER (WHERE NOT ((active_total = 2 AND keep_active = 1 AND arch_active = 1) OR (active_total = 1 AND keep_active = 1 AND arch_archived = 1)))
  INTO v_initial_ready, v_idem_ok, v_bad_state FROM grp_state;

  IF v_bad_state > 0 THEN RAISE EXCEPTION 'ABORT M3-B Keeper Validation: % bad pair(s)!', v_bad_state; END IF;

  IF v_idem_ok <> 3 THEN
    IF v_initial_ready <> 3 THEN RAISE EXCEPTION 'ABORT M3-B Mixed State: init=%, idem=%', v_initial_ready, v_idem_ok; END IF;
    UPDATE public.sticker_references SET status = 'archived',
      archived_reason = 'Admin-approved M3 Scenario B archival (DI-02; FR-USSC.docx resolved by pre-rename; exact keepers preserved)',
      archived_at = pg_catalog.clock_timestamp(), archived_by = v_admin_uid
    WHERE id = ANY(v_archive_ids) AND status = 'active';
    GET DIAGNOSTICS v_updated_cnt = ROW_COUNT;
    IF v_updated_cnt <> 3 THEN RAISE EXCEPTION 'ABORT M3-B Update: updated %', v_updated_cnt; END IF;

    INSERT INTO public.audit_events (actor_id, actor_name, type, title, description)
    VALUES (v_admin_uid, 'Admin M3 Duplicate Archival', 'sticker_reference_archived_batch',
            'M3 Scenario B archived 3 duplicate sticker references',
            'archived_uuids=' || pg_catalog.array_to_string(v_archive_ids, ',') || '; kept_uuids=' || pg_catalog.array_to_string(v_keep_ids || ARRAY[v_keep_wpnc, v_keep_ussc], ','));
  END IF;

  -- EXACT FINAL POSTCONDITIONS (Executed on BOTH first run AND idempotent re-execution)
  WITH pairs(gid, keep_id, arch_id) AS (
    VALUES ('FR-CHTC-0626',v_keep_chtc,v_arch_chtc),('FR-ULWC-PL-0626',v_keep_ulwc,v_arch_ulwc),('FR-UPSC-0626',v_keep_upsc,v_arch_upsc)
  )
  SELECT count(*) INTO v_post_ok FROM pairs p
  WHERE (SELECT count(*) FROM public.sticker_references sr WHERE pg_catalog.upper(pg_catalog.btrim(sr.sticker_identifier)) = p.gid AND sr.status = 'active') = 1
    AND EXISTS (SELECT 1 FROM public.sticker_references sr WHERE sr.id = p.keep_id AND pg_catalog.upper(pg_catalog.btrim(sr.sticker_identifier)) = p.gid AND sr.status = 'active')
    AND EXISTS (SELECT 1 FROM public.sticker_references sr WHERE sr.id = p.arch_id AND pg_catalog.upper(pg_catalog.btrim(sr.sticker_identifier)) = p.gid AND sr.status = 'archived');
  IF v_post_ok <> 3 THEN RAISE EXCEPTION 'ABORT M3-B Final 3-Pair Keeper Postcondition: %/3', v_post_ok; END IF;

  SELECT count(*) INTO v_final_wpnc_ok FROM public.sticker_references
  WHERE id = v_keep_wpnc AND status = 'active' AND pg_catalog.upper(pg_catalog.btrim(sticker_identifier)) = 'FR-WPNC-0626'
    AND (SELECT count(*) FROM public.sticker_references WHERE status = 'active' AND pg_catalog.upper(pg_catalog.btrim(sticker_identifier)) = 'FR-WPNC-0626') = 1;
  IF v_final_wpnc_ok <> 1 THEN
    RAISE EXCEPTION 'ABORT M3-B Final Postcondition: 2f6393de... is NOT sole active FR-WPNC-0626!';
  END IF;

  SELECT count(*) INTO v_final_renamed_ok FROM public.sticker_references
  WHERE id = v_keep_ussc AND status = 'active' AND pg_catalog.upper(pg_catalog.btrim(sticker_identifier)) = v_expected_renamed_id
    AND (SELECT count(*) FROM public.sticker_references WHERE status = 'active' AND pg_catalog.upper(pg_catalog.btrim(sticker_identifier)) = v_expected_renamed_id) = 1;
  IF v_final_renamed_ok <> 1 THEN
    RAISE EXCEPTION 'ABORT M3-B Final Postcondition: 700c1269... is NOT sole active "%"!', v_expected_renamed_id;
  END IF;

  SELECT count(*) INTO v_null_blank_active FROM public.sticker_references
  WHERE status = 'active' AND (sticker_identifier IS NULL OR pg_catalog.btrim(sticker_identifier) = '');
  IF v_null_blank_active > 0 THEN RAISE EXCEPTION 'ABORT M3-B: % active NULL/blank identifier rows!', v_null_blank_active; END IF;

  SELECT count(*) INTO v_global_rem_dups FROM (
    SELECT pg_catalog.upper(pg_catalog.btrim(sticker_identifier)) FROM public.sticker_references
    WHERE status = 'active' AND sticker_identifier IS NOT NULL AND pg_catalog.btrim(sticker_identifier) <> ''
    GROUP BY pg_catalog.upper(pg_catalog.btrim(sticker_identifier)) HAVING count(*) > 1
  ) d;
  IF v_global_rem_dups > 0 THEN RAISE EXCEPTION 'ABORT M3-B: % table-wide active duplicate group(s) remain!', v_global_rem_dups; END IF;

  SELECT count(*) INTO v_orphans FROM public.review_decisions rd LEFT JOIN public.sticker_references sr ON rd.selected_sticker_id = sr.id
  WHERE rd.selected_sticker_id IS NOT NULL AND sr.id IS NULL;
  IF v_orphans > 0 THEN RAISE EXCEPTION 'ABORT M3-B: % orphaned review_decisions!', v_orphans; END IF;
END $$;

COMMIT;
