-- #8875: auctions run across the season change (owner 22/12). Only riders who retire at the
-- change are excepted; that rule lives in the backend (willRetireAtSeasonStart).
--
-- This file holds what only the database can guarantee: the auction pause while the change
-- runs. Everything is behind ONE switch, app_config.auctions_cross_season_8875 ("on"/true).
-- The switch is created here, off, and an existing value is left alone. Off or missing = no pause
-- ever starts and every write passes.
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
--   5. Salary at the change may take a team below zero (owner 22/12: no emergency loan). A lead it
--      held when the change started still stands at that price. Every other bid needs full cover.
--   6. After the opening the release of riders with an old contract runs while managers trade. The
--      check for an open auction and the release are one step that holds the rider, and so does a
--      new auction. Whoever comes second sees what the first one did.
--
-- Idempotent. No existing rows are changed by the migration itself.
BEGIN;
SET LOCAL lock_timeout = '3s';

INSERT INTO public.app_config (key, value, description)
VALUES ('auctions_cross_season_8875', '"off"'::jsonb, '#8875: "on" = auctions run across the season change. Owner switches it on. Never on over a season change together with auction_no_fall_9390.')
ON CONFLICT (key) DO NOTHING;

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

-- auction_no_fall_9390 lets wages wait for a team that leads an auction. Together the two would treat
-- equal teams differently, so the second one is refused. The migration that solves it for #9390 drops
-- this trigger. Fires on writes to these two keys only.
CREATE OR REPLACE FUNCTION public.refuse_both_auction_switches_8875()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  -- Two switches turned on at the same moment: the second waits and then sees the first.
  PERFORM pg_advisory_xact_lock(hashtextextended('auction-switches-8875', 0));
  IF EXISTS (SELECT 1 FROM public.app_config
             WHERE key IN ('auctions_cross_season_8875', 'auction_no_fall_9390') AND key <> NEW.key
               AND value IN ('true'::jsonb, '"on"'::jsonb)) THEN
    RAISE EXCEPTION 'auctions_cross_season_8875 and auction_no_fall_9390 cannot be on together' USING ERRCODE = '55000',
      DETAIL = 'auction_no_fall_9390 delays the wages of a team that leads an auction, so equal teams would be treated differently at the season change.',
      HINT = 'Turn the other switch off first.';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.refuse_both_auction_switches_8875() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE TRIGGER refuse_both_auction_switches_8875
  BEFORE INSERT OR UPDATE ON public.app_config
  FOR EACH ROW WHEN (NEW.key IN ('auctions_cross_season_8875', 'auction_no_fall_9390') AND NEW.value IN ('true'::jsonb, '"on"'::jsonb))
  EXECUTE FUNCTION public.refuse_both_auction_switches_8875();

-- data-api-access: {"table":"public.season_auction_pauses_8875","roles":{"anon":[],"authenticated":[],"service_role":["SELECT"]},"reason":"Written only by the season change's own triggers; the backend reads whether auctions are paused"}
-- The pause goes with its season: a beta reset in the middle of a change must not leave the market shut.
CREATE TABLE IF NOT EXISTS public.season_auction_pauses_8875 (
  from_season_id uuid PRIMARY KEY REFERENCES public.seasons (id) ON DELETE CASCADE,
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

-- data-api-access: {"table":"public.season_auction_leads_8875","roles":{"anon":[],"authenticated":[],"service_role":["SELECT"]},"reason":"Who led which auction, at which price, when the season change started; written only by the change's own trigger"}
CREATE TABLE IF NOT EXISTS public.season_auction_leads_8875 (
  auction_id uuid PRIMARY KEY REFERENCES public.auctions (id) ON DELETE CASCADE,
  from_season_id uuid NOT NULL,
  team_id uuid NOT NULL,
  price bigint NOT NULL
);
ALTER TABLE public.season_auction_leads_8875 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.season_auction_leads_8875 FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.season_auction_leads_8875 TO service_role;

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

-- ── 5. a lead held through the change ────────────────────────────────────────
-- True only for the same team at the same price. A later bid was checked against the balance.
CREATE OR REPLACE FUNCTION public.auction_lead_held_8875(p_auction_id uuid, p_team_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.season_auction_leads_8875 AS lead
      JOIN public.auctions AS a ON a.id = lead.auction_id
     WHERE lead.auction_id = p_auction_id AND lead.team_id = p_team_id
       AND a.current_bidder_id = lead.team_id AND a.current_price <= lead.price)
$$;
REVOKE ALL ON FUNCTION public.auction_lead_held_8875(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auction_lead_held_8875(uuid, uuid) TO service_role;

-- Unchanged from 2026-11-25-8605-academy-intake-senior.sql except the one line marked #8875.
CREATE OR REPLACE FUNCTION public.finalize_academy_acquisition(
  p_team_id UUID,
  p_rider_id UUID,
  p_price BIGINT,
  p_salary BIGINT,
  p_contract_length INTEGER,
  p_contract_end_season INTEGER,
  p_acquired_at TIMESTAMPTZ,
  p_finance_payload JSONB,
  p_squad TEXT,
  p_squad_cap INTEGER
) RETURNS JSONB
  LANGUAGE plpgsql
  SET search_path = public, pg_catalog
  AS $$
DECLARE
  v_squad_count INTEGER;
  v_balance BIGINT;
  v_before_balance BIGINT;
  v_after_balance BIGINT;
  v_updated INTEGER;
  v_owner UUID;
  v_type TEXT;
  v_amount BIGINT;
  v_defer BOOLEAN := false;
  v_intake_id uuid := NULLIF(p_finance_payload->>'academy_intake_id', '')::uuid;
BEGIN
  IF p_squad IS NULL OR p_squad NOT IN ('junior', 'u23', 'senior')
     OR (p_squad = 'senior' AND v_intake_id IS NULL)
     OR p_squad_cap IS NULL OR p_squad_cap < 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'invalid_squad');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_team_id::text, 0));

  -- Lock the offer through capacity checking, registration and settlement.
  -- Auction callers keep their existing contract and cannot select senior.
  IF v_intake_id IS NOT NULL OR p_finance_payload->>'idempotency_key' = 'academy_signing:' || p_rider_id::text THEN
    SELECT id INTO v_intake_id FROM public.academy_intake
    WHERE team_id = p_team_id AND rider_id = p_rider_id AND status = 'offered'
      AND (v_intake_id IS NULL OR id = v_intake_id)
    FOR UPDATE;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'code', 'not_offered');
    END IF;
  END IF;

  -- (a) Loft pr. MÅL-trup, inde i låsen. Fyldt → ingen writes. (Uændret: en
  -- udskudt optagelse tæller ikke — han er ikke i akademiet endnu, kun på vej.)
  v_squad_count := count_team_squad_members(p_team_id, p_squad, p_rider_id);
  IF v_squad_count >= p_squad_cap THEN
    RETURN jsonb_build_object('ok', false, 'code', 'academy_full');
  END IF;

  -- (b) Balance-tjek (kun ved betalende optagelse). Uændret.
  IF p_price > 0 THEN
    SELECT balance INTO v_balance
      FROM teams
      WHERE id = p_team_id
      FOR UPDATE;

    IF v_balance IS NULL THEN
      RAISE EXCEPTION 'Team % not found', p_team_id USING ERRCODE = 'no_data_found';
    END IF;

    -- #8875: a lead the team held when the season changed stands, also when salary took the money.
    IF v_balance < p_price
       AND NOT public.auction_lead_held_8875(NULLIF(p_finance_payload->>'related_entity_id', '')::uuid, p_team_id) THEN
      RETURN jsonb_build_object('ok', false, 'code', 'insufficient_balance');
    END IF;
  END IF;

  -- (c0) #4423: udskyd selve akademi-flippet hvis rytteren kører et aktivt
  -- fleretape-løb for DETTE hold. Uændret.
  SELECT p_squad <> 'senior' AND EXISTS (
    SELECT 1
    FROM race_entries re
    JOIN races r ON r.id = re.race_id
    WHERE re.rider_id = p_rider_id
      AND re.team_id = p_team_id
      AND r.race_type = 'stage_race'
      AND r.status != 'completed'
      AND r.stages_completed > 0
  ) INTO v_defer;

  -- (c) Optag rytteren. is_academy OG squad skrives i SAMME række-skrivning. Er
  -- flippet udskudt, røres ingen af dem: rytteren kører videre som seniorrytter,
  -- og de to kolonner forbliver enige. Guard (#4213) uændret.
  UPDATE riders
    SET team_id = p_team_id,
        is_academy = CASE WHEN v_defer THEN is_academy ELSE p_squad <> 'senior' END,
        squad = CASE WHEN v_defer THEN squad ELSE p_squad END,
        pending_academy_signing = v_defer,
        salary = p_salary,
        contract_length = p_contract_length,
        contract_end_season = p_contract_end_season,
        acquired_at = p_acquired_at,
        pending_team_id = NULL
    WHERE id = p_rider_id
      AND (team_id IS NULL OR (team_id = p_team_id AND is_academy = false));

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated = 0 THEN
    SELECT team_id INTO v_owner FROM riders WHERE id = p_rider_id;
    IF v_owner IS NOT NULL AND v_owner <> p_team_id THEN
      RETURN jsonb_build_object('ok', false, 'code', 'rider_owned');
    END IF;
    RETURN jsonb_build_object('ok', false, 'code', 'already_assigned');
  END IF;

  -- (d) Debit + finance-række under SAMME lås. Uændret. En dublet-idempotency_key
  -- (23505) ruller HELE transaktionen tilbage, også is_academy/squad-skrivningen.
  IF p_price > 0 THEN
    UPDATE teams
      SET balance = balance - p_price
      WHERE id = p_team_id
      RETURNING balance + p_price, balance
      INTO v_before_balance, v_after_balance;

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
      related_entity_type, related_entity_id, idempotency_key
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
      p_finance_payload->>'idempotency_key'
    );

    v_balance := v_after_balance;
  ELSE
    SELECT balance INTO v_balance FROM teams WHERE id = p_team_id;
  END IF;

  IF v_intake_id IS NOT NULL THEN
    UPDATE public.academy_intake
    SET status = 'signed', resolved_at = p_acquired_at, signing_fee = p_price
    WHERE id = v_intake_id;
  END IF;

  -- (e) Succes. squad_count = pladser i mål-truppen efter optagelsen (uændret hvis
  -- flippet er udskudt — så er han ikke reelt i truppen endnu).
  RETURN jsonb_build_object(
    'ok', true,
    'balance', v_balance,
    'squad', p_squad,
    'squad_count', v_squad_count + (CASE WHEN v_defer THEN 0 ELSE 1 END),
    'deferred', v_defer,
    'intake_resolved', v_intake_id IS NOT NULL
  );
END;
$$;
REVOKE ALL ON FUNCTION public.finalize_academy_acquisition(uuid, uuid, bigint, bigint, integer, integer, timestamptz, jsonb, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_academy_acquisition(uuid, uuid, bigint, bigint, integer, integer, timestamptz, jsonb, text, integer) TO service_role;

-- ── 6. released or on auction, never both ────────────────────────────────────
-- 'released', 'on_auction', or 'changed': no longer the rider the caller read (sold, moved, extended).
-- FOR UPDATE waits for a new auction that is being written, because its insert holds the rider FOR KEY
-- SHARE; the auctions are read afterwards, in a statement of their own. The team lock comes first, as in
-- defer_system_release_9258 and create_market_auction_2176. A rider in a stage race goes through the
-- former. The fields are buildContractReleasePatch in backend/lib/contractExpiryRelease.js.
CREATE OR REPLACE FUNCTION public.release_expired_rider_8875(p_rider_id uuid, p_team_id uuid, p_season_number integer)
RETURNS text
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_rider_id IS NULL OR p_team_id IS NULL OR p_season_number IS NULL THEN
    RAISE EXCEPTION 'Missing rider release input' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_team_id::text, 0));
  PERFORM 1 FROM public.riders
    WHERE id = p_rider_id AND team_id = p_team_id AND pending_team_id IS NULL AND contract_end_season <= p_season_number
    FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'changed';
  END IF;
  IF EXISTS (SELECT 1 FROM public.auctions WHERE rider_id = p_rider_id AND status IN ('active', 'extended')) THEN
    RETURN 'on_auction';
  END IF;
  UPDATE public.riders
    SET team_id = NULL, pending_team_id = NULL, salary = NULL, contract_length = NULL, contract_end_season = NULL,
        acquired_at = NULL, is_academy = CASE WHEN is_academy THEN false ELSE is_academy END
    WHERE id = p_rider_id;
  RETURN 'released';
END;
$$;
REVOKE ALL ON FUNCTION public.release_expired_rider_8875(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_expired_rider_8875(uuid, uuid, integer) TO service_role;

-- The other order: the rider was set free after the request read him as the team's own. An auction with
-- a seller and no first bid is a team selling its own rider; a free agent always has a first bid.
CREATE OR REPLACE FUNCTION public.refuse_auction_of_released_rider_8875()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF public.auctions_cross_season_8875_on() THEN
    -- Wait for a release that is being written, before the rider is read. The guard of #9258 takes the
    -- same lock just before; this one does not depend on that.
    PERFORM 1 FROM public.riders WHERE id = NEW.rider_id FOR KEY SHARE;
    IF EXISTS (SELECT 1 FROM public.riders WHERE id = NEW.rider_id AND team_id IS NULL) THEN
      RAISE EXCEPTION 'rider_left_team_8875: rider % was released', NEW.rider_id USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.refuse_auction_of_released_rider_8875() FROM PUBLIC, anon, authenticated, service_role;

-- "zz" sorts last: the triggers that lock a team come before the rider is locked.
CREATE OR REPLACE TRIGGER zz_rider_left_team_8875 BEFORE INSERT ON public.auctions
  FOR EACH ROW WHEN (NEW.status IN ('active', 'extended') AND NEW.seller_team_id IS NOT NULL AND NEW.current_bidder_id IS NULL)
  EXECUTE FUNCTION public.refuse_auction_of_released_rider_8875();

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
    IF FOUND THEN
      INSERT INTO public.season_auction_leads_8875 AS lead (auction_id, from_season_id, team_id, price)
        SELECT id, NEW.from_season_id, current_bidder_id, current_price FROM public.auctions
         WHERE status IN ('active', 'extended') AND current_bidder_id IS NOT NULL
        ON CONFLICT (auction_id) DO UPDATE
          SET from_season_id = EXCLUDED.from_season_id, team_id = EXCLUDED.team_id, price = EXCLUDED.price;
    END IF;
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
