-- #3374: ryttere, holdets assistent aldrig vælger. Spilleren kan stadig selv udtage dem.
--
-- ADDITIV og idempotent: en ny tabel, en funktion og to triggere på nye tabeller. Kræver 2026-12-31-7880-saved-lineup.sql.
-- En rytter kan ikke både have fast plads og stå på listen. Det håndhæves her og ikke kun på serveren: begge veje
-- tager holdets lås først, så to faner, der gemmer hver sit samtidig, ikke kan ende med begge dele.
-- Kontakten er den samme som startopstillingens (saved_lineup_7880, slukket).
-- APPLY IKKE her: auto-migrate.yml applier post-merge (#2642).
-- ROLLBACK: DROP TRIGGER IF EXISTS trg_lineup_slot_not_never_3374 ON public.team_lineup_slots;
--           DROP FUNCTION IF EXISTS public.set_never_pick_3374(uuid, uuid, boolean);
--           DROP TABLE IF EXISTS public.team_never_pick; DROP FUNCTION IF EXISTS public.lineup_or_never_3374();
-- VERIFY:   SELECT to_regclass('public.team_never_pick') IS NOT NULL
--             AND NOT has_table_privilege('anon', 'public.team_never_pick', 'SELECT')
--             AND NOT has_table_privilege('authenticated', 'public.team_never_pick', 'SELECT')
--             AND (SELECT count(*) = 2 FROM pg_trigger WHERE tgname IN ('trg_lineup_slot_not_never_3374', 'trg_never_not_lineup_slot_3374'));
-- data-api-access: {"table":"public.team_never_pick","roles":{"anon":[],"authenticated":[],"service_role":["SELECT","INSERT","UPDATE","DELETE"]},"reason":"Backend-only: the server reads and saves a team's own never-pick list (#3374)"}
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS public.team_never_pick (
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  rider_id uuid NOT NULL REFERENCES public.riders(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, rider_id)
);
CREATE INDEX IF NOT EXISTS idx_team_never_pick_rider ON public.team_never_pick (rider_id);
ALTER TABLE public.team_never_pick ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.team_never_pick FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.team_never_pick TO service_role;

CREATE OR REPLACE FUNCTION public.lineup_or_never_3374() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $function$
BEGIN
  IF NEW.rider_id IS NULL THEN RETURN NEW; END IF;
  -- Den anden fane venter her, og opslaget nedenfor ser derefter det, den gemte.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('lineup_or_never:' || NEW.team_id::text, 3374));
  IF TG_TABLE_NAME = 'team_lineup_slots' THEN
    IF EXISTS (SELECT 1 FROM public.team_never_pick n WHERE n.team_id = NEW.team_id AND n.rider_id = NEW.rider_id) THEN
      RAISE EXCEPTION 'lineup_rider_never_picked';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM public.team_lineup_slots s WHERE s.team_id = NEW.team_id AND s.rider_id = NEW.rider_id) THEN
    RAISE EXCEPTION 'never_pick_rider_fixed';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.lineup_or_never_3374() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_lineup_slot_not_never_3374 ON public.team_lineup_slots;
CREATE TRIGGER trg_lineup_slot_not_never_3374 BEFORE INSERT OR UPDATE OF rider_id, team_id ON public.team_lineup_slots
  FOR EACH ROW EXECUTE FUNCTION public.lineup_or_never_3374();
DROP TRIGGER IF EXISTS trg_never_not_lineup_slot_3374 ON public.team_never_pick;
CREATE TRIGGER trg_never_not_lineup_slot_3374 BEFORE INSERT OR UPDATE OF rider_id, team_id ON public.team_never_pick
  FOR EACH ROW EXECUTE FUNCTION public.lineup_or_never_3374();

-- Et tryk = et kald. Samme tryk to gange giver samme svar, så et nyt forsøg efter et tabt svar er ufarligt.
CREATE OR REPLACE FUNCTION public.set_never_pick_3374(p_team_id uuid, p_rider_id uuid, p_never boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $function$
BEGIN
  IF p_team_id IS NULL OR p_rider_id IS NULL OR p_never IS NULL THEN RAISE EXCEPTION 'never_pick_invalid'; END IF;
  IF NOT p_never THEN
    DELETE FROM public.team_never_pick n WHERE n.team_id = p_team_id AND n.rider_id = p_rider_id;
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.riders r WHERE r.id = p_rider_id AND r.team_id = p_team_id AND r.is_retired IS NOT TRUE) THEN
    RAISE EXCEPTION 'never_pick_rider_unavailable';
  END IF;
  INSERT INTO public.team_never_pick (team_id, rider_id) VALUES (p_team_id, p_rider_id) ON CONFLICT DO NOTHING;
  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION public.set_never_pick_3374(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_never_pick_3374(uuid, uuid, boolean) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
