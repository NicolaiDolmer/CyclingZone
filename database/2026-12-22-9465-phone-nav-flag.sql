-- #9465: telefonens navigation, trin 1. Fem knapper i bunden (Dashboard, Indbakke,
-- Mit Hold, Planlægning, Menu), ingen topbjælke, og en menu nedefra med alle
-- punkter fra computeren.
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
  'phone_nav_9465',
  '"off"'::jsonb,
  'Stage flag (off|beta|on) for the phone navigation, step 1 (#9465): five buttons in the bottom bar, no top bar, and a menu that opens from the bottom with every item from the computer menu. Display only.'
)
ON CONFLICT (key) DO NOTHING;
