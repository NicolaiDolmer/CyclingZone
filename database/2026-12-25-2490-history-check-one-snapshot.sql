-- #2490: den daglige kontrol af rytternes historik laeser hele spoergsmaalet om faste valg i eet oejebliksbillede.
--
-- INTET APPLY FOER MERGE. Koeres af auto-migrate efter merge (#2642).
--
-- Foer spurgte kontrollen i een saetning, om saesonen havde faste valg, og sammenlignede dem i den naeste. Blev
-- saesonens foerste faste valg gemt imellem de to, saa kontrollen valgene, men sprang deres historik over: den
-- meldte huller, der ikke var der, og skrev valgene een gang til. Funktionen er ellers ord for ord den samme.
--
-- Additiv og idempotent. Kontakten rider_history_2490 roeres ikke, og ingen raekke aendres.
-- Tilbage: koer funktionen fra 2026-12-23-2490-rider-history.sql igen.
--
-- Refs #2490.

SET lock_timeout = '3s';

BEGIN;

CREATE OR REPLACE FUNCTION public.check_rider_history_2490() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_season_id uuid;
  v_now timestamptz;
  v_today date;
  v_potential integer;
  v_prognosis integer;
  v_prognosis_ended integer;
  v_choices integer;
  v_choices_ended integer;
BEGIN
  SELECT s.id INTO v_season_id FROM public.app_config c LEFT JOIN public.seasons s ON s.status = 'active'
    WHERE c.key = 'rider_history_2490' AND c.value = '"on"'::jsonb;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('on', false, 'potential', 0, 'prognosis', 0, 'choices', 0, 'ended', 0);
  END IF;
  -- To kontroller paa samme tid maa ikke finde det samme hul.
  PERFORM pg_advisory_xact_lock(hashtext('rider_history_2490'));
  v_now := clock_timestamp();
  v_today := (v_now AT TIME ZONE 'Europe/Copenhagen')::date;

  -- Er tal og ord de samme og kun metoden ny, er datoen beregningens og ikke den dag, tallet aendrede sig.
  INSERT INTO public.rider_potential_history (team_id, rider_id, valid_from, value, certainty, method, found)
  SELECT e.team_id, e.rider_id, GREATEST(LEAST(CASE WHEN (e.value, e.certainty) = (last.value, last.certainty) THEN e.computed_at
    ELSE COALESCE(e.changed_at, e.created_at) END, v_now), last.valid_from), e.value, e.certainty, e.params_version, true
  FROM public.rider_potential_estimates e LEFT JOIN LATERAL (
    SELECT h.valid_from, h.value, h.certainty, h.method FROM public.rider_potential_history h
    WHERE h.team_id = e.team_id AND h.rider_id = e.rider_id ORDER BY h.valid_from DESC, h.id DESC LIMIT 1) last ON true
  WHERE (e.value, e.certainty, e.params_version) IS DISTINCT FROM (last.value::integer, last.certainty, last.method);
  GET DIAGNOSTICS v_potential = ROW_COUNT;

  INSERT INTO public.rider_prognosis_history (team_id, rider_id, valid_from, value, types, learning, horizon, method, found)
  SELECT p.team_id, p.rider_id, GREATEST(LEAST(p.computed_at, v_now), last.valid_from), p.value, p.types, p.learning, p.horizon, p.model_version, true
  FROM public.rider_prognosis_trend p LEFT JOIN LATERAL (
    SELECT h.valid_from, h.value, h.types, h.learning, h.horizon, h.method FROM public.rider_prognosis_history h
    WHERE h.team_id = p.team_id AND h.rider_id = p.rider_id ORDER BY h.valid_from DESC, h.id DESC LIMIT 1) last ON true
  WHERE (p.value, p.types, p.learning, p.horizon, p.model_version) IS DISTINCT FROM (last.value::integer, last.types, last.learning, last.horizon, last.method);
  GET DIAGNOSTICS v_prognosis = ROW_COUNT;

  INSERT INTO public.rider_prognosis_history (team_id, rider_id, valid_from, found)
  SELECT gone.team_id, gone.rider_id, GREATEST(v_now, last.valid_from), true
  FROM (SELECT DISTINCT h.team_id, h.rider_id FROM public.rider_prognosis_history h
    WHERE NOT EXISTS (SELECT 1 FROM public.rider_prognosis_trend p WHERE p.rider_id = h.rider_id AND p.team_id = h.team_id)) gone
  JOIN public.teams t ON t.id = gone.team_id
  JOIN public.riders r ON r.id = gone.rider_id
  CROSS JOIN LATERAL (SELECT h.valid_from, h.value FROM public.rider_prognosis_history h
    WHERE h.team_id = gone.team_id AND h.rider_id = gone.rider_id ORDER BY h.valid_from DESC, h.id DESC LIMIT 1) last
  WHERE last.value IS NOT NULL;
  GET DIAGNOSTICS v_prognosis_ended = ROW_COUNT;

  WITH live AS (
    -- Er raekken saesonskiftets kopi, er datoen den seneste gemning bag kopierne, naar den har samme indhold.
    SELECT p.team_id, p.rider_id, 'fixed' AS kind, NULL::date AS for_date, public.training_choice_2490('fixed', to_jsonb(p)) AS choice,
      COALESCE((SELECT CASE WHEN (q.focus, q.intensity) = (p.focus, p.intensity) THEN q.updated_at END
        FROM public.training_plans q JOIN public.seasons s ON s.id = q.season_id
        WHERE q.team_id = p.team_id AND q.rider_id = p.rider_id AND q.updated_at <> q.created_at
        ORDER BY s.number DESC LIMIT 1), p.updated_at) AS saved_at
    FROM public.training_plans p JOIN public.riders r ON r.id = p.rider_id AND r.team_id = p.team_id
    WHERE p.season_id = v_season_id
    UNION ALL
    SELECT w.team_id, w.rider_id, 'week', NULL, public.training_choice_2490('week', to_jsonb(w)), w.updated_at
    FROM public.training_week_plans w LEFT JOIN public.riders r ON r.id = w.rider_id
    WHERE w.rider_id IS NULL OR r.team_id = w.team_id
    UNION ALL
    SELECT d.team_id, d.rider_id, 'day', d.override_date, public.training_choice_2490('day', to_jsonb(d)), d.updated_at
    FROM public.training_day_overrides d JOIN public.riders r ON r.id = d.rider_id AND r.team_id = d.team_id
    WHERE d.override_date >= v_today
  ), last AS (
    -- Har den aktive saeson slet ingen faste valg, er de ikke kopieret endnu, og ingen har fjernet deres.
    -- Laeses i samme saetning som valgene: spoerges der foerst, kan saesonens foerste valg naa ind imellem.
    SELECT DISTINCT ON (h.team_id, h.rider_id, h.kind, h.for_date) h.team_id, h.rider_id, h.kind, h.for_date, h.choice, h.valid_from
    FROM public.training_choice_history h JOIN public.teams t ON t.id = h.team_id LEFT JOIN public.riders r ON r.id = h.rider_id
    WHERE (h.rider_id IS NULL OR r.team_id = h.team_id)
      AND (h.kind <> 'fixed' OR EXISTS (SELECT 1 FROM public.training_plans p WHERE p.season_id = v_season_id)) AND (h.kind <> 'day' OR h.for_date >= v_today)
    ORDER BY h.team_id, h.rider_id, h.kind, h.for_date, h.valid_from DESC, h.id DESC
  ), written AS (
    INSERT INTO public.training_choice_history (team_id, rider_id, valid_from, kind, for_date, choice, found)
    SELECT COALESCE(live.team_id, last.team_id), COALESCE(live.rider_id, last.rider_id), GREATEST(LEAST(live.saved_at, v_now), last.valid_from),
      COALESCE(live.kind, last.kind), COALESCE(live.for_date, last.for_date), live.choice, true
    FROM live FULL JOIN last ON last.team_id = live.team_id AND last.kind = live.kind
      AND COALESCE(last.rider_id, last.team_id) = COALESCE(live.rider_id, live.team_id)
      AND COALESCE(last.for_date, '-infinity') = COALESCE(live.for_date, '-infinity')
    WHERE live.choice IS DISTINCT FROM last.choice
    RETURNING choice
  )
  SELECT count(w.choice), count(*) - count(w.choice) INTO v_choices, v_choices_ended FROM written w;

  RETURN jsonb_build_object('on', true, 'potential', v_potential, 'prognosis', v_prognosis, 'choices', v_choices,
    'ended', v_prognosis_ended + v_choices_ended);
END;
$$;

REVOKE ALL ON FUNCTION public.check_rider_history_2490() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.check_rider_history_2490() TO service_role;

COMMIT;
