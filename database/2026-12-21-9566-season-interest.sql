-- #9566. A retry needs the original charge, even if the outstanding interest
-- includes earlier seasons or has since been reduced by a repayment.
-- No backfill: the previous individual charge is not known for older rows.
SET lock_timeout = '3s';
ALTER TABLE public.loans ADD COLUMN IF NOT EXISTS last_interest_amount bigint;
COMMENT ON COLUMN public.loans.last_interest_amount IS
  'Amount booked with last_interest_season_id. NULL means unknown, not zero.';
