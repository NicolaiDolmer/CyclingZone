-- =============================================================================
-- 2026-12-28 · #8931 · Åbn en lukket ungdomsgruppe midt i sæsonen
-- =============================================================================
-- Ejer 23/12: der skal altid være plads til en manager i ungdomsløbene. Omlægningen til en ny
-- sæson lukker de overskydende grupper, men deres kalender er skrevet sammen med de andres. En af
-- dem kan derfor åbnes senere, når pladserne er ved at slippe op.
--
-- Migrationen åbner intet. Den tilføjer kun funktionen, som backend/scripts/openYouthGroup8931.mjs
-- kalder med ejerens ja, og en ny grund til, at et løb ikke blev afholdt: 'group_not_open'. Samme
-- model som #9205 og #9231 (status 'completed' + cancelled_at + cancel_reason), så motoren og
-- sæsonskiftet ser et afsluttet løb.
--
-- Idempotent. APPLY IKKE her: auto-migrate.yml applier post-merge (#2642).
-- ROLLBACK: DROP FUNCTION public.open_youth_group(text, integer, uuid[], timestamptz, integer, integer);
--           Grunden i races_cancel_reason_check kan blive stående.
-- VERIFY:   SELECT to_regprocedure('public.open_youth_group(text,integer,uuid[],timestamptz,integer,integer)');
BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.races DROP CONSTRAINT IF EXISTS races_cancel_reason_check;
ALTER TABLE public.races ADD CONSTRAINT races_cancel_reason_check CHECK (
  (cancelled_at IS NULL AND cancel_reason IS NULL)
  OR (cancelled_at IS NOT NULL AND cancel_reason IN ('no_field', 'missed_date', 'group_not_open') AND status = 'completed')
);

-- Alt eller intet: gruppens forpassede løb tages ud, computerholdene får deres pladser, og gruppen
-- åbnes. Managerne kommer ind bagefter ad den ene vej, der findes: "Deltag".
CREATE OR REPLACE FUNCTION public.open_youth_group(
  p_squad text, p_group_id integer, p_team_ids uuid[], p_now timestamptz, p_group_size integer, p_min_starters integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_season uuid;
  v_team uuid;
  v_bad integer;
  v_missed integer;
  v_left integer;
BEGIN
  IF p_now IS NULL THEN RAISE EXCEPTION 'time_required'; END IF;
  IF p_squad IS NULL THEN RAISE EXCEPTION 'unknown_squad: null'; END IF;
  -- Samme rækkefølge som omlægningen: den fælles lås, holdlåse, hold, gruppe.
  PERFORM public.lock_youth_seats(p_squad);
  FOR v_team IN SELECT DISTINCT x FROM pg_catalog.unnest(p_team_ids) x ORDER BY 1 LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(v_team::text));
  END LOOP;
  PERFORM 1 FROM public.teams t WHERE t.id = ANY (p_team_ids) ORDER BY t.id FOR UPDATE;
  PERFORM 1 FROM public.league_divisions d
    WHERE d.id = p_group_id AND d.squad = p_squad AND d.retired_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'group_not_closed'; END IF;

  SELECT s.id INTO v_season FROM public.seasons s WHERE s.status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION 'season_not_active'; END IF;
  IF EXISTS (SELECT 1 FROM public.youth_season_runs r WHERE r.season_id = v_season AND r.status IN ('planned', 'riders')) THEN
    RAISE EXCEPTION 'groups_changing';
  END IF;
  IF EXISTS (SELECT 1 FROM public.teams t
      WHERE CASE p_squad WHEN 'u23' THEN t.u23_league_division_id ELSE t.junior_league_division_id END = p_group_id) THEN
    RAISE EXCEPTION 'group_not_empty';
  END IF;

  -- Præcis en fuld gruppe af computerhold, der ikke har plads i truppen i forvejen.
  SELECT count(*) INTO v_bad FROM public.teams t
   WHERE t.id = ANY (p_team_ids) AND t.is_ai IS TRUE AND t.is_bank IS NOT TRUE
     AND t.retired_at IS NULL AND t.pending_removal_at IS NULL
     AND CASE p_squad WHEN 'u23' THEN t.u23_league_division_id ELSE t.junior_league_division_id END IS NULL;
  IF v_bad IS DISTINCT FROM p_group_size OR pg_catalog.cardinality(p_team_ids) IS DISTINCT FROM p_group_size THEN
    RAISE EXCEPTION 'teams_changed: %', v_bad;
  END IF;
  SELECT count(*) INTO v_bad FROM pg_catalog.unnest(p_team_ids) x
   WHERE (SELECT count(*) FROM public.riders r
           WHERE r.team_id = x AND r.squad = p_squad AND r.is_retired IS NOT TRUE AND r.pending_team_id IS NULL AND r.contract_end_season IS NOT NULL)
         < p_min_starters;
  IF v_bad > 0 THEN RAISE EXCEPTION 'team_cannot_start: %', v_bad; END IF;

  -- Uden hold har motoren sprunget gruppens løb over. Får gruppen hold nu, ville den køre dem, der
  -- skulle være begyndt, bagud. Et etapeløb, der er begyndt efter planen, tages ud som helhed.
  UPDATE public.races r
     SET status = 'completed', cancelled_at = p_now, cancel_reason = 'group_not_open', prize_paid_at = coalesce(r.prize_paid_at, p_now)
   WHERE r.season_id = v_season AND r.squad = p_squad AND r.league_division_id = p_group_id
     AND r.status = 'scheduled' AND coalesce(r.stages_completed, 0) = 0
     AND EXISTS (SELECT 1 FROM public.race_stage_schedule s WHERE s.race_id = r.id AND s.scheduled_at <= p_now + interval '1 minute');
  GET DIAGNOSTICS v_missed = ROW_COUNT;
  SELECT count(*) INTO v_left FROM public.races r
   WHERE r.season_id = v_season AND r.squad = p_squad AND r.league_division_id = p_group_id AND r.status <> 'completed';
  IF v_left = 0 THEN RAISE EXCEPTION 'no_races_left'; END IF;

  IF p_squad = 'u23' THEN
    UPDATE public.teams SET u23_league_division_id = p_group_id WHERE id = ANY (p_team_ids);
  ELSE
    UPDATE public.teams SET junior_league_division_id = p_group_id WHERE id = ANY (p_team_ids);
  END IF;
  UPDATE public.league_divisions SET retired_at = NULL WHERE id = p_group_id;
  RETURN pg_catalog.jsonb_build_object('teams', p_group_size, 'missedRaces', v_missed, 'racesLeft', v_left);
END;
$$;

REVOKE ALL ON FUNCTION public.open_youth_group(text, integer, uuid[], timestamptz, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.open_youth_group(text, integer, uuid[], timestamptz, integer, integer) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
