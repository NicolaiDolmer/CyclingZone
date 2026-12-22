-- #9700: ret loebsdagsnumrene for ekstra puljer, der er aabnet foer rettelsen i koden.
--
-- Koeres EN gang i haanden efter ejerens ja. Ligger med vilje uden for database/, saa auto-migrate
-- aldrig koerer den. Alt sker i EN transaktion: passer noget ikke, bliver intet skrevet.
-- Anden koersel finder ingen forskydning og skriver intet.
--
-- Forskydningen er ikke et fast tal. Den maales: samme loeb og etape paa samme tidspunkt i en
-- almindelig pulje skal have samme nummer. Er der mere end een forskydning i en pulje, stopper den.
DO $align$
DECLARE
  v_season uuid; v_bad integer; v_team uuid; v_n integer;
  v_now timestamptz := coalesce(nullif(current_setting('cz9700.now', true), '')::timestamptz, clock_timestamp());
BEGIN
  SET LOCAL lock_timeout = '5s';
  SET LOCAL statement_timeout = '60s';
  SELECT id INTO STRICT v_season FROM public.seasons WHERE status = 'active';
  PERFORM 1 FROM public.seasons WHERE id = v_season FOR SHARE;
  IF EXISTS (SELECT 1 FROM public.season_end_claims WHERE season_id = v_season) THEN RAISE EXCEPTION '9700: season end has started'; END IF;

  CREATE TEMP TABLE cz9700_pool ON COMMIT DROP AS
    SELECT own.league_division_id AS pool_id, min(peer_s.game_day - own_s.game_day) AS shift,
      count(DISTINCT peer_s.game_day - own_s.game_day) AS shifts
    FROM public.league_divisions d
    JOIN public.races own ON own.league_division_id = d.id AND own.season_id = v_season
    JOIN public.race_stage_schedule own_s ON own_s.race_id = own.id
    JOIN public.races peer ON peer.season_id = v_season AND peer.pool_race_id = own.pool_race_id
    JOIN public.league_divisions pd ON pd.id = peer.league_division_id AND pd.tier = d.tier AND pd.overflow_season_id IS NULL
      AND coalesce(pd.squad, 'senior') = 'senior'
    JOIN public.race_stage_schedule peer_s ON peer_s.race_id = peer.id AND peer_s.stage_number = own_s.stage_number
      AND peer_s.scheduled_at = own_s.scheduled_at
    WHERE d.overflow_season_id = v_season AND coalesce(d.squad, 'senior') = 'senior'
    GROUP BY own.league_division_id;
  IF EXISTS (SELECT 1 FROM cz9700_pool WHERE shifts <> 1 OR shift < 0) THEN RAISE EXCEPTION '9700: a pool has no single forward shift'; END IF;
  DELETE FROM cz9700_pool WHERE shift = 0;
  IF NOT EXISTS (SELECT 1 FROM cz9700_pool) THEN RAISE NOTICE '9700: nothing to move'; RETURN; END IF;

  -- Samme laase som traeningens egen afregning, saa intet hold goeres op imens.
  FOR v_team IN SELECT t.id FROM public.teams t JOIN cz9700_pool p ON p.pool_id = t.league_division_id ORDER BY t.id LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('training-date:' || v_team::text, 0));
  END LOOP;

  CREATE TEMP TABLE cz9700_race ON COMMIT DROP AS
    SELECT r.id AS race_id, p.pool_id, p.shift FROM public.races r JOIN cz9700_pool p ON p.pool_id = r.league_division_id WHERE r.season_id = v_season;
  -- Ingen etape maa vaere i gang eller lige ved at starte.
  IF EXISTS (SELECT 1 FROM cz9700_race m JOIN public.race_stage_schedule s ON s.race_id = m.race_id
      WHERE s.scheduled_at BETWEEN v_now - interval '15 minutes' AND v_now + interval '10 minutes') THEN
    RAISE EXCEPTION '9700: a stage is about to run or has just run';
  END IF;
  IF EXISTS (SELECT 1 FROM cz9700_race m JOIN public.race_stage_schedule s ON s.race_id = m.race_id
      WHERE s.scheduled_at < v_now AND NOT EXISTS (SELECT 1 FROM public.race_simulation_runs x WHERE x.race_id = s.race_id AND x.stage_number = s.stage_number)) THEN
    RAISE EXCEPTION '9700: a past stage has not been ridden yet';
  END IF;
  IF EXISTS (SELECT 1 FROM cz9700_race m JOIN public.races r ON r.id = m.race_id WHERE coalesce(r.finalize_state, 'null') <> 'null') THEN
    RAISE EXCEPTION '9700: a stage is still being finalized';
  END IF;
  IF EXISTS (SELECT 1 FROM cz9700_race m JOIN public.training_race_loads l ON l.race_id = m.race_id WHERE l.duplicate_of_race_id IS NOT NULL) THEN
    RAISE EXCEPTION '9700: an aliased race load needs its own plan';
  END IF;

  -- En traeningsdato hoerer til puljen, naar dens loebsdage er dem, puljens egen kalender giver.
  CREATE TEMP TABLE cz9700_work ON COMMIT DROP AS
    SELECT w.team_id, w.tick_date, p.shift, w.expected_rider_ids, w.quarantined_rider_ids
    FROM public.training_date_work w
    JOIN public.teams t ON t.id = w.team_id
    JOIN cz9700_pool p ON p.pool_id = t.league_division_id
    WHERE w.season_id = v_season AND EXISTS (SELECT 1 FROM cz9700_race m JOIN public.race_stage_schedule s ON s.race_id = m.race_id
      WHERE m.pool_id = p.pool_id AND (s.scheduled_at AT TIME ZONE 'Europe/Copenhagen')::date = w.tick_date AND s.game_day = ANY(w.game_days));
  IF EXISTS (SELECT 1 FROM cz9700_work k JOIN public.training_date_work w USING (team_id, tick_date)
      WHERE w.season_id = v_season AND (coalesce(w.missing_evidence, '[]') <> '[]' OR coalesce(w.quarantine_evidence, '[]') <> '[]')) THEN
    RAISE EXCEPTION '9700: a training date carries evidence that names race days';
  END IF;
  IF EXISTS (SELECT 1 FROM cz9700_work k JOIN public.training_train_now_locks l USING (team_id, tick_date)
      CROSS JOIN LATERAL jsonb_array_elements(coalesce(l.instant_entry_snapshot->'slots', '[]')) e
      WHERE l.season_id = v_season AND NOT EXISTS (SELECT 1 FROM cz9700_race m WHERE m.pool_id = (SELECT t.league_division_id FROM public.teams t WHERE t.id = k.team_id)
        AND m.race_id = (e->>'raceId')::uuid)) THEN
    RAISE EXCEPTION '9700: a pressed training names a race of another pool';
  END IF;
  -- En rytter, der er kommet til skade paa puljens akse, har en slutdag paa samme akse.
  IF EXISTS (SELECT 1 FROM public.rider_condition c JOIN public.riders r ON r.id = c.rider_id JOIN public.teams t ON t.id = r.team_id
      JOIN cz9700_pool p ON p.pool_id = t.league_division_id
      WHERE c.injury_season_id = v_season AND c.injury_end_game_day IS NOT NULL AND c.injury_end_game_day < p.shift) THEN
    RAISE EXCEPTION '9700: an injury ends on a race day of the pool';
  END IF;

  -- Den manglende traening kan kun goeres faerdig, hvis rytteren er, som han var, da datoen aabnede.
  -- Er han det ikke, eller er han trykket med Traen nu, skal han have sin egen plan foerst.
  IF EXISTS (SELECT 1 FROM cz9700_work k JOIN public.training_date_work w ON w.team_id = k.team_id AND w.tick_date = k.tick_date AND w.season_id = v_season
      CROSS JOIN LATERAL unnest(w.expected_rider_ids) x(rider_id) LEFT JOIN public.rider_condition c ON c.rider_id = x.rider_id
      WHERE (SELECT count(*) FROM public.training_rider_ticks t WHERE t.season_id = v_season AND t.rider_id = x.rider_id AND t.tick_date = k.tick_date) < cardinality(w.game_days)
        AND (c.form IS DISTINCT FROM (w.opening_conditions->(x.rider_id::text)->>'form')::integer
          OR c.fatigue IS DISTINCT FROM (w.opening_conditions->(x.rider_id::text)->>'fatigue')::integer
          OR EXISTS (SELECT 1 FROM public.training_train_now_locks l WHERE l.season_id = v_season AND l.rider_id = x.rider_id
            AND l.tick_date = k.tick_date AND l.instant_at IS NOT NULL))) THEN
    RAISE EXCEPTION '9700: an open date has a rider whose condition moved';
  END IF;

  CREATE TEMP TABLE cz9700_tick ON COMMIT DROP AS
    SELECT x.rider_id, x.tick_date, x.team_id, x.game_day AS old_day, x.game_day + k.shift AS new_day, k.shift
    FROM public.training_rider_ticks x JOIN cz9700_work k USING (team_id, tick_date) WHERE x.season_id = v_season;

  -- Arkiv foer foerste aendring. Skemaet er lukket for spillerne.
  CREATE TABLE cyclingzone_internal.backup_9700_race_days AS
    SELECT 'race_stage_schedule' AS source, to_jsonb(s) AS row FROM public.race_stage_schedule s JOIN cz9700_race m USING (race_id)
    UNION ALL SELECT 'shift', to_jsonb(p) FROM cz9700_pool p
    UNION ALL SELECT 'rider_condition', to_jsonb(c) FROM public.rider_condition c
      WHERE EXISTS (SELECT 1 FROM cz9700_work k WHERE c.rider_id = ANY(k.expected_rider_ids))
    UNION ALL SELECT 'races', to_jsonb(r) FROM public.races r JOIN cz9700_race m ON m.race_id = r.id
    UNION ALL SELECT 'race_entry_days', to_jsonb(d) FROM public.race_entry_days d JOIN cz9700_race m USING (race_id)
    UNION ALL SELECT 'race_day_participation', to_jsonb(d) FROM public.race_day_participation d JOIN cz9700_race m USING (race_id)
    UNION ALL SELECT 'training_race_loads', to_jsonb(d) FROM public.training_race_loads d JOIN cz9700_race m USING (race_id)
    UNION ALL SELECT 'training_date_work', to_jsonb(w) FROM public.training_date_work w JOIN cz9700_work k USING (team_id, tick_date) WHERE w.season_id = v_season
    UNION ALL SELECT 'training_rider_ticks', to_jsonb(x) FROM public.training_rider_ticks x JOIN cz9700_work k USING (team_id, tick_date) WHERE x.season_id = v_season
    UNION ALL SELECT 'training_day_runs', to_jsonb(x) FROM public.training_day_runs x JOIN cz9700_work k USING (team_id, tick_date) WHERE x.season_id = v_season
    UNION ALL SELECT 'rider_training_scores', to_jsonb(x) FROM public.rider_training_scores x JOIN cz9700_work k USING (team_id, tick_date) WHERE x.season_id = v_season
    UNION ALL SELECT 'training_train_now_locks', to_jsonb(x) FROM public.training_train_now_locks x JOIN cz9700_work k USING (team_id, tick_date) WHERE x.season_id = v_season
    UNION ALL SELECT 'rider_ability_race_day_history', to_jsonb(h) FROM public.rider_ability_race_day_history h
      JOIN cz9700_tick t ON t.rider_id = h.rider_id AND t.old_day = h.game_day AND t.tick_date = h.snapshot_date WHERE h.season_id = v_season;
  REVOKE ALL ON cyclingzone_internal.backup_9700_race_days FROM PUBLIC, anon, authenticated;

  -- Loebene. Eet samlet UPDATE, saa bindingen (race_entry_days) genopbygges paa den faerdige kalender.
  UPDATE public.race_stage_schedule s SET game_day = s.game_day + m.shift FROM cz9700_race m WHERE m.race_id = s.race_id;
  UPDATE public.races r SET game_day_start = r.game_day_start + m.shift FROM cz9700_race m WHERE m.race_id = r.id AND r.game_day_start IS NOT NULL;
  UPDATE public.race_day_participation d SET game_day = d.game_day + m.shift FROM cz9700_race m WHERE m.race_id = d.race_id;
  UPDATE public.training_race_loads d SET game_day = d.game_day + m.shift FROM cz9700_race m WHERE m.race_id = d.race_id;

  -- Traeningen.
  UPDATE public.training_date_work w SET game_days = (SELECT array_agg(g + k.shift ORDER BY g) FROM unnest(w.game_days) g)
    FROM cz9700_work k WHERE k.team_id = w.team_id AND k.tick_date = w.tick_date AND w.season_id = v_season;
  UPDATE public.rider_ability_race_day_history h SET game_day = t.new_day FROM cz9700_tick t
    WHERE h.season_id = v_season AND h.rider_id = t.rider_id AND h.game_day = t.old_day AND h.snapshot_date = t.tick_date;
  UPDATE public.rider_training_scores x SET game_day = x.game_day + k.shift FROM cz9700_work k
    WHERE x.season_id = v_season AND x.team_id = k.team_id AND x.tick_date = k.tick_date AND x.game_day IS NOT NULL;
  UPDATE public.training_rider_ticks x SET game_day = t.new_day,
      report = x.report || CASE WHEN x.report ? 'game_day' THEN jsonb_build_object('game_day', t.new_day) ELSE '{}'::jsonb END
        || CASE WHEN jsonb_typeof(x.report->'expected_date_receipt_days') = 'array' THEN jsonb_build_object('expected_date_receipt_days',
          (SELECT coalesce(jsonb_agg(d::integer + t.shift ORDER BY d::integer), '[]') FROM jsonb_array_elements_text(x.report->'expected_date_receipt_days') d))
          ELSE '{}'::jsonb END
    FROM cz9700_tick t WHERE x.season_id = v_season AND x.rider_id = t.rider_id AND x.game_day = t.old_day AND x.tick_date = t.tick_date;
  -- Kvitteringen for Traen nu gemmer ogsaa rytterens loebsfelter med nummer. De flytter med.
  UPDATE public.training_train_now_locks l SET instant_game_days = (SELECT array_agg(g + k.shift ORDER BY g) FROM unnest(l.instant_game_days) g),
      instant_entry_snapshot = CASE WHEN jsonb_typeof(l.instant_entry_snapshot->'slots') = 'array' THEN jsonb_set(l.instant_entry_snapshot, '{slots}',
        (SELECT coalesce(jsonb_agg(e.slot || jsonb_build_object('gameDay', (e.slot->>'gameDay')::integer + k.shift) ORDER BY e.n), '[]')
          FROM jsonb_array_elements(l.instant_entry_snapshot->'slots') WITH ORDINALITY e(slot, n))) ELSE l.instant_entry_snapshot END
    FROM cz9700_work k WHERE l.season_id = v_season AND l.team_id = k.team_id AND l.tick_date = k.tick_date AND l.instant_game_days IS NOT NULL;
  -- Holdets rapport samles igen fra datoens egne kvitteringer. Den gamle samling tog ogsaa en koebt
  -- rytters traening fra hans tidligere hold med, naar loebsdagsnummeret var det samme.
  UPDATE public.training_day_runs x SET game_day = x.game_day + k.shift,
      report = x.report || jsonb_build_object('game_day', x.game_day + k.shift, 'riders', q.riders, 'complete', q.done, 'partial', NOT q.done)
        || CASE WHEN jsonb_typeof(x.report->'date_game_days') = 'array' THEN jsonb_build_object('date_game_days',
          (SELECT jsonb_agg(d::integer + k.shift ORDER BY d::integer) FROM jsonb_array_elements_text(x.report->'date_game_days') d)) ELSE '{}'::jsonb END
    FROM cz9700_work k CROSS JOIN LATERAL (
      SELECT x2.game_day AS old_day, coalesce(jsonb_agg(r.report ORDER BY r.rider_id) FILTER (WHERE r.rider_id IS NOT NULL), '[]') AS riders,
        count(r.rider_id) FILTER (WHERE NOT r.rider_id = ANY(k.quarantined_rider_ids)) = cardinality(k.expected_rider_ids) - cardinality(k.quarantined_rider_ids) AS done
      FROM public.training_day_runs x2 LEFT JOIN public.training_rider_ticks r ON r.season_id = v_season AND r.tick_date = k.tick_date
        AND r.game_day = x2.game_day + k.shift AND r.rider_id = ANY(k.expected_rider_ids)
      WHERE x2.season_id = v_season AND x2.team_id = k.team_id AND x2.tick_date = k.tick_date AND x2.game_day IS NOT NULL
      GROUP BY x2.game_day) q
    WHERE x.season_id = v_season AND x.team_id = k.team_id AND x.tick_date = k.tick_date AND x.game_day = q.old_day;

  -- Kontrol foer den gemmes.
  SELECT count(*) INTO v_bad FROM cz9700_race m JOIN public.race_stage_schedule s USING (race_id) WHERE s.game_day < m.shift;
  IF v_bad > 0 THEN RAISE EXCEPTION '9700: % stages were not moved', v_bad; END IF;
  SELECT count(*) INTO v_bad FROM cz9700_race m JOIN public.race_entry_days d USING (race_id) WHERE d.game_day < m.shift;
  IF v_bad > 0 THEN RAISE EXCEPTION '9700: % entry days were not rebuilt', v_bad; END IF;
  SELECT count(*) INTO v_n FROM cyclingzone_internal.backup_9700_race_days WHERE source = 'race_entry_days';
  SELECT v_n - count(*) INTO v_bad FROM cz9700_race m JOIN public.race_entry_days d USING (race_id);
  IF v_bad <> 0 THEN RAISE EXCEPTION '9700: entry days changed by %', v_bad; END IF;
  SELECT count(*) INTO v_bad FROM cz9700_race m JOIN public.race_day_participation p USING (race_id)
    JOIN public.race_stage_schedule s ON s.race_id = p.race_id AND s.stage_number = p.stage_number WHERE s.game_day <> p.game_day;
  IF v_bad > 0 THEN RAISE EXCEPTION '9700: % ridden days disagree with the calendar', v_bad; END IF;
  SELECT count(*) INTO v_bad FROM cz9700_tick t LEFT JOIN public.training_rider_ticks x ON x.season_id = v_season AND x.rider_id = t.rider_id
    AND x.game_day = t.new_day AND x.tick_date = t.tick_date WHERE x.rider_id IS NULL;
  IF v_bad > 0 THEN RAISE EXCEPTION '9700: % receipts were lost', v_bad; END IF;
  RAISE NOTICE '9700: moved % races and % receipts', (SELECT count(*) FROM cz9700_race), (SELECT count(*) FROM cz9700_tick);
END
$align$;
