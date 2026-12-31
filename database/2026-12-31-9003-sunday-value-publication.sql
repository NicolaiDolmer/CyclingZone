-- #9003: only the current owner can publish; values, phase and completion
-- become visible together. An interrupted attempt leaves only its claim.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.rider_value_sunday_log
  ADD COLUMN IF NOT EXISTS claim_token uuid,
  ADD COLUMN IF NOT EXISTS price_model text,
  ADD COLUMN IF NOT EXISTS wage_model text;

CREATE OR REPLACE FUNCTION public.claim_sunday_value_run(
  p_run_date date, p_now timestamptz, p_token uuid
) RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  -- Also serialize across dates, so an older job can't overwrite a new Sunday.
  PERFORM pg_advisory_xact_lock(hashtext('cyclingzone.sunday-values'));
  IF EXISTS (SELECT 1 FROM public.rider_value_sunday_log WHERE run_date > p_run_date) THEN
    RETURN false;
  END IF;
  INSERT INTO public.rider_value_sunday_log AS run (run_date, started_at, claim_token)
  VALUES (p_run_date, p_now, p_token)
  ON CONFLICT (run_date) DO UPDATE
    SET started_at = EXCLUDED.started_at, claim_token = EXCLUDED.claim_token
    WHERE run.completed_at IS NULL
      AND run.started_at <= EXCLUDED.started_at - interval '30 minutes';
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.publish_sunday_values(
  p_run_date date, p_token uuid, p_now timestamptz, p_updates jsonb,
  p_scanned integer, p_price_model text, p_wage_model text, p_phase_step integer
) RETURNS integer
LANGUAGE plpgsql
-- Keep the normal Data API schemas visible to rider and app_config triggers.
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
DECLARE
  written_count integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('cyclingzone.sunday-values'));
  IF EXISTS (SELECT 1 FROM public.rider_value_sunday_log WHERE run_date > p_run_date) THEN
    RETURN NULL;
  END IF;
  -- The claim and takeover contend for this same row. The former owner cannot
  -- write after takeover, and takeover cannot pass a publication in progress.
  PERFORM 1 FROM public.rider_value_sunday_log
    WHERE run_date = p_run_date AND claim_token = p_token AND completed_at IS NULL
    FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- Same lock order as the other multi-rider writers. NO KEY: rows pointing at a rider can still be added.
  PERFORM 1 FROM public.riders
    WHERE id IN (SELECT (entry ->> 'id')::uuid FROM jsonb_array_elements(p_updates) AS updates(entry))
    ORDER BY id FOR NO KEY UPDATE;

  MERGE INTO public.riders AS rider
  USING (
    SELECT patch.id, patch.primary_type, patch.secondary_type, patch.base_value,
           patch.current_production_value, patch.best_role, patch.best_role_rating,
           entry
    FROM jsonb_array_elements(p_updates) AS updates(entry)
    CROSS JOIN LATERAL jsonb_populate_record(NULL::public.riders, entry) AS patch
  ) AS next ON rider.id = next.id
  WHEN MATCHED AND p_wage_model IS NOT NULL AND next.entry ? 'current_production_value' THEN
    UPDATE SET base_value = next.base_value, primary_type = next.primary_type,
      secondary_type = next.secondary_type, current_production_value = next.current_production_value,
      best_role = next.best_role, best_role_rating = next.best_role_rating
  WHEN MATCHED AND next.entry ? 'base_value' THEN
    UPDATE SET base_value = next.base_value, primary_type = next.primary_type,
      secondary_type = next.secondary_type, best_role = next.best_role, best_role_rating = next.best_role_rating
  WHEN MATCHED THEN
    UPDATE SET best_role = next.best_role, best_role_rating = next.best_role_rating;
  GET DIAGNOSTICS written_count = ROW_COUNT;

  IF p_phase_step IS NOT NULL THEN
    INSERT INTO public.app_config (key, value, description, updated_at)
    VALUES ('rider_value_phase_step', to_jsonb(p_phase_step), 'Last applied elite premium phase (#5497).', p_now)
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at;
  END IF;

  UPDATE public.rider_value_sunday_log
    SET completed_at = clock_timestamp(), scanned = p_scanned, changed = jsonb_array_length(p_updates),
        written = written_count, price_model = p_price_model, wage_model = p_wage_model
    WHERE run_date = p_run_date;
  RETURN written_count;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.claim_sunday_value_run(date, timestamptz, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.publish_sunday_values(date, uuid, timestamptz, jsonb, integer, text, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_sunday_value_run(date, timestamptz, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.publish_sunday_values(date, uuid, timestamptz, jsonb, integer, text, text, integer)
  TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
