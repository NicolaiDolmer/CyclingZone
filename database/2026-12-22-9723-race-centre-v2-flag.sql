-- #9723: det nye Løbscenter bag sin egen kontakt.
--
-- Startstadiet er `off`: ingen spiller ser en ændring, når migrationen er applied.
-- Ejeren flytter kontakten fra admin-fladen (off | beta | on).
--
-- Rent visning: kontakten læses af GET /api/feature-flags. Motoren læser den ikke.
--
-- De valgte divisioner kræver INGEN databaseændring: user_ui_prefs.prefs er jsonb,
-- og nøglen race_centre_divisions står i serverens allowlist (backend/lib/userUiPrefs.js).
--
-- ADDITIV OG IDEMPOTENT (ON CONFLICT DO NOTHING): kan køres igen uden at overskrive
-- et stadie, ejeren allerede har flyttet.
--
-- Verificering (én række, "off"):
--   SELECT key, value FROM public.app_config WHERE key = 'race_centre_v2_9723';

INSERT INTO public.app_config (key, value, description)
VALUES (
  'race_centre_v2_9723',
  '"off"'::jsonb,
  'Stage flag (off|beta|on) for the new Race Centre (#9723): the live race first with route profile and groups, the rest of the team''s day on one line each, and followed divisions saved on the account. Display only.'
)
ON CONFLICT (key) DO NOTHING;
