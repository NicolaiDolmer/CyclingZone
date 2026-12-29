-- #10021: et loebs kalenderdag (races.game_day_start) er ikke det samme tal som etapens
-- loebsdag (race_stage_schedule.game_day). Kontrollen kraevede, at de var ens, saa en ekstra
-- pulje midt i saesonen fik etapens tal, og saesonen talte for mange loebsdage.
-- Eneste aendring er den kontrol. Baade den gamle og den nye kode kan bruge funktionen. Idempotent.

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
      WHERE s.stage_number = 1 AND s.scheduled_at = v_race.scheduled_for)
    OR v_race.game_day_start IS NULL OR v_race.game_day_start < 0 THEN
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
