-- Pre_M2_M3_drain_check_readonly.sql
-- Query 1: Active OR Idle legacy/unknown sessions (Verified Phase 2B HTTP + Approved Migration allowed)
WITH sessions AS (
  SELECT a.pid, a.usename, a.application_name, a.state, a.wait_event_type, a.xact_start, a.state_change,
    CASE
      WHEN a.pid = pg_catalog.pg_backend_pid()
        OR a.application_name = 'frido:' || '<TARGET_ENV>' || ':' || '<PHASE_2B_SHA_SHORT>' || ':migration' THEN 'approved_migration'
      WHEN a.application_name LIKE 'frido:' || '<TARGET_ENV>' || ':' || '<PHASE_2B_SHA_SHORT>' || ':%' THEN 'verified_phase_2b'
      WHEN a.application_name LIKE 'frido:%' THEN 'legacy_frido'
      ELSE 'unknown_or_untagged'
    END AS session_class
  FROM pg_catalog.pg_stat_activity a
  WHERE a.datname = pg_catalog.current_database() AND a.pid <> pg_catalog.pg_backend_pid() AND a.backend_type = 'client backend'
)
SELECT pid, session_class, usename, application_name, state, wait_event_type, xact_start, state_change
FROM sessions WHERE session_class IN ('legacy_frido', 'unknown_or_untagged')
ORDER BY xact_start NULLS LAST, state_change;

-- Query 2: Blocking relation locks OR advisory locks held by legacy/unknown sessions
WITH sessions AS (
  SELECT a.pid, a.application_name, a.state,
    CASE
      WHEN a.pid = pg_catalog.pg_backend_pid()
        OR a.application_name = 'frido:' || '<TARGET_ENV>' || ':' || '<PHASE_2B_SHA_SHORT>' || ':migration' THEN 'approved_migration'
      WHEN a.application_name LIKE 'frido:' || '<TARGET_ENV>' || ':' || '<PHASE_2B_SHA_SHORT>' || ':%' THEN 'verified_phase_2b'
      WHEN a.application_name LIKE 'frido:%' THEN 'legacy_frido'
      ELSE 'unknown_or_untagged'
    END AS session_class
  FROM pg_catalog.pg_stat_activity a
  WHERE a.datname = pg_catalog.current_database() AND a.pid <> pg_catalog.pg_backend_pid() AND a.backend_type = 'client backend'
)
SELECT l.pid, s.session_class, s.application_name, s.state, l.locktype, c.relname AS relation_name,
       l.classid::bigint AS advisory_namespace, l.objid::bigint AS advisory_key, l.objsubid, l.mode, l.granted
FROM pg_catalog.pg_locks l
JOIN sessions s ON s.pid = l.pid
LEFT JOIN pg_catalog.pg_class c ON l.relation = c.oid
LEFT JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE s.session_class IN ('legacy_frido', 'unknown_or_untagged')
  AND (
    (n.nspname = 'public' AND c.relname IN (
      'master_products', 'sticker_references', 'sticker_documents', 'imported_products', 'csv_batches',
      'match_results', 'review_decisions', 'audit_events', 'attribute_edit_history', 'reports'
    ))
    OR l.locktype = 'advisory'
  );
