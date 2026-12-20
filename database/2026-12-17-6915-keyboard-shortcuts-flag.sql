-- #6915 / #9073: tastaturgenveje (trin 1) og kittets overlays på React Aria.
-- `?` åbner oversigten over genveje, `/` sætter fokus i sidens søgefelt, og
-- `G` + bogstav går til en side. Genvejene fyrer aldrig i tekstfelter.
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
  'keyboard_shortcuts_6915',
  '"off"'::jsonb,
  'Stage flag (off|beta|on) for keyboard shortcuts (#6915, #9073): ? opens the shortcut overview, / focuses the page search, G plus a letter goes to a page. Never fires in text fields; single-key shortcuts can be turned off. Display only.'
)
ON CONFLICT (key) DO NOTHING;
