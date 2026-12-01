-- M3-B_unique_index.sql (STRICT AUTOCOMMIT ONLY)
CREATE UNIQUE INDEX CONCURRENTLY sticker_refs_active_identifier_upper_unique
  ON public.sticker_references (upper(btrim(sticker_identifier)))
  WHERE status = 'active';
