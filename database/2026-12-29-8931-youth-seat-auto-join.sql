-- #8931 "Deltag": den automatiske tilmelding må aldrig slette et "Kun træning", manageren lige har gemt.
--
-- Et hold, der mistede pladsen, og nye hold tilmeldes uden selv at trykke. request_youth_seat skifter truppen fra
-- "Kun træning", for dér har manageren selv bedt om løb. Her er valget et nej og skal afgøres i samme
-- transaktion som pladsen: når holdets række er låst, kan intet nyt "Kun træning" blive gemt imens
-- (team_youth_race_opt_outs.team_id peger på holdet), så det, der læses her, gælder, til pladsen er givet.
--
-- Låserækkefølgen er uændret: lock_youth_seats -> holdet -> gruppen -> ét computerhold ad gangen.
-- Tilføjer kun en funktion. Ændrer ingen rækker. Idempotent. APPLY IKKE her: auto-migrate.yml applier post-merge (#2642).
-- RÆKKEFØLGE: efter 2026-12-27-8931-youth-seat-standing.sql.
-- ROLLBACK: DROP FUNCTION public.auto_request_youth_seat(uuid, text, timestamptz, integer, date, integer, uuid[]);
-- VERIFY:   SELECT to_regprocedure('public.auto_request_youth_seat(uuid,text,timestamptz,integer,date,integer,uuid[])');
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.auto_request_youth_seat(p_team_id uuid, p_squad text, p_now timestamptz,
  p_min_starters integer, p_birthdate_floor date, p_group_size integer, p_ai_order uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  PERFORM public.lock_youth_seats(p_squad);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_team_id::text));
  PERFORM 1 FROM public.teams WHERE id = p_team_id FOR UPDATE;
  -- Sin egen sætning efter låsen, så den ser et valg, der blev gemt, mens vi ventede.
  IF EXISTS (SELECT 1 FROM public.team_youth_race_opt_outs o WHERE o.team_id = p_team_id AND o.squad = p_squad) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'skipped', 'reason', 'train_only');
  END IF;
  RETURN public.request_youth_seat(p_team_id, p_squad, p_now, p_min_starters, p_birthdate_floor, p_group_size, p_ai_order);
END;
$$;

REVOKE ALL ON FUNCTION public.auto_request_youth_seat(uuid, text, timestamptz, integer, date, integer, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auto_request_youth_seat(uuid, text, timestamptz, integer, date, integer, uuid[]) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
