-- M3_scenario_b_pre_rename.sql
BEGIN;
SET LOCAL search_path = pg_catalog, public;

DO $$
DECLARE
  v_target_id     uuid := '700c1269-05db-41c1-a02e-79cad174e60a'::uuid; -- FR-USSC.docx row
  v_wpnc_keep_id  uuid := '2f6393de-5548-4972-b0f0-660bd05e38c0'::uuid; -- FR-WPNC.docx keeper
  v_new_id        CONSTANT text := pg_catalog.upper(pg_catalog.btrim('<ADMIN_CONFIRMED_NEW_IDENTIFIER_FOR_700C1269>'));
  v_admin_uid     uuid := '<ADMIN_USER_UUID>'::uuid;
  v_admin_name    text := '<ADMIN_DISPLAY_NAME>';
  v_now           timestamptz := pg_catalog.clock_timestamp();
  v_target_status text; v_target_cur_id text; v_old_family text; v_old_cat text;
  v_wpnc_status text; v_wpnc_cur_id text;
  v_new_id_cnt    integer; v_updated_cnt integer; v_wpnc_post integer; v_new_post integer;
  v_next_family   text; v_next_cat text; v_lock_keys text[];
BEGIN
  IF v_new_id IS NULL OR v_new_id = '' OR v_new_id = 'FR-WPNC-0626'
     OR v_new_id = ANY(ARRAY['FR-CHTC-0626','FR-ULWC-PL-0626','FR-UPSC-0626'])
     OR v_new_id !~ '^[A-Z0-9._\-\/]{2,120}$' OR v_new_id LIKE '<%' THEN
    RAISE EXCEPTION 'ABORT Pre-Rename: invalid or colliding v_new_id "%"', v_new_id;
  END IF;

  -- Tier 1: Phase 2B advisory locks upfront in global (hashtext(k.gid), k.gid) order
  SELECT pg_catalog.array_agg(DISTINCT u.gid) INTO v_lock_keys FROM pg_catalog.unnest(ARRAY['FR-WPNC-0626', v_new_id]) AS u(gid);
  PERFORM pg_catalog.pg_advisory_xact_lock(19402, pg_catalog.hashtext(k.gid))
  FROM pg_catalog.unnest(v_lock_keys) AS k(gid) ORDER BY pg_catalog.hashtext(k.gid), k.gid;

  -- Tier 3: Lock candidate rows in deterministic ascending UUID order (never acquire additional advisory locks afterward!)
  PERFORM 1 FROM public.sticker_references
  WHERE id IN (v_target_id, v_wpnc_keep_id) OR pg_catalog.upper(pg_catalog.btrim(sticker_identifier)) = ANY(v_lock_keys)
  ORDER BY id ASC FOR UPDATE;

  SELECT status, pg_catalog.upper(pg_catalog.btrim(sticker_identifier)), family_key, category
  INTO v_target_status, v_target_cur_id, v_old_family, v_old_cat
  FROM public.sticker_references WHERE id = v_target_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ABORT Pre-Rename: target UUID % not found!', v_target_id;
  END IF;

  -- Explicit post-row-lock lock-coverage & allowed-identifier check (accepts ONLY FR-WPNC-0626 or v_new_id)
  IF v_target_cur_id IS NULL OR NOT (v_target_cur_id = ANY(v_lock_keys)) OR v_target_cur_id NOT IN ('FR-WPNC-0626', v_new_id) THEN
    RAISE EXCEPTION 'ABORT Pre-Rename Lock Coverage: target % holds unexpected identifier "%" (locked_keys=%, allowed=[FR-WPNC-0626, %]). Never upgrade locks post-FOR UPDATE!',
      v_target_id, coalesce(v_target_cur_id, 'NULL'), v_lock_keys, v_new_id;
  END IF;
  IF v_target_status <> 'active' THEN
    RAISE EXCEPTION 'ABORT Pre-Rename: 700c1269... inactive (status=%)', v_target_status;
  END IF;

  SELECT status, pg_catalog.upper(pg_catalog.btrim(sticker_identifier)) INTO v_wpnc_status, v_wpnc_cur_id
  FROM public.sticker_references WHERE id = v_wpnc_keep_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ABORT Pre-Rename: keeper UUID % not found!', v_wpnc_keep_id;
  END IF;
  IF v_wpnc_cur_id IS NULL OR NOT (v_wpnc_cur_id = ANY(v_lock_keys)) OR v_wpnc_cur_id <> 'FR-WPNC-0626' OR v_wpnc_status <> 'active' THEN
    RAISE EXCEPTION 'ABORT Pre-Rename Lock Coverage: 2f6393de... must be active FR-WPNC-0626 (status=%, id=%, locked_keys=%)',
      v_wpnc_status, coalesce(v_wpnc_cur_id, 'NULL'), v_lock_keys;
  END IF;

  IF v_target_cur_id = v_new_id THEN
    SELECT count(*) INTO v_wpnc_post FROM public.sticker_references WHERE status = 'active' AND pg_catalog.upper(pg_catalog.btrim(sticker_identifier)) = 'FR-WPNC-0626';
    SELECT count(*) INTO v_new_post  FROM public.sticker_references WHERE status = 'active' AND pg_catalog.upper(pg_catalog.btrim(sticker_identifier)) = v_new_id;
    IF v_wpnc_post = 1 AND v_new_post = 1 THEN
      RAISE NOTICE 'Pre-Rename Idempotency OK: 700c1269... already sole active "%", 2f6393de... sole active FR-WPNC-0626.', v_new_id;
      RETURN;
    END IF;
    RAISE EXCEPTION 'ABORT Pre-Rename Idempotency: count(FR-WPNC-0626)=%, count(%)=%', v_wpnc_post, v_new_id, v_new_post;
  END IF;

  IF v_target_cur_id <> 'FR-WPNC-0626' THEN
    RAISE EXCEPTION 'ABORT Pre-Rename: expected 700c1269... to hold FR-WPNC-0626, found "%"', v_target_cur_id;
  END IF;

  SELECT count(*) INTO v_new_id_cnt FROM public.sticker_references
  WHERE status = 'active' AND pg_catalog.upper(pg_catalog.btrim(sticker_identifier)) = v_new_id;
  IF v_new_id_cnt > 0 THEN
    RAISE EXCEPTION 'ABORT Pre-Rename: target identifier "%" already held by % active row(s)', v_new_id, v_new_id_cnt;
  END IF;

  -- Align family_key / category identically to PATCH /api/stickers/[id]/attributes
  v_next_family := pg_catalog.array_to_string((pg_catalog.string_to_array(v_new_id, '-'))[1:3], '-');
  v_next_cat := CASE
    WHEN v_old_cat IS NULL OR v_old_cat = v_old_family OR v_old_cat = (pg_catalog.string_to_array('FR-WPNC-0626', '-'))[2]
    THEN v_next_family
    ELSE v_old_cat
  END;

  UPDATE public.sticker_references
  SET sticker_identifier = v_new_id,
      family_key = v_next_family,
      category = v_next_cat,
      updated_at = v_now
  WHERE id = v_target_id AND status = 'active' AND pg_catalog.upper(pg_catalog.btrim(sticker_identifier)) = 'FR-WPNC-0626';
  GET DIAGNOSTICS v_updated_cnt = ROW_COUNT;
  IF v_updated_cnt <> 1 THEN RAISE EXCEPTION 'ABORT Pre-Rename Update: updated %', v_updated_cnt; END IF;

  INSERT INTO public.attribute_edit_history (entity_type, entity_key, field_name, old_value, new_value, source, edited_by, edited_by_name, edited_at)
  VALUES ('sticker_reference', v_target_id::text, 'stickerIdentifier', 'FR-WPNC-0626', v_new_id, 'manual_edit', v_admin_uid, v_admin_name, v_now);

  INSERT INTO public.audit_events (actor_id, actor_name, type, title, description, created_at)
  VALUES (v_admin_uid, v_admin_name, 'sticker_reference_identifier_renamed',
          'Renamed FR-USSC sticker identifier prior to M3 Scenario B: FR-WPNC-0626 -> ' || v_new_id,
          'uuid=' || v_target_id || '; old_identifier=FR-WPNC-0626; new_identifier=' || v_new_id ||
          '; family_key=' || v_next_family || '; admin=' || v_admin_name || ' (' || v_admin_uid || '); timestamp=' || v_now, v_now);

  SELECT count(*) INTO v_wpnc_post FROM public.sticker_references
  WHERE id = v_wpnc_keep_id AND status = 'active' AND pg_catalog.upper(pg_catalog.btrim(sticker_identifier)) = 'FR-WPNC-0626'
    AND (SELECT count(*) FROM public.sticker_references WHERE status = 'active' AND pg_catalog.upper(pg_catalog.btrim(sticker_identifier)) = 'FR-WPNC-0626') = 1;
  SELECT count(*) INTO v_new_post FROM public.sticker_references
  WHERE id = v_target_id AND status = 'active' AND pg_catalog.upper(pg_catalog.btrim(sticker_identifier)) = v_new_id
    AND (SELECT count(*) FROM public.sticker_references WHERE status = 'active' AND pg_catalog.upper(pg_catalog.btrim(sticker_identifier)) = v_new_id) = 1;
  IF v_wpnc_post <> 1 OR v_new_post <> 1 THEN
    RAISE EXCEPTION 'ABORT Pre-Rename Postcheck: wpnc_ok=%, new_ok=%', v_wpnc_post, v_new_post;
  END IF;
END $$;

COMMIT;
