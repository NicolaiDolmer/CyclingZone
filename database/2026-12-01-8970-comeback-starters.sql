-- #8970: A receipt belongs to the current comeback, independent of the current
-- roster. Access is restricted to server-side callers.
-- data-api-access: {"table":"public.comeback_squad_fills","roles":{"anon":[],"authenticated":[],"service_role":["SELECT","INSERT","UPDATE"]},"reason":"Comeback API and season transition persist and read the team's current receipt"}
BEGIN;

CREATE TABLE IF NOT EXISTS public.comeback_squad_fills (
  team_id uuid PRIMARY KEY REFERENCES public.teams(id) ON DELETE CASCADE,
  comeback_at timestamptz,
  season_number integer NOT NULL,
  added integer NOT NULL CHECK (added BETWEEN 0 AND 8),
  senior_count integer NOT NULL CHECK (senior_count >= added)
);
ALTER TABLE public.comeback_squad_fills ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.comeback_squad_fills FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.comeback_squad_fills TO service_role;

CREATE OR REPLACE FUNCTION public.fill_comeback_senior_squad(
  p_team_id uuid,
  p_season_id uuid,
  p_returned_at timestamptz,
  p_parked_at timestamptz,
  p_division integer,
  p_league_division_id integer,
  p_births jsonb,
  p_season_number integer DEFAULT NULL,
  p_clear_signup boolean DEFAULT true
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_team public.teams%ROWTYPE;
  v_receipt public.comeback_squad_fills%ROWTYPE;
  v_season_number integer;
  v_seniors integer;
  v_missing integer;
  v_added integer := 0;
  v_constraint_message text;
  v_season_status text;
  v_birth jsonb;
  v_rider public.riders%ROWTYPE;
  v_profile public.rider_physiology_profiles%ROWTYPE;
  v_abilities public.rider_derived_abilities%ROWTYPE;
BEGIN
  IF p_season_id IS NOT NULL THEN
    SELECT number, status INTO v_season_number, v_season_status FROM public.seasons WHERE id = p_season_id;
  ELSE
    v_season_number := p_season_number;
  END IF;
  IF v_season_number IS NULL THEN
    RAISE EXCEPTION 'Missing receiving season';
  END IF;

  IF p_clear_signup AND v_season_status IS DISTINCT FROM 'active' THEN
    RETURN NULL;
  END IF;

  -- Use the market/academy roster lock before counting or taking the row lock.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_team_id::text, 0));
  SELECT * INTO v_team FROM public.teams WHERE id = p_team_id FOR UPDATE;
  IF NOT FOUND OR v_team.is_ai IS TRUE THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_receipt FROM public.comeback_squad_fills WHERE team_id = p_team_id;
  IF p_parked_at IS NULL THEN
    -- Replays can only read the receipt of a committed return.
    IF v_team.parked_at IS NOT NULL
       OR v_team.comeback_at IS DISTINCT FROM p_returned_at
       OR (v_team.comeback_season_id IS DISTINCT FROM p_season_id
           AND v_team.comeback_board_season_number IS DISTINCT FROM v_season_number) THEN
      RETURN NULL;
    END IF;
    IF v_receipt.season_number = v_season_number AND v_receipt.comeback_at IS NOT DISTINCT FROM p_returned_at THEN
      RETURN jsonb_build_object('added', v_receipt.added, 'seniorCount', v_receipt.senior_count);
    END IF;
    RETURN NULL;
  ELSIF v_team.parked_at IS DISTINCT FROM p_parked_at THEN
    RETURN NULL;
  END IF;

  SELECT count(*) INTO v_seniors FROM public.riders
  WHERE team_id = p_team_id AND pending_team_id IS NULL
    AND is_retired IS NOT TRUE AND (squad = 'senior' OR squad IS NULL)
    AND (p_clear_signup OR contract_end_season >= v_season_number);
  v_missing := greatest(0, 8 - v_seniors);
  IF jsonb_typeof(p_births) IS DISTINCT FROM 'array' OR v_missing > jsonb_array_length(p_births) THEN
    RAISE EXCEPTION 'Insufficient prepared comeback riders';
  END IF;

  FOR v_birth IN SELECT value FROM jsonb_array_elements(p_births) LIMIT v_missing LOOP
    v_rider := jsonb_populate_record(NULL::public.riders, v_birth->'rider');
    v_profile := jsonb_populate_record(NULL::public.rider_physiology_profiles, v_birth->'profile');
    v_abilities := jsonb_populate_record(NULL::public.rider_derived_abilities, v_birth->'abilities');
    BEGIN
      INSERT INTO public.riders (
        id, team_id, squad, is_academy, is_retired, pcm_id, firstname, lastname, nationality_code, birthdate,
        height, weight, popularity, uci_points, is_u25, potentiale, archetype_draw, generation_tag,
        stat_fl, stat_bj, stat_kb, stat_bk, stat_tt, stat_prl, stat_bro, stat_sp, stat_acc, stat_ned,
        stat_udh, stat_mod, stat_res, stat_ftr,
        primary_type, secondary_type, valuation_type, base_value, current_production_value,
        best_role, best_role_rating, salary, contract_length, contract_end_season
      ) VALUES (
        v_rider.id, p_team_id, 'senior', false, false, v_rider.pcm_id, v_rider.firstname, v_rider.lastname,
        v_rider.nationality_code, v_rider.birthdate, v_rider.height, v_rider.weight, v_rider.popularity,
        v_rider.uci_points, v_rider.is_u25, v_rider.potentiale, v_rider.archetype_draw, v_rider.generation_tag,
        v_rider.stat_fl, v_rider.stat_bj, v_rider.stat_kb, v_rider.stat_bk, v_rider.stat_tt, v_rider.stat_prl,
        v_rider.stat_bro, v_rider.stat_sp, v_rider.stat_acc, v_rider.stat_ned, v_rider.stat_udh,
        v_rider.stat_mod, v_rider.stat_res, v_rider.stat_ftr,
        v_rider.primary_type, v_rider.secondary_type, v_rider.valuation_type, v_rider.base_value,
        v_rider.current_production_value, v_rider.best_role, v_rider.best_role_rating, v_rider.salary,
        v_rider.contract_length, v_rider.contract_end_season
      );
    EXCEPTION WHEN check_violation THEN
      GET STACKED DIAGNOSTICS v_constraint_message = MESSAGE_TEXT;
      -- The existing admission trigger owns club/squad limits and reservations.
      -- A full club still returns, with only the riders that fit.
      IF v_constraint_message IN ('club_roster_full', 'squad_full') THEN
        EXIT;
      END IF;
      RAISE;
    END;
    v_added := v_added + 1;
    INSERT INTO public.rider_physiology_profiles (
      rider_id, ftp_wkg, ftp_watts, vo2max_power_wkg, zone2_power_wkg, pmax_watts,
      power_5s_wkg, power_15s_wkg, power_1m_wkg, power_2m_wkg, power_5m_wkg, power_10m_wkg,
      high_intensity_energy_kj, time_to_exhaustion_ftp_min, fatigue_resistance, recovery_rate,
      height_cm, weight_kg, source, version, updated_at, aero
    ) VALUES (
      v_rider.id, v_profile.ftp_wkg, v_profile.ftp_watts, v_profile.vo2max_power_wkg, v_profile.zone2_power_wkg,
      v_profile.pmax_watts, v_profile.power_5s_wkg, v_profile.power_15s_wkg, v_profile.power_1m_wkg,
      v_profile.power_2m_wkg, v_profile.power_5m_wkg, v_profile.power_10m_wkg, v_profile.high_intensity_energy_kj,
      v_profile.time_to_exhaustion_ftp_min, v_profile.fatigue_resistance, v_profile.recovery_rate,
      v_profile.height_cm, v_profile.weight_kg, v_profile.source, v_profile.version, v_profile.updated_at, v_profile.aero
    );
    INSERT INTO public.rider_derived_abilities (
      rider_id, formula_version, climbing, time_trial, sprint, punch, endurance, cobblestone,
      acceleration, recovery, tactics, positioning, generated_at, prolog, flat, tempo,
      durability, descending, hidden_potential, ability_caps, ability_progress, teamwork, leadership
    ) VALUES (
      v_rider.id, v_abilities.formula_version, v_abilities.climbing, v_abilities.time_trial,
      v_abilities.sprint, v_abilities.punch, v_abilities.endurance, v_abilities.cobblestone,
      v_abilities.acceleration, v_abilities.recovery, v_abilities.tactics, v_abilities.positioning,
      v_abilities.generated_at, v_abilities.prolog, v_abilities.flat, v_abilities.tempo, v_abilities.durability,
      v_abilities.descending, v_abilities.hidden_potential, v_abilities.ability_caps,
      v_abilities.ability_progress, v_abilities.teamwork, v_abilities.leadership
    );
  END LOOP;

  IF p_parked_at IS NOT NULL THEN
    UPDATE public.teams SET
      parked_at = NULL,
      next_season_signup_at = CASE WHEN p_clear_signup THEN NULL ELSE v_team.next_season_signup_at END,
      comeback_at = p_returned_at,
      comeback_season_id = p_season_id,
      comeback_board_season_number = v_season_number,
      division = p_division,
      league_division_id = p_league_division_id
    WHERE id = p_team_id;
  END IF;

  INSERT INTO public.comeback_squad_fills (team_id, comeback_at, season_number, added, senior_count)
  VALUES (p_team_id, p_returned_at, v_season_number, v_added, v_seniors + v_added)
  ON CONFLICT (team_id) DO UPDATE SET
    comeback_at = EXCLUDED.comeback_at,
    season_number = EXCLUDED.season_number,
    added = EXCLUDED.added,
    senior_count = EXCLUDED.senior_count;
  RETURN jsonb_build_object('added', v_added, 'seniorCount', v_seniors + v_added);
END;
$$;

REVOKE ALL ON FUNCTION public.fill_comeback_senior_squad(uuid, uuid, timestamptz, timestamptz, integer, integer, jsonb, integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fill_comeback_senior_squad(uuid, uuid, timestamptz, timestamptz, integer, integer, jsonb, integer, boolean) TO service_role;
NOTIFY pgrst, 'reload schema';

COMMIT;
