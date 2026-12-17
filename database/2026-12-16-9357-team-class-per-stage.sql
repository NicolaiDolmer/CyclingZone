-- #9357: det samlede holdklassement i etapeloeb efter UCI 2.6.016 (de tre bedste tider paa hver
-- etape, lagt sammen). Kontakten rammer kun etapeloeb, der STARTER efter taending. Samme moenster
-- som #7733/#8828 (raceStartStamp.js): stemplet saettes ved loebets foerste etape-claim, og senere
-- etaper laeser det.
--
-- ADDITIV OG IDEMPOTENT. Ingen eksisterende raekke aendres, intet slettes. Koerte loeb og loeb i
-- gang roeres ikke; omregning af koerte loeb er et saerskilt, ejer-godkendt skridt.
--
-- races.team_class_per_stage_9357 (boolean, nullable): saettes til true ved loebets FOERSTE
-- etape-claim, naar kontakten er taendt (teamClassPerStage9357Flag.resolveTeamClassPerStage9357).
-- NULL = loebet koerer den hidtidige regel (holdets tre bedste samlede tider). Et loeb der allerede
-- var startet, faar aldrig stemplet.
--
-- app_config team_class_per_stage_9357 oprettes 'off'. Kun 'on' taender ("beta" taeller som
-- slukket: kontakten aendrer loebsresultater). 'stop' er ejerens noedstop for stemplede loeb.
-- ON CONFLICT DO NOTHING: overskriver aldrig et stadie ejeren har flyttet.
--
-- Verificering:
--   SELECT column_name FROM information_schema.columns
--    WHERE table_schema = 'public' AND table_name = 'races' AND column_name = 'team_class_per_stage_9357';
--   SELECT key, value FROM public.app_config WHERE key = 'team_class_per_stage_9357';

SET lock_timeout = '3s';

ALTER TABLE public.races
  ADD COLUMN IF NOT EXISTS team_class_per_stage_9357 boolean;

COMMENT ON COLUMN public.races.team_class_per_stage_9357 IS
  '#9357: true = this stage race was bound at its first stage claim to the UCI 2.6.016 team classification (sum of the team''s three best times on each stage). NULL = the previous rule (the team''s three best overall times).';

INSERT INTO public.app_config (key, value, description)
VALUES
  (
    'team_class_per_stage_9357',
    '"off"'::jsonb,
    'Stage flag (off|on|stop) for #9357: the overall team classification in stage races follows UCI 2.6.016 (the team''s three best times on each stage, added up, without bonus seconds). Only stage races that had not started when the flag was on; stamped per race at the first stage claim, so a race in progress never changes rule. Stop is the owner emergency stop for stamped races. Off = today''s rule, bit-identical. Owner-only flip.'
  )
ON CONFLICT (key) DO NOTHING;
