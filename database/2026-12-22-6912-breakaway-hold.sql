-- Refs #6912: udbrudsreglerne paa bjergetaper, bag en slukket kontakt.
--
-- Additiv og idempotent. Seeder kontakten som "off"; den taender intet.
--   races.breakaway_hold_6912                      startstemplet (raceStartStamp.js): et loeb i gang skifter aldrig regel.
--
-- Verificering:
--   SELECT table_name, column_name FROM information_schema.columns
--    WHERE table_schema = 'public' AND column_name = 'breakaway_hold_6912';
--   SELECT key, value FROM public.app_config WHERE key = 'breakaway_hold_6912';
BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.races
  ADD COLUMN IF NOT EXISTS breakaway_hold_6912 boolean;

COMMENT ON COLUMN public.races.breakaway_hold_6912 IS
  '#6912: true = this race was bound at its first stage claim to the mountain breakaway rules (one team holds the distance to a harmless breakaway, the captain keeps his last helper, a team without an order judges the chase). NULL = the race runs without them.';

INSERT INTO public.app_config (key, value, description)
VALUES
  (
    'breakaway_hold_6912',
    '"off"'::jsonb,
    'Stage flag (off|on|stop) for #6912: breakaway rules on mountain stages. One team holds the distance to a harmless breakaway, the captain keeps his last helper, and a team without an order judges whether to chase. A manager order is never overruled. Only s5_profiles_v3 races that had not started when the flag was on; stamped per race at the first stage claim. Stop is the owner emergency stop for stamped races. Off = today''s engine, bit-identical. Owner-only flip.'
  )
ON CONFLICT (key) DO NOTHING;

NOTIFY pgrst, 'reload schema';
COMMIT;
