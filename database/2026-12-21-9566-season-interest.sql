-- #9566. A retry needs the original charge, even if the outstanding interest
-- includes earlier seasons or has since been reduced by a repayment.
-- No backfill: the previous individual charge is not known for older rows.
BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER TABLE public.loans ADD COLUMN IF NOT EXISTS last_interest_amount bigint;
COMMENT ON COLUMN public.loans.last_interest_amount IS
  'Amount booked with last_interest_season_id. NULL means unknown, not zero.';
ALTER TABLE public.teams ADD COLUMN IF NOT EXISTS debt_breach_was_frozen boolean;
COMMENT ON COLUMN public.teams.debt_breach_was_frozen IS
  'Freeze state before the marked breach. Preserves the original notice on retry.';
COMMIT;
