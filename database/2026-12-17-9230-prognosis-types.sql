-- #9230 Een prognose: typerne gemmes i samme raekke som det store tal (ejer 17/12).
--
-- ADDITIV + IDEMPOTENT. Ingen eksisterende data aendres.
--
-- 1) rider_prognosis_trend.types - prognosen pr. ryttertype fra samme beregning som `value`,
--    { "<type>": heltal }. `value` er altid den hoejeste type; baggrundskoerslen skriver dem
--    sammen og efterproever raekkerne efter hver fuld koersel. NULL = raekke fra en aeldre
--    beregning; saa vises ingen typeliste, foer koerslen har skrevet raekken igen.
--
--    rider_prognosis_trend.career_dates - antal traeningsdage bag prognosen, paa alle hold.
--    0 = prognosen bygger alene paa normal traening, og det siger teksten.
--
-- 2) prognosis_trend_state - hvilken beregning den seneste fulde koersel brugte, og dens
--    maaling af, hvor meget en rytters egen fart kan baere (persistence). Server-only som foer.
--
-- INTET APPLY FOER MERGE (#2642): auto-migrate.yml koerer filen efter merge. Koden taaler, at
-- kolonnerne mangler i minutterne imellem.
--
-- ROLLBACK (foerst naar den tidligere kode koerer igen):
--   ALTER TABLE public.rider_prognosis_trend DROP COLUMN IF EXISTS types,
--     DROP COLUMN IF EXISTS career_dates;
--   ALTER TABLE public.prognosis_trend_state DROP COLUMN IF EXISTS model_version,
--     DROP COLUMN IF EXISTS persistence;
--
-- Refs #9230.

BEGIN;

SET LOCAL lock_timeout = '3s';

ALTER TABLE public.rider_prognosis_trend
  ADD COLUMN IF NOT EXISTS types jsonb CHECK (types IS NULL OR jsonb_typeof(types) = 'object'),
  ADD COLUMN IF NOT EXISTS career_dates smallint CHECK (career_dates IS NULL OR career_dates >= 0);

COMMENT ON COLUMN public.rider_prognosis_trend.types IS
  '#9230 Forecast per rider type from the same calculation as value: { "<type>": integer }. value is always the highest type. NULL = row from an older calculation.';

COMMENT ON COLUMN public.rider_prognosis_trend.career_dates IS
  '#9230 Training dates behind the forecast, across all teams. 0 = based on normal training only. NULL = row from an older calculation.';

ALTER TABLE public.prognosis_trend_state
  ADD COLUMN IF NOT EXISTS model_version text,
  ADD COLUMN IF NOT EXISTS persistence jsonb CHECK (persistence IS NULL OR jsonb_typeof(persistence) = 'object');

COMMIT;

NOTIFY pgrst, 'reload schema';
