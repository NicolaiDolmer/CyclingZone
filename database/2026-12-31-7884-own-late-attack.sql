-- Refs #7884: ryttere, der selv angriber sent i et etapeloeb, bag en slukket kontakt.
--
-- Additiv og idempotent. Seeder kontakten som "off"; den taender intet.
--   races.own_late_attack_7884           startstemplet (raceStartStamp.js): et loeb i gang skifter aldrig regel.
-- Managerens valg "Bliv i feltet" er et felt i race_team_orders.riders (jsonb) og kraever ingen kolonne.
--
-- Verificering:
--   SELECT table_name, column_name FROM information_schema.columns
--    WHERE table_schema = 'public' AND column_name = 'own_late_attack_7884';
--   SELECT key, value FROM public.app_config WHERE key = 'own_late_attack_7884';
BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.races
  ADD COLUMN IF NOT EXISTS own_late_attack_7884 boolean;

COMMENT ON COLUMN public.races.own_late_attack_7884 IS
  '#7884: true = this race was bound at its first stage claim to the own-late-attack rule (a rider can attack late on his own unless the manager told him to stay in the bunch). NULL = the rule does not exist in this race.';

INSERT INTO public.app_config (key, value, description)
VALUES
  (
    'own_late_attack_7884',
    '"off"'::jsonb,
    'Stage flag (off|on|stop) for #7884: a rider can attack late in a stage on his own, and a manager can tell him to stay in the bunch. Only s5_profiles_v3 stage races that had not started when the flag was on; stamped per race at the first stage claim. The tactics page shows the choice only in races that follow the rule. Stop is the owner emergency stop for stamped races. Off = today''s engine, bit-identical. Owner-only flip.'
  )
ON CONFLICT (key) DO NOTHING;

NOTIFY pgrst, 'reload schema';
COMMIT;
