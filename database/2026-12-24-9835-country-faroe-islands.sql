-- #9835: Færøerne i landetabellen, så en færøsk rytter kan blive kontinentmester som alle andre
-- europæere (championTitles7824.js slår kontinentet op her). De øvrige lande på den nye liste står der allerede.
--
-- ADDITIV: én række, ingen eksisterende ændres. Tallene er de samme som Islands.
-- Fortrydelse: DELETE FROM public.countries WHERE iso2 = 'FO';
-- Verificér efter apply: SELECT iso2, name_en, continent FROM public.countries WHERE iso2 = 'FO';
INSERT INTO public.countries (iso2, name_en, name_da, ioc_code, continent, birth_weight, talent_ceiling, reputation, reputation_seed)
VALUES ('FO', 'Faroe Islands', 'Færøerne', 'FRO', 'Europe', 14, 0.98, 50, 50)
ON CONFLICT (iso2) DO NOTHING;
