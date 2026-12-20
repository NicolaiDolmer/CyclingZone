-- #9390 rollback: restores the five prod bodies read 20/12 and removes the new
-- triggers and functions. team_deferred_charges_9390 is KEPT (rule 38: nothing is
-- deleted without an archive); settle or archive any pending rows first:
--   SELECT * FROM public.team_deferred_charges_9390 WHERE settled_at IS NULL;
-- MANUAL ONLY: lives outside the auto-migrate glob.
BEGIN;
SET LOCAL lock_timeout = '3s';
DROP TRIGGER IF EXISTS balance_floor_9390 ON public.finance_transactions;
DROP TRIGGER IF EXISTS teams_unaudited_floor_9390 ON public.teams;
DROP TRIGGER IF EXISTS rider_auction_lock_9390 ON public.riders;
DROP TRIGGER IF EXISTS rider_auction_lock_delete_9390 ON public.riders;
DROP TRIGGER IF EXISTS zz_auction_bid_clock_9390 ON public.auction_bids;
DROP TRIGGER IF EXISTS trg_market_commitment_6181_proxy_zz_9390 ON public.auction_proxy_bids;
DROP TRIGGER IF EXISTS a_auction_start_frozen_gate_9390 ON public.auctions;

CREATE OR REPLACE FUNCTION public.increment_balance_with_audit(p_team_id uuid, p_delta bigint, p_finance_payload jsonb)
 RETURNS bigint
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_before_balance BIGINT;
  v_after_balance BIGINT;
  v_type TEXT;
  v_amount BIGINT;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_team_id::text, 0));

  UPDATE teams
    SET balance = balance + p_delta
    WHERE id = p_team_id
    RETURNING balance - p_delta, balance
    INTO v_before_balance, v_after_balance;

  IF v_after_balance IS NULL THEN
    RAISE EXCEPTION 'Team % not found', p_team_id USING ERRCODE = 'no_data_found';
  END IF;

  v_type := p_finance_payload->>'type';
  v_amount := (p_finance_payload->>'amount')::BIGINT;

  IF v_type IS NULL THEN
    RAISE EXCEPTION 'finance_payload.type er påkrævet';
  END IF;
  IF v_amount IS NULL THEN
    RAISE EXCEPTION 'finance_payload.amount er påkrævet';
  END IF;

  INSERT INTO finance_transactions(
    team_id, type, amount, description,
    season_id, race_id, related_loan_id,
    actor_type, actor_id, source_path, reason_code,
    before_balance, after_balance,
    related_entity_type, related_entity_id, idempotency_key,
    metadata
  ) VALUES (
    p_team_id,
    v_type,
    v_amount,
    p_finance_payload->>'description',
    NULLIF(p_finance_payload->>'season_id', '')::UUID,
    NULLIF(p_finance_payload->>'race_id', '')::UUID,
    NULLIF(p_finance_payload->>'related_loan_id', '')::UUID,
    p_finance_payload->>'actor_type',
    NULLIF(p_finance_payload->>'actor_id', '')::UUID,
    p_finance_payload->>'source_path',
    p_finance_payload->>'reason_code',
    v_before_balance,
    v_after_balance,
    p_finance_payload->>'related_entity_type',
    NULLIF(p_finance_payload->>'related_entity_id', '')::UUID,
    p_finance_payload->>'idempotency_key',
    p_finance_payload->'metadata'
  );

  RETURN v_after_balance;
END;
$function$;

CREATE OR REPLACE FUNCTION public.team_market_commitment(p_team_id uuid, p_exclude_auction_id uuid DEFAULT NULL::uuid)
 RETURNS bigint
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  SELECT coalesce(sum(
           CASE WHEN a.current_bidder_id = p_team_id
                THEN greatest(coalesce(a.current_price, 0), coalesce(p.max_amount, 0))
                ELSE coalesce(p.max_amount, 0)
           END), 0)::bigint
    FROM public.auctions a
    LEFT JOIN public.auction_proxy_bids p ON p.auction_id = a.id AND p.team_id = p_team_id
   WHERE a.status IN ('active', 'extended')
     AND (a.current_bidder_id = p_team_id OR p.team_id IS NOT NULL)
     AND (p_exclude_auction_id IS NULL OR a.id <> p_exclude_auction_id)
$function$;

CREATE OR REPLACE FUNCTION public.auction_reserved_places_8034(p_team uuid, p_squad text DEFAULT NULL::text, p_exclude_auction uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  SELECT count(*)::integer
  FROM public.auctions a
  WHERE a.current_bidder_id = p_team
    AND a.status IN ('active', 'extended')
    AND a.id IS DISTINCT FROM p_exclude_auction
    AND (p_squad IS NULL OR public.auction_effective_reservation_squad_8034(a.id) = p_squad)
    AND NOT EXISTS (
      SELECT 1 FROM public.riders r
      WHERE r.id = a.rider_id AND (r.team_id = p_team OR r.pending_team_id = p_team)
    );
$function$;

CREATE OR REPLACE FUNCTION public.enforce_club_opening_bid_cap_8034()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  destination text;
  occupied integer;
  is_opening boolean := TG_OP = 'INSERT';
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.current_bidder_id IS NOT DISTINCT FROM NEW.current_bidder_id
     AND OLD.status IN ('active', 'extended') THEN
    NEW.reservation_squad := OLD.reservation_squad;
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.teams t
    WHERE t.id = NEW.current_bidder_id AND NOT coalesce(t.is_ai, false) AND NOT coalesce(t.is_bank, false)
  ) THEN
    -- #9158: an AI or bank lead never inherits a human's youth reservation.
    NEW.reservation_squad := NULL;
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.current_bidder_id::text, 0));
  IF (
    SELECT count(*) FROM public.riders r
    WHERE (r.team_id = NEW.current_bidder_id OR r.pending_team_id = NEW.current_bidder_id)
      AND r.is_retired IS NOT TRUE
  ) + public.auction_reserved_places_8034(NEW.current_bidder_id, NULL, NEW.id) >= 60 THEN
    IF is_opening THEN
      RAISE EXCEPTION USING MESSAGE = 'club_roster_full', ERRCODE = '23514', DETAIL = NEW.current_bidder_id::text;
    END IF;
    RAISE EXCEPTION 'market_gate_6181:club_roster_full' USING ERRCODE = 'P0001';
  END IF;

  destination := 'senior';
  SELECT count(*) INTO occupied FROM public.riders r
  WHERE (r.team_id = NEW.current_bidder_id OR r.pending_team_id = NEW.current_bidder_id)
    AND coalesce(r.squad, 'senior') = destination AND r.is_retired IS NOT TRUE;
  IF occupied + public.auction_reserved_places_8034(NEW.current_bidder_id, destination, NEW.id) >= 30 THEN
    IF coalesce(NEW.is_youth, false) THEN
      destination := coalesce(public.auction_youth_squad_8034(NEW.rider_id), 'junior');
    ELSE
      destination := public.auction_market_youth_squad_9158(NEW.rider_id);
      IF destination IS NULL THEN
        RAISE EXCEPTION 'market_gate_6181:squad_full' USING ERRCODE = 'P0001';
      END IF;
    END IF;
    SELECT count(*) INTO occupied FROM public.riders r
    WHERE (r.team_id = NEW.current_bidder_id OR r.pending_team_id = NEW.current_bidder_id)
      AND coalesce(r.squad, 'senior') = destination AND r.is_retired IS NOT TRUE;
    IF occupied + public.auction_reserved_places_8034(NEW.current_bidder_id, destination, NEW.id) >= 30 THEN
      RAISE EXCEPTION 'market_gate_6181:squad_full' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  NEW.reservation_squad := destination;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.market_youth_seat_available_9158(p_team uuid, p_rider uuid, p_exclude_auction uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT coalesce(
    s.squad IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.teams t
      WHERE t.id = p_team AND NOT coalesce(t.is_ai, false) AND NOT coalesce(t.is_bank, false)
    )
    AND (SELECT count(*) FROM public.riders r
         WHERE (r.team_id = p_team OR r.pending_team_id = p_team)
           AND coalesce(r.squad, 'senior') = s.squad AND r.is_retired IS NOT TRUE)
        + public.auction_reserved_places_8034(p_team, s.squad, p_exclude_auction) < 30
    AND (SELECT count(*) FROM public.riders r
         WHERE (r.team_id = p_team OR r.pending_team_id = p_team) AND r.is_retired IS NOT TRUE)
        + public.auction_reserved_places_8034(p_team, NULL, p_exclude_auction) < 60,
    false)
  FROM (SELECT public.auction_market_youth_squad_9158(p_rider) AS squad) s;
$function$;

DROP FUNCTION IF EXISTS public.balance_floor_9390();
DROP FUNCTION IF EXISTS public.teams_unaudited_floor_9390();
DROP FUNCTION IF EXISTS public.rider_auction_lock_9390();
DROP FUNCTION IF EXISTS public.auction_bid_clock_9390();
DROP FUNCTION IF EXISTS public.proxy_seat_gate_9390();
DROP FUNCTION IF EXISTS public.auction_start_frozen_gate_9390();
DROP FUNCTION IF EXISTS public.claim_auction_finalization_9390(uuid);
DROP FUNCTION IF EXISTS public.settle_all_deferred_charges_9390();
DROP FUNCTION IF EXISTS public.settle_deferred_charges_9390(uuid);
DROP FUNCTION IF EXISTS public.youth_squad_occupied_9390(uuid, text);
DROP FUNCTION IF EXISTS public.team_auction_commitment_9390(uuid, uuid);
DROP FUNCTION IF EXISTS public.team_deferred_debt_9390(uuid);
DROP FUNCTION IF EXISTS public.is_deferrable_charge_9390(text);
DROP FUNCTION IF EXISTS public.auction_no_fall_9390_on();
COMMIT;
