-- #9447 (ejer 22/12, Fælles 5): tomme sider viser rigtigt indhold, spilleren kan
-- bruge; hvor det ikke passer, én rolig linje med grå knap (ingen stiplet boks og
-- intet ikon). Først på Ønskeliste, Transfers og rytterdatabasen.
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
  'empty_states_9447',
  '"off"'::jsonb,
  'Stage flag (off|beta|on) for the new empty pages (#9447): an empty page shows real content the player can use, otherwise one calm line with a secondary button. Display only.'
)
ON CONFLICT (key) DO NOTHING;
