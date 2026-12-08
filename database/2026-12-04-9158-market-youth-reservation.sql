-- #9158: a young rider on the normal market follows the same senior-first rule
-- as a youth auction (#2701, owner 19/7). A lead reserves a senior seat when
-- the senior squad has one; when it does not, the lead reserves a seat in the
-- rider's own youth squad (U23 or junior by season age) instead of refusing
-- the bid. A rider with season age 23+ has no youth squad and still needs a
-- senior seat. Squad caps stay 30/30/30 and the club cap stays 60 (#8034).
--
-- Before this, every normal-market lead reserved a senior seat. A club with
-- 23 seniors leading 7 auctions on free juniors was blocked on the 8th bid
-- although its junior squad had room.
--
-- Idempotent. Rollback: re-run the two 8034 function bodies from
-- 2026-11-24-8034-club-roster-cap.sql and the three #6181/#2176 bodies
-- (market_bid_issue_6181, market_bid_issue_scoped_2176,
-- market_commitment_6181_start_gate) from 2026-11-10-2176-transfer-payment-
-- beta-scope.sql (identical to prod 4/12), replace the auto-accept new_check
-- with old_check (see the last block) in the same pg_get_functiondef loop, then
-- DROP the *_9158 functions.
BEGIN;
SET LOCAL lock_timeout = '3s';

-- Youth squad for a normal-market rider, NULL when his season age is above
-- the U23 age limit or unknown. Uses the same acquisition season as
-- auction_youth_squad_8034, including the gap after a completed season.
CREATE OR REPLACE FUNCTION public.auction_market_youth_squad_9158(p_rider uuid)
RETURNS text
LANGUAGE sql STABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN r.birthdate IS NULL OR s.number IS NULL THEN NULL
    WHEN 2025 + s.number - extract(year FROM r.birthdate) > 22 THEN NULL
    WHEN 2025 + s.number - extract(year FROM r.birthdate) >= 19 THEN 'u23'
    ELSE 'junior'
  END
  FROM public.riders r
  LEFT JOIN LATERAL (
    SELECT number + CASE WHEN status = 'completed' THEN 1 ELSE 0 END AS number
    FROM public.seasons
    WHERE status IN ('active', 'upcoming', 'completed') AND number > 0
    ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'upcoming' THEN 1 ELSE 2 END,
             CASE WHEN status = 'upcoming' THEN number END, number DESC
    LIMIT 1
  ) s ON true
  WHERE r.id = p_rider;
$$;

REVOKE ALL ON FUNCTION public.auction_market_youth_squad_9158(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auction_market_youth_squad_9158(uuid) TO service_role;

-- A normal-market lead with a stored youth reservation holds that youth seat.
-- Everything else is unchanged from #8034.
CREATE OR REPLACE FUNCTION public.auction_effective_reservation_squad_8034(p_auction uuid)
RETURNS text
LANGUAGE sql STABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN NOT coalesce(a.is_youth, false) AND a.reservation_squad IN ('u23', 'junior') THEN a.reservation_squad
    WHEN a.reservation_squad = 'senior' OR NOT coalesce(a.is_youth, false) THEN 'senior'
    WHEN a.reservation_squad IS NULL AND
      (SELECT count(*) FROM public.riders r
       WHERE (r.team_id = a.current_bidder_id OR r.pending_team_id = a.current_bidder_id)
         AND coalesce(r.squad, 'senior') = 'senior' AND r.is_retired IS NOT TRUE)
      + (SELECT count(*) FROM public.auctions b
         WHERE b.current_bidder_id = a.current_bidder_id
           AND b.status IN ('active', 'extended') AND b.id <> a.id
           AND (b.reservation_squad = 'senior'
             OR (b.reservation_squad IS NULL AND (
               NOT coalesce(b.is_youth, false) OR (b.created_at, b.id) < (a.created_at, a.id)
             )))
           AND NOT EXISTS (
             SELECT 1 FROM public.riders r
             WHERE r.id = b.rider_id AND (r.team_id = b.current_bidder_id OR r.pending_team_id = b.current_bidder_id)
           )) < 30
      THEN 'senior'
    ELSE public.auction_youth_squad_8034(a.rider_id)
  END
  FROM public.auctions a
  WHERE a.id = p_auction;
$$;

-- Same gate as #8034. Only the full-senior branch changes: a normal-market
-- rider with a youth squad falls back to it, like a youth auction does.
CREATE OR REPLACE FUNCTION public.enforce_club_opening_bid_cap_8034()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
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
$$;

REVOKE ALL ON FUNCTION public.enforce_club_opening_bid_cap_8034() FROM PUBLIC, anon, authenticated;

-- #9158: the money-and-seat gate from #6181/#2176 checks the senior seat
-- before the reservation trigger above runs, so it must know the fallback
-- too. A human club may take a youth seat when the rider has a youth squad
-- with room and the club is under 60; the reservation trigger then reserves
-- that seat under the same club lock. AI and bank teams keep the senior rule.
CREATE OR REPLACE FUNCTION public.market_youth_seat_available_9158(
  p_team uuid, p_rider uuid, p_exclude_auction uuid DEFAULT NULL
) RETURNS boolean
LANGUAGE sql STABLE
SET search_path = ''
AS $$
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
$$;

REVOKE ALL ON FUNCTION public.market_youth_seat_available_9158(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.market_youth_seat_available_9158(uuid, uuid, uuid) TO service_role;

-- The rider of an existing normal auction, NULL for a youth auction or an
-- auction row that does not exist yet (the start gate passes it itself).
CREATE OR REPLACE FUNCTION public.market_auction_youth_seat_9158(p_team uuid, p_auction uuid)
RETURNS boolean
LANGUAGE sql STABLE
SET search_path = ''
AS $$
  SELECT public.market_youth_seat_available_9158(p_team, (
    SELECT a.rider_id FROM public.auctions a
    WHERE a.id = p_auction AND NOT coalesce(a.is_youth, false)
  ), p_auction);
$$;

REVOKE ALL ON FUNCTION public.market_auction_youth_seat_9158(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.market_auction_youth_seat_9158(uuid, uuid) TO service_role;

-- Same bodies as in prod (#6181 / #2176). Only the squad_full branch changes.
CREATE OR REPLACE FUNCTION public.market_bid_issue_6181(p_team_id uuid, p_auction_id uuid, p_amount bigint, p_seat boolean DEFAULT true)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_balance bigint;
BEGIN
  SELECT balance INTO v_balance FROM public.teams WHERE id = p_team_id;
  IF NOT FOUND THEN
    RETURN 'insufficient_available_balance';
  END IF;
  IF coalesce(v_balance, 0) - public.team_market_commitment(p_team_id, p_auction_id) < coalesce(p_amount, 0) THEN
    RETURN 'insufficient_available_balance';
  END IF;
  IF p_seat AND public.team_seat_commitment(p_team_id, p_auction_id) + 1 > public.market_squad_max()
     AND NOT public.market_auction_youth_seat_9158(p_team_id, p_auction_id) THEN
    RETURN 'squad_full';
  END IF;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.market_bid_issue_scoped_2176(p_team_id uuid, p_auction_id uuid, p_amount bigint, p_seat boolean DEFAULT true, p_origin text DEFAULT NULL::text)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_balance bigint;
BEGIN
  IF public.market_beta_mode_2176() AND NOT public.market_scope_2176(p_team_id,p_auction_id,p_origin) THEN RETURN NULL; END IF;
  SELECT balance INTO v_balance FROM public.teams WHERE id = p_team_id;
  IF NOT FOUND THEN
    RETURN 'insufficient_available_balance';
  END IF;
  IF coalesce(v_balance, 0) - public.team_market_commitment(p_team_id, p_auction_id) < coalesce(p_amount, 0) THEN
    RETURN 'insufficient_available_balance';
  END IF;
  IF p_seat AND public.team_seat_commitment(p_team_id, p_auction_id) + 1 > public.market_squad_max()
     AND NOT public.market_auction_youth_seat_9158(p_team_id, p_auction_id) THEN
    RETURN 'squad_full';
  END IF;
  RETURN NULL;
END;
$function$;

-- The start gate runs BEFORE INSERT, so the auction row is not readable yet:
-- skip the senior seat check here when the opening bidder has a youth seat.
CREATE OR REPLACE FUNCTION public.market_commitment_6181_start_gate()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_issue text;
BEGIN
  IF NEW.current_bidder_id IS NULL OR coalesce(NEW.status, 'active') NOT IN ('active', 'extended') THEN
    RETURN NEW;
  END IF;
  IF NOT public.market_transport_2176() THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.current_bidder_id::text, 0));
  v_issue := public.market_bid_issue_scoped_2176(
    NEW.current_bidder_id,
    NEW.id,
    coalesce(NEW.current_price, 0),
    NOT coalesce(NEW.is_youth, false)
      AND NOT public.market_youth_seat_available_9158(NEW.current_bidder_id, NEW.rider_id, NEW.id),
    NEW.origin
  );
  IF v_issue IS NOT NULL THEN
    RAISE EXCEPTION 'market_gate_6181:%', v_issue USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$function$;

-- Trigger function: never callable by client roles (#2858).
REVOKE EXECUTE ON FUNCTION public.market_commitment_6181_start_gate() FROM PUBLIC, anon, authenticated;

-- #9158: an auto-accept start opens an auction with the buyer as leading
-- bidder, and its own seat check counted only the senior squad. Keep the
-- installed bodies (prod has the #8034 team_seat_commitment count) and add the
-- same youth fallback as the market gate. The reservation trigger then puts the
-- lead in the youth squad. auto_accept_claim_transfer moves the rider at once
-- and keeps the senior rule.
DO $autoaccept9158$
DECLARE
  candidate record;
  def text;
  old_check constant text := 'IF v_buyer_count + 1 > p_max_riders THEN';
  new_check constant text := 'IF v_buyer_count + 1 > p_max_riders AND NOT public.market_youth_seat_available_9158(p_buyer_team_id, r.id, NULL) THEN';
  covered integer := 0;
BEGIN
  FOR candidate IN
    SELECT p.oid, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN ('start_auto_accept_auction_bid', 'start_auto_accept_auction')
  LOOP
    def := pg_get_functiondef(candidate.oid);
    IF strpos(def, new_check) > 0 THEN covered := covered + 1; CONTINUE; END IF;
    IF strpos(def, old_check) = 0 THEN CONTINUE; END IF; -- signature-only wrapper
    IF (length(def) - length(replace(def, old_check, ''))) <> length(old_check)
       OR strpos(def, 'INSERT INTO public.auctions') = 0 OR strpos(def, 'r public.riders;') = 0 THEN
      RAISE EXCEPTION '#9158: unexpected auto-accept seat check in %', candidate.proname;
    END IF;
    EXECUTE replace(def, old_check, new_check);
    covered := covered + 1;
  END LOOP;
  -- Never leave auto-accept on the senior-only rule without saying so.
  IF covered = 0 AND EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'start_auto_accept_auction_bid'
  ) THEN
    RAISE EXCEPTION '#9158: no auto-accept seat check was patched';
  END IF;
END
$autoaccept9158$;

COMMIT;
