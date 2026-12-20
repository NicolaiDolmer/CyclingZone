-- #9390: an auction with a winner can never fall (owner 16/12).
-- "Det kan ikke være muligt, at starte eller deltage i en auktion, hvis det ikke er
-- muligt i sidste ende at købe rytteren. Det må ikke være en eneste undtagelse, der
-- gør denne fejl mulig".
--
-- Design: docs/superpowers/specs/2026-12-20-9390-auktion-kan-ikke-falde-design.md
--
-- Every rule below is a database invariant for ALL writers, behind one switch:
-- app_config.auction_no_fall_9390 ("on"/true turns it on). Off = every new trigger
-- and branch returns before doing anything, so the migration is inert until the
-- owner flips the switch. The switch is NOT seeded here.
--
--   1. Balance floor: no debit may leave a team below its auction commitment.
--      The winner's own payment is exempt: it is the commitment being paid.
--   2. Fixed expenses wait ("Udgiften venter, til der er penge fri"): a fixed
--      expense that would breach the floor is stored and paid later, oldest first.
--      Pending debt counts as committed money for new bids.
--   3. Rider lock: a rider on an active auction cannot change team, be retired or
--      be deleted, except by moving him to the auction's leader (the settlement).
--   4. Close claim: finalization locks the auction row and freezes its end; a bid
--      that gets the row lock after the end is rejected.
--   5. Autobid seat ("Hvert autobud optager en plads med det samme"): a live autobid
--      reserves a seat like a lead does.
--   4b. Youth seats are counted the same way at bid and at close.
--   6. A transfer-frozen or frozen team cannot open an auction as its bidder
--      (bids and autobids are already refused by the routes).
--
-- Idempotent. Rollback: database/manual/2026-12-20-9390-auction-no-fall-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';

-- ── switch ───────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.auction_no_fall_9390_on()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_catalog'
AS $$
  SELECT coalesce(
    (SELECT value IN ('true'::jsonb, '"on"'::jsonb) FROM public.app_config WHERE key = 'auction_no_fall_9390'),
    false)
$$;
REVOKE ALL ON FUNCTION public.auction_no_fall_9390_on() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auction_no_fall_9390_on() TO service_role;

-- ── 1. auction commitment (the pre-9390 team_market_commitment body) ─────────
CREATE OR REPLACE FUNCTION public.team_auction_commitment_9390(p_team_id uuid, p_exclude_auction_id uuid DEFAULT NULL::uuid)
RETURNS bigint
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_catalog'
AS $$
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
$$;
REVOKE ALL ON FUNCTION public.team_auction_commitment_9390(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.team_auction_commitment_9390(uuid, uuid) TO service_role;

-- ── 2. fixed expenses that wait ──────────────────────────────────────────────
-- data-api-access: {"table":"public.team_deferred_charges_9390","roles":{"anon":[],"authenticated":[],"service_role":["SELECT","INSERT","UPDATE"]},"reason":"Waiting fixed expenses; written by increment_balance_with_audit and settled by the auctions cron"}
CREATE TABLE IF NOT EXISTS public.team_deferred_charges_9390 (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  delta bigint NOT NULL CHECK (delta < 0),
  finance_payload jsonb NOT NULL,
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  settled_at timestamptz,
  settled_outcome text CHECK (settled_outcome IN ('paid', 'already_paid')),
  CONSTRAINT team_deferred_charges_9390_key UNIQUE (idempotency_key)
);
CREATE INDEX IF NOT EXISTS team_deferred_charges_9390_pending
  ON public.team_deferred_charges_9390 (team_id, created_at, id) WHERE settled_at IS NULL;
ALTER TABLE public.team_deferred_charges_9390 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.team_deferred_charges_9390 FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.team_deferred_charges_9390 TO service_role;

CREATE OR REPLACE FUNCTION public.team_deferred_debt_9390(p_team_id uuid)
RETURNS bigint
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_catalog'
AS $$
  SELECT coalesce(-sum(d.delta), 0)::bigint
    FROM public.team_deferred_charges_9390 d
   WHERE d.team_id = p_team_id AND d.settled_at IS NULL
$$;
REVOKE ALL ON FUNCTION public.team_deferred_debt_9390(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.team_deferred_debt_9390(uuid) TO service_role;

-- Money a bid, autobid, start or voluntary purchase may not use: the auction
-- commitment, plus (switch on) the fixed expenses that are waiting.
CREATE OR REPLACE FUNCTION public.team_market_commitment(p_team_id uuid, p_exclude_auction_id uuid DEFAULT NULL::uuid)
RETURNS bigint
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_catalog'
AS $$
  -- Two callers, two questions:
  --  * No auction excluded (spend and debit checks, e.g. the discretionary
  --    guard after the debit): the full debt counts, so a purchase can never
  --    take money a waiting expense is owed.
  --  * One auction excluded (bid checks, before the bid): the debt counts only
  --    up to the slack beyond every reserved ceiling (C_other + E), so a bid or
  --    autobid up to its own reserved E still passes, and a raise above E must
  --    also cover the debt.
  WITH c AS (
    SELECT public.team_auction_commitment_9390(p_team_id, p_exclude_auction_id) AS other,
           public.team_auction_commitment_9390(p_team_id, NULL) AS total
  )
  SELECT c.other + CASE
           WHEN NOT public.auction_no_fall_9390_on() THEN 0
           WHEN p_exclude_auction_id IS NULL THEN public.team_deferred_debt_9390(p_team_id)
           ELSE least(public.team_deferred_debt_9390(p_team_id),
                      greatest(0, coalesce((SELECT balance FROM public.teams WHERE id = p_team_id), 0) - c.total))
         END
    FROM c
$$;

CREATE OR REPLACE FUNCTION public.is_deferrable_charge_9390(p_type text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'pg_catalog'
AS $$
  SELECT p_type = ANY (ARRAY[
    'salary', 'staff_salary', 'travel_staff', 'upkeep', 'facility_upkeep', 'academy_drift',
    'interest', 'squad_violation_fine', 'auto_squad_purchase', 'sponsor_division_correction_clawback'
  ])
$$;

-- increment_balance_with_audit: unchanged, except that a fixed expense which would
-- breach the floor while the team leads or holds autobids is stored instead.
-- Returns the unchanged balance in that case.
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
  v_committed BIGINT;
  v_key TEXT;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_team_id::text, 0));

  v_type := p_finance_payload->>'type';
  -- #9390: "Udgiften venter, til der er penge fri".
  IF p_delta < 0 AND public.is_deferrable_charge_9390(v_type) AND public.auction_no_fall_9390_on() THEN
    v_committed := public.team_auction_commitment_9390(p_team_id, NULL);
    v_key := nullif(p_finance_payload->>'idempotency_key', '');
    -- A new expense also waits while older ones wait, so they are paid in order.
    IF v_committed > 0
       AND (v_key IS NULL OR NOT EXISTS (SELECT 1 FROM finance_transactions f WHERE f.idempotency_key = v_key))
       AND ((SELECT balance FROM teams WHERE id = p_team_id) + p_delta < v_committed
            OR public.team_deferred_debt_9390(p_team_id) > 0) THEN
      INSERT INTO team_deferred_charges_9390(team_id, delta, finance_payload, idempotency_key)
        VALUES (p_team_id, p_delta, p_finance_payload, coalesce(v_key, 'deferred_9390:' || gen_random_uuid()::text))
        ON CONFLICT (idempotency_key) DO NOTHING;
      SELECT balance INTO v_after_balance FROM teams WHERE id = p_team_id;
      IF v_after_balance IS NULL THEN
        RAISE EXCEPTION 'Team % not found', p_team_id USING ERRCODE = 'no_data_found';
      END IF;
      RETURN v_after_balance;
    END IF;
  END IF;

  UPDATE teams
    SET balance = balance + p_delta
    WHERE id = p_team_id
    RETURNING balance - p_delta, balance
    INTO v_before_balance, v_after_balance;

  IF v_after_balance IS NULL THEN
    RAISE EXCEPTION 'Team % not found', p_team_id USING ERRCODE = 'no_data_found';
  END IF;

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

-- Pay waiting expenses, oldest first, each in full. One is paid when the balance
-- after it still covers the auction commitment, or when the team commits nothing.
-- Stops at the first one that cannot be paid, so the order holds.
CREATE OR REPLACE FUNCTION public.settle_deferred_charges_9390(p_team_id uuid)
RETURNS integer
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_catalog'
AS $$
DECLARE
  d public.team_deferred_charges_9390;
  v_committed bigint;
  v_balance bigint;
  v_paid integer := 0;
BEGIN
  IF p_team_id IS NULL THEN RETURN 0; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_team_id::text, 0));
  FOR d IN
    SELECT * FROM public.team_deferred_charges_9390
     WHERE team_id = p_team_id AND settled_at IS NULL
     ORDER BY created_at, id
     FOR UPDATE
  LOOP
    IF EXISTS (SELECT 1 FROM public.finance_transactions f WHERE f.idempotency_key = d.idempotency_key) THEN
      UPDATE public.team_deferred_charges_9390 SET settled_at = clock_timestamp(), settled_outcome = 'already_paid' WHERE id = d.id;
      CONTINUE;
    END IF;
    v_committed := public.team_auction_commitment_9390(p_team_id, NULL);
    SELECT balance INTO v_balance FROM public.teams WHERE id = p_team_id;
    IF v_committed > 0 AND v_balance + d.delta < v_committed THEN
      EXIT;
    END IF;
    UPDATE public.teams SET balance = balance + d.delta WHERE id = p_team_id;
    INSERT INTO public.finance_transactions(
      team_id, type, amount, description,
      season_id, race_id, related_loan_id,
      actor_type, actor_id, source_path, reason_code,
      before_balance, after_balance,
      related_entity_type, related_entity_id, idempotency_key,
      metadata
    ) VALUES (
      p_team_id,
      d.finance_payload->>'type',
      (d.finance_payload->>'amount')::bigint,
      d.finance_payload->>'description',
      NULLIF(d.finance_payload->>'season_id', '')::uuid,
      NULLIF(d.finance_payload->>'race_id', '')::uuid,
      NULLIF(d.finance_payload->>'related_loan_id', '')::uuid,
      d.finance_payload->>'actor_type',
      NULLIF(d.finance_payload->>'actor_id', '')::uuid,
      d.finance_payload->>'source_path',
      d.finance_payload->>'reason_code',
      v_balance,
      v_balance + d.delta,
      d.finance_payload->>'related_entity_type',
      NULLIF(d.finance_payload->>'related_entity_id', '')::uuid,
      d.idempotency_key,
      coalesce(d.finance_payload->'metadata', '{}'::jsonb) || jsonb_build_object('deferred_9390_at', d.created_at)
    );
    UPDATE public.team_deferred_charges_9390 SET settled_at = clock_timestamp(), settled_outcome = 'paid' WHERE id = d.id;
    v_paid := v_paid + 1;
  END LOOP;
  RETURN v_paid;
END;
$$;
REVOKE ALL ON FUNCTION public.settle_deferred_charges_9390(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_deferred_charges_9390(uuid) TO service_role;

-- Settle every team with waiting expenses (auctions cron, every minute).
CREATE OR REPLACE FUNCTION public.settle_all_deferred_charges_9390()
RETURNS integer
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_catalog'
AS $$
DECLARE
  t uuid;
  v_paid integer := 0;
BEGIN
  FOR t IN SELECT DISTINCT team_id FROM public.team_deferred_charges_9390 WHERE settled_at IS NULL ORDER BY team_id LOOP
    v_paid := v_paid + public.settle_deferred_charges_9390(t);
  END LOOP;
  RETURN v_paid;
END;
$$;
REVOKE ALL ON FUNCTION public.settle_all_deferred_charges_9390() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_all_deferred_charges_9390() TO service_role;

-- ── 1. the floor itself, for every audited debit ─────────────────────────────
CREATE OR REPLACE FUNCTION public.balance_floor_9390()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $$
DECLARE
  v_exclude uuid;
  v_committed bigint;
BEGIN
  IF NEW.amount >= 0 OR NEW.team_id IS NULL OR NOT public.auction_no_fall_9390_on() THEN
    RETURN NEW;
  END IF;
  -- Mark the team as audited in this transaction (see teams_unaudited_floor_9390).
  PERFORM set_config('cyclingzone.audited_teams_9390',
    coalesce(current_setting('cyclingzone.audited_teams_9390', true), '') || ',' || NEW.team_id::text, true);
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.team_id::text, 0));
  -- The winner's own payment is the commitment being paid, never a breach of it.
  -- Blocking it would leave the rider with an unpaid winner (the rider moves first).
  IF NEW.reason_code = 'auction_winner_payment' AND NEW.related_entity_type = 'auction' THEN
    RETURN NEW;
  END IF;
  v_committed := public.team_auction_commitment_9390(NEW.team_id, v_exclude);
  IF v_committed > 0 AND coalesce(NEW.after_balance, (SELECT balance FROM public.teams WHERE id = NEW.team_id)) < v_committed THEN
    RAISE EXCEPTION 'market_gate_6181:insufficient_available_balance' USING ERRCODE = 'P0001',
      DETAIL = jsonb_build_object('locked', v_committed, 'type', NEW.type)::text;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.balance_floor_9390() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS balance_floor_9390 ON public.finance_transactions;
CREATE TRIGGER balance_floor_9390 BEFORE INSERT ON public.finance_transactions
  FOR EACH ROW EXECUTE FUNCTION public.balance_floor_9390();

-- A balance decrease without an audited finance row (e.g. a direct update) is
-- checked at commit against the auction commitment.
CREATE OR REPLACE FUNCTION public.teams_unaudited_floor_9390()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $$
DECLARE
  v_committed bigint;
BEGIN
  IF NOT public.auction_no_fall_9390_on() THEN RETURN NULL; END IF;
  IF position(',' || NEW.id::text IN coalesce(current_setting('cyclingzone.audited_teams_9390', true), '')) > 0 THEN
    RETURN NULL;
  END IF;
  v_committed := public.team_auction_commitment_9390(NEW.id, NULL);
  IF v_committed > 0 AND (SELECT balance FROM public.teams WHERE id = NEW.id) < v_committed THEN
    RAISE EXCEPTION 'market_gate_6181:insufficient_available_balance' USING ERRCODE = 'P0001',
      DETAIL = jsonb_build_object('locked', v_committed, 'type', 'direct_update')::text;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.teams_unaudited_floor_9390() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS teams_unaudited_floor_9390 ON public.teams;
CREATE CONSTRAINT TRIGGER teams_unaudited_floor_9390 AFTER UPDATE OF balance ON public.teams
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.balance < OLD.balance)
  EXECUTE FUNCTION public.teams_unaudited_floor_9390();

-- ── 3. rider lock ────────────────────────────────────────────────────────────
-- (its index, auctions_live_rider_9390, is built CONCURRENTLY after COMMIT)

CREATE OR REPLACE FUNCTION public.rider_auction_lock_9390()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $$
DECLARE
  a record;
BEGIN
  IF NOT public.auction_no_fall_9390_on() THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  FOR a IN
    SELECT id, current_bidder_id FROM public.auctions
     WHERE rider_id = OLD.id AND status IN ('active', 'extended')
  LOOP
    -- The settlement moves the rider to the leader. Nothing else may move him.
    IF TG_OP = 'UPDATE' AND a.current_bidder_id IS NOT NULL AND NEW.is_retired IS NOT TRUE
       AND (NEW.team_id = a.current_bidder_id OR NEW.pending_team_id = a.current_bidder_id) THEN
      CONTINUE;
    END IF;
    RAISE EXCEPTION 'rider_on_auction_9390: rider % is on auction %', OLD.id, a.id
      USING ERRCODE = 'P0001';
  END LOOP;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.rider_auction_lock_9390() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS rider_auction_lock_9390 ON public.riders;
CREATE TRIGGER rider_auction_lock_9390 BEFORE UPDATE OF team_id, pending_team_id, is_retired ON public.riders
  FOR EACH ROW WHEN (OLD.team_id IS DISTINCT FROM NEW.team_id
                     OR OLD.pending_team_id IS DISTINCT FROM NEW.pending_team_id
                     OR OLD.is_retired IS DISTINCT FROM NEW.is_retired)
  EXECUTE FUNCTION public.rider_auction_lock_9390();
DROP TRIGGER IF EXISTS rider_auction_lock_delete_9390 ON public.riders;
CREATE TRIGGER rider_auction_lock_delete_9390 BEFORE DELETE ON public.riders
  FOR EACH ROW EXECUTE FUNCTION public.rider_auction_lock_9390();

-- ── 4. close claim ───────────────────────────────────────────────────────────
-- Locks the auction row (waits for a bid in flight), freezes its end at the
-- current clock and returns the state. A bid that gets the row lock afterwards
-- is rejected by auction_bid_clock_9390.
CREATE OR REPLACE FUNCTION public.claim_auction_finalization_9390(p_auction_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_catalog'
AS $$
DECLARE
  a public.auctions;
BEGIN
  SELECT * INTO a FROM public.auctions WHERE id = p_auction_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('claimed', false, 'status', NULL);
  END IF;
  IF a.status NOT IN ('active', 'extended') THEN
    RETURN jsonb_build_object('claimed', false, 'status', a.status);
  END IF;
  IF a.calculated_end IS NULL OR a.calculated_end > clock_timestamp() THEN
    UPDATE public.auctions SET calculated_end = clock_timestamp() WHERE id = p_auction_id;
  END IF;
  -- The seat the lead held, so the close places the rider where the bid counted him.
  RETURN jsonb_build_object('claimed', true, 'status', a.status,
    'reservation_squad', public.auction_effective_reservation_squad_8034(a.id));
END;
$$;
REVOKE ALL ON FUNCTION public.claim_auction_finalization_9390(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_auction_finalization_9390(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.auction_bid_clock_9390()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $$
DECLARE
  v_end timestamptz;
  v_status text;
BEGIN
  IF NOT public.auction_no_fall_9390_on() THEN RETURN NEW; END IF;
  SELECT calculated_end, status INTO v_end, v_status FROM public.auctions WHERE id = NEW.auction_id FOR UPDATE;
  IF v_status IS NULL OR v_status NOT IN ('active', 'extended') THEN
    RAISE EXCEPTION 'auction_not_active (status=%)', v_status USING ERRCODE = 'P0001';
  END IF;
  IF clock_timestamp() >= v_end THEN
    RAISE EXCEPTION 'auction_expired_at_insert (clock=% calculated_end=%)', clock_timestamp(), v_end
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.auction_bid_clock_9390() FROM PUBLIC, anon, authenticated;
-- "zz" so it runs after the money gate has taken the row lock.
DROP TRIGGER IF EXISTS zz_auction_bid_clock_9390 ON public.auction_bids;
CREATE TRIGGER zz_auction_bid_clock_9390 BEFORE INSERT ON public.auction_bids
  FOR EACH ROW EXECUTE FUNCTION public.auction_bid_clock_9390();

-- ── 4b. one youth count for bid and close ────────────────────────────────────
-- The close (count_team_squad_members) also counts an academy rider whose move
-- into the youth squad waits for a stage race (is_academy, squad still 'senior').
-- The bid did not, so a youth seat could be sold twice. With the switch on, the
-- bid counts the same way. Off = the old count.
CREATE OR REPLACE FUNCTION public.youth_squad_occupied_9390(p_team uuid, p_squad text)
RETURNS integer
LANGUAGE sql
STABLE
SET search_path TO ''
AS $$
  SELECT count(*)::integer FROM public.riders r
  WHERE (r.team_id = p_team OR r.pending_team_id = p_team)
    AND r.is_retired IS NOT TRUE
    AND (coalesce(r.squad, 'senior') = p_squad
      OR (p_squad <> 'senior' AND r.is_academy IS TRUE AND r.squad = 'senior'
          AND public.auction_no_fall_9390_on()));
$$;
REVOKE ALL ON FUNCTION public.youth_squad_occupied_9390(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.youth_squad_occupied_9390(uuid, text) TO service_role;

-- Prod bodies (read 20/12), only the youth count changed.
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
    occupied := public.youth_squad_occupied_9390(NEW.current_bidder_id, destination);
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
    AND public.youth_squad_occupied_9390(p_team, s.squad)
        + public.auction_reserved_places_8034(p_team, s.squad, p_exclude_auction) < 30
    AND (SELECT count(*) FROM public.riders r
         WHERE (r.team_id = p_team OR r.pending_team_id = p_team) AND r.is_retired IS NOT TRUE)
        + public.auction_reserved_places_8034(p_team, NULL, p_exclude_auction) < 60,
    false)
  FROM (SELECT public.auction_market_youth_squad_9158(p_rider) AS squad) s;
$function$;

-- ── 5. autobid seat ──────────────────────────────────────────────────────────
ALTER TABLE public.auction_proxy_bids ADD COLUMN IF NOT EXISTS reservation_squad text;

-- A lead holds its seat as before. With the switch on, a live autobid that does
-- not lead also holds one, in the squad stored on the autobid. An autobid is live
-- while its ceiling can still win (at least the current price, ties included).
CREATE OR REPLACE FUNCTION public.auction_reserved_places_8034(p_team uuid, p_squad text DEFAULT NULL::text, p_exclude_auction uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  SELECT (
    SELECT count(*)::integer
    FROM public.auctions a
    WHERE a.current_bidder_id = p_team
      AND a.status IN ('active', 'extended')
      AND a.id IS DISTINCT FROM p_exclude_auction
      AND (p_squad IS NULL OR public.auction_effective_reservation_squad_8034(a.id) = p_squad)
      AND NOT EXISTS (
        SELECT 1 FROM public.riders r
        WHERE r.id = a.rider_id AND (r.team_id = p_team OR r.pending_team_id = p_team)
      )
  ) + CASE WHEN NOT public.auction_no_fall_9390_on() THEN 0 ELSE (
    SELECT count(*)::integer
    FROM public.auction_proxy_bids p
    JOIN public.auctions a ON a.id = p.auction_id
    WHERE p.team_id = p_team
      AND p.max_amount > 0
      AND p.max_amount >= coalesce(a.current_price, 0)
      AND a.current_bidder_id IS DISTINCT FROM p_team
      AND a.status IN ('active', 'extended')
      AND a.id IS DISTINCT FROM p_exclude_auction
      AND (p_squad IS NULL OR coalesce(p.reservation_squad, 'senior') = p_squad)
      AND NOT EXISTS (
        SELECT 1 FROM public.riders r
        WHERE r.id = a.rider_id AND (r.team_id = p_team OR r.pending_team_id = p_team)
      )
  ) END;
$function$;

-- Runs after the money gate. A new autobid (or one raised from 0) of a team that
-- does not lead must find a seat, chosen like a lead's (#8034/#9158): senior, else
-- the rider's own youth squad. A raised or lowered live autobid keeps its seat.
CREATE OR REPLACE FUNCTION public.proxy_seat_gate_9390()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $$
DECLARE
  a public.auctions;
  destination text;
  occupied integer;
BEGIN
  IF NOT public.auction_no_fall_9390_on() THEN RETURN NEW; END IF;
  IF coalesce(NEW.max_amount, 0) <= 0 THEN
    NEW.reservation_squad := NULL;
    RETURN NEW;
  END IF;
  -- An upsert on an existing autobid: the UPDATE branch decides.
  IF TG_OP = 'INSERT' AND EXISTS (
    SELECT 1 FROM public.auction_proxy_bids p
     WHERE p.auction_id = NEW.auction_id AND p.team_id = NEW.team_id
  ) THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.teams t
    WHERE t.id = NEW.team_id AND NOT coalesce(t.is_ai, false) AND NOT coalesce(t.is_bank, false)
  ) THEN
    RETURN NEW;
  END IF;
  SELECT * INTO a FROM public.auctions WHERE id = NEW.auction_id;
  IF NOT FOUND OR a.status NOT IN ('active', 'extended') THEN
    NEW.reservation_squad := CASE WHEN TG_OP = 'UPDATE' THEN OLD.reservation_squad END;
    RETURN NEW;
  END IF;
  -- The leader's autobid holds the seat the lead holds, so losing the lead for a
  -- moment cannot move it to another squad.
  IF a.current_bidder_id = NEW.team_id THEN
    NEW.reservation_squad := coalesce(CASE WHEN TG_OP = 'UPDATE' THEN OLD.reservation_squad END,
                                      public.auction_effective_reservation_squad_8034(a.id));
    RETURN NEW;
  END IF;
  -- A live autobid (its old ceiling could still win) keeps its seat when raised or lowered.
  IF TG_OP = 'UPDATE' AND NEW.team_id = OLD.team_id AND NEW.auction_id = OLD.auction_id
     AND coalesce(OLD.max_amount, 0) > 0 AND OLD.max_amount >= coalesce(a.current_price, 0) THEN
    NEW.reservation_squad := OLD.reservation_squad;
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.team_id::text, 0));
  IF (SELECT count(*) FROM public.riders r
      WHERE (r.team_id = NEW.team_id OR r.pending_team_id = NEW.team_id) AND r.is_retired IS NOT TRUE)
     + public.auction_reserved_places_8034(NEW.team_id, NULL, a.id) >= 60 THEN
    RAISE EXCEPTION 'market_gate_6181:club_roster_full' USING ERRCODE = 'P0001';
  END IF;
  destination := 'senior';
  SELECT count(*) INTO occupied FROM public.riders r
  WHERE (r.team_id = NEW.team_id OR r.pending_team_id = NEW.team_id)
    AND coalesce(r.squad, 'senior') = destination AND r.is_retired IS NOT TRUE;
  IF occupied + public.auction_reserved_places_8034(NEW.team_id, destination, a.id) >= 30 THEN
    IF coalesce(a.is_youth, false) THEN
      destination := coalesce(public.auction_youth_squad_8034(a.rider_id), 'junior');
    ELSE
      destination := public.auction_market_youth_squad_9158(a.rider_id);
      IF destination IS NULL THEN
        RAISE EXCEPTION 'market_gate_6181:squad_full' USING ERRCODE = 'P0001';
      END IF;
    END IF;
    occupied := public.youth_squad_occupied_9390(NEW.team_id, destination);
    IF occupied + public.auction_reserved_places_8034(NEW.team_id, destination, a.id) >= 30 THEN
      RAISE EXCEPTION 'market_gate_6181:squad_full' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  NEW.reservation_squad := destination;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.proxy_seat_gate_9390() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_market_commitment_6181_proxy_zz_9390 ON public.auction_proxy_bids;
CREATE TRIGGER trg_market_commitment_6181_proxy_zz_9390 BEFORE INSERT OR UPDATE OF max_amount, team_id, auction_id
  ON public.auction_proxy_bids
  FOR EACH ROW EXECUTE FUNCTION public.proxy_seat_gate_9390();

-- ── 6. frozen team cannot open an auction as its bidder ──────────────────────
CREATE OR REPLACE FUNCTION public.auction_start_frozen_gate_9390()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $$
BEGIN
  IF NEW.current_bidder_id IS NULL OR NOT public.auction_no_fall_9390_on() THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM public.teams t WHERE t.id = NEW.current_bidder_id
             AND (coalesce(t.transfer_frozen, false) OR coalesce(t.is_frozen, false))) THEN
    RAISE EXCEPTION 'team_transfer_frozen_9390' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.auction_start_frozen_gate_9390() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS a_auction_start_frozen_gate_9390 ON public.auctions;
CREATE TRIGGER a_auction_start_frozen_gate_9390 BEFORE INSERT ON public.auctions
  FOR EACH ROW WHEN (NEW.status IN ('active', 'extended'))
  EXECUTE FUNCTION public.auction_start_frozen_gate_9390();

COMMIT;

-- ── 3b. index for the rider lock, built without locking auctions ─────────────
-- Outside the transaction: lint-migration-locks requires CONCURRENTLY. The lock
-- works without it (it only speeds the lookup). An interrupted build leaves an
-- invalid index with the same name; only that is dropped so a rerun builds it.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS idx
    JOIN pg_catalog.pg_class AS index_class ON index_class.oid = idx.indexrelid
    WHERE index_class.relnamespace = 'public'::regnamespace
      AND index_class.relname = 'auctions_live_rider_9390'
      AND NOT idx.indisvalid
  ) THEN
    DROP INDEX IF EXISTS public.auctions_live_rider_9390;
  END IF;
END $$;

CREATE INDEX CONCURRENTLY IF NOT EXISTS auctions_live_rider_9390
  ON public.auctions (rider_id) WHERE status IN ('active', 'extended');
