-- #9230 Een prognose: typerne gemmes i samme raekke som det store tal (ejer 17/12).
--
-- ADDITIV + IDEMPOTENT. Ingen eksisterende data aendres.
--
-- 1) rider_prognosis_trend.types - prognosen pr. ryttertype fra samme beregning som `value`,
--    { "<type>": heltal }. `value` er altid den hoejeste type; baggrundskoerslen skriver dem
--    sammen og efterproever raekkerne efter hver fuld koersel. NULL = raekke fra en aeldre
--    beregning; saa vises ingen typeliste, foer koerslen har skrevet raekken igen.
--
-- 2) prognosis_trend_state - hvilken beregning den seneste fulde koersel brugte, og dens to
--    maalinger af, hvor meget en rytters egen fart kan baere. Server-only som foer.
--
-- INTET APPLY FOER MERGE (#2642): auto-migrate.yml koerer filen efter merge. Koden taaler, at
-- kolonnerne mangler i minutterne imellem.
--
-- ROLLBACK (foerst naar den tidligere kode koerer igen):
--   ALTER TABLE public.rider_prognosis_trend DROP COLUMN IF EXISTS types;
--   ALTER TABLE public.prognosis_trend_state DROP COLUMN IF EXISTS model_version,
--     DROP COLUMN IF EXISTS prior_dates, DROP COLUMN IF EXISTS carry_per_date;
--
-- Refs #9230.

BEGIN;

ALTER TABLE public.rider_prognosis_trend
  ADD COLUMN IF NOT EXISTS types jsonb CHECK (types IS NULL OR jsonb_typeof(types) = 'object');

COMMENT ON COLUMN public.rider_prognosis_trend.types IS
  '#9230 Forecast per rider type from the same calculation as value: { "<type>": integer }. value is always the highest type. NULL = row from an older calculation.';

ALTER TABLE public.prognosis_trend_state
  ADD COLUMN IF NOT EXISTS model_version text,
  ADD COLUMN IF NOT EXISTS prior_dates double precision CHECK (prior_dates IS NULL OR prior_dates > 0),
  ADD COLUMN IF NOT EXISTS carry_per_date double precision CHECK (carry_per_date IS NULL OR (carry_per_date > 0 AND carry_per_date <= 1));

COMMIT;

NOTIFY pgrst, 'reload schema';
