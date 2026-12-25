-- RÆKKEFØLGE: må ikke køres igen, når 2026-12-27-8931-youth-seat-standing.sql er kørt. Den giver ingen fejl,
-- men lægger de gamle regler tilbage. Er det sket, så kør 2026-12-27-filen igen. Den retter det hele.
--
-- #8931 "Deltag": et managerhold uden ungdomsplads tilmelder sig og får en plads fra et computerhold.
--
-- ADDITIV: én ny tabel og ni nye funktioner. Migrationen flytter ingen hold og kalder ingen funktioner.
-- Kontakten youth_join (slukket) kommer i 2026-12-24-8931-youth-join-flag.sql; mangler den, er alt slukket.
-- Kræver lock_youth_seats fra 2026-12-23-8931-youth-season-groups.sql.
--
-- Reglerne (ejer 21/12, 22/12 og 23/12): junior og U23 hver for sig. Mindst 6 ryttere, der må køre truppens
-- løb, for at tilmelde sig; skadede tæller med. Salg bagefter ophæver ikke tilmeldingen. Et løb, der er i gang, afbrydes aldrig: tilmeldingen
-- venter, og pladsen gives ved første sikre tidspunkt. Managerhold flyttes aldrig.
-- Mens sæsonens grupper lægges om (youth_season_runs planned/riders), gives der ingen pladser: ellers
-- passer grupperne ikke med ejerens godkendte plan, og omlægningen stopper.
--
-- Låserækkefølge i alle funktioner, der skriver:
--   lock_youth_seats -> managerens holdlås og hold-række -> gruppen -> ét computerhold ad gangen.
--   Computerholdet ventes der ALDRIG på (SKIP LOCKED / try-lås), så ingen kan låse hinanden fast.
--
-- Reglernes tal (6 ryttere, 24 hold, aldersgrænsen) bor i backend og kommer med i kaldet.
-- Verificér efter apply:
--   SELECT to_regclass('public.youth_seat_requests'),
--          to_regprocedure('public.request_youth_seat(uuid,text,timestamptz,integer,date,integer,uuid[])');
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS public.youth_seat_requests (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id             uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  squad               text NOT NULL CHECK (squad IN ('u23', 'junior')),
  season_id           uuid NOT NULL REFERENCES public.seasons(id) ON DELETE CASCADE,
  league_division_id  integer NOT NULL REFERENCES public.league_divisions(id),
  status              text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'accepted', 'withdrawn', 'closed')),
  replaced_ai_team_id uuid REFERENCES public.teams(id) ON DELETE SET NULL,
  closed_reason       text,
  created_at          timestamptz NOT NULL,
  resolved_at         timestamptz,
  CHECK ((status = 'waiting') = (resolved_at IS NULL))
);
-- Højst én åben tilmelding pr. hold og trup. Afsluttede rækker bliver liggende som historik.
CREATE UNIQUE INDEX IF NOT EXISTS youth_seat_requests_one_open
  ON public.youth_seat_requests (team_id, squad) WHERE status = 'waiting';
CREATE INDEX IF NOT EXISTS youth_seat_requests_queue
  ON public.youth_seat_requests (league_division_id, created_at, id) WHERE status = 'waiting';
CREATE INDEX IF NOT EXISTS youth_seat_requests_team ON public.youth_seat_requests (team_id, squad, created_at DESC);
CREATE INDEX IF NOT EXISTS youth_seat_requests_season ON public.youth_seat_requests (season_id);
CREATE INDEX IF NOT EXISTS youth_seat_requests_replaced ON public.youth_seat_requests (replaced_ai_team_id);

COMMENT ON TABLE public.youth_seat_requests IS
  'Managers joining the youth races (#8931): one open request per team and squad, and what became of it. Written by the server only.';

-- data-api-access: {"table":"public.youth_seat_requests","roles":{"anon":[],"authenticated":["SELECT"],"service_role":["SELECT","INSERT","UPDATE"]},"reason":"Youth race sign-ups (#8931); RLS shows a manager only their own, and only the backend writes"}
ALTER TABLE public.youth_seat_requests ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS youth_seat_requests_own_select ON public.youth_seat_requests;
CREATE POLICY youth_seat_requests_own_select ON public.youth_seat_requests
  FOR SELECT TO authenticated
  USING (team_id IN (SELECT teams.id FROM public.teams WHERE teams.user_id = (SELECT auth.uid())));
REVOKE ALL ON TABLE public.youth_seat_requests FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.youth_seat_requests TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.youth_seat_requests TO service_role;

-- Truppens ungdomsløb, der er i gang, og hvornår sidste etape køres ('infinity', hvis planen mangler).
-- Et løb er begyndt, når etape 1's starttid er nået (samme lås som udtagelsen, raceStartLock.js).
-- Ét minut før tæller med, så et felt, motoren er ved at hente, aldrig ændres.
-- Løb i en lukket gruppe bliver aldrig kørt; deres starttid tæller kun, hvis løbet faktisk er begyndt.
CREATE OR REPLACE FUNCTION public.youth_races_under_way(p_squad text, p_now timestamptz)
RETURNS TABLE (race_id uuid, until timestamptz) LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT r.id, coalesce((SELECT max(s.scheduled_at) FROM public.race_stage_schedule s WHERE s.race_id = r.id), 'infinity')
    FROM public.races r
   WHERE r.squad = p_squad AND r.status <> 'completed'
     AND (r.status <> 'scheduled' OR coalesce(r.stages_completed, 0) > 0
       OR (EXISTS (SELECT 1 FROM public.race_stage_schedule s
                    WHERE s.race_id = r.id AND s.stage_number = 1 AND s.scheduled_at <= p_now + interval '1 minute')
           AND NOT EXISTS (SELECT 1 FROM public.league_divisions d WHERE d.id = r.league_division_id AND d.retired_at IS NOT NULL)));
$$;

-- Hvornår er holdet færdigt med de ungdomsløb, det er i gang med? NULL = nu.
CREATE OR REPLACE FUNCTION public.youth_seat_blocked_until(p_team_id uuid, p_squad text, p_now timestamptz)
RETURNS timestamptz LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT max(w.until) FROM public.youth_races_under_way(p_squad, p_now) w
   WHERE EXISTS (SELECT 1 FROM public.race_entries e WHERE e.race_id = w.race_id AND e.team_id = p_team_id);
$$;

-- Er omlægningen af sæsonens grupper planlagt, men ikke lavet færdig?
CREATE OR REPLACE FUNCTION public.youth_groups_changing(p_season_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.youth_season_runs y WHERE y.season_id = p_season_id AND y.status IN ('planned', 'riders'));
$$;

-- Kun grupper med løb i den aktive sæson: et hold må aldrig få plads et sted, hvor der intet køres.
-- Gruppen, et nyt hold skal i: først en, der kan give pladsen nu, så den, der først bliver fri,
-- så den med flest computerhold. NULL = alle pladser er taget. Bruges også til at vise gruppen.
CREATE OR REPLACE FUNCTION public.pick_youth_group(p_squad text, p_now timestamptz, p_group_size integer)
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
             WHERE q.status = 'waiting' AND q.squad = p_squad AND q.league_division_id = d.id) AS waiting
      FROM public.league_divisions d
     WHERE d.squad = p_squad AND d.retired_at IS NULL
       AND EXISTS (SELECT 1 FROM public.races r JOIN public.seasons s ON s.id = r.season_id
                    WHERE r.league_division_id = d.id AND r.squad = p_squad AND s.status = 'active')
  ), usable AS (
    SELECT p.*, p.waiting = 0 AND p.free + p.ready > 0 AS now_open FROM pools p WHERE p.free + p.ai > p.waiting
  )
  SELECT pg_catalog.jsonb_build_object('groupId', u.id, 'openNow', u.now_open)
    FROM usable u
   ORDER BY u.now_open DESC, CASE WHEN u.now_open THEN NULL ELSE u.frees_at END NULLS LAST,
            u.free + u.ai - u.waiting DESC, u.pool_index
   LIMIT 1;
$$;

-- Hvad venter tilmeldingen på? Nummer to i køen venter på det andet computerhold, der bliver færdigt.
-- raceId NULL = ingen dato at love: der er intet løb i vejen, grupperne lægges om, eller et andet løb i
-- gruppen begynder, før computerholdet er færdigt, så det kan blive optaget igen. Timen er luft til, at
-- sidste etape bliver kørt, og køen når forbi.
CREATE OR REPLACE FUNCTION public.youth_seat_wait(p_request_id uuid, p_now timestamptz)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH req AS (
    SELECT q.*, (SELECT count(*) FROM public.youth_seat_requests o
                  WHERE o.status = 'waiting' AND o.squad = q.squad AND o.league_division_id = q.league_division_id
                    AND (o.created_at, o.id) < (q.created_at, q.id)) AS ahead
      FROM public.youth_seat_requests q WHERE q.id = p_request_id AND q.status = 'waiting'
  ), next_out AS (
    SELECT t.id, public.youth_seat_blocked_until(t.id, req.squad, p_now) AS until
      FROM req JOIN public.teams t ON t.is_ai IS TRUE
       AND CASE req.squad WHEN 'u23' THEN t.u23_league_division_id ELSE t.junior_league_division_id END = req.league_division_id
     ORDER BY until NULLS FIRST, t.id OFFSET (SELECT ahead FROM req) LIMIT 1
  ), race AS (
    SELECT r.id, r.name, n.until FROM next_out n, req,
           LATERAL public.youth_races_under_way(req.squad, p_now) w JOIN public.races r ON r.id = w.race_id
     WHERE w.until = n.until AND EXISTS (SELECT 1 FROM public.race_entries e WHERE e.race_id = r.id AND e.team_id = n.id)
       AND NOT public.youth_groups_changing(req.season_id)
       AND NOT EXISTS (
         SELECT 1 FROM public.races o JOIN public.race_stage_schedule s ON s.race_id = o.id AND s.stage_number = 1
          WHERE o.league_division_id = req.league_division_id AND o.squad = req.squad AND o.status = 'scheduled'
            AND coalesce(o.stages_completed, 0) = 0
            AND s.scheduled_at > p_now + interval '1 minute' AND s.scheduled_at <= n.until + interval '1 hour')
     ORDER BY r.id LIMIT 1
  )
  SELECT pg_catalog.jsonb_build_object('ahead', req.ahead, 'raceId', race.id, 'raceName', race.name,
           'until', CASE WHEN race.until = 'infinity' OR race.until <= p_now THEN NULL ELSE race.until END)
    FROM req LEFT JOIN race ON true;
$$;

-- Afslut én tilmelding, hvis det kan ske nu. Kaldes kun, når lock_youth_seats er taget.
--   p_ai_order: computerholdene i den rækkefølge, de skal vige (lavest placeret først).
CREATE OR REPLACE FUNCTION public.take_youth_seat(p_request_id uuid, p_now timestamptz, p_group_size integer, p_ai_order uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_req public.youth_seat_requests%ROWTYPE;
  v_team public.teams%ROWTYPE;
  v_seat integer;
  v_group integer;
  v_count integer;
  v_ai uuid;
  v_out uuid;
  v_reason text;
BEGIN
  SELECT * INTO v_req FROM public.youth_seat_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'request_not_found'; END IF;
  IF v_req.status <> 'waiting' THEN RETURN pg_catalog.jsonb_build_object('status', v_req.status, 'groupId', v_req.league_division_id); END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(v_req.team_id::text));
  SELECT * INTO v_team FROM public.teams WHERE id = v_req.team_id FOR UPDATE;
  v_seat := CASE v_req.squad WHEN 'u23' THEN v_team.u23_league_division_id ELSE v_team.junior_league_division_id END;
  IF v_seat IS NOT NULL THEN
    UPDATE public.youth_seat_requests SET status = 'accepted', resolved_at = p_now, league_division_id = v_seat WHERE id = v_req.id;
    RETURN pg_catalog.jsonb_build_object('status', 'accepted', 'groupId', v_seat, 'already', true);
  END IF;

  v_group := v_req.league_division_id;
  IF NOT EXISTS (SELECT 1 FROM public.seasons s WHERE s.id = v_req.season_id AND s.status = 'active') THEN
    v_reason := 'season_over';
  ELSIF v_team.is_ai IS TRUE OR v_team.is_bank IS TRUE OR v_team.is_frozen IS TRUE OR v_team.is_test_account IS TRUE
      OR v_team.parked_at IS NOT NULL OR v_team.retired_at IS NOT NULL THEN
    v_reason := 'team_not_active';
  ELSIF NOT EXISTS (SELECT 1 FROM public.league_divisions d WHERE d.id = v_group AND d.retired_at IS NULL) THEN
    -- Gruppen er lukket imens: holdet beholder sin plads i køen, men i en anden gruppe.
    v_group := (public.pick_youth_group(v_req.squad, p_now, p_group_size) ->> 'groupId')::integer;
    IF v_group IS NULL THEN v_reason := 'no_places';
    ELSE UPDATE public.youth_seat_requests SET league_division_id = v_group WHERE id = v_req.id; END IF;
  END IF;
  IF v_reason IS NOT NULL THEN
    UPDATE public.youth_seat_requests SET status = 'closed', resolved_at = p_now, closed_reason = v_reason WHERE id = v_req.id;
    RETURN pg_catalog.jsonb_build_object('status', 'closed', 'reason', v_reason);
  END IF;

  -- Køen står stille, mens grupperne lægges om. Tilmeldingen beholder sin plads i den.
  IF public.youth_groups_changing(v_req.season_id) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'waiting', 'groupId', v_req.league_division_id);
  END IF;

  -- Den, der har ventet længst i gruppen, er først.
  IF EXISTS (SELECT 1 FROM public.youth_seat_requests q
      WHERE q.status = 'waiting' AND q.squad = v_req.squad AND q.league_division_id = v_group
        AND (q.created_at, q.id) < (v_req.created_at, v_req.id)) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'waiting', 'groupId', v_group);
  END IF;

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

-- Tryk på "Deltag". Et ekstra tryk giver samme svar, aldrig en ny tilmelding.
CREATE OR REPLACE FUNCTION public.request_youth_seat(p_team_id uuid, p_squad text, p_now timestamptz,
  p_min_starters integer, p_birthdate_floor date, p_group_size integer, p_ai_order uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_team public.teams%ROWTYPE;
  v_season uuid;
  v_seat integer;
  v_open uuid;
  v_ready integer;
  v_group integer;
BEGIN
  IF p_now IS NULL OR p_min_starters IS NULL OR p_birthdate_floor IS NULL OR p_group_size IS NULL THEN RAISE EXCEPTION 'rules_required'; END IF;
  PERFORM public.lock_youth_seats(p_squad);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_team_id::text));
  SELECT * INTO v_team FROM public.teams WHERE id = p_team_id FOR UPDATE;
  IF NOT FOUND OR v_team.is_ai IS TRUE OR v_team.is_bank IS TRUE OR v_team.is_frozen IS TRUE OR v_team.is_test_account IS TRUE
      OR v_team.parked_at IS NOT NULL OR v_team.retired_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('status', 'closed', 'reason', 'team_not_active');
  END IF;
  SELECT s.id INTO v_season FROM public.seasons s WHERE s.status = 'active' ORDER BY s.number DESC LIMIT 1;
  IF v_season IS NULL THEN RETURN pg_catalog.jsonb_build_object('status', 'closed', 'reason', 'season_over'); END IF;

  UPDATE public.youth_seat_requests SET status = 'closed', resolved_at = p_now, closed_reason = 'season_over'
   WHERE team_id = p_team_id AND squad = p_squad AND status = 'waiting' AND season_id <> v_season;
  SELECT q.id INTO v_open FROM public.youth_seat_requests q WHERE q.team_id = p_team_id AND q.squad = p_squad AND q.status = 'waiting';
  IF v_open IS NOT NULL THEN RETURN public.take_youth_seat(v_open, p_now, p_group_size, p_ai_order); END IF;

  v_seat := CASE p_squad WHEN 'u23' THEN v_team.u23_league_division_id ELSE v_team.junior_league_division_id END;
  IF v_seat IS NOT NULL THEN RETURN pg_catalog.jsonb_build_object('status', 'accepted', 'groupId', v_seat, 'already', true); END IF;

  IF public.youth_groups_changing(v_season) THEN RETURN pg_catalog.jsonb_build_object('status', 'closed', 'reason', 'groups_changing'); END IF;

  -- Rigtig trup og alder, ikke på vej væk. Skadede tæller med (ejer 23/12), som når sæsonens pladser lægges.
  SELECT count(*) INTO v_ready FROM public.riders r
   WHERE r.team_id = p_team_id AND r.squad = p_squad AND r.is_retired IS NOT TRUE AND r.pending_team_id IS NULL
     AND r.birthdate >= p_birthdate_floor;
  IF v_ready < p_min_starters THEN
    RETURN pg_catalog.jsonb_build_object('status', 'not_ready', 'startable', v_ready, 'required', p_min_starters);
  END IF;

  v_group := (public.pick_youth_group(p_squad, p_now, p_group_size) ->> 'groupId')::integer;
  IF v_group IS NULL THEN
    -- Fuldt er kun sandt, når sæsonens ungdomsløb findes. Uden dem er der ingen grupper at være med i.
    IF NOT EXISTS (SELECT 1 FROM public.races r WHERE r.season_id = v_season AND r.squad = p_squad) THEN
      RETURN pg_catalog.jsonb_build_object('status', 'closed', 'reason', 'no_calendar');
    END IF;
    RETURN pg_catalog.jsonb_build_object('status', 'full');
  END IF;
  INSERT INTO public.youth_seat_requests (team_id, squad, season_id, league_division_id, created_at)
    VALUES (p_team_id, p_squad, v_season, v_group, p_now) RETURNING id INTO v_open;
  RETURN public.take_youth_seat(v_open, p_now, p_group_size, p_ai_order);
END;
$$;

-- Køen: prøv én ventende tilmelding igen. Én ad gangen, så ingen transaktion holder flere managerhold.
CREATE OR REPLACE FUNCTION public.settle_youth_seat(p_request_id uuid, p_now timestamptz, p_group_size integer, p_ai_order uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_squad text;
BEGIN
  SELECT q.squad INTO v_squad FROM public.youth_seat_requests q WHERE q.id = p_request_id;
  IF v_squad IS NULL THEN RAISE EXCEPTION 'request_not_found'; END IF;
  PERFORM public.lock_youth_seats(v_squad);
  RETURN public.take_youth_seat(p_request_id, p_now, p_group_size, p_ai_order);
END;
$$;

-- Fortryd, så længe tilmeldingen venter. Er pladsen lige givet, siger svaret det.
CREATE OR REPLACE FUNCTION public.withdraw_youth_seat(p_team_id uuid, p_squad text, p_now timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_seat integer;
BEGIN
  PERFORM public.lock_youth_seats(p_squad);
  UPDATE public.youth_seat_requests SET status = 'withdrawn', resolved_at = p_now
   WHERE team_id = p_team_id AND squad = p_squad AND status = 'waiting';
  IF FOUND THEN RETURN pg_catalog.jsonb_build_object('status', 'withdrawn'); END IF;
  SELECT CASE p_squad WHEN 'u23' THEN t.u23_league_division_id ELSE t.junior_league_division_id END INTO v_seat
    FROM public.teams t WHERE t.id = p_team_id;
  IF v_seat IS NOT NULL THEN RETURN pg_catalog.jsonb_build_object('status', 'accepted', 'groupId', v_seat); END IF;
  RETURN pg_catalog.jsonb_build_object('status', 'none');
END;
$$;

REVOKE ALL ON FUNCTION public.youth_seat_blocked_until(uuid, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.youth_races_under_way(text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.youth_groups_changing(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.youth_seat_wait(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pick_youth_group(text, timestamptz, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.take_youth_seat(uuid, timestamptz, integer, uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.request_youth_seat(uuid, text, timestamptz, integer, date, integer, uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.settle_youth_seat(uuid, timestamptz, integer, uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.withdraw_youth_seat(uuid, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.youth_seat_blocked_until(uuid, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.youth_races_under_way(text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.youth_groups_changing(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.youth_seat_wait(uuid, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.pick_youth_group(text, timestamptz, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.take_youth_seat(uuid, timestamptz, integer, uuid[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.request_youth_seat(uuid, text, timestamptz, integer, date, integer, uuid[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.settle_youth_seat(uuid, timestamptz, integer, uuid[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.withdraw_youth_seat(uuid, text, timestamptz) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
