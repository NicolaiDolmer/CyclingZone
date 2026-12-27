-- #8931 "Deltag": managerens sidste valg gælder, også mens holdet venter i køen.
--
-- 1. "Kun træning", valgt efter tilmeldingen, er et nej. Køen gav ellers holdet pladsen og slettede valget. Nu
--    slutter tilmeldingen som fortrudt, og valget står. Et "Kun træning" fra før tilmeldingen skifter stadig til
--    løb sammen med pladsen, for dér er tilmeldingen det nyeste valg.
--    train_only_since husker, hvilket "Kun træning" der stod ved tilmeldingen. Er det et andet nu, er det valgt
--    senere. Der sammenlignes ikke ure: tilmeldingens tid kommer fra serveren og valgets fra databasen.
-- 2. Den automatiske tilmelding ser under låsen, om holdets seneste tilmelding i sæsonen er fortrudt.
--    Serverens liste kan være læst før fortrydelsen.
--
-- Låserækkefølgen er uændret: lock_youth_seats -> holdet -> gruppen -> ét computerhold ad gangen.
-- Ændrer ingen rækker og flytter ingen hold. Idempotent. APPLY IKKE her: auto-migrate.yml applier post-merge (#2642).
-- RÆKKEFØLGE: efter 2026-12-29-8931-youth-seat-auto-join.sql. Køres en af de tidligere #8931-filer igen, så kør denne bagefter.
-- ROLLBACK: kør 2026-12-27-8931-youth-seat-standing.sql og 2026-12-29-8931-youth-seat-auto-join.sql igen. Kolonnen kan blive.
-- VERIFY:   SELECT count(*) = 3 FROM pg_proc WHERE pronamespace = 'public'::regnamespace
--             AND ((proname IN ('request_youth_seat', 'settle_youth_seat') AND prosrc LIKE '%train_only_since%')
--               OR (proname = 'auto_request_youth_seat' AND prosrc LIKE '%withdrawn%'));
BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.youth_seat_requests ADD COLUMN IF NOT EXISTS train_only_since timestamptz;
COMMENT ON COLUMN public.youth_seat_requests.train_only_since IS
  'created_at of the "Train only" choice that was set when the team signed up (NULL: none). A different one now was chosen later and ends the request.';

-- Tryk på "Deltag". Som før, men husker, om truppen stod på "Kun træning".
CREATE OR REPLACE FUNCTION public.request_youth_seat(p_team_id uuid, p_squad text, p_now timestamptz,
  p_min_starters integer, p_birthdate_floor date, p_group_size integer, p_ai_order uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_team public.teams%ROWTYPE;
  v_season uuid;
  v_seat integer;
  v_open uuid;
  v_since timestamptz;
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

  -- Trykket er det nyeste valg: et "Kun træning", der står nu, er fra før det. Holdets række er låst, så intet nyt kan gemmes imens.
  SELECT o.created_at INTO v_since FROM public.team_youth_race_opt_outs o WHERE o.team_id = p_team_id AND o.squad = p_squad;

  SELECT q.id INTO v_open FROM public.youth_seat_requests q WHERE q.team_id = p_team_id AND q.squad = p_squad AND q.status = 'waiting';
  IF v_open IS NOT NULL THEN
    UPDATE public.youth_seat_requests SET train_only_since = v_since WHERE id = v_open;
    RETURN public.take_youth_seat(v_open, p_now, p_group_size, p_ai_order, p_min_starters, p_birthdate_floor);
  END IF;

  v_seat := CASE p_squad WHEN 'u23' THEN v_team.u23_league_division_id ELSE v_team.junior_league_division_id END;
  IF v_seat IS NOT NULL THEN RETURN pg_catalog.jsonb_build_object('status', 'accepted', 'groupId', v_seat, 'already', true); END IF;

  INSERT INTO public.youth_seat_requests (team_id, squad, season_id, created_at, train_only_since)
    VALUES (p_team_id, p_squad, v_season, p_now, v_since) RETURNING id INTO v_open;
  RETURN public.take_youth_seat(v_open, p_now, p_group_size, p_ai_order, p_min_starters, p_birthdate_floor);
END;
$$;

-- Køen: prøv én ventende tilmelding igen. Én ad gangen, så ingen transaktion holder flere managerhold.
CREATE OR REPLACE FUNCTION public.settle_youth_seat(p_request_id uuid, p_now timestamptz, p_group_size integer, p_ai_order uuid[],
  p_min_starters integer, p_birthdate_floor date)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_req public.youth_seat_requests%ROWTYPE;
BEGIN
  SELECT * INTO v_req FROM public.youth_seat_requests q WHERE q.id = p_request_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'request_not_found'; END IF;
  PERFORM public.lock_youth_seats(v_req.squad);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(v_req.team_id::text));
  PERFORM 1 FROM public.teams WHERE id = v_req.team_id FOR UPDATE;
  -- Sin egen sætning efter låsen, så den ser et valg, der blev gemt, mens vi ventede.
  UPDATE public.youth_seat_requests q SET status = 'withdrawn', resolved_at = p_now
   WHERE q.id = p_request_id AND q.status = 'waiting'
     AND EXISTS (SELECT 1 FROM public.team_youth_race_opt_outs o
                  WHERE o.team_id = q.team_id AND o.squad = q.squad AND o.created_at IS DISTINCT FROM q.train_only_since);
  IF FOUND THEN RETURN pg_catalog.jsonb_build_object('status', 'withdrawn', 'reason', 'train_only'); END IF;
  RETURN public.take_youth_seat(p_request_id, p_now, p_group_size, p_ai_order, p_min_starters, p_birthdate_floor);
END;
$$;

CREATE OR REPLACE FUNCTION public.auto_request_youth_seat(p_team_id uuid, p_squad text, p_now timestamptz,
  p_min_starters integer, p_birthdate_floor date, p_group_size integer, p_ai_order uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_last text;
BEGIN
  PERFORM public.lock_youth_seats(p_squad);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_team_id::text));
  PERFORM 1 FROM public.teams WHERE id = p_team_id FOR UPDATE;
  -- Hver sin sætning efter låsen, så de ser det, der blev gemt, mens vi ventede.
  IF EXISTS (SELECT 1 FROM public.team_youth_race_opt_outs o WHERE o.team_id = p_team_id AND o.squad = p_squad) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'skipped', 'reason', 'train_only');
  END IF;
  -- Samme sæson som request_youth_seat vælger.
  SELECT q.status INTO v_last FROM public.youth_seat_requests q
   WHERE q.team_id = p_team_id AND q.squad = p_squad
     AND q.season_id = (SELECT s.id FROM public.seasons s ORDER BY (s.status = 'active') DESC, s.number DESC LIMIT 1)
   ORDER BY q.created_at DESC, q.resolved_at DESC NULLS FIRST LIMIT 1;
  IF v_last = 'withdrawn' THEN RETURN pg_catalog.jsonb_build_object('status', 'skipped', 'reason', 'withdrawn'); END IF;
  RETURN public.request_youth_seat(p_team_id, p_squad, p_now, p_min_starters, p_birthdate_floor, p_group_size, p_ai_order);
END;
$$;

REVOKE ALL ON FUNCTION public.request_youth_seat(uuid, text, timestamptz, integer, date, integer, uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.settle_youth_seat(uuid, timestamptz, integer, uuid[], integer, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auto_request_youth_seat(uuid, text, timestamptz, integer, date, integer, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.request_youth_seat(uuid, text, timestamptz, integer, date, integer, uuid[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.settle_youth_seat(uuid, timestamptz, integer, uuid[], integer, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.auto_request_youth_seat(uuid, text, timestamptz, integer, date, integer, uuid[]) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
