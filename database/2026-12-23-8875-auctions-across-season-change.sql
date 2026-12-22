-- #8875: auctions run across the season change (owner 22/12). Only riders who retire at the
-- change are excepted; that rule lives in the backend (willRetireAtSeasonStart).
--
-- This file holds what only the database can guarantee: the auction pause while the change
-- runs. Everything is behind ONE switch, app_config.auctions_cross_season_8875 ("on"/true).
-- The switch is NOT seeded here; missing = off = no pause ever starts and every write passes.
--
--   1. The pause starts in the same transaction as the change's own claim row and ends in the
--      same transaction that opens the next season. It is a row, not a process: a crashed
--      worker leaves the pause standing until the change has resumed and opened. Flipping the
--      switch while a change runs neither starts nor ends a pause.
--   2. While paused no auction, bid or autobid can be written. Each write takes the key
--      `season-cutover:<season>` shared and the claim takes it alone (same key as #9704), so a
--      bid lands completely before the change starts or is refused.
--   3. A settlement is several separate writes (rider, buyer, seller, close). It holds a marker
--      from the first to the last. The change cannot start while a marked auction is still
--      open, also when the settling process died half-way: the next run finishes it first.
--      A bid is also several writes: the bid, the other teams' autobids that answer it, the
--      longer end. It holds a marker of its own for a moment, and the change waits for that too.
--   4. At the opening, auctions that would have ended in the pause, or before there is time to
--      bid again, get 10 minutes inside the opening hours. All others keep their end.
--
-- Idempotent. No existing rows are changed by the migration itself.
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.auctions_cross_season_8875_on()
RETURNS boolean
LANGUAGE sql STABLE
SET search_path = pg_catalog, public
AS $$
  SELECT coalesce(
    (SELECT value IN ('true'::jsonb, '"on"'::jsonb) FROM public.app_config WHERE key = 'auctions_cross_season_8875'),
    false)
$$;
REVOKE ALL ON FUNCTION public.auctions_cross_season_8875_on() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auctions_cross_season_8875_on() TO service_role;

-- data-api-access: {"table":"public.season_auction_pauses_8875","roles":{"anon":[],"authenticated":[],"service_role":["SELECT"]},"reason":"Written only by the season change's own triggers; the backend reads whether auctions are paused"}
CREATE TABLE IF NOT EXISTS public.season_auction_pauses_8875 (
  from_season_id uuid PRIMARY KEY,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz,
  moved_auctions integer
);
ALTER TABLE public.season_auction_pauses_8875 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.season_auction_pauses_8875 FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.season_auction_pauses_8875 TO service_role;

-- data-api-access: {"table":"public.auction_settlement_marks_8875","roles":{"anon":[],"authenticated":[],"service_role":["SELECT"]},"reason":"Settlements in progress; written only through the two functions below"}
CREATE TABLE IF NOT EXISTS public.auction_settlement_marks_8875 (
  auction_id uuid PRIMARY KEY REFERENCES public.auctions (id) ON DELETE CASCADE,
  token uuid NOT NULL,
  expires_at timestamptz NOT NULL
);
ALTER TABLE public.auction_settlement_marks_8875 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.auction_settlement_marks_8875 FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.auction_settlement_marks_8875 TO service_role;

-- data-api-access: {"table":"public.auction_write_marks_8875","roles":{"anon":[],"authenticated":[],"service_role":["SELECT"]},"reason":"Bids in progress; written only through the two functions below"}
CREATE TABLE IF NOT EXISTS public.auction_write_marks_8875 (
  token uuid PRIMARY KEY,
  expires_at timestamptz NOT NULL
);
ALTER TABLE public.auction_write_marks_8875 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.auction_write_marks_8875 FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.auction_write_marks_8875 TO service_role;

CREATE OR REPLACE FUNCTION public.auctions_paused_8875()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.season_auction_pauses_8875 WHERE ended_at IS NULL)
$$;
REVOKE ALL ON FUNCTION public.auctions_paused_8875() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auctions_paused_8875() TO service_role;

-- Wait for a claim that is being written, and make a new claim wait for this transaction.
-- The caller must check the pause in a LATER statement, so it sees what the claim committed.
CREATE OR REPLACE FUNCTION public.wait_for_season_claim_8875()
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_season uuid;
BEGIN
  FOR v_season IN SELECT id FROM public.seasons WHERE status = 'active' ORDER BY id LOOP
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('season-cutover:' || v_season::text, 0));
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.wait_for_season_claim_8875() FROM PUBLIC, anon, authenticated;

-- ── 2. no auction, bid or autobid during the pause ───────────────────────────
CREATE OR REPLACE FUNCTION public.refuse_auction_write_in_pause_8875()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF public.auctions_cross_season_8875_on() THEN
    PERFORM public.wait_for_season_claim_8875();
  END IF;
  IF public.auctions_paused_8875() THEN
    RAISE EXCEPTION 'auctions_paused_season_change' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.refuse_auction_write_in_pause_8875() FROM PUBLIC, anon, authenticated, service_role;

-- "a0" sorts first: the refusal comes before any other trigger has done work.
CREATE OR REPLACE TRIGGER a0_auction_pause_8875 BEFORE INSERT ON public.auctions
  FOR EACH ROW EXECUTE FUNCTION public.refuse_auction_write_in_pause_8875();
CREATE OR REPLACE TRIGGER a0_auction_pause_8875 BEFORE INSERT ON public.auction_bids
  FOR EACH ROW EXECUTE FUNCTION public.refuse_auction_write_in_pause_8875();
CREATE OR REPLACE TRIGGER a0_auction_pause_8875 BEFORE INSERT OR UPDATE ON public.auction_proxy_bids
  FOR EACH ROW EXECUTE FUNCTION public.refuse_auction_write_in_pause_8875();

-- One request's bid, autobid or new auction, from its first write to its last. 'off', 'paused' or
-- 'open'. A server that dies leaves the marker for at most one minute.
CREATE OR REPLACE FUNCTION public.begin_auction_write_8875(p_token uuid)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_on boolean := public.auctions_cross_season_8875_on();
BEGIN
  IF v_on THEN
    PERFORM public.wait_for_season_claim_8875();
  END IF;
  IF public.auctions_paused_8875() THEN
    RETURN 'paused';
  END IF;
  IF NOT v_on THEN
    RETURN 'off';
  END IF;
  INSERT INTO public.auction_write_marks_8875 (token, expires_at) VALUES (p_token, clock_timestamp() + interval '1 minute');
  RETURN 'open';
END;
$$;
REVOKE ALL ON FUNCTION public.begin_auction_write_8875(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_auction_write_8875(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.end_auction_write_8875(p_token uuid)
RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  DELETE FROM public.auction_write_marks_8875 WHERE token = p_token
$$;
REVOKE ALL ON FUNCTION public.end_auction_write_8875(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.end_auction_write_8875(uuid) TO service_role;

-- ── 3. settlements in progress ───────────────────────────────────────────────
-- 'off' (switch off: settle as today), 'paused', 'busy' (another process has it), 'closed', 'claimed'.
CREATE OR REPLACE FUNCTION public.begin_auction_settlement_8875(p_auction_id uuid, p_token uuid)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_auction_id IS NULL OR p_token IS NULL THEN
    RAISE EXCEPTION 'Missing auction settlement input' USING ERRCODE = '22023';
  END IF;
  IF public.auctions_cross_season_8875_on() THEN
    PERFORM public.wait_for_season_claim_8875();
  END IF;
  IF public.auctions_paused_8875() THEN
    RETURN 'paused';
  END IF;
  IF NOT public.auctions_cross_season_8875_on() THEN
    RETURN 'off';
  END IF;
  PERFORM 1 FROM public.auctions WHERE id = p_auction_id AND status IN ('active', 'extended');
  IF NOT FOUND THEN
    RETURN 'closed';
  END IF;
  INSERT INTO public.auction_settlement_marks_8875 AS mark (auction_id, token, expires_at)
    VALUES (p_auction_id, p_token, clock_timestamp() + interval '10 minutes')
    ON CONFLICT (auction_id) DO UPDATE SET token = EXCLUDED.token, expires_at = EXCLUDED.expires_at
      WHERE mark.expires_at <= clock_timestamp() OR mark.token = EXCLUDED.token;
  IF NOT FOUND THEN
    RETURN 'busy';
  END IF;
  RETURN 'claimed';
END;
$$;
REVOKE ALL ON FUNCTION public.begin_auction_settlement_8875(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_auction_settlement_8875(uuid, uuid) TO service_role;

-- A finished settlement removes its marker. A failed one frees it for the next run but keeps
-- it, because it may have stopped between two payments.
CREATE OR REPLACE FUNCTION public.end_auction_settlement_8875(p_auction_id uuid, p_token uuid, p_failed boolean)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_failed IS NOT FALSE THEN
    UPDATE public.auction_settlement_marks_8875 SET expires_at = clock_timestamp()
      WHERE auction_id = p_auction_id AND token = p_token;
  ELSE
    DELETE FROM public.auction_settlement_marks_8875 WHERE auction_id = p_auction_id AND token = p_token;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.end_auction_settlement_8875(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.end_auction_settlement_8875(uuid, uuid, boolean) TO service_role;

-- Settlements that have begun and not closed their auction. The change waits for them.
CREATE OR REPLACE FUNCTION public.count_open_auction_settlements_8875()
RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT count(*)::integer FROM public.auction_settlement_marks_8875 AS mark
  JOIN public.auctions AS auction ON auction.id = mark.auction_id
  WHERE auction.status IN ('active', 'extended')
$$;
REVOKE ALL ON FUNCTION public.count_open_auction_settlements_8875() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.count_open_auction_settlements_8875() TO service_role;

-- ── 1 + 4. the pause follows the change ──────────────────────────────────────
-- 10 minutes from p_opened_at inside the opening hours; after closing time (or before opening
-- time) 10 minutes into the next window. Hours are Danish wall clock, close 24 = midnight.
-- The fallback hours are DEFAULT_AUCTION_CONFIG in backend/lib/auctionEngine.js.
CREATE OR REPLACE FUNCTION public.auction_end_after_pause_8875(p_opened_at timestamptz)
RETURNS timestamptz
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  cfg record;
  v_day date;
  v_weekend boolean;
  v_end timestamptz;
BEGIN
  SELECT * INTO cfg FROM (SELECT 1) AS one LEFT JOIN public.auction_timing_config AS timing ON timing.id = 1;
  FOR i IN 0..2 LOOP
    v_day := (p_opened_at AT TIME ZONE 'Europe/Copenhagen')::date + i;
    v_weekend := extract(isodow FROM v_day) >= 6;
    v_end := greatest(p_opened_at, (v_day + make_interval(hours => CASE WHEN v_weekend
      THEN coalesce(cfg.weekend_open_hour, 8) ELSE coalesce(cfg.weekday_open_hour, 16) END)) AT TIME ZONE 'Europe/Copenhagen')
      + interval '10 minutes';
    IF v_end < (v_day + make_interval(hours => CASE WHEN v_weekend
      THEN coalesce(cfg.weekend_close_hour, 23) ELSE coalesce(cfg.weekday_close_hour, 22) END)) AT TIME ZONE 'Europe/Copenhagen' THEN
      RETURN v_end;
    END IF;
  END LOOP;
  -- Only with broken opening hours. The season must still open.
  RETURN p_opened_at + interval '10 minutes';
END;
$$;
REVOKE ALL ON FUNCTION public.auction_end_after_pause_8875(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auction_end_after_pause_8875(timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.season_change_auction_pause_8875()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_end timestamptz;
  v_moved integer;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.opened_at IS NOT NULL OR NOT public.auctions_cross_season_8875_on() THEN
      RETURN NULL;
    END IF;
    -- The claim holds the season key alone here, so no settlement or bid can begin after this check.
    DELETE FROM public.auction_write_marks_8875 WHERE expires_at <= clock_timestamp();
    IF public.count_open_auction_settlements_8875() > 0 OR EXISTS (SELECT 1 FROM public.auction_write_marks_8875) THEN
      RAISE EXCEPTION 'Season cutover is waiting for auction settlement' USING ERRCODE = '55000';
    END IF;
    INSERT INTO public.season_auction_pauses_8875 (from_season_id) VALUES (NEW.from_season_id)
      ON CONFLICT (from_season_id) DO NOTHING;
    RETURN NULL;
  END IF;

  IF OLD.opened_at IS NULL AND NEW.opened_at IS NOT NULL THEN
    UPDATE public.season_auction_pauses_8875 SET ended_at = clock_timestamp()
      WHERE from_season_id = NEW.from_season_id AND ended_at IS NULL;
    IF FOUND THEN
      -- Never earlier than the real clock: the worker may pass the time the change started.
      v_end := public.auction_end_after_pause_8875(greatest(NEW.opened_at, clock_timestamp()));
      UPDATE public.auctions SET calculated_end = v_end
        WHERE status IN ('active', 'extended') AND calculated_end < v_end;
      GET DIAGNOSTICS v_moved = ROW_COUNT;
      UPDATE public.season_auction_pauses_8875 SET moved_auctions = v_moved WHERE from_season_id = NEW.from_season_id;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.season_change_auction_pause_8875() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE TRIGGER season_change_auction_pause_8875
  AFTER INSERT OR UPDATE ON public.season_cutover_readiness
  FOR EACH ROW EXECUTE FUNCTION public.season_change_auction_pause_8875();

NOTIFY pgrst, 'reload schema';
COMMIT;

-- Post-verify: SELECT public.auctions_cross_season_8875_on(), public.auctions_paused_8875();  -- false, false
