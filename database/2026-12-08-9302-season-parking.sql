-- Refs #9302. Commit the existing parking marker and signup reset together.
BEGIN;

CREATE OR REPLACE FUNCTION public.finish_cutover_parking_sweep(
  p_season_id uuid, p_keep_team_ids uuid[], p_now timestamptz
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  marker_key CONSTANT text := 'manager_parking_sweep_season_id';
  reset_count integer;
BEGIN
  IF p_season_id IS NULL OR p_now IS NULL OR p_keep_team_ids IS NULL
      OR array_position(p_keep_team_ids, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'Invalid season parking finalization inputs' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(marker_key, 0));
  IF EXISTS (
    SELECT 1 FROM public.app_config WHERE key = marker_key AND value = to_jsonb(p_season_id::text)
  ) THEN
    RETURN 0;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.seasons WHERE id = p_season_id AND status = 'active' AND number >= 6
  ) THEN
    RAISE EXCEPTION 'Parking finalization requires the outgoing active season' USING ERRCODE = '55000';
  END IF;

  UPDATE public.teams SET next_season_signup_at = NULL
  WHERE next_season_signup_at IS NOT NULL AND id <> ALL(p_keep_team_ids);
  GET DIAGNOSTICS reset_count = ROW_COUNT;

  INSERT INTO public.app_config (key, value, description, updated_at)
  VALUES (marker_key, to_jsonb(p_season_id::text), 'Season ID of the last completed manager parking sweep', p_now)
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at;
  RETURN reset_count;
END;
$$;

REVOKE ALL ON FUNCTION public.finish_cutover_parking_sweep(uuid, uuid[], timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finish_cutover_parking_sweep(uuid, uuid[], timestamptz) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
