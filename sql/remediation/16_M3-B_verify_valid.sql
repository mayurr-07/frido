-- M3-B_verify_valid.sql (Schema, Table, Flags, Btree, Expression & Partial Predicate Verification; calibrate exact PG deparse output in staging)
DO $$
DECLARE
  v_found       integer;
  v_amname      text;
  v_isunique    boolean;
  v_isvalid     boolean;
  v_isready     boolean;
  v_islive      boolean;
  v_indnatts    smallint;
  v_indkey0     smallint;
  v_expr_norm   text;
  v_pred_norm   text;
BEGIN
  SELECT
    count(*),
    max(am.amname),
    bool_and(i.indisunique),
    bool_and(i.indisvalid),
    bool_and(i.indisready),
    bool_and(i.indislive),
    max(i.indnatts),
    max((i.indkey)[0]),
    max(pg_catalog.regexp_replace(coalesce(pg_catalog.pg_get_expr(i.indexprs, i.indrelid), ''), '\s+', '', 'g')),
    max(pg_catalog.replace(pg_catalog.regexp_replace(coalesce(pg_catalog.pg_get_expr(i.indpred, i.indrelid), ''), '\s+', '', 'g'), '::text', ''))
  INTO v_found, v_amname, v_isunique, v_isvalid, v_isready, v_islive, v_indnatts, v_indkey0, v_expr_norm, v_pred_norm
  FROM pg_catalog.pg_index i
  JOIN pg_catalog.pg_class idx ON idx.oid = i.indexrelid
  JOIN pg_catalog.pg_class tbl ON tbl.oid = i.indrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = tbl.relnamespace
  JOIN pg_catalog.pg_am am ON am.oid = idx.relam
  WHERE n.nspname = 'public'
    AND tbl.relname = 'sticker_references'
    AND idx.relname = 'sticker_refs_active_identifier_upper_unique'
    AND idx.relnamespace = n.oid;

  IF v_found <> 1 THEN
    RAISE EXCEPTION 'ABORT M3-B Verify: index public.sticker_refs_active_identifier_upper_unique on public.sticker_references missing (found=%)!', v_found;
  END IF;
  IF v_isunique IS DISTINCT FROM true OR v_isvalid IS DISTINCT FROM true OR v_isready IS DISTINCT FROM true OR v_islive IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'ABORT M3-B Verify: bad flags (unique=%, valid=%, ready=%, live=%)! Run DROP INDEX CONCURRENTLY IF EXISTS -> preflight -> triage -> rebuild.',
      v_isunique, v_isvalid, v_isready, v_islive;
  END IF;
  IF v_amname IS DISTINCT FROM 'btree' OR v_indnatts <> 1 OR v_indkey0 <> 0 THEN
    RAISE EXCEPTION 'ABORT M3-B Verify: wrong index structure (am=%, natts=%, key0=%)!', v_amname, v_indnatts, v_indkey0;
  END IF;
  IF v_expr_norm NOT IN ('upper(btrim(sticker_identifier))', 'upper(trim(sticker_identifier))') THEN
    RAISE EXCEPTION 'ABORT M3-B Verify: wrong indexed expression "%"! Must be upper(btrim(sticker_identifier)). Drop & rebuild cleanly.', v_expr_norm;
  END IF;
  IF v_pred_norm NOT IN ('(status=''active'')', 'status=''active''') THEN
    RAISE EXCEPTION 'ABORT M3-B Verify: wrong or missing predicate "%"! Must be WHERE status = ''active''. Drop & rebuild cleanly.', v_pred_norm;
  END IF;
END $$;
