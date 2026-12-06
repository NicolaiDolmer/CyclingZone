-- #9074 (TASTE P22): rytterdatabasen på den fælles TanStack-tabel
-- (@tanstack/react-table + @tanstack/react-virtual), side for side bag flag.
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
  'tanstack_table_9074',
  '"off"'::jsonb,
  'Stage flag (off|beta|on) for the rider database on the shared TanStack table (#9074, TASTE P22): same look, sorting, sticky header and name, keyboard row navigation, column choice saved on the account, virtualised long lists. Display only.'
)
ON CONFLICT (key) DO NOTHING;
