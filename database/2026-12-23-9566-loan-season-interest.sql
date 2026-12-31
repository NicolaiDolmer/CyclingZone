-- #9566 · Den rente, lånet fik lagt på i last_interest_season_id.
-- Gældsloftet måles uden sæsonens egen rente. Køres sæsonstarten igen efter et stop,
-- er renten allerede lagt på, og beløbet skal kunne læses her.
-- Additiv og idempotent. Lægges på efter merge (auto-migrate, #2642).
-- PR #9666 bygger videre på samme kolonne med samme kommentar.
BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER TABLE public.loans ADD COLUMN IF NOT EXISTS last_interest_amount bigint;
COMMENT ON COLUMN public.loans.last_interest_amount IS
  'Amount booked with last_interest_season_id. NULL means unknown, not zero.';
COMMIT;
