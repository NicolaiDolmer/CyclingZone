-- #9173 + #8026: et tryk på I dag for en rytter med sit eget ugeprogram gælder i dag og kun i dag.
-- Ejerens svar 16/12 på #9173 ("A: gælder kun i dag"). Dommer-scenarier:
-- docs/audits/9173-i-dag-vinder-i-dag-dommer-scenarier.md.
--
-- ADDITIV OG IDEMPOTENT. To kolonner uden krav på training_day_overrides (#8592). Ingen
-- eksisterende række ændres, intet slettes, ingen backfill. Køres post-merge af auto-migrate
-- (#2642). Backend læser og skriver uden kolonnerne, indtil de findes (et par minutter).
--
-- 1. effort: dagens indsats (Let, Mellem, Hård). null = passets eget niveau, præcis som før.
--    Er `session` = 'program', har spilleren kun valgt indsatsen, og programmets egne pas køres på
--    det niveau (ID-3). Ældre kode kender ikke 'program' og lader programmet køre (rul tilbage-sikkert).
-- 2. training_before_rest: den træning, spilleren havde valgt for i dag, før han valgte Hvile. Så
--    giver Sprint, Hvile og Hård samme dag Sprint på Hård (ID-6). Kun sat, når `session` = 'rest'.
--
-- Adgangen er uændret (#8819, DO-13): spilleren kan kun læse eget holds rækker, og kun service-role
-- skriver. Tabellens rettigheder gælder også nye kolonner.

-- #6342: fail fast instead of queueing behind live traffic. Safe to re-trigger.
SET lock_timeout = '3s';

ALTER TABLE public.training_day_overrides
  ADD COLUMN IF NOT EXISTS effort text
  CHECK (effort IS NULL OR effort IN ('easy','normal','hard'));

ALTER TABLE public.training_day_overrides
  ADD COLUMN IF NOT EXISTS training_before_rest text;

COMMENT ON COLUMN public.training_day_overrides.effort IS
  'Dagens indsats (#9173): easy, normal eller hard. null = passets eget niveau. Med session = program er kun indsatsen valgt.';
COMMENT ON COLUMN public.training_day_overrides.training_before_rest IS
  'Træningen valgt for datoen, før spilleren valgte Hvile (#9173, ID-6). null ellers.';
