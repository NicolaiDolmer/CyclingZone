-- #9670: debt and emergency-loan history are not account suspensions.
-- Keep #9390's existing trigger, scope, ACL and independent account guard.
-- Committed funds and squad limits are checked by the other market triggers.
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.auction_start_frozen_gate_9390()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $$
BEGIN
  IF NEW.current_bidder_id IS NULL OR NOT public.auction_no_fall_9390_on() THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM public.teams t WHERE t.id = NEW.current_bidder_id
             AND coalesce(t.is_frozen, false)) THEN
    RAISE EXCEPTION 'team_transfer_frozen_9390' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.auction_start_frozen_gate_9390() FROM PUBLIC, anon, authenticated;
COMMIT;
