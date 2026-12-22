-- #9700: en ekstra pulje, der aabner midt i saesonen, fortsaetter paa saesonens loebsdagsnumre.
-- Foer talte den forfra fra 0. En rytter koebt fra en anden pulje havde allerede brugt de numre,
-- saa hans traening kunne ikke goeres op, og puljens sidste dato fik for faa loebsdage.
-- Eneste aendring er kontrollen af puljens akse sidst i funktionen. Idempotent.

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
  v_axis_lengths integer[];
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
      max(s.game_day) + 1 AS axis_length, max(s.scheduled_at) AS end_at
    FROM public.league_divisions d
    JOIN public.races r ON r.league_division_id = d.id AND r.season_id = v_season_id
    JOIN public.race_stage_schedule s ON s.race_id = r.id
    WHERE d.tier = p_division AND d.retired_at IS NULL AND d.overflow_season_id IS NULL
      AND coalesce(d.squad, 'senior') = 'senior' AND s.game_day IS NOT NULL
    GROUP BY d.id
  )
  SELECT min(remaining), max(end_at), count(DISTINCT remaining), array_agg(DISTINCT axis_length)
    INTO v_remaining, v_end, v_distinct_axes, v_axis_lengths FROM axes;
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
  -- #9700: the extra pool ends on the same race day as an ordinary pool of the division, and none
  -- of its race days lies before the part of the season that is left.
  IF v_remaining > 0 AND NOT EXISTS (
    SELECT 1 FROM public.race_stage_schedule s JOIN public.races r ON r.id = s.race_id
    WHERE r.league_division_id = v_pool_id
    HAVING max(s.game_day) + 1 = ANY(v_axis_lengths) AND min(s.game_day) >= max(s.game_day) + 1 - v_remaining
  ) THEN
    RAISE EXCEPTION 'Extra-pool calendar changed the remaining race days';
  END IF;
  INSERT INTO public.teams (user_id, name, manager_name, division, league_division_id, balance,
    sponsor_income, is_ai, smart_signup_bootstrap_pending)
  VALUES (p_user_id, p_name, p_manager_name, p_division, v_pool_id, p_balance, p_sponsor_income, false, true)
  RETURNING * INTO v_team;
  RETURN jsonb_build_object('status', 'placed', 'created', true, 'team', to_jsonb(v_team), 'overflow_created', true, 'low_capacity_alert', cyclingzone_internal.signup_capacity_crossed(p_division, p_now));
END;
$$;

BEGIN;
REVOKE ALL ON FUNCTION public.smart_signup(uuid, text, text, integer, integer, integer, timestamptz, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.smart_signup(uuid, text, text, integer, integer, integer, timestamptz, jsonb)
  TO service_role;
COMMIT;
