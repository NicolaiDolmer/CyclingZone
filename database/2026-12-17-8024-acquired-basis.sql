-- #8024 · Købt rytter: købet bevarer holdets viden (ejer 30/11 regel B, justeret 7/12).
--
-- 1) rider_potential_estimates.acquired_basis: hvad holdet vidste, da det købte
--    rytteren. Kun til måling (hvor mange køb var scoutet i forvejen); kolonnen
--    læses aldrig af visningen og forlader aldrig serveren (tabellen er server-only).
--      bought_scouted    holdet havde mindst ét kig før købet
--      bought_unscouted  købet var holdets første viden (ét kigs viden fra dag 1)
--      NULL              ikke et køb efter tændingen (akademi, oprykning, admin-flyt,
--                        sæsonskifte, køb før tændingen, andres ryttere)
-- 2) Kontakten app_config.bought_keeps_knowledge_8024 = {"mode":"off","from":null}.
--    Ejeren tænder ved at sætte mode "on" og from til tændingstidspunktet (ISO med
--    tidszone). Kun køb fra og med `from` rammes: ingen bagudvirkning.
--
-- ADDITIV OG IDEMPOTENT. Tabellens størrelse er ukendt, så intet her læser eller
-- skriver dens rækker:
--   - ADD COLUMN uden DEFAULT og uden NOT NULL ændrer kun kataloget (ingen omskrivning).
--   - CHECK tilføjes NOT VALID: nye og ændrede rækker tjekkes, de gamle scannes ikke.
--     Den valideres ikke her; alle gamle rækker er NULL og opfylder den.
--   - Ingen UPDATE, intet indeks, ingen backfill.
-- De to ALTER TABLE tager tabellens lås i et øjeblik (det kan DDL ikke undgå).
-- lock_timeout gør, at filen hellere fejler og køres igen, end at den stiller sig
-- i kø foran spillernes læsninger (#6342).
--
-- Rækkefølge ved tænding: denne fil skal være kørt, FØR kontakten sættes til "on".
-- Koden tåler det omvendte (målingen springes over med en advarsel), men så mangler tallene.
--
-- APPLY IKKE her: auto-migrate.yml applier post-merge (#2642); Claude post-verificerer.
-- Post-verify:
--   SELECT column_name, is_nullable, column_default FROM information_schema.columns
--    WHERE table_schema = 'public' AND table_name = 'rider_potential_estimates' AND column_name = 'acquired_basis';
--   SELECT conname, convalidated FROM pg_constraint WHERE conname = 'rider_potential_estimates_acquired_basis_check';
--   SELECT value FROM public.app_config WHERE key = 'bought_keeps_knowledge_8024';

BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.rider_potential_estimates ADD COLUMN IF NOT EXISTS acquired_basis text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.rider_potential_estimates'::regclass
      AND conname = 'rider_potential_estimates_acquired_basis_check'
  ) THEN
    ALTER TABLE public.rider_potential_estimates
      ADD CONSTRAINT rider_potential_estimates_acquired_basis_check
      CHECK (acquired_basis IS NULL OR acquired_basis IN ('bought_scouted', 'bought_unscouted')) NOT VALID;
  END IF;
END $$;

COMMENT ON COLUMN public.rider_potential_estimates.acquired_basis IS
  '#8024: what the team knew when it bought the rider (bought_scouted | bought_unscouted). NULL = not a purchase after the switch was turned on. Measurement only, server-only.';

INSERT INTO public.app_config(key, value, description)
  VALUES ('bought_keeps_knowledge_8024', '{"mode":"off","from":null}'::jsonb,
          '#8024 Købt rytter: købet bevarer holdets viden, og egne ryttere kan ikke scoutes. mode off|on; from = tændingstidspunkt (ISO), kun køb derefter rammes')
  ON CONFLICT (key) DO NOTHING;

COMMIT;
