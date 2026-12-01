-- M1-C_admin_supersede_template.sql (Non-destructive; zero DELETEs)
BEGIN;
SET LOCAL search_path = pg_catalog, public;

DO $$
DECLARE
  v_canonical_doc_id uuid := '<ADMIN_APPROVED_CANONICAL_DOC_UUID>'::uuid;
  v_dup_doc_ids uuid[] := ARRAY['<ADMIN_APPROVED_SUPERSEDED_DOC_UUID>'::uuid];
  v_admin_user_id uuid := '<ADMIN_USER_UUID>'::uuid;
  v_expected_dup_cnt integer; v_distinct_dup_cnt integer;
  v_canonical_hash text; v_canonical_sup_by uuid;
  v_dup_found_cnt integer; v_dup_already_sup_cnt integer; v_dup_hash_mismatch integer;
  v_inbound_chain_cnt integer;
  v_pre_docs integer; v_pre_refs integer; v_pre_matches integer; v_pre_decisions integer;
  v_updated_cnt integer; v_remaining_group_dups integer;
  v_post_docs integer; v_post_refs integer; v_post_matches integer; v_post_decisions integer;
BEGIN
  v_expected_dup_cnt := coalesce(cardinality(v_dup_doc_ids), 0);
  IF v_canonical_doc_id IS NULL OR v_expected_dup_cnt < 1 THEN
    RAISE EXCEPTION 'ABORT M1-C: canonical_doc_id and duplicate UUIDs required!';
  END IF;

  SELECT count(DISTINCT u.val) INTO v_distinct_dup_cnt FROM unnest(v_dup_doc_ids) AS u(val);
  IF v_distinct_dup_cnt <> v_expected_dup_cnt OR EXISTS (SELECT 1 FROM unnest(v_dup_doc_ids) AS u(val) WHERE u.val IS NULL) THEN
    RAISE EXCEPTION 'ABORT M1-C: v_dup_doc_ids has NULL or duplicate UUIDs!';
  END IF;
  IF v_canonical_doc_id = ANY(v_dup_doc_ids) THEN
    RAISE EXCEPTION 'ABORT M1-C: canonical_doc_id cannot appear inside v_dup_doc_ids!';
  END IF;

  PERFORM 1 FROM public.sticker_documents
  WHERE id = ANY(v_dup_doc_ids || ARRAY[v_canonical_doc_id]) OR superseded_by_document_id = ANY(v_dup_doc_ids)
  ORDER BY id FOR UPDATE;

  SELECT content_hash, superseded_by_document_id
  INTO v_canonical_hash, v_canonical_sup_by
  FROM public.sticker_documents WHERE id = v_canonical_doc_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'ABORT M1-C: canonical doc % missing!', v_canonical_doc_id; END IF;
  IF v_canonical_sup_by IS NOT NULL THEN
    RAISE EXCEPTION 'ABORT M1-C: canonical doc % already superseded by %!', v_canonical_doc_id, v_canonical_sup_by;
  END IF;
  IF v_canonical_hash IS NULL OR pg_catalog.btrim(v_canonical_hash) = '' THEN
    RAISE EXCEPTION 'ABORT M1-C: canonical doc % has null/blank content_hash!', v_canonical_doc_id;
  END IF;

  SELECT count(*) INTO v_inbound_chain_cnt FROM public.sticker_documents WHERE superseded_by_document_id = ANY(v_dup_doc_ids);
  IF v_inbound_chain_cnt > 0 THEN RAISE EXCEPTION 'ABORT M1-C: % inbound chain links target duplicate doc(s)!', v_inbound_chain_cnt; END IF;

  SELECT count(*), count(*) FILTER (WHERE superseded_by_document_id IS NOT NULL), count(*) FILTER (WHERE content_hash IS DISTINCT FROM v_canonical_hash)
  INTO v_dup_found_cnt, v_dup_already_sup_cnt, v_dup_hash_mismatch
  FROM public.sticker_documents WHERE id = ANY(v_dup_doc_ids);
  IF v_dup_found_cnt <> v_expected_dup_cnt THEN RAISE EXCEPTION 'ABORT M1-C: found %/% dup docs', v_dup_found_cnt, v_expected_dup_cnt; END IF;
  IF v_dup_already_sup_cnt > 0 THEN RAISE EXCEPTION 'ABORT M1-C: % dup doc(s) already superseded', v_dup_already_sup_cnt; END IF;
  IF v_dup_hash_mismatch > 0 THEN RAISE EXCEPTION 'ABORT M1-C: % dup doc(s) hash mismatch', v_dup_hash_mismatch; END IF;

  SELECT count(*) INTO v_pre_docs FROM public.sticker_documents;
  SELECT count(*) INTO v_pre_refs FROM public.sticker_references;
  SELECT count(*) INTO v_pre_matches FROM public.match_results;
  SELECT count(*) INTO v_pre_decisions FROM public.review_decisions;

  UPDATE public.sticker_documents SET superseded_by_document_id = v_canonical_doc_id
  WHERE id = ANY(v_dup_doc_ids) AND content_hash = v_canonical_hash AND superseded_by_document_id IS NULL;
  GET DIAGNOSTICS v_updated_cnt = ROW_COUNT;
  IF v_updated_cnt <> v_expected_dup_cnt THEN RAISE EXCEPTION 'ABORT M1-C: updated %', v_updated_cnt; END IF;

  INSERT INTO public.audit_events (actor_id, actor_name, type, title, description)
  VALUES (v_admin_user_id, 'Admin Content-Hash Remediation', 'sticker_document_superseded',
          'Non-destructive duplicate document remediation (M1-C)',
          'Marked ' || v_updated_cnt || ' dup doc(s) superseded_by_document_id=' || v_canonical_doc_id || '; 0 rows deleted.');

  SELECT count(*) INTO v_remaining_group_dups FROM public.sticker_documents
  WHERE content_hash = v_canonical_hash AND superseded_by_document_id IS NULL;
  IF v_remaining_group_dups <> 1 THEN RAISE EXCEPTION 'ABORT M1-C: remaining=%', v_remaining_group_dups; END IF;

  SELECT count(*) INTO v_post_docs FROM public.sticker_documents;
  SELECT count(*) INTO v_post_refs FROM public.sticker_references;
  SELECT count(*) INTO v_post_matches FROM public.match_results;
  SELECT count(*) INTO v_post_decisions FROM public.review_decisions;
  IF v_post_docs <> v_pre_docs OR v_post_refs <> v_pre_refs OR v_post_matches <> v_pre_matches OR v_post_decisions <> v_pre_decisions THEN
    RAISE EXCEPTION 'ABORT M1-C: row deletion/count mismatch detected!';
  END IF;
END $$;

COMMIT;
