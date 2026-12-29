-- Refs #9895: kaptajnen koerer om sejren i et etapeloebs massespurt, bag en slukket kontakt.
--
-- Additiv og idempotent. Seeder kontakten som "off"; den taender intet.
--   races.captain_bunch_sprint_9895                startstemplet (raceStartStamp.js): et loeb i gang skifter aldrig regel.
--
-- Verificering:
--   SELECT table_name, column_name FROM information_schema.columns
--    WHERE table_schema = 'public' AND column_name = 'captain_bunch_sprint_9895';
--   SELECT key, value FROM public.app_config WHERE key = 'captain_bunch_sprint_9895';
BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.races
  ADD COLUMN IF NOT EXISTS captain_bunch_sprint_9895 boolean;

COMMENT ON COLUMN public.races.captain_bunch_sprint_9895 IS
  '#9895: true = this stage race was bound at its first stage claim to the captain sprint rule (the captain may sprint in a bunch finish when the manager orders it or the stage suits him). NULL = the captain rolls in with the bunch.';

INSERT INTO public.app_config (key, value, description)
VALUES
  (
    'captain_bunch_sprint_9895',
    '"off"'::jsonb,
    'Stage flag (off|on|stop) for #9895: in a stage race that ends in a bunch sprint, the captain sprints when the manager orders it or when the stage suits him, instead of always rolling in with the bunch. A Sprinter on the same team in the sprint comes first. Only s5_profiles_v3 stage races that had not started when the flag was on; stamped per race at the first stage claim. Stop is the owner emergency stop for stamped races. Off = today''s engine, bit-identical. Owner-only flip.'
  )
ON CONFLICT (key) DO NOTHING;

NOTIFY pgrst, 'reload schema';
COMMIT;
