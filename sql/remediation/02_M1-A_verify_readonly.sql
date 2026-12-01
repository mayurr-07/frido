-- M1-A_verify_readonly.sql (Read-Only Block)
DO $$
DECLARE
  v_bad_cols text;
  v_bad_chks text;
  v_bad_fks  text;
BEGIN
  -- 1. Verify all 24 introduced columns: schema, table, exact type, nullability, normalized default
  WITH expected_cols(tbl, col, exp_type, exp_null, exp_def) AS (
    VALUES
      ('master_products',    'row_version',                 'integer',                  'NO',  '1'),
      ('master_products',    'dimension_unit_source',       'text',                     'NO',  '''legacy_unverified'''),
      ('master_products',    'length_unit_source',          'text',                     'NO',  '''legacy_unverified'''),
      ('master_products',    'width_unit_source',           'text',                     'NO',  '''legacy_unverified'''),
      ('master_products',    'height_unit_source',          'text',                     'NO',  '''legacy_unverified'''),
      ('master_products',    'dimension_migration_version', 'integer',                  'NO',  '0'),
      ('master_products',    'dimension_pre_migration',     'jsonb',                    'YES', NULL),
      ('sticker_documents',  'superseded_by_document_id',   'uuid',                     'YES', NULL),
      ('sticker_references', 'status',                      'text',                     'NO',  '''active'''),
      ('sticker_references', 'archived_reason',             'text',                     'YES', NULL),
      ('sticker_references', 'archived_at',                 'timestamp with time zone', 'YES', NULL),
      ('sticker_references', 'archived_by',                 'uuid',                     'YES', NULL),
      ('csv_batches',        'batch_type',                  'text',                     'NO',  '''csv_import'''),
      ('imported_products',  'row_kind',                    'text',                     'NO',  '''csv_import_row'''),
      ('reports',            'status',                      'text',                     'NO',  '''ready'''),
      ('reports',            'r2_key',                      'text',                     'YES', NULL),
      ('reports',            'file_size',                   'integer',                  'YES', NULL),
      ('reports',            'job_id',                      'uuid',                     'YES', NULL),
      ('reports',            'attempt_count',               'integer',                  'NO',  '0'),
      ('reports',            'max_attempts',                'integer',                  'NO',  '3'),
      ('reports',            'worker_lease_id',             'uuid',                     'YES', NULL),
      ('reports',            'locked_at',                   'timestamp with time zone', 'YES', NULL),
      ('reports',            'error_message',               'text',                     'YES', NULL),
      ('reports',            'completed_at',                'timestamp with time zone', 'YES', NULL)
  ),
  checked AS (
    SELECT
      e.tbl || '.' || e.col AS full_col,
      c.column_name IS NOT NULL AS exists_ok,
      c.data_type IS NOT DISTINCT FROM e.exp_type AS type_ok,
      c.is_nullable IS NOT DISTINCT FROM e.exp_null AS null_ok,
      pg_catalog.regexp_replace(coalesce(c.column_default, ''), '::[a-z_ "]+(\[\])?$', '') IS NOT DISTINCT FROM coalesce(e.exp_def, '') AS def_ok,
      c.data_type AS got_type, c.is_nullable AS got_null, c.column_default AS got_def
    FROM expected_cols e
    LEFT JOIN information_schema.columns c
      ON c.table_schema = 'public' AND c.table_name = e.tbl AND c.column_name = e.col
  )
  SELECT pg_catalog.string_agg(full_col || '(exists=' || exists_ok || ',type=' || coalesce(got_type,'NULL') || ',null=' || coalesce(got_null,'NULL') || ',def=' || coalesce(got_def,'NULL') || ')', '; ')
  INTO v_bad_cols
  FROM checked
  WHERE NOT (exists_ok AND type_ok AND null_ok AND def_ok);

  IF v_bad_cols IS NOT NULL THEN
    RAISE EXCEPTION 'ABORT M1-A Verify Columns: incompatible schema detected: [%]', v_bad_cols;
  END IF;

  -- 2. Verify exact canonical normalized CHECK constraint definitions
  WITH expected_chks(tbl, cname, exact_norm_defs) AS (
    VALUES
      (
        'sticker_documents',
        'sticker_docs_no_self_supersede_check',
        ARRAY[
          'CHECK(((superseded_by_document_idISNULL)OR(superseded_by_document_id<>id)))',
          'CHECK(((id<>superseded_by_document_id)OR(superseded_by_document_idISNULL)))',
          'CHECK((superseded_by_document_idISNULLORsuperseded_by_document_id<>id))'
        ]
      ),
      (
        'sticker_references',
        'sticker_references_status_check',
        ARRAY[
          'CHECK((status=ANY(ARRAY[''active'',''archived''])))',
          'CHECK((status=ANY(''{active,archived}'')))',
          'CHECK((statusIN(''active'',''archived'')))'
        ]
      ),
      (
        'csv_batches',
        'csv_batches_batch_type_check',
        ARRAY[
          'CHECK((batch_type=ANY(ARRAY[''csv_import'',''sku_validation''])))',
          'CHECK((batch_type=ANY(''{csv_import,sku_validation}'')))',
          'CHECK((batch_typeIN(''csv_import'',''sku_validation'')))'
        ]
      ),
      (
        'imported_products',
        'imported_products_row_kind_check',
        ARRAY[
          'CHECK((row_kind=ANY(ARRAY[''csv_import_row'',''sku_validation_row''])))',
          'CHECK((row_kind=ANY(''{csv_import_row,sku_validation_row}'')))',
          'CHECK((row_kindIN(''csv_import_row'',''sku_validation_row'')))'
        ]
      ),
      (
        'reports',
        'reports_status_check',
        ARRAY[
          'CHECK((status=ANY(ARRAY[''ready'',''queued'',''processing'',''failed''])))',
          'CHECK((status=ANY(''{ready,queued,processing,failed}'')))',
          'CHECK((statusIN(''ready'',''queued'',''processing'',''failed'')))'
        ]
      )
  ),
  chk_eval AS (
    SELECT
      e.tbl,
      e.cname,
      c.oid AS con_oid,
      c.convalidated,
      pg_catalog.pg_get_constraintdef(c.oid) AS raw_def,
      pg_catalog.replace(
        pg_catalog.regexp_replace(coalesce(pg_catalog.pg_get_constraintdef(c.oid), ''), '\s+', '', 'g'),
        '::text',
        ''
      ) AS norm_def,
      e.exact_norm_defs
    FROM expected_chks e
    LEFT JOIN pg_catalog.pg_namespace n ON n.nspname = 'public'
    LEFT JOIN pg_catalog.pg_class tbl ON tbl.relname = e.tbl AND tbl.relnamespace = n.oid
    LEFT JOIN pg_catalog.pg_constraint c ON c.conrelid = tbl.oid AND c.conname = e.cname AND c.contype = 'c'
  )
  SELECT pg_catalog.string_agg(tbl || '.' || cname || '(valid=' || coalesce(convalidated::text,'MISSING') || ',norm=' || norm_def || ')', '; ')
  INTO v_bad_chks
  FROM chk_eval
  WHERE con_oid IS NULL
     OR convalidated IS DISTINCT FROM true
     OR NOT (norm_def = ANY(exact_norm_defs));

  IF v_bad_chks IS NOT NULL THEN
    RAISE EXCEPTION 'ABORT M1-A Verify Checks: exact semantics mismatch/missing CHECK: [%]', v_bad_chks;
  END IF;

  -- 3. Verify schema/table-qualified FOREIGN KEY targets, columns, validation & ON DELETE rules
  WITH expected_fks(src_tbl, src_col, ref_tbl, ref_col, exp_deltype) AS (
    VALUES
      ('sticker_documents',  'superseded_by_document_id', 'sticker_documents', 'id', 'n'),
      ('sticker_references', 'archived_by',               'users',             'id', 'n'),
      ('sticker_references', 'document_id',               'sticker_documents', 'id', 'c')
  ),
  fk_eval AS (
    SELECT e.*, c.oid AS fk_oid, c.convalidated, c.confdeltype::text AS got_del
    FROM expected_fks e
    LEFT JOIN pg_catalog.pg_namespace sn ON sn.nspname = 'public'
    LEFT JOIN pg_catalog.pg_class st ON st.relname = e.src_tbl AND st.relnamespace = sn.oid
    LEFT JOIN pg_catalog.pg_attribute sa ON sa.attrelid = st.oid AND sa.attname = e.src_col AND NOT sa.attisdropped
    LEFT JOIN pg_catalog.pg_namespace rn ON rn.nspname = 'public'
    LEFT JOIN pg_catalog.pg_class rt ON rt.relname = e.ref_tbl AND rt.relnamespace = rn.oid
    LEFT JOIN pg_catalog.pg_attribute ra ON ra.attrelid = rt.oid AND ra.attname = e.ref_col AND NOT ra.attisdropped
    LEFT JOIN pg_catalog.pg_constraint c
      ON c.contype = 'f' AND c.conrelid = st.oid AND c.confrelid = rt.oid
     AND c.conkey = ARRAY[sa.attnum] AND c.confkey = ARRAY[ra.attnum]
     AND c.confdeltype::text = e.exp_deltype
  )
  SELECT pg_catalog.string_agg(src_tbl || '.' || src_col || '->' || ref_tbl || '(' || exp_deltype || ')', '; ')
  INTO v_bad_fks
  FROM fk_eval
  WHERE fk_oid IS NULL OR convalidated IS DISTINCT FROM true;

  IF v_bad_fks IS NOT NULL THEN
    RAISE EXCEPTION 'ABORT M1-A Verify FKs: missing or mismatched FK(s): [%]', v_bad_fks;
  END IF;
END $$;
