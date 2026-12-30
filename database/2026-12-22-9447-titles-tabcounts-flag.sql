-- #9447 (ejer 22/12, fælles valg 6 og 8): sidens titel er samme ord som i menuen,
-- og en fane viser kun et tal, når noget venter på spilleren (eller der er et loft).
--
-- Startstadiet er `off`: ingen spiller ser en ændring, når migrationen er applied.
-- Ejeren flytter flaget fra admin-fladen (off | beta | on), beta-testere først.
--
-- Rent visning: flaget læses af GET /api/feature-flags. Motoren læser det ikke.
--
-- Idempotent (ON CONFLICT DO NOTHING): kan replayes uden at overskrive et
-- stadie ejeren allerede har flyttet.

INSERT INTO public.app_config (key, value, description)
VALUES (
  'titles_tabcounts_9447',
  '"off"'::jsonb,
  'Stage flag (off|beta|on) for #9447: page titles use the same word as the menu, and a tab shows a number only when something is waiting for the manager (or there is a cap). Display only.'
)
ON CONFLICT (key) DO NOTHING;
