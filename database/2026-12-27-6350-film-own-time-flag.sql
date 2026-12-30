-- #6350: løbsfilmens meldinger kommer, når gruppen selv er fremme, og en gruppe, loggen
-- ikke har målt, får ingen afstand. Rækken manglede, så kontakten kunne ikke flyttes fra
-- admin-fladen.
--
-- Startstadiet er `off`: ingen spiller ser en ændring, når migrationen er applied.
-- Ejeren flytter flaget fra admin-fladen (off | beta | on), efter preview.
--
-- Rent visning: flaget læses af GET /api/feature-flags. Motoren læser det ikke, og
-- løbsloggen ændres ikke.
--
-- Idempotent (ON CONFLICT DO NOTHING): kan replayes uden at overskrive et
-- stadie ejeren allerede har flyttet.
--
-- POST-VERIFY (read-only): SELECT value FROM public.app_config WHERE key = 'film_own_time_6350';  -- "off"
-- Rollback: DELETE FROM public.app_config WHERE key = 'film_own_time_6350';
--
-- Refs #6350

INSERT INTO public.app_config (key, value, description)
VALUES (
  'film_own_time_6350',
  '"off"'::jsonb,
  'Stage flag (off|beta|on) for the race film on each group''s own time (#6350): a message appears when that group reaches the place, says why your riders lost time, and a group the race log has not timed shows no gap. Display only.'
)
ON CONFLICT (key) DO NOTHING;
