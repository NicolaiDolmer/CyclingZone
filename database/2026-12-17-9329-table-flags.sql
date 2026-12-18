-- #9329: hver tabel får sin egen kontakt til den færdige fælles tabel, i stedet for
-- den fælles tanstack_table_9074. Beta får hver tabel én dag før alle.
--
-- Startstadiet er `off` for dem alle: ingen spiller ser en ændring, når migrationen
-- er applied. Ejeren flytter hver kontakt fra admin-fladen (off | beta | on).
--
-- Rent visning: kontakterne læses af GET /api/feature-flags. Motoren læser dem ikke.
-- tanstack_table_9074 røres ikke og virker som før, hvor tabellens egen kontakt er off.
--
-- Kolonnevalget (#9466) kræver INGEN databaseændring: user_ui_prefs.prefs er jsonb,
-- og de nye nøgler står i serverens allowlist (backend/lib/tableRegistry.js).
--
-- ADDITIV OG IDEMPOTENT (ON CONFLICT DO NOTHING): kan køres igen uden at overskrive
-- et stadie, ejeren allerede har flyttet.
--
-- Verificering (ni rækker, alle "off"):
--   SELECT key, value FROM public.app_config WHERE key LIKE 'table\_%\_9329' ORDER BY key;

INSERT INTO public.app_config (key, value, description)
VALUES
  (
    'table_rider_database_9329',
    '"off"'::jsonb,
    'Stage flag (off|beta|on) for the rider database on the finished shared table (#9329): move, show and hide columns saved on the account, 33 px rows, header and scrollbar always visible. Display only.'
  ),
  (
    'table_team_9329',
    '"off"'::jsonb,
    'Stage flag (off|beta|on) for the My team squad table on the finished shared table (#9329): move, show and hide columns saved on the account, 33 px rows, header and scrollbar always visible. Display only.'
  ),
  (
    'table_auctions_9329',
    '"off"'::jsonb,
    'Stage flag (off|beta|on) for the auctions table on the finished shared table (#9329): move, show and hide columns saved on the account, 33 px rows, header and scrollbar always visible. Display only.'
  ),
  (
    'table_transfers_9329',
    '"off"'::jsonb,
    'Stage flag (off|beta|on) for the transfers table on the finished shared table (#9329): move, show and hide columns saved on the account, 33 px rows, header and scrollbar always visible. Display only.'
  ),
  (
    'table_rider_rankings_9329',
    '"off"'::jsonb,
    'Stage flag (off|beta|on) for the rider rankings table on the finished shared table (#9329): move, show and hide columns saved on the account, 33 px rows, header and scrollbar always visible. Display only.'
  ),
  (
    'table_watchlist_9329',
    '"off"'::jsonb,
    'Stage flag (off|beta|on) for the watchlist table on the finished shared table (#9329): move, show and hide columns saved on the account, 33 px rows, header and scrollbar always visible. Display only.'
  ),
  (
    'table_team_profile_9329',
    '"off"'::jsonb,
    'Stage flag (off|beta|on) for the team profile squad table on the finished shared table (#9329): move, show and hide columns saved on the account, 33 px rows, header and scrollbar always visible. Display only.'
  ),
  (
    'table_standings_9329',
    '"off"'::jsonb,
    'Stage flag (off|beta|on) for the standings table on the finished shared table (#9329): move, show and hide columns saved on the account, 33 px rows, header and scrollbar always visible. Display only.'
  ),
  (
    'table_global_rank_9329',
    '"off"'::jsonb,
    'Stage flag (off|beta|on) for the global rank table on the finished shared table (#9329): move, show and hide columns saved on the account, 33 px rows, header and scrollbar always visible. Display only.'
  )
ON CONFLICT (key) DO NOTHING;
