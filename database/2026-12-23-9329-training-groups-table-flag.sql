-- #9253/#9329: Træning > Grupper får sin egen kontakt til den fælles tabel.
--
-- Startstadiet er `off`: ingen spiller ser en ændring, når migrationen er applied.
-- Ejeren flytter kontakten fra admin-fladen (off | beta | on). Rent visning; motoren læser den ikke.
--
-- ADDITIV OG IDEMPOTENT (ON CONFLICT DO NOTHING): kan køres igen uden at overskrive et stadie,
-- ejeren allerede har flyttet.
--
-- Verificering (én række, "off"):
--   SELECT key, value FROM public.app_config WHERE key = 'table_training_groups_9329';

INSERT INTO public.app_config (key, value, description)
VALUES
  (
    'table_training_groups_9329',
    '"off"'::jsonb,
    'Stage flag (off|beta|on) for the training groups table on the finished shared table (#9253, #9329): one table with the groups as rows, flags, sortable columns and an add button that always works. Display only.'
  )
ON CONFLICT (key) DO NOTHING;
