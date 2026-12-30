-- #7136 · Afslutningen af parkeringen ved sæsonskiftet, samlet i én låst transaktion.
--
-- Et hold, der er taget ud, fordi manageren er stoppet, mister sine ansatte uden udgift.
-- Manageren kan tilmelde sig igen, mens skiftet kører. Derfor låses holdene først, og læses så:
--   * En tilmelding, der kom før låsen, ses. Er holdet stadig ude, skrives INTET, og holdet
--     gives tilbage i waiting_team_ids, så serveren kan sætte det ind og kalde igen.
--   * En tilmelding, der kommer efter låsen, venter på transaktionen og bliver stående.
-- Opsigelse, brugte tilmeldinger og markøren gemmes sammen, så en afbrudt kørsel kan gentages.
--
-- p_tried_team_ids: hold, serveren allerede har prøvet at sætte ind uden held. De stopper ikke
-- skiftet, og de beholder både tilmelding og ansatte. Frosne hold er på pause og beholder deres.
--
-- Afløser finish_cutover_parking_sweep (#9302), som bliver stående, så den gamle server virker
-- under udrulningen. ADDITIV OG IDEMPOTENT. Applies post-merge af auto-migrate.yml (#2642).
-- Selve filen rører ingen data. Mangler funktionen, fejler skiftet, før noget er opsagt.
--
-- POST-VERIFY (read-only):
--   SELECT has_function_privilege('authenticated', oid, 'EXECUTE') AS spiller, has_function_privilege('service_role', oid, 'EXECUTE') AS server
--   FROM pg_proc WHERE proname = 'finish_parking_sweep_7136';  -- false, true
--
-- Rollback: database/rollback/7136-parked-staff.down.sql
--
-- Refs #7136

BEGIN;

CREATE OR REPLACE FUNCTION public.finish_parking_sweep_7136(
  p_season_id uuid, p_tried_team_ids uuid[], p_now timestamptz
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  marker_key CONSTANT text := 'manager_parking_sweep_season_id';
  outgoing integer;
  waiting uuid[];
  released integer;
  reset_count integer;
BEGIN
  IF p_season_id IS NULL OR p_now IS NULL OR p_tried_team_ids IS NULL
      OR array_position(p_tried_team_ids, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'Invalid season parking finalization inputs' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(marker_key, 0));
  IF EXISTS (
    SELECT 1 FROM public.app_config WHERE key = marker_key AND value = to_jsonb(p_season_id::text)
  ) THEN
    RETURN jsonb_build_object('waiting_team_ids', '[]'::jsonb, 'staff_released', 0, 'signups_reset', 0);
  END IF;
  SELECT number INTO outgoing FROM public.seasons WHERE id = p_season_id AND status = 'active' AND number >= 6;
  IF outgoing IS NULL THEN
    RAISE EXCEPTION 'Parking finalization requires the outgoing active season' USING ERRCODE = '55000';
  END IF;

  -- Tilmelding og comeback opdaterer begge holdets række, så de venter på denne lås.
  PERFORM 1 FROM public.teams
  WHERE parked_at IS NOT NULL OR next_season_signup_at IS NOT NULL
  ORDER BY id FOR NO KEY UPDATE;

  SELECT array_agg(id ORDER BY id) INTO waiting FROM public.teams
  WHERE parked_at IS NOT NULL AND next_season_signup_at IS NOT NULL
    AND is_ai IS FALSE AND is_bank IS NOT TRUE AND is_test_account IS NOT TRUE
    AND id <> ALL(p_tried_team_ids);
  IF waiting IS NOT NULL THEN
    RETURN jsonb_build_object('waiting_team_ids', to_jsonb(waiting), 'staff_released', 0, 'signups_reset', 0);
  END IF;

  UPDATE public.team_staff s SET status = 'fired', fired_season = outgoing
  FROM public.teams t
  WHERE s.team_id = t.id AND s.status = 'active'
    AND t.parked_at IS NOT NULL AND t.next_season_signup_at IS NULL AND t.is_frozen IS NOT TRUE
    AND t.is_ai IS FALSE AND t.is_bank IS NOT TRUE AND t.is_test_account IS NOT TRUE;
  GET DIAGNOSTICS released = ROW_COUNT;

  -- En tilmelding er brugt, når holdet er med i næste sæson. Er det stadig ude, bliver den stående.
  UPDATE public.teams SET next_season_signup_at = NULL
  WHERE next_season_signup_at IS NOT NULL AND parked_at IS NULL;
  GET DIAGNOSTICS reset_count = ROW_COUNT;

  INSERT INTO public.app_config (key, value, description, updated_at)
  VALUES (marker_key, to_jsonb(p_season_id::text), 'Season ID of the last completed manager parking sweep', p_now)
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at;
  RETURN jsonb_build_object('waiting_team_ids', '[]'::jsonb, 'staff_released', released, 'signups_reset', reset_count);
END;
$$;

REVOKE ALL ON FUNCTION public.finish_parking_sweep_7136(uuid, uuid[], timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finish_parking_sweep_7136(uuid, uuid[], timestamptz) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
