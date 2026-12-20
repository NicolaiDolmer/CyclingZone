-- #9514: sæsonskiftets beskeder bliver til højst tre i Indbakken og som push.
--
-- Startstadiet er `off`: ingen spiller ser en ændring, når migrationen er applied.
-- Ejeren flytter kontakten fra admin-fladen (off | beta | on).
--
-- Kun visning og push-tekst. Beskederne i databasen, skiftet, penge og
-- kontrakter er uændrede.
--
-- Idempotent (ON CONFLICT DO NOTHING): kan replayes uden at overskrive et
-- stadie ejeren allerede har flyttet.

INSERT INTO public.app_config (key, value, description)
VALUES (
  'season_digest_9514',
  '"off"'::jsonb,
  'Stage flag (off|beta|on) for the season change in at most three messages (#9514): what happened, the board waiting for an answer, and squads short of riders. Inbox display and push text only.'
)
ON CONFLICT (key) DO NOTHING;
