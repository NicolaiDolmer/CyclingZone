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
-- Idempotent: CREATE TABLE/INDEX IF NOT EXISTS og ON CONFLICT DO NOTHING.
-- Intet eksisterende slettes eller omskrives.
BEGIN;
SET LOCAL lock_timeout = '5s';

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

ALTER TABLE public.scout_queue ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.scout_queue FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.scout_queue TO service_role;

INSERT INTO public.app_config(key, value, description)
  VALUES ('scout_queue_9160', '"off"'::jsonb,
          '#9160 Kø til talentspejdere: næste ledige spejder tager næste opgave (off|on)')
  ON CONFLICT (key) DO NOTHING;

COMMIT;
