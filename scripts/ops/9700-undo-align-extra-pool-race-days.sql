-- #9700: tilbagerulning af 9700-align-extra-pool-race-days.sql fra arkivet.
--
-- Kun mulig, indtil noget nyt er skrevet paa de nye numre. Er en etape koert eller en traening
-- afregnet siden, stopper den, og saa rettes der fremad i stedet. Arkivet bliver liggende.
DO $undo$
DECLARE v_season uuid; v_team uuid; v_bad integer;
BEGIN
  SET LOCAL lock_timeout = '5s';
  SET LOCAL statement_timeout = '60s';
  SELECT id INTO STRICT v_season FROM public.seasons WHERE status = 'active';
  CREATE TEMP TABLE cz9700_undo ON COMMIT DROP AS SELECT source, row FROM cyclingzone_internal.backup_9700_race_days;
  CREATE TEMP TABLE cz9700_undo_team ON COMMIT DROP AS
    SELECT t.id AS team_id, (u.row->>'shift')::integer AS shift FROM cz9700_undo u
    JOIN public.teams t ON t.league_division_id = (u.row->>'pool_id')::integer WHERE u.source = 'shift';
  FOR v_team IN SELECT team_id FROM cz9700_undo_team ORDER BY 1 LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('training-date:' || v_team::text, 0));
  END LOOP;
  CREATE TEMP TABLE cz9700_undo_date ON COMMIT DROP AS
    SELECT (u.row->>'team_id')::uuid AS team_id, (u.row->>'tick_date')::date AS tick_date, t.shift
    FROM cz9700_undo u JOIN cz9700_undo_team t ON t.team_id = (u.row->>'team_id')::uuid WHERE u.source = 'training_date_work';

  SELECT count(*) INTO v_bad FROM public.race_day_participation d
    WHERE d.race_id IN (SELECT (row->>'id')::uuid FROM cz9700_undo WHERE source = 'races');
  IF v_bad <> (SELECT count(*) FROM cz9700_undo WHERE source = 'race_day_participation') THEN RAISE EXCEPTION '9700: a stage was ridden since'; END IF;
  SELECT count(*) INTO v_bad FROM public.training_rider_ticks x JOIN cz9700_undo_team t USING (team_id)
    WHERE x.season_id = v_season AND x.game_day >= t.shift AND x.tick_date >= (SELECT min(tick_date) FROM cz9700_undo_date);
  IF v_bad <> (SELECT count(*) FROM cz9700_undo WHERE source = 'training_rider_ticks') THEN RAISE EXCEPTION '9700: training was settled since'; END IF;
  IF EXISTS (SELECT 1 FROM public.training_date_work w JOIN cz9700_undo_team t USING (team_id) WHERE w.season_id = v_season AND w.game_days[1] >= t.shift
      AND NOT EXISTS (SELECT 1 FROM cz9700_undo_date d WHERE d.team_id = w.team_id AND d.tick_date = w.tick_date)) THEN
    RAISE EXCEPTION '9700: a new date was opened since';
  END IF;

  UPDATE public.race_stage_schedule s SET game_day = (u.row->>'game_day')::integer FROM cz9700_undo u
    WHERE u.source = 'race_stage_schedule' AND s.race_id = (u.row->>'race_id')::uuid AND s.stage_number = (u.row->>'stage_number')::integer;
  UPDATE public.races r SET game_day_start = (u.row->>'game_day_start')::integer FROM cz9700_undo u
    WHERE u.source = 'races' AND r.id = (u.row->>'id')::uuid;
  UPDATE public.race_day_participation d SET game_day = (u.row->>'game_day')::integer FROM cz9700_undo u
    WHERE u.source = 'race_day_participation' AND d.race_id = (u.row->>'race_id')::uuid AND d.rider_id = (u.row->>'rider_id')::uuid
      AND d.stage_number = (u.row->>'stage_number')::integer;
  UPDATE public.training_race_loads d SET game_day = (u.row->>'game_day')::integer FROM cz9700_undo u
    WHERE u.source = 'training_race_loads' AND d.race_id = (u.row->>'race_id')::uuid AND d.rider_id = (u.row->>'rider_id')::uuid
      AND d.stage_number = (u.row->>'stage_number')::integer;
  UPDATE public.training_date_work w SET game_days = (SELECT array_agg(g - d.shift ORDER BY g) FROM unnest(w.game_days) g)
    FROM cz9700_undo_date d WHERE w.season_id = v_season AND w.team_id = d.team_id AND w.tick_date = d.tick_date;
  UPDATE public.training_train_now_locks l SET instant_game_days = (SELECT array_agg(g - d.shift ORDER BY g) FROM unnest(l.instant_game_days) g),
      instant_entry_snapshot = nullif(u.row->'instant_entry_snapshot', 'null')
    FROM cz9700_undo u JOIN cz9700_undo_date d ON d.team_id = (u.row->>'team_id')::uuid AND d.tick_date = (u.row->>'tick_date')::date
    WHERE u.source = 'training_train_now_locks' AND l.season_id = v_season AND l.rider_id = (u.row->>'rider_id')::uuid
      AND l.tick_date = d.tick_date AND l.instant_game_days IS NOT NULL;
  UPDATE public.rider_training_scores x SET game_day = x.game_day - d.shift FROM cz9700_undo_date d
    WHERE x.season_id = v_season AND x.team_id = d.team_id AND x.tick_date = d.tick_date AND x.game_day IS NOT NULL;
  UPDATE public.rider_ability_race_day_history h SET game_day = h.game_day - t.shift
    FROM cz9700_undo u JOIN public.riders r ON r.id = (u.row->>'rider_id')::uuid JOIN cz9700_undo_team t ON t.team_id = r.team_id
    WHERE u.source = 'rider_ability_race_day_history' AND h.season_id = v_season AND h.rider_id = r.id
      AND h.snapshot_date = (u.row->>'snapshot_date')::date AND h.game_day = (u.row->>'game_day')::integer + t.shift;
  UPDATE public.training_rider_ticks x SET game_day = (u.row->>'game_day')::integer, report = u.row->'report'
    FROM cz9700_undo u JOIN cz9700_undo_date d ON d.team_id = (u.row->>'team_id')::uuid AND d.tick_date = (u.row->>'tick_date')::date
    WHERE u.source = 'training_rider_ticks' AND x.season_id = v_season AND x.rider_id = (u.row->>'rider_id')::uuid
      AND x.tick_date = d.tick_date AND x.game_day = (u.row->>'game_day')::integer + d.shift;
  UPDATE public.training_day_runs x SET game_day = (u.row->>'game_day')::integer, report = u.row->'report'
    FROM cz9700_undo u JOIN cz9700_undo_date d ON d.team_id = (u.row->>'team_id')::uuid AND d.tick_date = (u.row->>'tick_date')::date
    WHERE u.source = 'training_day_runs' AND x.season_id = v_season AND x.id = (u.row->>'id')::uuid;

  SELECT count(*) INTO v_bad FROM cz9700_undo u WHERE u.source = 'training_rider_ticks' AND NOT EXISTS (SELECT 1 FROM public.training_rider_ticks x
    WHERE x.season_id = v_season AND x.rider_id = (u.row->>'rider_id')::uuid AND x.game_day = (u.row->>'game_day')::integer AND x.report = u.row->'report');
  IF v_bad > 0 THEN RAISE EXCEPTION '9700: % receipts were not restored', v_bad; END IF;
  RAISE NOTICE '9700: restored from the archive';
END
$undo$;
