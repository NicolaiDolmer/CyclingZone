BEGIN;
SET lock_timeout = '3s';
-- Season-scoped overflow rows remain referencable after their retirement.
ALTER TABLE public.league_divisions ADD COLUMN IF NOT EXISTS overflow_season_id uuid REFERENCES public.seasons(id) ON DELETE SET NULL;
ALTER TABLE public.teams
  ADD COLUMN IF NOT EXISTS smart_signup_bootstrap_pending boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS smart_signup_bootstrap_token uuid,
  ADD COLUMN IF NOT EXISTS smart_signup_bootstrap_claimed_at timestamptz;

-- Initial creation and the durable pending marker commit together. Hold a
-- token across the JS bootstrap. The roster and academy writes span multiple
-- requests and do not accept a fencing token, so elapsed time alone cannot
-- authorize a second worker. Retrying a failed step releases the token.
CREATE OR REPLACE FUNCTION public.smart_signup_bootstrap(
  p_team_id uuid, p_token uuid, p_action text
)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF p_token IS NULL THEN
    RAISE EXCEPTION 'Smart signup bootstrap requires a token';
  END IF;

  IF p_action = 'claim' THEN
    UPDATE public.teams
    SET smart_signup_bootstrap_token = p_token,
        smart_signup_bootstrap_claimed_at = coalesce(smart_signup_bootstrap_claimed_at, clock_timestamp())
    WHERE id = p_team_id AND smart_signup_bootstrap_pending
      AND (smart_signup_bootstrap_token IS NULL OR smart_signup_bootstrap_token = p_token);
    IF FOUND THEN RETURN 'acquired'; END IF;
  ELSIF p_action IN ('complete', 'release') THEN
    UPDATE public.teams
    SET smart_signup_bootstrap_pending = (p_action = 'release'),
        smart_signup_bootstrap_token = NULL,
        smart_signup_bootstrap_claimed_at = NULL
    WHERE id = p_team_id AND smart_signup_bootstrap_pending
      AND smart_signup_bootstrap_token = p_token;
    IF FOUND THEN RETURN p_action; END IF;
  ELSE
    RAISE EXCEPTION 'Unknown smart signup bootstrap action';
  END IF;

  IF EXISTS (SELECT 1 FROM public.teams WHERE id = p_team_id AND smart_signup_bootstrap_pending)
    THEN RETURN 'busy';
  END IF;
  RETURN 'complete';
END;
$$;

REVOKE ALL ON FUNCTION public.smart_signup_bootstrap(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.smart_signup_bootstrap(uuid, uuid, text) TO service_role;

-- Validate the observed token under the same row lock as claim/release, then
-- reserve one alert per team per rolling 24 hours across concurrent sweeps.
CREATE OR REPLACE FUNCTION public.claim_smart_signup_bootstrap_alert(
  p_team_id uuid, p_token uuid, p_cutoff timestamptz, p_now timestamptz
)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.teams
  WHERE id = p_team_id AND smart_signup_bootstrap_pending
    AND smart_signup_bootstrap_token = p_token
    AND smart_signup_bootstrap_claimed_at < p_cutoff
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN 'inactive'; END IF;

  INSERT INTO public.ops_alert_state (alert_key, signature, last_alerted_at, updated_at)
  VALUES ('smart-signup-bootstrap:' || p_team_id, 'busy', p_now, p_now)
  ON CONFLICT (alert_key) DO UPDATE
    SET last_alerted_at = excluded.last_alerted_at, updated_at = excluded.updated_at
  WHERE ops_alert_state.last_alerted_at IS NULL
    OR ops_alert_state.last_alerted_at <= p_now - interval '24 hours';
  RETURN CASE WHEN FOUND THEN 'alert' ELSE 'throttled' END;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_smart_signup_bootstrap_alert(uuid, uuid, timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_smart_signup_bootstrap_alert(uuid, uuid, timestamptz, timestamptz)
  TO service_role;


CREATE OR REPLACE FUNCTION cyclingzone_internal.insert_extra_pool_rider(
  p_team_id uuid, p_birth jsonb
)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_rider public.riders%ROWTYPE;
  v_profile public.rider_physiology_profiles%ROWTYPE;
  v_abilities public.rider_derived_abilities%ROWTYPE;
BEGIN
  v_rider := jsonb_populate_record(NULL::public.riders, p_birth->'rider');
  v_profile := jsonb_populate_record(NULL::public.rider_physiology_profiles, p_birth->'profile');
  v_abilities := jsonb_populate_record(NULL::public.rider_derived_abilities, p_birth->'abilities');
  IF v_rider.id IS NULL OR v_profile.rider_id IS DISTINCT FROM v_rider.id
    OR v_abilities.rider_id IS DISTINCT FROM v_rider.id
    OR v_rider.base_value IS NULL OR v_rider.current_production_value IS NULL THEN
    RAISE EXCEPTION 'Invalid prepared extra-pool rider';
  END IF;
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
END;
$$;

CREATE OR REPLACE FUNCTION cyclingzone_internal.insert_extra_pool_race(
  p_pool_id bigint, p_season_id uuid, p_entry jsonb, p_from timestamptz, p_end timestamptz
)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_race public.races%ROWTYPE;
BEGIN
  v_race := jsonb_populate_record(NULL::public.races, p_entry->'race');
  IF v_race.id IS NULL OR v_race.pool_race_id IS NULL OR v_race.stages IS NULL OR v_race.stages < 1
    OR jsonb_typeof(p_entry->'profiles') IS DISTINCT FROM 'array'
    OR jsonb_typeof(p_entry->'schedule') IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_entry->'profiles') <> v_race.stages
    OR jsonb_array_length(p_entry->'schedule') <> v_race.stages
    OR EXISTS (SELECT 1 FROM jsonb_populate_recordset(NULL::public.race_stage_schedule, p_entry->'schedule') s
      WHERE s.race_id IS DISTINCT FROM v_race.id OR s.game_day IS NULL OR s.game_day < 0
        OR s.scheduled_at IS NULL OR s.scheduled_at < p_from OR s.scheduled_at > p_end
        OR s.stage_number IS NULL OR s.stage_number NOT BETWEEN 1 AND v_race.stages)
    OR EXISTS (SELECT 1 FROM jsonb_populate_recordset(NULL::public.race_stage_profiles, p_entry->'profiles') p
      WHERE p.race_id IS DISTINCT FROM v_race.id OR p.stage_number IS NULL OR p.stage_number NOT BETWEEN 1 AND v_race.stages)
    OR NOT EXISTS (SELECT 1 FROM jsonb_populate_recordset(NULL::public.race_stage_schedule, p_entry->'schedule') s
      WHERE s.stage_number = 1 AND s.scheduled_at = v_race.scheduled_for AND s.game_day = v_race.game_day_start) THEN
    RAISE EXCEPTION 'Invalid prepared extra-pool race';
  END IF;

  INSERT INTO public.races (id, season_id, league_division_id, pool_race_id, name, race_class, race_type,
    stages, edition_year, status, game_day_start, scheduled_for, squad)
  VALUES (v_race.id, p_season_id, p_pool_id, v_race.pool_race_id, v_race.name, v_race.race_class, v_race.race_type,
    v_race.stages, v_race.edition_year, 'scheduled', v_race.game_day_start, v_race.scheduled_for, 'senior');

  INSERT INTO public.race_stage_profiles (race_id, stage_number, profile_type, finale_type, demand_vector,
    distance_km, elevation_gain_m, climbs, sprints, sectors, segments, weather, elevation_profile, generator_version, is_manual)
  SELECT v_race.id, p.stage_number, p.profile_type, p.finale_type, p.demand_vector,
    p.distance_km, p.elevation_gain_m, p.climbs, p.sprints, p.sectors, p.segments, p.weather,
    p.elevation_profile, p.generator_version, coalesce(p.is_manual, false)
  FROM jsonb_populate_recordset(NULL::public.race_stage_profiles, p_entry->'profiles') p;

  INSERT INTO public.race_stage_schedule (race_id, stage_number, scheduled_at, game_day)
  SELECT v_race.id, s.stage_number, s.scheduled_at, s.game_day
  FROM jsonb_populate_recordset(NULL::public.race_stage_schedule, p_entry->'schedule') s;
END;
$$;

CREATE OR REPLACE FUNCTION cyclingzone_internal.signup_capacity_crossed(p_division integer, p_now timestamptz)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_threshold integer;
  v_capacity integer;
  v_key text := 'smart-signup-capacity:' || p_division;
  v_signature text;
BEGIN
  SELECT CASE WHEN jsonb_typeof(value) = 'number' AND (value #>> '{}') ~ '^[1-9][0-9]{0,5}$'
      THEN (value #>> '{}')::integer END
    INTO v_threshold FROM public.private_config WHERE key = 'smart_signup_capacity_alert_threshold';
  IF v_threshold IS NULL THEN RETURN false; END IF;
  SELECT count(*) INTO v_capacity FROM public.teams t JOIN public.league_divisions d ON d.id = t.league_division_id
  WHERE d.tier = p_division AND coalesce(d.squad, 'senior') = 'senior' AND d.retired_at IS NULL
    AND t.is_ai IS TRUE AND t.user_id IS NULL AND t.retired_at IS NULL
    AND t.is_bank IS NOT TRUE AND t.is_frozen IS NOT TRUE AND t.is_test_account IS NOT TRUE
    AND public.ai_pool_retirement_enabled() AND public.ai_team_retirement_reason(t.id) IS NULL;
  v_signature := CASE WHEN v_capacity <= v_threshold THEN 'low' ELSE 'healthy' END;
  INSERT INTO public.ops_alert_state (alert_key, signature, last_alerted_at, updated_at)
  VALUES (v_key, v_signature, CASE WHEN v_signature = 'low' THEN p_now END, p_now)
  ON CONFLICT (alert_key) DO UPDATE SET signature = excluded.signature,
    last_alerted_at = coalesce(excluded.last_alerted_at, ops_alert_state.last_alerted_at),
    updated_at = excluded.updated_at
  WHERE ops_alert_state.signature IS DISTINCT FROM excluded.signature;
  RETURN FOUND AND v_signature = 'low';
END;
$$;

REVOKE ALL ON FUNCTION cyclingzone_internal.signup_capacity_crossed(integer, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION cyclingzone_internal.signup_capacity_crossed(integer, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.smart_signup(
  p_user_id uuid, p_name text, p_manager_name text, p_division integer,
  p_balance integer, p_sponsor_income integer, p_now timestamptz, p_overflow jsonb DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_result jsonb;
  v_team public.teams%ROWTYPE;
  v_season_id uuid;
  v_pool_id bigint;
  v_pool_index integer;
  v_letters text := '';
  v_letter_index integer;
  v_from timestamptz;
  v_end timestamptz;
  v_remaining integer;
  v_distinct_axes integer;
  v_ai jsonb;
  v_birth jsonb;
  v_race jsonb;
BEGIN
  v_result := public.smart_place_signup(p_user_id, p_name, p_manager_name, p_division, p_balance, p_sponsor_income, p_now);
  IF v_result->>'status' = 'placed' AND (v_result->>'created')::boolean THEN
    UPDATE public.teams SET smart_signup_bootstrap_pending = true
    WHERE id = (v_result#>>'{team,id}')::uuid RETURNING * INTO v_team;
    RETURN v_result || jsonb_build_object('team', to_jsonb(v_team),
      'low_capacity_alert', cyclingzone_internal.signup_capacity_crossed(p_division, p_now));
  END IF;
  IF v_result->>'status' = 'needs_overflow' THEN
    v_result := v_result || jsonb_build_object('ordinary_pool_ids', (
      SELECT coalesce(jsonb_agg(d.id ORDER BY d.id), '[]'::jsonb) FROM public.league_divisions d
      WHERE d.tier = p_division AND d.retired_at IS NULL AND d.overflow_season_id IS NULL
        AND coalesce(d.squad, 'senior') = 'senior'
    ), 'low_capacity_alert', cyclingzone_internal.signup_capacity_crossed(p_division, p_now));
  END IF;
  IF v_result->>'status' <> 'needs_overflow' OR p_overflow IS NULL THEN
    RETURN v_result;
  END IF;

  -- smart_place_signup retains the user's and division's transaction locks.
  -- Revalidate the shared reference while publishing the entire new pool.
  SELECT id INTO v_season_id FROM public.seasons WHERE status = 'active' ORDER BY number DESC LIMIT 1 FOR UPDATE;
  -- The season-end claim FK takes a key-share lock. The active-season lock
  -- above serializes the overflow publication with that claim.
  IF EXISTS (SELECT 1 FROM public.season_end_claims WHERE season_id = v_season_id) THEN
    RETURN jsonb_build_object('status', 'season_closing');
  END IF;
  v_from := (date_trunc('day', p_now AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC';
  IF v_season_id IS NULL OR (p_overflow->>'seasonId')::uuid IS DISTINCT FROM v_season_id
    OR (p_overflow#>>'{horizon,from}')::timestamptz IS DISTINCT FROM v_from THEN
    RETURN v_result;
  END IF;
  WITH axes AS (
    SELECT d.id, max(s.game_day) - coalesce(max(s.game_day) FILTER (WHERE s.scheduled_at < v_from), -1) AS remaining,
      max(s.scheduled_at) AS end_at
    FROM public.league_divisions d
    JOIN public.races r ON r.league_division_id = d.id AND r.season_id = v_season_id
    JOIN public.race_stage_schedule s ON s.race_id = r.id
    WHERE d.tier = p_division AND d.retired_at IS NULL AND d.overflow_season_id IS NULL
      AND coalesce(d.squad, 'senior') = 'senior' AND s.game_day IS NOT NULL
    GROUP BY d.id
  )
  SELECT min(remaining), max(end_at), count(DISTINCT remaining) INTO v_remaining, v_end, v_distinct_axes FROM axes;
  IF v_distinct_axes <> 1 OR v_remaining IS DISTINCT FROM (p_overflow#>>'{horizon,remainingRaceDays}')::integer
    OR v_end IS DISTINCT FROM (p_overflow#>>'{horizon,lastStageAt}')::timestamptz THEN
    RETURN v_result;
  END IF;
  IF jsonb_typeof(p_overflow->'aiTeams') IS DISTINCT FROM 'array' OR jsonb_array_length(p_overflow->'aiTeams') <> 23
    OR jsonb_typeof(p_overflow->'races') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Incomplete extra-pool payload';
  END IF;

  -- A staged snapshot may have been used already, or names created while the
  -- snapshot was prepared. Ask the caller to refresh rather than publish it.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_overflow->'aiTeams') a
    JOIN public.teams t ON t.id = (a->>'id')::uuid OR lower(t.name) = lower(a->>'name')) THEN
    RETURN v_result;
  END IF;
  SELECT coalesce(max(pool_index), -1) + 1 INTO v_pool_index FROM public.league_divisions
    WHERE tier = p_division AND coalesce(squad, 'senior') = 'senior';
  v_letter_index := v_pool_index + 1;
  WHILE v_letter_index > 0 LOOP
    v_letters := chr(65 + (v_letter_index - 1) % 26) || v_letters;
    v_letter_index := (v_letter_index - 1) / 26;
  END LOOP;
  INSERT INTO public.league_divisions (tier, pool_index, label, squad, overflow_season_id)
  VALUES (p_division, v_pool_index, concat('Division ', p_division, ' — ', v_letters), 'senior', v_season_id)
  RETURNING id INTO v_pool_id;

  FOR v_ai IN SELECT value FROM jsonb_array_elements(p_overflow->'aiTeams') LOOP
    IF jsonb_typeof(v_ai->'births') IS DISTINCT FROM 'array' OR jsonb_array_length(v_ai->'births') < 8 THEN
      RAISE EXCEPTION 'Extra-pool AI roster cannot start a race';
    END IF;
    INSERT INTO public.teams (id, name, is_ai, division, league_division_id, balance)
    VALUES ((v_ai->>'id')::uuid, v_ai->>'name', true, p_division, v_pool_id, (v_ai->>'balance')::integer);
    FOR v_birth IN SELECT value FROM jsonb_array_elements(v_ai->'births') LOOP
      PERFORM cyclingzone_internal.insert_extra_pool_rider((v_ai->>'id')::uuid, v_birth);
    END LOOP;
  END LOOP;
  FOR v_race IN SELECT value FROM jsonb_array_elements(p_overflow->'races') LOOP
    PERFORM cyclingzone_internal.insert_extra_pool_race(v_pool_id, v_season_id, v_race, v_from, v_end);
  END LOOP;
  IF (SELECT coalesce(max(s.game_day) + 1, 0) FROM public.race_stage_schedule s
      JOIN public.races r ON r.id = s.race_id WHERE r.league_division_id = v_pool_id) <> v_remaining THEN
    RAISE EXCEPTION 'Extra-pool calendar changed the remaining race days';
  END IF;
  INSERT INTO public.teams (user_id, name, manager_name, division, league_division_id, balance,
    sponsor_income, is_ai, smart_signup_bootstrap_pending)
  VALUES (p_user_id, p_name, p_manager_name, p_division, v_pool_id, p_balance, p_sponsor_income, false, true)
  RETURNING * INTO v_team;
  RETURN jsonb_build_object('status', 'placed', 'created', true, 'team', to_jsonb(v_team), 'overflow_created', true, 'low_capacity_alert', cyclingzone_internal.signup_capacity_crossed(p_division, p_now));
END;
$$;

REVOKE ALL ON FUNCTION cyclingzone_internal.insert_extra_pool_rider(uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION cyclingzone_internal.insert_extra_pool_race(bigint, uuid, jsonb, timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.smart_signup(uuid, text, text, integer, integer, integer, timestamptz, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION cyclingzone_internal.insert_extra_pool_rider(uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION cyclingzone_internal.insert_extra_pool_race(bigint, uuid, jsonb, timestamptz, timestamptz)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.smart_signup(uuid, text, text, integer, integer, integer, timestamptz, jsonb)
  TO service_role;
CREATE OR REPLACE FUNCTION public.consolidate_signup_overflow(
  p_season_id uuid, p_members jsonb, p_moves jsonb, p_now timestamptz
)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_tier integer;
  v_pool record;
  v_ai record;
  v_result jsonb;
  v_count integer := 0;
BEGIN
  IF p_now IS NULL OR jsonb_typeof(p_members) IS DISTINCT FROM 'array'
    OR jsonb_typeof(p_moves) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid season overflow snapshot';
  END IF;
  FOR v_tier IN 1..4 LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(93071, v_tier);
  END LOOP;
  PERFORM 1 FROM public.league_divisions
    WHERE coalesce(squad, 'senior') = 'senior' AND retired_at IS NULL
    ORDER BY id FOR NO KEY UPDATE;
  IF NOT EXISTS (SELECT 1 FROM public.league_divisions WHERE overflow_season_id = p_season_id AND retired_at IS NULL) THEN
    RETURN jsonb_build_object('applied', false, 'reason', 'no_overflow');
  END IF;
  IF EXISTS (
    WITH expected AS (
      SELECT "teamId" AS id, "poolId" AS pool FROM jsonb_to_recordset(p_members) AS m("teamId" uuid, "poolId" bigint)
    ), live AS (
      SELECT t.id, t.league_division_id AS pool FROM public.teams t JOIN public.league_divisions d ON d.id = t.league_division_id
      WHERE NOT coalesce(t.is_ai, false) AND NOT coalesce(t.is_bank, false) AND t.retired_at IS NULL
        AND d.retired_at IS NULL AND coalesce(d.squad, 'senior') = 'senior'
    )
    SELECT 1 FROM expected FULL JOIN live USING (id) WHERE expected.pool IS DISTINCT FROM live.pool
  ) THEN
    RETURN jsonb_build_object('applied', false, 'reason', 'membership_changed');
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(p_moves) AS m("teamId" uuid, "fromPoolId" bigint, "toPoolId" bigint, division integer)
    LEFT JOIN public.teams t ON t.id = m."teamId"
    LEFT JOIN public.league_divisions d ON d.id = m."toPoolId"
    WHERE t.id IS NULL OR t.league_division_id IS DISTINCT FROM m."fromPoolId"
      OR t.is_ai IS TRUE OR t.is_bank IS TRUE OR t.retired_at IS NOT NULL
      OR d.id IS NULL OR d.retired_at IS NOT NULL OR d.overflow_season_id IS NOT NULL
      OR coalesce(d.squad, 'senior') <> 'senior' OR d.tier IS DISTINCT FROM m.division
  ) OR EXISTS (
    SELECT m."teamId" FROM jsonb_to_recordset(p_moves) AS m("teamId" uuid)
    GROUP BY m."teamId" HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Invalid season overflow move';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_to_recordset(p_members) AS expected("teamId" uuid, "poolId" bigint)
    LEFT JOIN jsonb_to_recordset(p_moves) AS m("teamId" uuid, "toPoolId" bigint) USING ("teamId")
    JOIN public.league_divisions d ON d.id = coalesce(m."toPoolId", expected."poolId")
    GROUP BY d.id, d.overflow_season_id
    HAVING count(*) > 24 OR d.overflow_season_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Insufficient season overflow capacity';
  END IF;
  IF NOT public.ai_pool_retirement_enabled() OR EXISTS (
    SELECT 1 FROM public.races r JOIN public.league_divisions d ON d.id = r.league_division_id
    WHERE d.overflow_season_id = p_season_id AND d.retired_at IS NULL AND r.status <> 'completed'
  ) THEN
    RAISE EXCEPTION 'Cannot consolidate overflow while racing or retirement is paused';
  END IF;

  UPDATE public.teams t SET division = m.division, league_division_id = m."toPoolId"
  FROM jsonb_to_recordset(p_moves) AS m("teamId" uuid, "toPoolId" bigint, division integer)
  WHERE t.id = m."teamId";

  -- Normal pool retirement trims any displacement in the destination pools.
  FOR v_pool IN SELECT DISTINCT m."toPoolId" AS id FROM jsonb_to_recordset(p_moves) AS m("toPoolId" bigint)
    ORDER BY id LOOP
    FOR v_ai IN SELECT team_id, reason FROM public.plan_ai_pool_retirements(v_pool.id, p_now) LOOP
      IF v_ai.reason IS NOT NULL THEN RAISE EXCEPTION 'Destination AI cannot retire at season switch'; END IF;
      v_result := public.retire_ai_pool_team(v_ai.team_id, p_now);
      IF v_result->'retired' IS DISTINCT FROM 'true'::jsonb THEN
        RAISE EXCEPTION 'Destination AI retirement did not commit';
      END IF;
    END LOOP;
    IF (SELECT count(*) FROM public.teams WHERE league_division_id = v_pool.id AND is_bank IS NOT TRUE) > 24 THEN
      RAISE EXCEPTION 'Destination pool remains over capacity';
    END IF;
  END LOOP;

  -- Empty the extra pool before retiring it. Keep the pool id, races and
  -- standings for the completed season. Every AI obligation is rechecked.
  FOR v_pool IN SELECT id FROM public.league_divisions
    WHERE overflow_season_id = p_season_id AND retired_at IS NULL ORDER BY id LOOP
    FOR v_ai IN SELECT id FROM public.teams WHERE league_division_id = v_pool.id ORDER BY id LOOP
      PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(v_ai.id::text));
      PERFORM 1 FROM public.teams WHERE id = v_ai.id FOR UPDATE;
      PERFORM 1 FROM public.races r WHERE r.id IN (
        SELECT e.race_id FROM public.race_entries e WHERE e.team_id = v_ai.id
          OR e.rider_id IN (SELECT id FROM public.riders WHERE team_id = v_ai.id)
      ) ORDER BY r.id FOR SHARE;
      IF public.ai_team_retirement_reason(v_ai.id) IS NOT NULL THEN
        RAISE EXCEPTION 'Extra-pool AI has an unresolved obligation';
      END IF;
      UPDATE public.teams SET pending_removal_at = coalesce(pending_removal_at, p_now)
        WHERE id = v_ai.id AND is_ai IS TRUE AND user_id IS NULL;
      DELETE FROM public.race_entries e USING public.races r WHERE r.id = e.race_id
        AND r.status = 'scheduled' AND r.stages_completed = 0
        AND NOT EXISTS (SELECT 1 FROM public.race_stage_claims c WHERE c.race_id = r.id)
        AND (e.team_id = v_ai.id OR e.rider_id IN (SELECT id FROM public.riders WHERE team_id = v_ai.id));
      UPDATE public.transfer_listings SET status = 'withdrawn' WHERE status IN ('open', 'negotiating')
        AND (seller_team_id = v_ai.id OR rider_id IN (SELECT id FROM public.riders WHERE team_id = v_ai.id));
      v_result := cyclingzone_internal.finish_reserved_ai_retirement(v_ai.id, p_now);
      IF v_result->'retired' IS DISTINCT FROM 'true'::jsonb THEN
        RAISE EXCEPTION 'Extra-pool AI retirement did not commit';
      END IF;
    END LOOP;
    UPDATE public.league_divisions SET retired_at = p_now WHERE id = v_pool.id;
    v_count := v_count + 1;
  END LOOP;
  RETURN jsonb_build_object('applied', true, 'retired_pools', v_count);
END;
$$;

REVOKE ALL ON FUNCTION public.consolidate_signup_overflow(uuid, jsonb, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consolidate_signup_overflow(uuid, jsonb, jsonb, timestamptz) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
