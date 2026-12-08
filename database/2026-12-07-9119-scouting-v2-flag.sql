-- #9119: talentspejder v2 (faner Jobs/Reports, én rapporttabel, mission-sheet).
--
-- Startstadiet er `off`: ingen spiller ser en ændring, når migrationen er applied.
-- Ejeren flytter flaget fra admin-fladen (off | beta | on).
--
-- Rent visning: flaget læses af GET /api/feature-flags. Motoren læser det ikke.
--
-- Idempotent (ON CONFLICT DO NOTHING): kan replayes uden at overskrive et
-- stadie ejeren allerede har flyttet.

INSERT INTO public.app_config (key, value, description)
VALUES (
  'scouting_v2_9119',
  '"off"'::jsonb,
  'Stage flag (off|beta|on) for scouting v2 (#9119): Jobs and Reports tabs, one reports table and the mission sheet. Display only.'
)
ON CONFLICT (key) DO NOTHING;
