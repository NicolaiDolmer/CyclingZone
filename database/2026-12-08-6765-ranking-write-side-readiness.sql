-- Refs #6765, #9297. Publish the rebuild checkpoint in the incremental
-- writer. API source selection can then read it without taking a row lock.
-- The independent legacy matviews and refresh cadence remain the fallback.
--
-- POST-VERIFY (read-only after apply): as service_role, call
-- SELECT public.get_ranking_shadow_read_ready(); in BEGIN READ ONLY and confirm
-- the response includes boolean ready. Check PostgREST resolves both public
-- signatures after the schema reload. The DO block checks ACLs and volatility.
--
-- Rollback: restore both original public function bodies and grants together
-- in one approved migration and reload the PostgREST schema. Manually replaying
-- an older #6765 writer migration overwrites the wrapper alone, which removes
-- checkpoint publication while the read RPC still expects it. Avoid partial
-- replay. A checkpoint publication lock_timeout aborts the entire batch;
-- the queue claim and summary changes roll back and can be retried.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Preserve the installed implementations and their signatures. Only the
-- postgres-owned entry point may invoke the private writer and checkpoint.
DO $migration$
BEGIN
  IF to_regprocedure('public.apply_ranking_deltas_unpublished_6765(integer,uuid,bigint,boolean)') IS NULL THEN
    ALTER FUNCTION public.apply_ranking_deltas(integer,uuid,bigint,boolean)
      RENAME TO apply_ranking_deltas_unpublished_6765;
  END IF;
  IF to_regprocedure('public.publish_ranking_shadow_readiness_6765()') IS NULL THEN
    ALTER FUNCTION public.get_ranking_shadow_read_ready()
      RENAME TO publish_ranking_shadow_readiness_6765;
  END IF;
END;
$migration$;

REVOKE ALL ON FUNCTION public.apply_ranking_deltas_unpublished_6765(integer,uuid,bigint,boolean)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.publish_ranking_shadow_readiness_6765()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.apply_ranking_deltas(
  p_max_items integer DEFAULT 200, p_owner_token uuid DEFAULT NULL,
  p_target_version bigint DEFAULT NULL, p_maintenance boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
SET lock_timeout = '2s'
SET statement_timeout = '30s'
AS $function$
DECLARE
  batch_result jsonb;
BEGIN
  batch_result := public.apply_ranking_deltas_unpublished_6765(
    p_max_items, p_owner_token, p_target_version, p_maintenance
  );
  -- The existing processor has completed its batch, including any marker
  -- expansion. Its writer lock is still held until this transaction commits.
  -- Reuse the pre-existing watermark protocol during rebuild only.
  IF batch_result->>'status' IS DISTINCT FROM 'disabled'
     AND NOT EXISTS (
       SELECT 1 FROM public.ranking_shadow_rebuild_state
       WHERE id = 1 AND ready_at IS NOT NULL
     ) THEN
    PERFORM public.publish_ranking_shadow_readiness_6765();
  END IF;
  RETURN batch_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.apply_ranking_deltas(integer,uuid,bigint,boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_ranking_deltas(integer,uuid,bigint,boolean)
  TO service_role;

CREATE OR REPLACE FUNCTION public.get_ranking_shadow_read_ready() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT COALESCE((
    SELECT CASE
      WHEN s.ready_at IS NOT NULL THEN
        jsonb_build_object('ready', true, 'requested_at', s.requested_at, 'ready_at', s.ready_at)
      WHEN s.watermark_id IS NULL THEN
        jsonb_build_object('ready', false, 'requested_at', s.requested_at, 'stage', 'queued')
      ELSE
        jsonb_build_object('ready', false, 'requested_at', s.requested_at,
          'stage', 'rebuilding', 'watermark_id', s.watermark_id::text)
    END
    FROM public.ranking_shadow_rebuild_state AS s
    WHERE s.id = 1
  ), jsonb_build_object('ready', false));
$function$;
REVOKE ALL ON FUNCTION public.get_ranking_shadow_read_ready()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_ranking_shadow_read_ready() TO service_role;

DO $verify$
DECLARE
  writer regprocedure := 'public.apply_ranking_deltas(integer,uuid,bigint,boolean)'::regprocedure;
  reader regprocedure := 'public.get_ranking_shadow_read_ready()'::regprocedure;
  internal_writer regprocedure := 'public.apply_ranking_deltas_unpublished_6765(integer,uuid,bigint,boolean)'::regprocedure;
  checkpoint regprocedure := 'public.publish_ranking_shadow_readiness_6765()'::regprocedure;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc WHERE oid = reader AND provolatile = 's'
  ) OR jsonb_typeof(public.get_ranking_shadow_read_ready()->'ready') IS DISTINCT FROM 'boolean' THEN
    RAISE EXCEPTION '#6765: readiness RPC did not expose a stable boolean checkpoint';
  END IF;

  IF NOT has_function_privilege('service_role', writer, 'EXECUTE')
     OR NOT has_function_privilege('service_role', reader, 'EXECUTE')
     OR has_function_privilege('service_role', internal_writer, 'EXECUTE')
     OR has_function_privilege('service_role', checkpoint, 'EXECUTE')
     OR EXISTS (
       SELECT 1 FROM unnest(ARRAY['anon', 'authenticated']) AS client(role_name)
       CROSS JOIN unnest(ARRAY[writer, reader, internal_writer, checkpoint]) AS proc(signature)
       WHERE has_function_privilege(client.role_name, proc.signature, 'EXECUTE')
     ) THEN
    RAISE EXCEPTION '#6765: unexpected ranking publication RPC privileges';
  END IF;
END;
$verify$;

NOTIFY pgrst, 'reload schema';

COMMIT;
