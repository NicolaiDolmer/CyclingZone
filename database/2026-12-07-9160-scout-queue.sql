-- #9160 · Kø til talentspejdere (ejer 4/12 + 6/12): "næste ledige spejder tager
-- næste opgave". Spilleren kan lægge opgaver (missioner og enkelt-rytter-
-- undersøgelser) i kø, når alle spejdere er optaget. Når en spejder bliver ledig,
-- starter backend den forreste opgave gennem den eksisterende start-sti
-- (startMission/startTargetAssignment), så kapacitet, betaling og guards er de
-- samme som i dag. Rejsepengene trækkes først, når opgaven starter.
--
-- 1) scout_queue: én række pr. ventende opgave, ordnet efter position pr. hold.
--    Kun backend (service_role) læser og skriver; RLS er slået til uden policies,
--    så anon/authenticated intet ser.
-- 2) Kontakten app_config.scout_queue_9160 (off|on), seedet "off".
--
-- Idempotent: CREATE TABLE/INDEX IF NOT EXISTS, CREATE OR REPLACE FUNCTION,
-- constraint bag pg_constraint-tjek og ON CONFLICT DO NOTHING.
-- Intet eksisterende slettes eller omskrives.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- data-api-access: {"table":"public.scout_queue","roles":{"anon":[],"authenticated":[],"service_role":["SELECT","INSERT","UPDATE","DELETE"]},"reason":"Server-only scout queue; the backend reads and writes it through /api/scouting, clients never touch it directly"}
CREATE TABLE IF NOT EXISTS public.scout_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('target', 'mission')),
  rider_id uuid NULL REFERENCES public.riders(id) ON DELETE CASCADE,
  mission_criteria jsonb NULL,
  position integer NOT NULL,
  -- 'funds' når holdet mangler penge til opgaven; den bliver stående, og næste opgave startes (ejer 7/12).
  waiting_reason text NULL CHECK (waiting_reason IS NULL OR waiting_reason IN ('funds')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'target' AND rider_id IS NOT NULL) OR (kind = 'mission' AND mission_criteria IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS scout_queue_team_position_idx ON public.scout_queue (team_id, position);

-- Opus-dom 7/12 (fund 2): samme rytter kan kun stå i holdets kø én gang, og to
-- opgaver kan aldrig dele plads. Pladsen tjekkes ved commit (DEFERRABLE), så en
-- flytning eller en tilbagelægning kan skubbe flere rækker i ét kald.
CREATE UNIQUE INDEX IF NOT EXISTS scout_queue_team_rider_uq
  ON public.scout_queue (team_id, rider_id) WHERE kind = 'target';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'scout_queue_team_position_uq') THEN
    ALTER TABLE public.scout_queue
      ADD CONSTRAINT scout_queue_team_position_uq UNIQUE (team_id, position) DEFERRABLE INITIALLY DEFERRED;
  END IF;
END $$;

-- Opus-dom 7/12 (fund 1+3): kun én kø-kørsel pr. hold ad gangen. En kørsel tager
-- holdets "lease" (udløber af sig selv, hvis processen dør), og hver opgave
-- fjernes fra køen (DELETE ... RETURNING), FØR den startes. To faner eller
-- GET + sweep kan derfor aldrig starte samme opgave to gange eller starte to
-- opgaver på samme ledige spejder.
-- data-api-access: {"table":"public.scout_queue_lease","roles":{"anon":[],"authenticated":[],"service_role":["SELECT","INSERT","UPDATE","DELETE"]},"reason":"Server-only per-team lease for queue promotion; only the backend takes and releases it"}
CREATE TABLE IF NOT EXISTS public.scout_queue_lease (
  team_id uuid PRIMARY KEY REFERENCES public.teams(id) ON DELETE CASCADE,
  until timestamptz NOT NULL,
  -- Kun kørslen med dette token må slippe lease'en (Opus-dom runde 2, fund 3).
  token uuid NOT NULL
);
ALTER TABLE public.scout_queue_lease ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.scout_queue_lease FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.scout_queue_lease TO service_role;

-- Tag holdets lease i p_seconds med kalderens token. Sand kun for den ene kalder, der fik den.
CREATE OR REPLACE FUNCTION public.scout_queue_try_lease(p_team uuid, p_seconds integer, p_token uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_catalog AS $$
DECLARE v_got boolean := false;
BEGIN
  INSERT INTO public.scout_queue_lease (team_id, until, token)
    VALUES (p_team, now() + make_interval(secs => p_seconds), p_token)
  ON CONFLICT (team_id) DO UPDATE SET until = EXCLUDED.until, token = EXCLUDED.token
    WHERE public.scout_queue_lease.until < now()
  RETURNING true INTO v_got;
  RETURN coalesce(v_got, false);
END $$;

-- Læg en opgave bagerst. Loft, dublet og plads afgøres under holdets lås.
CREATE OR REPLACE FUNCTION public.scout_queue_enqueue(p_team uuid, p_kind text, p_rider uuid, p_criteria jsonb, p_max integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_catalog AS $$
DECLARE v_count integer; v_pos integer; v_row public.scout_queue;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('scout_queue:' || p_team::text, 0));
  SELECT count(*), coalesce(max(position), 0) INTO v_count, v_pos FROM public.scout_queue WHERE team_id = p_team;
  IF v_count >= p_max THEN
    RETURN jsonb_build_object('ok', false, 'error', 'queue_full', 'queueMax', p_max);
  END IF;
  IF p_kind = 'target' AND EXISTS (
    SELECT 1 FROM public.scout_queue WHERE team_id = p_team AND kind = 'target' AND rider_id = p_rider
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_queued');
  END IF;
  INSERT INTO public.scout_queue (team_id, kind, rider_id, mission_criteria, position)
    VALUES (p_team, p_kind, CASE WHEN p_kind = 'target' THEN p_rider END, CASE WHEN p_kind = 'mission' THEN p_criteria END, v_pos + 1)
    RETURNING * INTO v_row;
  RETURN jsonb_build_object('ok', true, 'item', to_jsonb(v_row));
END $$;

-- Læg en opgave, der ikke kunne starte, tilbage på sin plads (samme id). Er
-- pladsen taget i mellemtiden, rykkes resten én ned. Står opgaven (samme id)
-- eller samme rytter allerede i køen, sker intet. Ingen ON CONFLICT: Postgres
-- tillader ikke den deferrable plads-regel som arbiter (Opus-dom runde 2, fund 1).
CREATE OR REPLACE FUNCTION public.scout_queue_requeue(p_item jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_catalog AS $$
DECLARE
  v_team uuid := (p_item->>'team_id')::uuid;
  v_pos integer := (p_item->>'position')::integer;
  v_id uuid := (p_item->>'id')::uuid;
  v_kind text := p_item->>'kind';
  v_rider uuid := (p_item->>'rider_id')::uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('scout_queue:' || v_team::text, 0));
  IF EXISTS (SELECT 1 FROM public.scout_queue WHERE id = v_id)
     OR (v_kind = 'target' AND EXISTS (
       SELECT 1 FROM public.scout_queue WHERE team_id = v_team AND kind = 'target' AND rider_id = v_rider)) THEN
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM public.scout_queue WHERE team_id = v_team AND position = v_pos) THEN
    UPDATE public.scout_queue SET position = position + 1 WHERE team_id = v_team AND position >= v_pos;
  END IF;
  INSERT INTO public.scout_queue (id, team_id, kind, rider_id, mission_criteria, position, waiting_reason, created_at)
    VALUES (v_id, v_team, v_kind, v_rider, p_item->'mission_criteria', v_pos,
            p_item->>'waiting_reason', coalesce((p_item->>'created_at')::timestamptz, now()));
  RETURN true;
END $$;

-- Byt plads med naboen ('up' = tættere på forrest) i én transaktion.
CREATE OR REPLACE FUNCTION public.scout_queue_move(p_team uuid, p_id uuid, p_dir text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_catalog AS $$
DECLARE v_me public.scout_queue; v_other public.scout_queue;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('scout_queue:' || p_team::text, 0));
  SELECT * INTO v_me FROM public.scout_queue WHERE id = p_id AND team_id = p_team;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'not_found'); END IF;
  IF p_dir = 'up' THEN
    SELECT * INTO v_other FROM public.scout_queue WHERE team_id = p_team AND position < v_me.position ORDER BY position DESC LIMIT 1;
  ELSE
    SELECT * INTO v_other FROM public.scout_queue WHERE team_id = p_team AND position > v_me.position ORDER BY position ASC LIMIT 1;
  END IF;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', true, 'unchanged', true); END IF;
  UPDATE public.scout_queue SET position = CASE WHEN id = v_me.id THEN v_other.position ELSE v_me.position END, waiting_reason = NULL
    WHERE id IN (v_me.id, v_other.id);
  RETURN jsonb_build_object('ok', true);
END $$;

REVOKE ALL ON FUNCTION public.scout_queue_try_lease(uuid, integer, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.scout_queue_enqueue(uuid, text, uuid, jsonb, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.scout_queue_requeue(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.scout_queue_move(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.scout_queue_try_lease(uuid, integer, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.scout_queue_enqueue(uuid, text, uuid, jsonb, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.scout_queue_requeue(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.scout_queue_move(uuid, uuid, text) TO service_role;

ALTER TABLE public.scout_queue ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.scout_queue FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.scout_queue TO service_role;

INSERT INTO public.app_config(key, value, description)
  VALUES ('scout_queue_9160', '"off"'::jsonb,
          '#9160 Kø til talentspejdere: næste ledige spejder tager næste opgave (off|on)')
  ON CONFLICT (key) DO NOTHING;

COMMIT;
