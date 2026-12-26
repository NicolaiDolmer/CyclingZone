-- Refs #5574: "Hvis kaptajnen er sat" for en hjaelper, bag en slukket kontakt.
--
-- Additiv og idempotent. Seeder kontakten som "off"; den taender intet.
--   races.helper_if_captain_dropped_5574           startstemplet (raceStartStamp.js): et loeb i gang skifter aldrig regel.
-- Selve ordren er et felt i race_team_orders.riders (jsonb) og kraever ingen kolonne.
--
-- Verificering:
--   SELECT table_name, column_name FROM information_schema.columns
--    WHERE table_schema = 'public' AND column_name = 'helper_if_captain_dropped_5574';
--   SELECT key, value FROM public.app_config WHERE key = 'helper_if_captain_dropped_5574';
BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.races
  ADD COLUMN IF NOT EXISTS helper_if_captain_dropped_5574 boolean;

COMMENT ON COLUMN public.races.helper_if_captain_dropped_5574 IS
  '#5574: true = this race was bound at its first stage claim to the if-the-captain-is-dropped order (a helper rides his own race once the captain is dropped, when the manager asked for it). NULL = the order does not exist in this race.';

INSERT INTO public.app_config (key, value, description)
VALUES
  (
    'helper_if_captain_dropped_5574',
    '"off"'::jsonb,
    'Stage flag (off|on|stop) for #5574: a manager can tell a helper to ride his own race if the captain is dropped. When the captain is dropped the helper stops working for the team, and he follows his plan again if the captain comes back. Only s5_profiles_v3 races that had not started when the flag was on; stamped per race at the first stage claim. The tactics page shows the choice only in races that follow the rule. Stop is the owner emergency stop for stamped races. Off = today''s engine, bit-identical. Owner-only flip.'
  )
ON CONFLICT (key) DO NOTHING;

NOTIFY pgrst, 'reload schema';
COMMIT;
