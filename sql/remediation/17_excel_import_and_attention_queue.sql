-- Migration 17: Resumable Excel Workbook Import Sessions & Attention Queue Resolutions
-- Safe idempotent DDL. Do NOT run against Neon/staging/production without explicit authorization.

CREATE TABLE IF NOT EXISTS workbook_import_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_hash text NOT NULL,
  filename text NOT NULL,
  file_size integer NOT NULL,
  status text NOT NULL DEFAULT 'preview'
    CHECK (status IN ('preview', 'in_progress', 'completed', 'failed')),
  sheet_summary jsonb NOT NULL DEFAULT '[]'::jsonb,
  column_mappings jsonb NOT NULL DEFAULT '{}'::jsonb,
  unknown_columns jsonb NOT NULL DEFAULT '[]'::jsonb,
  parsed_rows jsonb NOT NULL DEFAULT '[]'::jsonb,
  vendor_rows jsonb NOT NULL DEFAULT '[]'::jsonb,
  reconciliation_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  resolutions jsonb NOT NULL DEFAULT '{}'::jsonb,
  processed_skus jsonb NOT NULL DEFAULT '[]'::jsonb,
  imported_count integer NOT NULL DEFAULT 0,
  updated_count integer NOT NULL DEFAULT 0,
  skipped_count integer NOT NULL DEFAULT 0,
  error_count integer NOT NULL DEFAULT 0,
  last_error text,
  batch_id uuid REFERENCES csv_batches(id) ON DELETE SET NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_by_name text NOT NULL DEFAULT 'System',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS workbook_import_sessions_hash_idx
  ON workbook_import_sessions (file_hash);

CREATE INDEX IF NOT EXISTS workbook_import_sessions_status_idx
  ON workbook_import_sessions (status, updated_at DESC);

CREATE TABLE IF NOT EXISTS attention_queue_resolutions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issue_key text NOT NULL,
  issue_type text NOT NULL,
  entity_type text NOT NULL,
  entity_key text NOT NULL,
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'deferred', 'resolved')),
  note text,
  resolved_by uuid REFERENCES users(id) ON DELETE SET NULL,
  resolved_by_name text,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS attention_queue_issue_key_unique
  ON attention_queue_resolutions (issue_key);

CREATE INDEX IF NOT EXISTS attention_queue_status_idx
  ON attention_queue_resolutions (status, issue_type);
