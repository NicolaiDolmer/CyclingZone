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
-- Idempotent. Rollback: re-run the two function bodies from
-- 2026-11-24-8034-club-roster-cap.sql and DROP FUNCTION
-- public.auction_market_youth_squad_9158(uuid).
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
  ) THEN RETURN NEW; END IF;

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

COMMIT;
