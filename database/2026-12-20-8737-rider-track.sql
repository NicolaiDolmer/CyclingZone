-- #8737 trin 1: positionssporet for hver rytter (race_stage_timelines.rider_track).
-- Design: docs/superpowers/specs/2026-12-20-rider-track-8737-design.md
--
-- Ny nullable jsonb-kolonne paa den eksisterende tidslinje-raekke: motorens egne graense-
-- tilstande (hver rytters gruppe og hul + frontens tid ved hver segmentgraense). Samme RLS
-- og samme idempotente delete-then-insert som events (raceRunner.persistStageTimelines).
-- Eksisterende raekker faar NULL og roeres ikke. Kolonnen laeses aldrig af eksisterende
-- endpoints (de vaelger kolonner eksplicit).
--
-- app_config rider_track_8737 oprettes 'off'. Kun 'on' skriver sporet. Kontakten aendrer
-- aldrig et resultat. ON CONFLICT DO NOTHING: overskriver aldrig et stadie ejeren har flyttet.
-- Additiv og idempotent; ingen tal her (hard rule 17).
--
-- Verificering:
--   SELECT column_name, data_type, is_nullable FROM information_schema.columns
--    WHERE table_schema = 'public' AND table_name = 'race_stage_timelines' AND column_name = 'rider_track';
--   SELECT key, value FROM public.app_config WHERE key = 'rider_track_8737';

SET lock_timeout = '3s';

ALTER TABLE public.race_stage_timelines
  ADD COLUMN IF NOT EXISTS rider_track jsonb;

COMMENT ON COLUMN public.race_stage_timelines.rider_track IS
  '#8737: every rider''s group and gap plus the front''s race time at each engine segment boundary (backend/lib/riderTrack8737.ts, version 1). Observation only, never changes a result. NULL = no track (flag off, time trial, or stage before the flag).';

INSERT INTO public.app_config (key, value, description)
VALUES
  (
    'rider_track_8737',
    '"off"'::jsonb,
    'Stage flag (off|on) for #8737: store each rider''s position track next to the stage timeline (race_stage_timelines.rider_track), for the 2.5D tracker. Observation only: results are bit-identical on and off. Owner-only flip.'
  )
ON CONFLICT (key) DO NOTHING;
