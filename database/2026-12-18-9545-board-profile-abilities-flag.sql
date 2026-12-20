-- #9545: kontakten board_profile_abilities_9545 får sin række i app_config, seedet "off".
--
-- Koden (backend/lib/boardProfileAbilities9545.js) læser allerede kontakten, og en manglende
-- række betyder slukket. Rækken gør den slukkede tilstand eksplicit og synlig i admin, så
-- ejeren kan tænde den uden manuel INSERT. Ingen ændring af adfærd: kun den eksakte værdi
-- "on" tænder.
--
-- Additiv og idempotent (INSERT ... ON CONFLICT DO NOTHING): en eksisterende værdi overskrives
-- aldrig. Køres post-merge af auto-migrate (#2642); kan køres igen. Tænding er ejer-only, efter
-- ejeren har set før/efter på 10 rigtige hold og før sæsonskiftet 26/12.

INSERT INTO public.app_config (key, value, description)
VALUES (
  'board_profile_abilities_9545',
  '"off"'::jsonb,
  'Switch for the board team profile (#9545): the specialization profile and the U25 goal read the 1-99 abilities, converted back to the old stat scale, instead of stat_* (which newer riders lack and counted as 0). Only the exact value on turns it on. off = stat_* as before. Owner-only flip.'
)
ON CONFLICT (key) DO NOTHING;
