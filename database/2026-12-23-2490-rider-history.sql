-- #2490 punkt 3 (ejer 22/12) og lagerdelen af #9664: fra foerste loeb i saeson 7 gemmes det om en rytter,
-- der ellers overskrives. Ligger bag kontakten rider_history_2490, som oprettes 'off'.
--
-- INTET APPLY FOER MERGE. Koeres af auto-migrate efter merge (#2642).
--
-- 1) rider_potential_history: hvert nyt tal eller ord i holdets vurdering af potentialet.
-- 2) rider_prognosis_history: hver aendring af prognosen for holdets egne ryttere. value NULL = holdet
--    har ikke laengere en prognose for rytteren.
-- 3) training_choice_history: fast valg, ugeprogram og dagens valg. choice NULL = valget er fjernet.
--
-- Triggere paa de fem levende tabeller skriver raekken i samme transaktion som aendringen, saa hverken et
-- sted i koden eller saesonskiftets egen SQL kan glemme det. En fejl i historikken maa aldrig koste en
-- gemning: den bliver til en advarsel i loggen, og den daglige kontrol (check_rider_history_2490) retter
-- hullet. Naar kontakten taendes, tager samme kontrol startbilledet i samme transaktion.
--
-- Traeningen og loebene laeser og skriver ingen af tabellerne. Kun serveren kan laese dem, og ingen kan
-- rette eller slette en raekke. Loftet, usikkerheden og videnens noegle kopieres aldrig.
--
-- Additiv og idempotent. Ingen levende raekke aendres, intet slettes.
-- Tilbage: saet kontakten til 'off'. Saa skrives der intet, og det gemte bliver staaende.
-- Skal triggerne helt vaek: DROP TRIGGER log_insert_2490, log_update_2490 og log_delete_2490 paa de fem
-- levende tabeller og start_rider_history_2490 paa app_config. De tre tabeller bliver staaende (regel 38).
--
-- Refs #2490 #9664.

SET lock_timeout = '3s';

BEGIN;

INSERT INTO public.app_config (key, value, description)
VALUES (
  'rider_history_2490',
  '"off"'::jsonb,
  '#2490: "on" = every change of a rider''s potential estimate, prognosis and training choices is kept with its date (server-only). Turning it on stores what applies right now. "off" = nothing is written.'
)
ON CONFLICT (key) DO NOTHING;

-- Faelles for de tre tabeller:
--   valid_from            naar det begyndte at gaelde
--   season_number         den aktive saeson, da raekken blev skrevet i oejeblikket. NULL paa fundne raekker,
--                         hvor kun datoen er kendt
--   previous_measured_at  den seneste dag, det forrige tal vides at have gaeldt (den rigtige foer-dato i et par)
--   found                 skrevet af startbilledet eller den daglige kontrol. valid_from er saa den dato, den
--                         levende raekke selv baerer; er noget vaek, er det tidspunktet, det blev opdaget
-- Ingen fremmednoegler: en rytter eller et hold skal kunne slettes, uden at historikken staar i vejen.

CREATE TABLE IF NOT EXISTS public.rider_potential_history (
  id                   bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  team_id              uuid        NOT NULL,
  rider_id             uuid        NOT NULL,
  valid_from           timestamptz NOT NULL,
  previous_measured_at timestamptz,
  season_number        smallint,
  value                smallint    NOT NULL,
  certainty            text        NOT NULL,
  reason               text,
  method               text,
  found                boolean     NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS rider_potential_history_rider_idx
  ON public.rider_potential_history (team_id, rider_id, valid_from DESC, id DESC);
COMMENT ON TABLE public.rider_potential_history IS
  '#2490: every change of a team''s potential estimate for a rider, append-only. Server-only; never copy hidden columns here.';

CREATE TABLE IF NOT EXISTS public.rider_prognosis_history (
  id                   bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  team_id              uuid        NOT NULL,
  rider_id             uuid        NOT NULL,
  valid_from           timestamptz NOT NULL,
  previous_measured_at timestamptz,
  season_number        smallint,
  value                smallint,
  learning             boolean,
  found                boolean     NOT NULL DEFAULT false,
  horizon              text,
  method               text,
  types                jsonb
);
CREATE INDEX IF NOT EXISTS rider_prognosis_history_rider_idx
  ON public.rider_prognosis_history (team_id, rider_id, valid_from DESC, id DESC);
COMMENT ON TABLE public.rider_prognosis_history IS
  '#9664: every change of the prognosis of a team''s own rider, append-only; value NULL = the team no longer has one. Server-only: a new owner must never see the former team''s rows.';

CREATE TABLE IF NOT EXISTS public.training_choice_history (
  id            bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  team_id       uuid        NOT NULL,
  -- NULL = holdets egen uge.
  rider_id      uuid,
  valid_from    timestamptz NOT NULL,
  season_number smallint,
  kind          text        NOT NULL CHECK (kind IN ('fixed', 'week', 'day')),
  -- Kun for dagens valg: den dato, valget gaelder for.
  for_date      date,
  choice        jsonb,
  found         boolean     NOT NULL DEFAULT false,
  CHECK (rider_id IS NOT NULL OR kind = 'week'),
  CHECK ((kind = 'day') = (for_date IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS training_choice_history_rider_idx
  ON public.training_choice_history (team_id, rider_id, kind, valid_from DESC, id DESC);
COMMENT ON TABLE public.training_choice_history IS
  '#2490: every change of a manager''s training choices, append-only; choice NULL = removed. Server-only: only the team itself may see its choices.';

-- data-api-access: {"table":"public.rider_potential_history","roles":{"anon":[],"authenticated":[],"service_role":["SELECT"]},"reason":"A team's private estimates over time (#2490); written only by triggers, read only by the backend."}
-- data-api-access: {"table":"public.rider_prognosis_history","roles":{"anon":[],"authenticated":[],"service_role":["SELECT"]},"reason":"A team's private prognoses over time (#9664); written only by triggers, read only by the backend."}
-- data-api-access: {"table":"public.training_choice_history","roles":{"anon":[],"authenticated":[],"service_role":["SELECT"]},"reason":"A team's private training choices over time (#2490); written only by triggers, read only by the backend."}
ALTER TABLE public.rider_potential_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rider_prognosis_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.training_choice_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.rider_potential_history FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.rider_prognosis_history FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.training_choice_history FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE public.rider_potential_history_id_seq, public.rider_prognosis_history_id_seq, public.training_choice_history_id_seq
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.rider_potential_history TO service_role;
GRANT SELECT ON TABLE public.rider_prognosis_history TO service_role;
GRANT SELECT ON TABLE public.training_choice_history TO service_role;

-- Raekkerne er bevis. Ogsaa serveren og en fremtidig migration skal bryde laasen bevidst for at roere dem.
CREATE OR REPLACE FUNCTION public.refuse_rider_history_change_2490() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION '#2490: raekker i % kan ikke rettes eller slettes', TG_TABLE_NAME;
END;
$$;
CREATE OR REPLACE TRIGGER keep_rows_2490 BEFORE UPDATE OR DELETE OR TRUNCATE ON public.rider_potential_history
  FOR EACH STATEMENT EXECUTE FUNCTION public.refuse_rider_history_change_2490();
CREATE OR REPLACE TRIGGER keep_rows_2490 BEFORE UPDATE OR DELETE OR TRUNCATE ON public.rider_prognosis_history
  FOR EACH STATEMENT EXECUTE FUNCTION public.refuse_rider_history_change_2490();
CREATE OR REPLACE TRIGGER keep_rows_2490 BEFORE UPDATE OR DELETE OR TRUNCATE ON public.training_choice_history
  FOR EACH STATEMENT EXECUTE FUNCTION public.refuse_rider_history_change_2490();

-- Et valg uden de felter, spilleren ikke selv bestemmer (rotationens plads og nummer). Loftet paa 8 kB kan
-- kun rammes af en skrivning uden om spillet; et rigtigt ugeprogram fylder under 3 kB. effort paa dagens
-- valg kommer med #9173; indtil kolonnen findes, er feltet null, saa de to kan merges i hver raekkefoelge.
CREATE OR REPLACE FUNCTION public.training_choice_2490(p_kind text, p_row jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN octet_length(c.choice::text) > 8192 THEN '{"too_big": true}'::jsonb ELSE c.choice END
  FROM (SELECT CASE p_kind
    WHEN 'fixed' THEN jsonb_build_object('focus', p_row->'focus', 'intensity', p_row->'intensity')
    WHEN 'week' THEN jsonb_build_object('plan_kind', p_row->'plan_kind', 'program_key', p_row->'program_key',
      'days', p_row->'days', 'passes', p_row#>'{rotation,passes}')
    WHEN 'day' THEN jsonb_build_object('session', p_row->'session', 'effort', p_row->'effort', 'beats_fatigue_rule', p_row->'beats_fatigue_rule')
  END AS choice) c;
$$;

CREATE OR REPLACE FUNCTION public.log_rider_potential_2490() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '200ms' AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_season smallint;
BEGIN
  BEGIN
    SELECT s.number INTO v_season FROM public.app_config c LEFT JOIN public.seasons s ON s.status = 'active'
      WHERE c.key = 'rider_history_2490' AND c.value = '"on"'::jsonb;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF TG_OP = 'INSERT' THEN
      INSERT INTO public.rider_potential_history (team_id, rider_id, valid_from, season_number, value, certainty, reason, method)
      SELECT n.team_id, n.rider_id, v_now, v_season, n.value, n.certainty, n.write_reason, n.params_version FROM new_rows n;
    ELSE
      -- raiseEstimatesToLowest loefter tallet uden en ny beregning: den gamle grund staar, og kun changed_at flytter sig.
      INSERT INTO public.rider_potential_history (team_id, rider_id, valid_from, previous_measured_at, season_number, value, certainty, reason, method)
      SELECT n.team_id, n.rider_id, v_now, GREATEST(o.computed_at, o.changed_at), v_season, n.value, n.certainty,
        CASE WHEN n.computed_at IS DISTINCT FROM o.computed_at THEN n.write_reason ELSE 'raised' END, n.params_version
      FROM new_rows n JOIN old_rows o USING (team_id, rider_id)
      WHERE (n.value, n.certainty, n.params_version) IS DISTINCT FROM (o.value, o.certainty, o.params_version);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '#2490: historikken for % blev ikke gemt (%)', TG_TABLE_NAME, SQLSTATE;
  END;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.log_rider_prognosis_2490() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '200ms' AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_season smallint;
BEGIN
  BEGIN
    SELECT s.number INTO v_season FROM public.app_config c LEFT JOIN public.seasons s ON s.status = 'active'
      WHERE c.key = 'rider_history_2490' AND c.value = '"on"'::jsonb;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF TG_OP = 'INSERT' THEN
      -- En ny raekke er en ny periode paa holdet, ogsaa naar tallet er det samme som foer et salg.
      INSERT INTO public.rider_prognosis_history (team_id, rider_id, valid_from, season_number, value, types, learning, horizon, method)
      SELECT n.team_id, n.rider_id, v_now, v_season, n.value, n.types, n.learning, n.horizon, n.model_version FROM new_rows n;
    ELSIF TG_OP = 'UPDATE' THEN
      INSERT INTO public.rider_prognosis_history (team_id, rider_id, valid_from, previous_measured_at, season_number, value, types, learning, horizon, method)
      SELECT n.team_id, n.rider_id, v_now, o.computed_at, v_season, n.value, n.types, n.learning, n.horizon, n.model_version
      FROM new_rows n JOIN old_rows o USING (team_id, rider_id)
      WHERE (n.value, n.types, n.learning, n.horizon, n.model_version) IS DISTINCT FROM (o.value, o.types, o.learning, o.horizon, o.model_version);
    ELSE
      INSERT INTO public.rider_prognosis_history (team_id, rider_id, valid_from, previous_measured_at, season_number)
      SELECT o.team_id, o.rider_id, v_now, o.computed_at, v_season
      FROM old_rows o JOIN public.riders r ON r.id = o.rider_id JOIN public.teams t ON t.id = o.team_id;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '#2490: historikken for % blev ikke gemt (%)', TG_TABLE_NAME, SQLSTATE;
  END;
  RETURN NULL;
END;
$$;

-- Én funktion for de tre tabeller med valg; TG_ARGV[0] er slagsen. Felter, som kun nogle af tabellerne
-- har, laeses gennem to_jsonb.
CREATE OR REPLACE FUNCTION public.log_training_choice_2490() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '200ms' AS $$
DECLARE
  v_kind text := TG_ARGV[0];
  v_now timestamptz := clock_timestamp();
  v_season_id uuid;
  v_season smallint;
BEGIN
  BEGIN
    -- En spiller har skriveret til egne planer uden om spillet og kunne ellers fylde en tabel, ingen kan
    -- slette i. Den daglige kontrol tager det, der staar tilbage: hoejst én raekke pr. valg pr. dag.
    IF current_setting('role', true) = 'authenticated' THEN RETURN NULL; END IF;
    SELECT s.id, s.number INTO v_season_id, v_season FROM public.app_config c LEFT JOIN public.seasons s ON s.status = 'active'
      WHERE c.key = 'rider_history_2490' AND c.value = '"on"'::jsonb;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF TG_OP = 'INSERT' THEN
      -- Et fast valg gemmes pr. saeson. Saesonskiftets kopi er oprettet og gemt i samme oejeblik, det er en
      -- spillers gemning aldrig. Kopien er det samme valg og skrives ikke igen.
      INSERT INTO public.training_choice_history (team_id, rider_id, valid_from, season_number, kind, for_date, choice)
      SELECT n.team_id, n.rider_id, v_now, v_season, v_kind, (to_jsonb(n)->>'override_date')::date, public.training_choice_2490(v_kind, to_jsonb(n))
      FROM new_rows n
      WHERE v_kind <> 'fixed' OR ((to_jsonb(n)->>'season_id')::uuid = v_season_id
        AND to_jsonb(n)->'updated_at' IS DISTINCT FROM to_jsonb(n)->'created_at');
    ELSIF TG_OP = 'UPDATE' THEN
      INSERT INTO public.training_choice_history (team_id, rider_id, valid_from, season_number, kind, for_date, choice)
      SELECT n.team_id, n.rider_id, v_now, v_season, v_kind, (to_jsonb(n)->>'override_date')::date, public.training_choice_2490(v_kind, to_jsonb(n))
      FROM new_rows n JOIN old_rows o ON o.id = n.id
      WHERE public.training_choice_2490(v_kind, to_jsonb(n)) IS DISTINCT FROM public.training_choice_2490(v_kind, to_jsonb(o))
        AND (v_kind <> 'fixed' OR (to_jsonb(n)->>'season_id')::uuid = v_season_id);
    ELSE
      -- Dagens valg ryddes, naar datoen er gjort op. Det er ikke spilleren, der fortryder.
      INSERT INTO public.training_choice_history (team_id, rider_id, valid_from, season_number, kind, for_date)
      SELECT o.team_id, o.rider_id, v_now, v_season, v_kind, (to_jsonb(o)->>'override_date')::date
      FROM old_rows o JOIN public.teams t ON t.id = o.team_id LEFT JOIN public.riders r ON r.id = o.rider_id
      WHERE (o.rider_id IS NULL OR r.id IS NOT NULL) AND CASE v_kind
        WHEN 'fixed' THEN (to_jsonb(o)->>'season_id')::uuid = v_season_id
        WHEN 'day' THEN (to_jsonb(o)->>'override_date')::date >= (v_now AT TIME ZONE 'Europe/Copenhagen')::date
        ELSE true END;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '#2490: historikken for % blev ikke gemt (%)', TG_TABLE_NAME, SQLSTATE;
  END;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE TRIGGER log_insert_2490 AFTER INSERT ON public.rider_potential_estimates
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.log_rider_potential_2490();
CREATE OR REPLACE TRIGGER log_update_2490 AFTER UPDATE ON public.rider_potential_estimates
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.log_rider_potential_2490();

CREATE OR REPLACE TRIGGER log_insert_2490 AFTER INSERT ON public.rider_prognosis_trend
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.log_rider_prognosis_2490();
CREATE OR REPLACE TRIGGER log_update_2490 AFTER UPDATE ON public.rider_prognosis_trend
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.log_rider_prognosis_2490();
CREATE OR REPLACE TRIGGER log_delete_2490 AFTER DELETE ON public.rider_prognosis_trend
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.log_rider_prognosis_2490();

CREATE OR REPLACE TRIGGER log_insert_2490 AFTER INSERT ON public.training_plans
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.log_training_choice_2490('fixed');
CREATE OR REPLACE TRIGGER log_update_2490 AFTER UPDATE ON public.training_plans
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.log_training_choice_2490('fixed');
CREATE OR REPLACE TRIGGER log_delete_2490 AFTER DELETE ON public.training_plans
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.log_training_choice_2490('fixed');

CREATE OR REPLACE TRIGGER log_insert_2490 AFTER INSERT ON public.training_week_plans
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.log_training_choice_2490('week');
CREATE OR REPLACE TRIGGER log_update_2490 AFTER UPDATE ON public.training_week_plans
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.log_training_choice_2490('week');
CREATE OR REPLACE TRIGGER log_delete_2490 AFTER DELETE ON public.training_week_plans
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.log_training_choice_2490('week');

CREATE OR REPLACE TRIGGER log_insert_2490 AFTER INSERT ON public.training_day_overrides
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.log_training_choice_2490('day');
CREATE OR REPLACE TRIGGER log_update_2490 AFTER UPDATE ON public.training_day_overrides
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.log_training_choice_2490('day');
CREATE OR REPLACE TRIGGER log_delete_2490 AFTER DELETE ON public.training_day_overrides
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.log_training_choice_2490('day');

-- Den seneste raekke i historikken skal vaere det, der gaelder nu. Er den ikke det, skrives det manglende
-- ind med found = true. Svarer kun med antal: { on, potential, prognosis, choices, ended }.
CREATE OR REPLACE FUNCTION public.check_rider_history_2490() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_season_id uuid;
  v_now timestamptz;
  v_today date;
  v_has_fixed boolean;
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

  -- Har den aktive saeson slet ingen faste valg, er de ikke kopieret endnu, og ingen har fjernet deres.
  v_has_fixed := EXISTS (SELECT 1 FROM public.training_plans p WHERE p.season_id = v_season_id);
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
    SELECT DISTINCT ON (h.team_id, h.rider_id, h.kind, h.for_date) h.team_id, h.rider_id, h.kind, h.for_date, h.choice, h.valid_from
    FROM public.training_choice_history h JOIN public.teams t ON t.id = h.team_id LEFT JOIN public.riders r ON r.id = h.rider_id
    WHERE (h.rider_id IS NULL OR r.team_id = h.team_id)
      AND (h.kind <> 'fixed' OR v_has_fixed) AND (h.kind <> 'day' OR h.for_date >= v_today)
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

-- Startbilledet tages i samme transaktion som kontakten. Kan det ikke tages, forbliver kontakten slukket.
CREATE OR REPLACE FUNCTION public.start_rider_history_2490() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM public.check_rider_history_2490();
  RETURN NULL;
END;
$$;
CREATE OR REPLACE TRIGGER start_rider_history_2490 AFTER INSERT OR UPDATE OF value ON public.app_config
  FOR EACH ROW WHEN (NEW.key = 'rider_history_2490' AND NEW.value = '"on"'::jsonb)
  EXECUTE FUNCTION public.start_rider_history_2490();

REVOKE ALL ON FUNCTION public.refuse_rider_history_change_2490() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.training_choice_2490(text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.log_rider_potential_2490() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.log_rider_prognosis_2490() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.log_training_choice_2490() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.start_rider_history_2490() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.check_rider_history_2490() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.check_rider_history_2490() TO service_role;

NOTIFY pgrst, 'reload schema';

-- Fejl hellere end at aabne et holds private historik for andre.
DO $$
DECLARE
  v_role text;
  v_table text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH v_table IN ARRAY ARRAY['public.rider_potential_history', 'public.rider_prognosis_history', 'public.training_choice_history'] LOOP
      IF has_table_privilege(v_role, v_table, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') THEN
        RAISE EXCEPTION '#2490: role % has privileges on % - must be server-only', v_role, v_table;
      END IF;
    END LOOP;
    IF has_function_privilege(v_role, 'public.check_rider_history_2490()', 'EXECUTE') THEN
      RAISE EXCEPTION '#2490: role % can execute the check - must be service_role only', v_role;
    END IF;
  END LOOP;
END $$;

COMMIT;
