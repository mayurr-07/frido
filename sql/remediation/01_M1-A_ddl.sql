-- M1-A_ddl.sql (Run in single transaction against target DB AFTER Gate 0 / Phase 1)
BEGIN;
SET LOCAL search_path = pg_catalog, public;

ALTER TABLE public.master_products
  ADD COLUMN IF NOT EXISTS row_version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS dimension_unit_source text NOT NULL DEFAULT 'legacy_unverified',
  ADD COLUMN IF NOT EXISTS length_unit_source text NOT NULL DEFAULT 'legacy_unverified',
  ADD COLUMN IF NOT EXISTS width_unit_source text NOT NULL DEFAULT 'legacy_unverified',
  ADD COLUMN IF NOT EXISTS height_unit_source text NOT NULL DEFAULT 'legacy_unverified',
  ADD COLUMN IF NOT EXISTS dimension_migration_version integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS dimension_pre_migration jsonb;

ALTER TABLE public.sticker_documents
  ADD COLUMN IF NOT EXISTS superseded_by_document_id uuid REFERENCES public.sticker_documents(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_class t ON c.conrelid = t.oid
    JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public' AND t.relname = 'sticker_documents' AND c.conname = 'sticker_docs_no_self_supersede_check'
  ) THEN
    ALTER TABLE public.sticker_documents
      ADD CONSTRAINT sticker_docs_no_self_supersede_check
      CHECK (superseded_by_document_id IS NULL OR superseded_by_document_id <> id);
  END IF;
END $$;

ALTER TABLE public.sticker_references
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS archived_reason text,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS archived_by uuid REFERENCES public.users(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_class t ON c.conrelid = t.oid
    JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public' AND t.relname = 'sticker_references' AND c.conname = 'sticker_references_status_check'
  ) THEN
    ALTER TABLE public.sticker_references
      ADD CONSTRAINT sticker_references_status_check CHECK (status IN ('active', 'archived'));
  END IF;
END $$;

ALTER TABLE public.csv_batches
  ADD COLUMN IF NOT EXISTS batch_type text NOT NULL DEFAULT 'csv_import';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_class t ON c.conrelid = t.oid
    JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public' AND t.relname = 'csv_batches' AND c.conname = 'csv_batches_batch_type_check'
  ) THEN
    ALTER TABLE public.csv_batches
      ADD CONSTRAINT csv_batches_batch_type_check CHECK (batch_type IN ('csv_import', 'sku_validation'));
  END IF;
END $$;

ALTER TABLE public.imported_products
  ADD COLUMN IF NOT EXISTS row_kind text NOT NULL DEFAULT 'csv_import_row';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_class t ON c.conrelid = t.oid
    JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public' AND t.relname = 'imported_products' AND c.conname = 'imported_products_row_kind_check'
  ) THEN
    ALTER TABLE public.imported_products
      ADD CONSTRAINT imported_products_row_kind_check CHECK (row_kind IN ('csv_import_row', 'sku_validation_row'));
  END IF;
END $$;

ALTER TABLE public.reports
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'ready',
  ADD COLUMN IF NOT EXISTS r2_key text,
  ADD COLUMN IF NOT EXISTS file_size integer,
  ADD COLUMN IF NOT EXISTS job_id uuid,
  ADD COLUMN IF NOT EXISTS attempt_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS max_attempts integer NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS worker_lease_id uuid,
  ADD COLUMN IF NOT EXISTS locked_at timestamptz,
  ADD COLUMN IF NOT EXISTS error_message text,
  ADD COLUMN IF NOT EXISTS completed_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_class t ON c.conrelid = t.oid
    JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public' AND t.relname = 'reports' AND c.conname = 'reports_status_check'
  ) THEN
    ALTER TABLE public.reports
      ADD CONSTRAINT reports_status_check CHECK (status IN ('ready', 'queued', 'processing', 'failed'));
  END IF;
END $$;

COMMIT;
