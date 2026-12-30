-- #7880/#6182: holdets gemte startopstilling. Hver plads er en fast rytter eller åben.
--
-- ADDITIV og idempotent: to nye tabeller, én funktion og en slukket kontakt. Ingen eksisterende række ændres.
-- Hele opstillingen gemmes i ét kald: enten står alle pladser der, eller også er det gamle urørt.
-- Versionsnummeret gør, at en gammel fane ikke overskriver en nyere. Ingen lås på riders ud over fremmednøglens
-- egen, så et gem aldrig holder et salg tilbage. En solgt eller stoppet rytter bliver stående på pladsen, til
-- spilleren vælger en ny: der skiftes aldrig ud i stilhed.
--
-- Kun serveren har adgang. Den læser med holdets eget id fra login (backend/routes/savedLineup.ts).
-- APPLY IKKE her: auto-migrate.yml applier post-merge (#2642). Kontakten starter slukket; ejeren tænder.
-- ROLLBACK: DROP FUNCTION IF EXISTS public.save_team_lineup_7880(uuid, text, integer, jsonb);
--           DROP TABLE IF EXISTS public.team_lineup_slots; DROP TABLE IF EXISTS public.team_lineups;
-- VERIFY:   SELECT to_regclass('public.team_lineups') IS NOT NULL AND to_regclass('public.team_lineup_slots') IS NOT NULL
--             AND NOT has_table_privilege('anon', 'public.team_lineups', 'SELECT')
--             AND NOT has_table_privilege('authenticated', 'public.team_lineup_slots', 'SELECT')
--             AND (SELECT value = '"off"'::jsonb FROM public.app_config WHERE key = 'saved_lineup_7880');
-- data-api-access: {"table":"public.team_lineups","roles":{"anon":[],"authenticated":[],"service_role":["SELECT","INSERT","UPDATE","DELETE"]},"reason":"Backend-only: the server reads and saves a team's own lineup (#7880)"}
-- data-api-access: {"table":"public.team_lineup_slots","roles":{"anon":[],"authenticated":[],"service_role":["SELECT","INSERT","UPDATE","DELETE"]},"reason":"Backend-only: the server reads and saves a team's own lineup (#7880)"}
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS public.team_lineups (
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  squad text NOT NULL CHECK (squad IN ('senior', 'u23', 'junior')),
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, squad)
);

-- 8 pladser = det største løb (raceAutopick.SELECTION_SIZE). rider_id NULL = åben plads.
CREATE TABLE IF NOT EXISTS public.team_lineup_slots (
  team_id uuid NOT NULL,
  squad text NOT NULL,
  slot smallint NOT NULL CHECK (slot BETWEEN 1 AND 8),
  race_role text NOT NULL CHECK (race_role IN ('captain', 'sprint_captain', 'helper', 'hunter', 'free_role', 'co_captain', 'luxury_helper')),
  rider_id uuid REFERENCES public.riders(id) ON DELETE SET NULL,
  PRIMARY KEY (team_id, squad, slot),
  FOREIGN KEY (team_id, squad) REFERENCES public.team_lineups(team_id, squad) ON DELETE CASCADE,
  UNIQUE (team_id, squad, rider_id)
);
CREATE INDEX IF NOT EXISTS idx_team_lineup_slots_rider ON public.team_lineup_slots (rider_id);
-- Samme regel som race_entries: højst én af hver særlig rolle.
CREATE UNIQUE INDEX IF NOT EXISTS uq_team_lineup_slots_role ON public.team_lineup_slots (team_id, squad, race_role)
  WHERE race_role NOT IN ('helper', 'free_role');

ALTER TABLE public.team_lineups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.team_lineup_slots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.team_lineups FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.team_lineup_slots FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.team_lineups TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.team_lineup_slots TO service_role;

-- p_slots: [{"role": text, "riderId": uuid|null}] i spillerens rækkefølge.
CREATE OR REPLACE FUNCTION public.save_team_lineup_7880(
  p_team_id uuid, p_squad text, p_expected_version integer, p_slots jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $function$
DECLARE
  v_version integer;
  v_same boolean;
BEGIN
  IF p_team_id IS NULL OR p_expected_version IS NULL OR p_expected_version < 0
    OR p_squad IS NULL OR p_squad NOT IN ('senior', 'u23', 'junior')
    OR pg_catalog.jsonb_typeof(p_slots) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'lineup_invalid';
  END IF;
  IF pg_catalog.jsonb_array_length(p_slots) NOT BETWEEN 1 AND 8
    OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(p_slots) x
      WHERE coalesce(x->>'role', '') NOT IN ('captain', 'sprint_captain', 'helper', 'hunter', 'free_role', 'co_captain', 'luxury_helper')
        OR (x->>'riderId') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
    OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(p_slots) x
      WHERE x->>'riderId' IS NOT NULL GROUP BY pg_catalog.lower(x->>'riderId') HAVING count(*) > 1)
    OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(p_slots) x
      WHERE x->>'role' NOT IN ('helper', 'free_role') GROUP BY x->>'role' HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'lineup_invalid';
  END IF;

  -- Rækken er låsen: den anden fane venter her og ser derefter den nye version.
  INSERT INTO public.team_lineups (team_id, squad) VALUES (p_team_id, p_squad) ON CONFLICT DO NOTHING;
  SELECT l.version INTO STRICT v_version FROM public.team_lineups l
    WHERE l.team_id = p_team_id AND l.squad = p_squad FOR UPDATE;

  IF v_version <> p_expected_version THEN
    -- Svaret på det forrige gem gik tabt, og fanen prøver igen med præcis det samme: det er allerede gemt.
    SELECT v_version = p_expected_version + 1 AND NOT EXISTS (
      SELECT 1 FROM (SELECT s.slot, s.race_role, s.rider_id FROM public.team_lineup_slots s
          WHERE s.team_id = p_team_id AND s.squad = p_squad) old
        FULL JOIN (SELECT e.n AS slot, e.x->>'role' AS race_role, (e.x->>'riderId')::uuid AS rider_id
          FROM pg_catalog.jsonb_array_elements(p_slots) WITH ORDINALITY e(x, n)) new ON new.slot = old.slot
      WHERE old.race_role IS DISTINCT FROM new.race_role OR old.rider_id IS DISTINCT FROM new.rider_id
    ) INTO v_same;
    IF v_same THEN RETURN pg_catalog.jsonb_build_object('version', v_version); END IF;
    RAISE EXCEPTION 'lineup_changed';
  END IF;

  -- En ny rytter skal være på holdet og i truppen lige nu. En, der allerede står der, må blive stående.
  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(p_slots) x
    WHERE x->>'riderId' IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.team_lineup_slots s
        WHERE s.team_id = p_team_id AND s.squad = p_squad AND s.rider_id = (x->>'riderId')::uuid)
      AND NOT EXISTS (SELECT 1 FROM public.riders r
        WHERE r.id = (x->>'riderId')::uuid AND r.team_id = p_team_id AND r.pending_team_id IS NULL
          AND r.is_retired IS NOT TRUE AND r.squad = p_squad AND (p_squad <> 'senior' OR NOT r.is_academy))) THEN
    RAISE EXCEPTION 'lineup_rider_unavailable';
  END IF;

  DELETE FROM public.team_lineup_slots s WHERE s.team_id = p_team_id AND s.squad = p_squad;
  INSERT INTO public.team_lineup_slots (team_id, squad, slot, race_role, rider_id)
    SELECT p_team_id, p_squad, e.n, e.x->>'role', (e.x->>'riderId')::uuid
    FROM pg_catalog.jsonb_array_elements(p_slots) WITH ORDINALITY e(x, n);
  UPDATE public.team_lineups l SET version = v_version + 1, updated_at = pg_catalog.now()
    WHERE l.team_id = p_team_id AND l.squad = p_squad;
  RETURN pg_catalog.jsonb_build_object('version', v_version + 1);
END;
$function$;
REVOKE ALL ON FUNCTION public.save_team_lineup_7880(uuid, text, integer, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_team_lineup_7880(uuid, text, integer, jsonb) TO service_role;

INSERT INTO public.app_config (key, value, description) VALUES ('saved_lineup_7880', '"off"'::jsonb,
  'Stage flag (off|beta|on) for the saved lineup (#7880): a team saves a starting lineup where each spot is a fixed rider or open. Off = the server answers that it is not available and saves nothing. Starts off; the owner flips it.')
ON CONFLICT (key) DO NOTHING;
NOTIFY pgrst, 'reload schema';
COMMIT;
