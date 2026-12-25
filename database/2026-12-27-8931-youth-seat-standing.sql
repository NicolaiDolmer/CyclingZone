-- RÆKKEFØLGE: køres efter 2026-12-24-8931-youth-seat-requests.sql, som ikke må køres igen bagefter. Den giver ingen
-- fejl, men lægger de gamle regler tilbage. Er det sket, så kør denne fil igen. Den kan altid køres igen.
--
-- #8931 "Deltag": en tilmelding bliver stående, til holdet får en plads eller selv fortryder (ejer 23/12).
--
-- Oven på 2026-12-24-8931-youth-seat-requests.sql. Flytter ingen hold og ændrer ingen rækker. Kontakten
-- youth_join er slukket, så funktionerne kaldes ikke imens.
--   1. En tilmelding må stå uden gruppe: truppens fælles kø. Den, der har ventet længst, får den næste ledige
--      plads i en hvilken som helst gruppe, også når den er lovet en anden. En lovet gruppe er det bedste
--      bud på, hvor og hvornår, og den gælder kun, så længe den kan holdes.
--   2. Sæsonskifte, omlægning, manglende kalender og fuldt lukker ikke en tilmelding. Den venter og beholder sin dato.
--   3. Et hold må tilmelde sig med for få ryttere, men får først pladsen, når det har nok. Imens, og mens et
--      hold er parkeret eller frosset, springes det over. Kun et nedlagt hold mister tilmeldingen.
--   4. pick/take/settle/wait får reglernes tal med i kaldet, så de gamle udgaver fjernes.
--
-- Låserækkefølgen er uændret: lock_youth_seats -> holdet -> gruppen -> ét computerhold ad gangen.
-- Verificér efter apply:
--   SELECT to_regprocedure('public.settle_youth_seat(uuid,timestamptz,integer,uuid[],integer,date)'),
--          to_regprocedure('public.settle_youth_seat(uuid,timestamptz,integer,uuid[])') AS skal_vaere_null;
BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.youth_seat_requests ALTER COLUMN league_division_id DROP NOT NULL;
COMMENT ON COLUMN public.youth_seat_requests.league_division_id IS
  'The group that has a place for the team. NULL while the team waits in the shared queue for its squad.';

DROP FUNCTION IF EXISTS public.youth_seat_wait(uuid, timestamptz);
DROP FUNCTION IF EXISTS public.pick_youth_group(text, timestamptz, integer);
DROP FUNCTION IF EXISTS public.settle_youth_seat(uuid, timestamptz, integer, uuid[]);
DROP FUNCTION IF EXISTS public.take_youth_seat(uuid, timestamptz, integer, uuid[]);

-- Rigtig trup og alder, ikke på vej væk. Skadede tæller med (ejer 23/12), som når sæsonens pladser lægges.
CREATE OR REPLACE FUNCTION public.youth_squad_startable(p_team_id uuid, p_squad text, p_birthdate_floor date)
RETURNS integer LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT count(*)::integer FROM public.riders r
   WHERE r.team_id = p_team_id AND r.squad = p_squad AND r.is_retired IS NOT TRUE AND r.pending_team_id IS NULL
     AND r.birthdate >= p_birthdate_floor;
$$;

-- Kan holdet få en plads nu?
CREATE OR REPLACE FUNCTION public.youth_team_ready(p_team_id uuid, p_squad text, p_min_starters integer, p_birthdate_floor date)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.teams t
                  WHERE t.id = p_team_id AND t.is_ai IS NOT TRUE AND t.is_bank IS NOT TRUE AND t.is_frozen IS NOT TRUE
                    AND t.is_test_account IS NOT TRUE AND t.parked_at IS NULL AND t.retired_at IS NULL)
     AND public.youth_squad_startable(p_team_id, p_squad, p_birthdate_floor) >= p_min_starters;
$$;

-- Klare hold i truppens kø, der har ventet længere. Uden en tilmelding (p_request_id NULL): alle, der venter.
CREATE OR REPLACE FUNCTION public.youth_seats_ahead(p_squad text, p_request_id uuid, p_min_starters integer, p_birthdate_floor date)
RETURNS TABLE (request_id uuid, group_id integer) LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT o.id, o.league_division_id FROM public.youth_seat_requests o JOIN public.teams t ON t.id = o.team_id
   WHERE o.status = 'waiting' AND o.squad = p_squad
     AND CASE p_squad WHEN 'u23' THEN t.u23_league_division_id ELSE t.junior_league_division_id END IS NULL
     AND (p_request_id IS NULL OR EXISTS (SELECT 1 FROM public.youth_seat_requests q
           WHERE q.id = p_request_id AND (o.created_at, o.id) < (q.created_at, q.id)))
     AND public.youth_team_ready(o.team_id, o.squad, p_min_starters, p_birthdate_floor);
$$;

-- Gruppen til en tilmelding (p_request_id NULL: til en ny). openNow: der er flere pladser, som kan gives nu, end
-- klare hold, der har ventet længere. Ellers gruppen, der først bliver fri og ikke er lovet væk.
CREATE OR REPLACE FUNCTION public.pick_youth_group(p_squad text, p_now timestamptz, p_group_size integer,
  p_min_starters integer, p_birthdate_floor date, p_request_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH blocked AS (
    SELECT e.team_id, max(w.until) AS until
      FROM public.youth_races_under_way(p_squad, p_now) w JOIN public.race_entries e ON e.race_id = w.race_id
     GROUP BY e.team_id
  ), seated AS (
    SELECT CASE p_squad WHEN 'u23' THEN t.u23_league_division_id ELSE t.junior_league_division_id END AS pool,
           t.is_ai IS TRUE AS ai, b.until
      FROM public.teams t LEFT JOIN blocked b ON b.team_id = t.id
     WHERE t.is_bank IS NOT TRUE
  ), pools AS (
    SELECT d.id, d.pool_index,
           greatest(p_group_size - (SELECT count(*) FROM seated s WHERE s.pool = d.id), 0) AS free,
           (SELECT count(*) FROM seated s WHERE s.pool = d.id AND s.ai) AS ai,
           (SELECT count(*) FROM seated s WHERE s.pool = d.id AND s.ai AND s.until IS NULL) AS ready,
           (SELECT min(s.until) FROM seated s WHERE s.pool = d.id AND s.ai) AS frees_at,
           (SELECT count(*) FROM public.youth_seat_requests q
             WHERE q.status = 'waiting' AND q.squad = p_squad AND q.league_division_id = d.id
               AND q.id IS DISTINCT FROM p_request_id) AS waiting
      FROM public.league_divisions d
     WHERE d.squad = p_squad AND d.retired_at IS NULL
       AND EXISTS (SELECT 1 FROM public.races r JOIN public.seasons s ON s.id = r.season_id
                    WHERE r.league_division_id = d.id AND r.squad = p_squad AND s.status = 'active')
  ), turn AS (
    SELECT coalesce((SELECT sum(p.free + p.ready) FROM pools p), 0)
         > (SELECT count(*) FROM public.youth_seats_ahead(p_squad, p_request_id, p_min_starters, p_birthdate_floor)) AS now_open
  )
  SELECT pg_catalog.jsonb_build_object('groupId', p.id, 'openNow', turn.now_open)
    FROM pools p, turn
   WHERE CASE WHEN turn.now_open THEN p.free + p.ready > 0 ELSE p.free + p.ai > p.waiting END
   ORDER BY CASE WHEN turn.now_open THEN NULL ELSE p.frees_at END NULLS LAST,
            p.free + p.ai - p.waiting DESC, p.pool_index
   LIMIT 1;
$$;

-- ahead: klare hold foran i gruppen eller, uden en gruppe, i hele truppens kø.
CREATE OR REPLACE FUNCTION public.youth_seat_wait(p_request_id uuid, p_now timestamptz, p_min_starters integer, p_birthdate_floor date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH req AS (
    SELECT q.* FROM public.youth_seat_requests q WHERE q.id = p_request_id AND q.status = 'waiting'
  ), older AS (
    SELECT a.request_id, a.group_id, row_number() OVER (PARTITION BY a.group_id ORDER BY o.created_at, o.id) AS n
      FROM req, LATERAL public.youth_seats_ahead(req.squad, req.id, p_min_starters, p_birthdate_floor) a
      JOIN public.youth_seat_requests o ON o.id = a.request_id
  ), mine AS (
    SELECT req.*, (SELECT count(*) FROM older o WHERE req.league_division_id IS NULL OR o.group_id = req.league_division_id) AS ahead FROM req
  ), blocked AS (
    SELECT e.team_id, max(w.until) AS until
      FROM req, LATERAL public.youth_races_under_way(req.squad, p_now) w JOIN public.race_entries e ON e.race_id = w.race_id
     GROUP BY e.team_id
  ), outs AS (
    SELECT x.pool, x.id, x.until, row_number() OVER (PARTITION BY x.pool ORDER BY x.until NULLS FIRST, x.id) AS n
      FROM (SELECT CASE req.squad WHEN 'u23' THEN t.u23_league_division_id ELSE t.junior_league_division_id END AS pool, t.id, b.until
              FROM req JOIN public.teams t ON t.is_ai IS TRUE LEFT JOIN blocked b ON b.team_id = t.id) x
     WHERE x.pool IS NOT NULL
  ), race AS (
    SELECT r.id, r.name, n.until
      FROM mine JOIN outs n ON n.pool = mine.league_division_id AND n.n = mine.ahead + 1,
           LATERAL public.youth_races_under_way(mine.squad, p_now) w JOIN public.races r ON r.id = w.race_id
     WHERE w.until = n.until AND EXISTS (SELECT 1 FROM public.race_entries e WHERE e.race_id = r.id AND e.team_id = n.id)
       AND NOT public.youth_groups_changing(mine.season_id)
       AND NOT EXISTS (
         SELECT 1 FROM public.races o JOIN public.race_stage_schedule s ON s.race_id = o.id AND s.stage_number = 1
          WHERE o.league_division_id = mine.league_division_id AND o.squad = mine.squad AND o.status = 'scheduled'
            AND coalesce(o.stages_completed, 0) = 0
            AND s.scheduled_at > p_now + interval '1 minute' AND s.scheduled_at <= n.until + interval '1 hour')
       -- Et hold, der har ventet længere og ikke er på plads forinden, tager pladsen. Så holder datoen ikke.
       AND NOT EXISTS (
         SELECT 1 FROM older o LEFT JOIN outs x ON x.pool = o.group_id AND x.n = o.n
          WHERE o.group_id IS DISTINCT FROM mine.league_division_id AND (x.id IS NULL OR x.until > n.until))
     ORDER BY r.id LIMIT 1
  )
  SELECT pg_catalog.jsonb_build_object('ahead', mine.ahead, 'raceId', race.id, 'raceName', race.name,
           'until', CASE WHEN race.until = 'infinity' OR race.until <= p_now THEN NULL ELSE race.until END)
    FROM mine LEFT JOIN race ON true;
$$;

-- Afslut én tilmelding, hvis det kan ske nu. Kaldes kun, når lock_youth_seats er taget.
--   p_ai_order: computerholdene i den rækkefølge, de skal vige (lavest placeret først).
CREATE OR REPLACE FUNCTION public.take_youth_seat(p_request_id uuid, p_now timestamptz, p_group_size integer, p_ai_order uuid[],
  p_min_starters integer, p_birthdate_floor date)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_req public.youth_seat_requests%ROWTYPE;
  v_team public.teams%ROWTYPE;
  v_seat integer;
  v_group integer;
  v_pick jsonb;
  v_count integer;
  v_ai uuid;
  v_out uuid;
  v_season uuid;
BEGIN
  IF p_now IS NULL OR p_group_size IS NULL OR p_min_starters IS NULL OR p_birthdate_floor IS NULL THEN RAISE EXCEPTION 'rules_required'; END IF;
  SELECT * INTO v_req FROM public.youth_seat_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'request_not_found'; END IF;
  IF v_req.status <> 'waiting' THEN RETURN pg_catalog.jsonb_build_object('status', v_req.status, 'groupId', v_req.league_division_id); END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(v_req.team_id::text));
  SELECT * INTO v_team FROM public.teams WHERE id = v_req.team_id FOR UPDATE;
  v_seat := CASE v_req.squad WHEN 'u23' THEN v_team.u23_league_division_id ELSE v_team.junior_league_division_id END;
  SELECT s.id INTO v_season FROM public.seasons s WHERE s.status = 'active' ORDER BY s.number DESC LIMIT 1;
  IF v_seat IS NOT NULL THEN
    -- Pladsen kom med omlægningen. Holdet har bedt om løb, så det skifter fra "Kun træning" som ellers.
    DELETE FROM public.team_youth_race_opt_outs WHERE team_id = v_req.team_id AND squad = v_req.squad;
    UPDATE public.youth_seat_requests SET status = 'accepted', resolved_at = p_now, league_division_id = v_seat,
      season_id = coalesce(v_season, season_id) WHERE id = v_req.id;
    RETURN pg_catalog.jsonb_build_object('status', 'accepted', 'groupId', v_seat, 'already', true);
  END IF;

  IF v_team.is_ai IS TRUE OR v_team.is_bank IS TRUE OR v_team.retired_at IS NOT NULL THEN
    UPDATE public.youth_seat_requests SET status = 'closed', resolved_at = p_now, closed_reason = 'team_not_active' WHERE id = v_req.id;
    RETURN pg_catalog.jsonb_build_object('status', 'closed', 'reason', 'team_not_active');
  END IF;

  -- Tilmeldingen følger med ind i den nye sæson og beholder sin dato. Den gamle gruppe gælder ikke der.
  v_group := v_req.league_division_id;
  IF v_season IS DISTINCT FROM v_req.season_id THEN v_group := NULL; END IF;

  IF v_season IS NULL OR public.youth_groups_changing(v_season)
      OR NOT public.youth_team_ready(v_req.team_id, v_req.squad, p_min_starters, p_birthdate_floor) THEN
    -- Mellem to sæsoner, mens grupperne lægges om, og når holdet ikke kan få en plads nu: vent uden at optage en.
    UPDATE public.youth_seat_requests SET league_division_id = NULL, season_id = coalesce(v_season, season_id) WHERE id = v_req.id;
    RETURN pg_catalog.jsonb_build_object('status', 'waiting', 'groupId', NULL);
  END IF;

  v_pick := public.pick_youth_group(v_req.squad, p_now, p_group_size, p_min_starters, p_birthdate_floor, v_req.id);
  IF (v_pick ->> 'openNow')::boolean IS NOT TRUE THEN
    -- Der er ikke en plads til holdet nu. Kan den lovede gruppe stadig holdes? Ellers en anden eller den fælles kø.
    IF v_group IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.league_divisions d WHERE d.id = v_group AND d.retired_at IS NULL
          AND EXISTS (SELECT 1 FROM public.races r WHERE r.league_division_id = d.id AND r.squad = v_req.squad AND r.season_id = v_season)
          AND (SELECT p_group_size - count(*) FILTER (WHERE t.is_ai IS NOT TRUE) FROM public.teams t
                WHERE t.is_bank IS NOT TRUE
                  AND CASE v_req.squad WHEN 'u23' THEN t.u23_league_division_id ELSE t.junior_league_division_id END = d.id)
              > (SELECT count(*) FROM public.youth_seat_requests q
                  WHERE q.status = 'waiting' AND q.squad = v_req.squad AND q.league_division_id = d.id
                    AND (q.created_at, q.id) < (v_req.created_at, v_req.id))) THEN
      -- Venter et klart hold uden en gruppe, der gælder, længere, er det først til en lovet gruppe.
      v_group := CASE WHEN NOT EXISTS (
          SELECT 1 FROM public.youth_seats_ahead(v_req.squad, v_req.id, p_min_starters, p_birthdate_floor) a
            JOIN public.youth_seat_requests q ON q.id = a.request_id
            LEFT JOIN public.league_divisions d ON d.id = a.group_id AND d.retired_at IS NULL
           WHERE d.id IS NULL OR q.season_id IS DISTINCT FROM v_season) THEN (v_pick ->> 'groupId')::integer END;
    END IF;
    UPDATE public.youth_seat_requests SET league_division_id = v_group, season_id = v_season WHERE id = v_req.id;
    RETURN pg_catalog.jsonb_build_object('status', 'waiting', 'groupId', v_group);
  END IF;
  v_group := (v_pick ->> 'groupId')::integer;
  UPDATE public.youth_seat_requests SET league_division_id = v_group, season_id = v_season WHERE id = v_req.id;

  PERFORM 1 FROM public.league_divisions d WHERE d.id = v_group FOR UPDATE;
  SELECT count(*) INTO v_count FROM public.teams t
   WHERE t.is_bank IS NOT TRUE AND CASE v_req.squad WHEN 'u23' THEN t.u23_league_division_id ELSE t.junior_league_division_id END = v_group;

  IF v_count >= p_group_size THEN
    FOR v_ai IN
      SELECT t.id FROM public.teams t
       WHERE t.is_ai IS TRUE AND CASE v_req.squad WHEN 'u23' THEN t.u23_league_division_id ELSE t.junior_league_division_id END = v_group
       ORDER BY pg_catalog.array_position(p_ai_order, t.id) NULLS LAST, t.id
    LOOP
      CONTINUE WHEN public.youth_seat_blocked_until(v_ai, v_req.squad, p_now) IS NOT NULL;
      -- Er holdet optaget af en udtagelse eller en nedlæggelse, tages det næste.
      CONTINUE WHEN NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext(v_ai::text));
      PERFORM 1 FROM public.teams t WHERE t.id = v_ai AND t.is_ai IS TRUE
        AND CASE v_req.squad WHEN 'u23' THEN t.u23_league_division_id ELSE t.junior_league_division_id END = v_group
        FOR UPDATE SKIP LOCKED;
      CONTINUE WHEN NOT FOUND;
      -- Set igen under låsen: holdet kan være blevet udtaget til et startet løb imens.
      CONTINUE WHEN public.youth_seat_blocked_until(v_ai, v_req.squad, p_now) IS NOT NULL;
      v_out := v_ai;
      EXIT;
    END LOOP;
    IF v_out IS NULL THEN RETURN pg_catalog.jsonb_build_object('status', 'waiting', 'groupId', v_group); END IF;

    -- Kun løb, der ikke er begyndt, er tilbage her. Kørte løb og deres resultater bliver stående.
    DELETE FROM public.race_entries e USING public.races r
     WHERE r.id = e.race_id AND e.team_id = v_out AND r.squad = v_req.squad AND r.status <> 'completed';
    UPDATE public.teams SET
      u23_league_division_id = CASE v_req.squad WHEN 'u23' THEN NULL ELSE u23_league_division_id END,
      junior_league_division_id = CASE v_req.squad WHEN 'junior' THEN NULL ELSE junior_league_division_id END
     WHERE id = v_out;
  END IF;

  UPDATE public.teams SET
    u23_league_division_id = CASE v_req.squad WHEN 'u23' THEN v_group ELSE u23_league_division_id END,
    junior_league_division_id = CASE v_req.squad WHEN 'junior' THEN v_group ELSE junior_league_division_id END
   WHERE id = v_req.team_id;
  -- Et hold med plads via "Deltag" kører løb: skiftet fra "Kun træning" sker sammen med pladsen.
  DELETE FROM public.team_youth_race_opt_outs WHERE team_id = v_req.team_id AND squad = v_req.squad;
  UPDATE public.youth_seat_requests SET status = 'accepted', resolved_at = p_now, replaced_ai_team_id = v_out WHERE id = v_req.id;
  RETURN pg_catalog.jsonb_build_object('status', 'accepted', 'groupId', v_group, 'replacedAiTeamId', v_out);
END;
$$;

-- Tryk på "Deltag". Et ekstra tryk giver samme svar, aldrig en ny tilmelding. Kun et hold, der ikke er med i spillet, afvises.
CREATE OR REPLACE FUNCTION public.request_youth_seat(p_team_id uuid, p_squad text, p_now timestamptz,
  p_min_starters integer, p_birthdate_floor date, p_group_size integer, p_ai_order uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_team public.teams%ROWTYPE;
  v_season uuid;
  v_seat integer;
  v_open uuid;
BEGIN
  IF p_now IS NULL OR p_min_starters IS NULL OR p_birthdate_floor IS NULL OR p_group_size IS NULL THEN RAISE EXCEPTION 'rules_required'; END IF;
  PERFORM public.lock_youth_seats(p_squad);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_team_id::text));
  SELECT * INTO v_team FROM public.teams WHERE id = p_team_id FOR UPDATE;
  IF NOT FOUND OR v_team.is_ai IS TRUE OR v_team.is_bank IS TRUE OR v_team.is_frozen IS TRUE OR v_team.is_test_account IS TRUE
      OR v_team.parked_at IS NOT NULL OR v_team.retired_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('status', 'closed', 'reason', 'team_not_active');
  END IF;
  -- Mellem to sæsoner hører tilmeldingen til den nyeste, til den næste er i gang.
  SELECT s.id INTO v_season FROM public.seasons s ORDER BY (s.status = 'active') DESC, s.number DESC LIMIT 1;
  IF v_season IS NULL THEN RETURN pg_catalog.jsonb_build_object('status', 'closed', 'reason', 'no_season'); END IF;

  SELECT q.id INTO v_open FROM public.youth_seat_requests q WHERE q.team_id = p_team_id AND q.squad = p_squad AND q.status = 'waiting';
  IF v_open IS NOT NULL THEN
    RETURN public.take_youth_seat(v_open, p_now, p_group_size, p_ai_order, p_min_starters, p_birthdate_floor);
  END IF;

  v_seat := CASE p_squad WHEN 'u23' THEN v_team.u23_league_division_id ELSE v_team.junior_league_division_id END;
  IF v_seat IS NOT NULL THEN RETURN pg_catalog.jsonb_build_object('status', 'accepted', 'groupId', v_seat, 'already', true); END IF;

  INSERT INTO public.youth_seat_requests (team_id, squad, season_id, created_at)
    VALUES (p_team_id, p_squad, v_season, p_now) RETURNING id INTO v_open;
  RETURN public.take_youth_seat(v_open, p_now, p_group_size, p_ai_order, p_min_starters, p_birthdate_floor);
END;
$$;

-- Køen: prøv én ventende tilmelding igen. Én ad gangen, så ingen transaktion holder flere managerhold.
CREATE OR REPLACE FUNCTION public.settle_youth_seat(p_request_id uuid, p_now timestamptz, p_group_size integer, p_ai_order uuid[],
  p_min_starters integer, p_birthdate_floor date)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_squad text;
BEGIN
  SELECT q.squad INTO v_squad FROM public.youth_seat_requests q WHERE q.id = p_request_id;
  IF v_squad IS NULL THEN RAISE EXCEPTION 'request_not_found'; END IF;
  PERFORM public.lock_youth_seats(v_squad);
  RETURN public.take_youth_seat(p_request_id, p_now, p_group_size, p_ai_order, p_min_starters, p_birthdate_floor);
END;
$$;

REVOKE ALL ON FUNCTION public.youth_squad_startable(uuid, text, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.youth_team_ready(uuid, text, integer, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.youth_seats_ahead(text, uuid, integer, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pick_youth_group(text, timestamptz, integer, integer, date, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.youth_seat_wait(uuid, timestamptz, integer, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.take_youth_seat(uuid, timestamptz, integer, uuid[], integer, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.request_youth_seat(uuid, text, timestamptz, integer, date, integer, uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.settle_youth_seat(uuid, timestamptz, integer, uuid[], integer, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.youth_squad_startable(uuid, text, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.youth_team_ready(uuid, text, integer, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.youth_seats_ahead(text, uuid, integer, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.pick_youth_group(text, timestamptz, integer, integer, date, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.youth_seat_wait(uuid, timestamptz, integer, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.take_youth_seat(uuid, timestamptz, integer, uuid[], integer, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.request_youth_seat(uuid, text, timestamptz, integer, date, integer, uuid[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.settle_youth_seat(uuid, timestamptz, integer, uuid[], integer, date) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
