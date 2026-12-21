-- #9615. Additive entry point, existing RPC and historical results are untouched.
-- Requires #1598 (apply_stage_result) and #4147 (races.finalize_state).
-- Disable race_stage_atomic_resume_9615 to stop selecting this path.
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.apply_stage_result_with_finalize_9615(
  p_race_id uuid, p_stage_index integer, p_stage_number integer,
  p_total_stages integer, p_result_rows jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $function$
DECLARE
  v_result jsonb;
  v_started timestamptz := statement_timestamp();
BEGIN
  IF p_total_stages IS NULL OR p_stage_number IS DISTINCT FROM p_stage_index + 1 THEN
    RAISE EXCEPTION 'Invalid stage identity for resumable write';
  END IF;

  -- Reuse the original compare-and-set. Its row lock lasts until this RPC commits.
  v_result := public.apply_stage_result(
    p_race_id, p_stage_index, p_stage_number, p_total_stages, p_result_rows
  );
  IF (v_result->>'lock_won')::boolean IS NOT TRUE THEN
    RETURN v_result;
  END IF;

  -- Only a fresh stage or its own approved #9248 release can become 'write'.
  -- A hold or an unfinished earlier stage must roll back the entire write.
  UPDATE public.races
     SET finalize_state = jsonb_build_object(
           'stage_index', p_stage_index, 'stage_number', p_stage_number,
           'final', p_stage_number = p_total_stages, 'started_at', v_started,
           'done', jsonb_build_array('write')
         ),
         finalize_updated_at = v_started
   WHERE id = p_race_id AND stages_completed = p_stage_number
     AND (finalize_state IS NULL OR (
       finalize_state - 'condition_recovery_release' = '{}'::jsonb
       AND finalize_state #> '{condition_recovery_release,stage_number}' = to_jsonb(p_stage_number)
     ));
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Stage checkpoint unavailable for race % stage %', p_race_id, p_stage_number;
  END IF;
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.apply_stage_result_with_finalize_9615(uuid, integer, integer, integer, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_stage_result_with_finalize_9615(uuid, integer, integer, integer, jsonb) TO service_role;

INSERT INTO public.app_config (key, value, description)
VALUES ('race_stage_atomic_resume_9615', '"off"'::jsonb, '#9615: commit stage results and the resumable write checkpoint together. Requires resumable finalisation.')
ON CONFLICT (key) DO NOTHING;

NOTIFY pgrst, 'reload schema';
COMMIT;
