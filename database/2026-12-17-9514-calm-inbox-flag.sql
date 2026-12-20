-- #9514: ens beskeder samles til én linje i Indbakken.
--
-- Startstadiet er `off`: ingen spiller ser en ændring, når migrationen er applied.
-- Ejeren flytter kontakten fra admin-fladen (off | beta | on).
--
-- Rent visning: kontakten læses af GET /api/feature-flags. Beskederne i databasen
-- er uændrede; de samles først, når listen vises.
--
-- Idempotent (ON CONFLICT DO NOTHING): kan replayes uden at overskrive et
-- stadie ejeren allerede har flyttet.

INSERT INTO public.app_config (key, value, description)
VALUES (
  'calm_inbox_9514',
  '"off"'::jsonb,
  'Stage flag (off|beta|on) for grouping alike messages in the inbox (#9514): academy signings within an hour of each other become one line, with every rider in the details. Display only.'
)
ON CONFLICT (key) DO NOTHING;
