-- Refs #9302. Concurrent builds must run outside a transaction.
SET lock_timeout = '3s';

-- An interrupted concurrent build can leave an invalid index with the same name.
-- Only drop such remnants so a rerun can build the missing constraints.
DO $$
DECLARE
  invalid_name text;
BEGIN
  FOR invalid_name IN
    SELECT index_class.relname
    FROM pg_catalog.pg_index AS idx
    JOIN pg_catalog.pg_class AS index_class ON index_class.oid = idx.indexrelid
    WHERE index_class.relnamespace = 'public'::regnamespace
      AND index_class.relname IN ('seasons_one_active_cutover', 'notifications_season_cutover_once')
      AND NOT idx.indisvalid
  LOOP
    EXECUTE format('DROP INDEX IF EXISTS public.%I', invalid_name);
  END LOOP;
END $$;

-- S0–S5 retain their legacy activation order.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS seasons_one_active_cutover
  ON public.seasons (status) WHERE status = 'active' AND number >= 6;

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS notifications_season_cutover_once
  ON public.notifications (user_id, season_cutover_key);
