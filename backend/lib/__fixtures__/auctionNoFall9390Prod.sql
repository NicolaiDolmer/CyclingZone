-- #9390: prod function bodies, read 2026-12-20 (read-only SELECT pg_get_functiondef).
-- Generated; do not edit by hand. 33 functions.

-- auction_effective_reservation_squad_8034 md5(prosrc)=86ea553de52633eb4c188f8709069f19
CREATE OR REPLACE FUNCTION public.auction_effective_reservation_squad_8034(p_auction uuid)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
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
$function$;

-- auction_market_youth_squad_9158 md5(prosrc)=b64393b40d116fb035a364024992d70e
CREATE OR REPLACE FUNCTION public.auction_market_youth_squad_9158(p_rider uuid)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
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
$function$;

-- auction_promotion_allowance_7323 md5(prosrc)=5220e0429120dda10c31986efef7232b
CREATE OR REPLACE FUNCTION public.auction_promotion_allowance_7323(p_auction_id uuid, p_team_id uuid, p_squad text)
 RETURNS integer
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH commitment AS (
    SELECT min(b.bid_time) AS bid_at
    FROM public.auction_bids b
    JOIN public.auctions a ON a.id = b.auction_id
    WHERE a.id = p_auction_id AND a.current_bidder_id = p_team_id AND b.team_id = p_team_id
  )
  SELECT count(DISTINCT r.id)::integer
  FROM commitment b
  JOIN public.academy_graduation g ON g.resolved_at > b.bid_at
  JOIN public.riders r ON r.id = g.rider_id AND r.team_id = g.team_id AND r.squad = g.to_squad
  WHERE g.automatic AND g.status = 'promoted' AND g.team_id = p_team_id AND r.squad = p_squad
    AND r.is_retired IS NOT TRUE AND COALESCE(r.pending_team_id, r.team_id) = p_team_id;
$function$;

-- auction_reserved_places_8034 md5(prosrc)=1e3bbf4c946b6db6d128f4d597d68c63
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

-- auction_youth_squad_8034 md5(prosrc)=9ac6ef9ecf99fc81f102abc82f46bf2c
CREATE OR REPLACE FUNCTION public.auction_youth_squad_8034(p_rider uuid)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT CASE WHEN 2025 + s.number - extract(year FROM r.birthdate) >= 19 THEN 'u23' ELSE 'junior' END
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
$function$;

-- count_team_squad_members md5(prosrc)=740892a617f3e1b7f86d81035cbe482a
CREATE OR REPLACE FUNCTION public.count_team_squad_members(p_team_id uuid, p_squad text, p_exclude_rider_id uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT (
    SELECT count(*)::integer FROM public.riders r
    WHERE (r.team_id = p_team_id OR r.pending_team_id = p_team_id)
      AND r.id IS DISTINCT FROM p_exclude_rider_id AND r.is_retired IS NOT TRUE
      AND (r.squad = p_squad OR (r.is_academy AND r.squad = 'senior'))
  ) + public.auction_reserved_places_8034(p_team_id, p_squad, (
    SELECT a.id FROM public.auctions a
    WHERE a.rider_id = p_exclude_rider_id AND a.current_bidder_id = p_team_id
      AND a.status IN ('active', 'extended') ORDER BY a.id LIMIT 1
  ));
$function$;

-- enforce_club_opening_bid_cap_8034 md5(prosrc)=08fe30e5d07d329caf893cfea26ecd0f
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

-- enforce_club_roster_cap_8034 md5(prosrc)=e869e766930154d26ed535f41d1a52df
CREATE OR REPLACE FUNCTION public.enforce_club_roster_cap_8034()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  incoming_team uuid;
  previous_teams uuid[] := ARRAY[]::uuid[];
  swap_leg jsonb;
  departing_rider uuid;
  occupied_count integer;
  after_registration_count integer;
  reserved integer;
  own_auction uuid;
  incoming_squad text := coalesce(NEW.squad, 'senior');
  squad_allowance integer;
BEGIN
  IF NEW.is_retired IS TRUE THEN RETURN NEW; END IF;

  IF TG_OP = 'UPDATE' AND OLD.is_retired IS NOT TRUE THEN
    previous_teams := array_remove(ARRAY[OLD.team_id, OLD.pending_team_id], NULL);
    IF pg_has_role(current_user, 'service_role', 'USAGE') THEN
      swap_leg := nullif(current_setting('cyclingzone.swap_departure', true), '')::jsonb;
    END IF;
    -- A voluntary promotion enters the senior squad without changing owner.
    -- The automatic cutover is the only scoped exception to this admission.
    IF NEW.team_id IS NOT NULL AND NEW.team_id IS NOT DISTINCT FROM OLD.team_id
       AND NEW.pending_team_id IS NOT DISTINCT FROM OLD.pending_team_id
       AND OLD.squad IS DISTINCT FROM NEW.squad AND incoming_squad = 'senior'
       AND NOT (pg_has_role(current_user, 'service_role', 'USAGE')
         AND coalesce(current_setting('cyclingzone.season_squad_promotion', true), '') = 'on') THEN
      PERFORM pg_advisory_xact_lock(hashtextextended(NEW.team_id::text, 0));
      IF public.team_seat_commitment(NEW.team_id) >= 30 THEN
        RAISE EXCEPTION 'squad_full' USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  FOR incoming_team IN
    SELECT DISTINCT team_id
    FROM unnest(ARRAY[NEW.team_id, NEW.pending_team_id]) AS incoming(team_id)
    WHERE team_id IS NOT NULL AND NOT (team_id = ANY(previous_teams))
    ORDER BY team_id
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.teams t
      WHERE t.id = incoming_team AND NOT coalesce(t.is_ai, false) AND NOT coalesce(t.is_bank, false)
    ) THEN CONTINUE; END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(incoming_team::text, 0));
    departing_rider := CASE WHEN swap_leg->>'incoming' = NEW.id::text
      AND swap_leg->>'team' = incoming_team::text THEN (swap_leg->>'outgoing')::uuid END;
    -- A locked same-squad replacement adds no place. It is independent of
    -- pending registrations and remains possible above a roster limit.
    IF departing_rider IS NOT NULL AND swap_leg->'replaces_place' = 'true'::jsonb THEN
      CONTINUE;
    END IF;
    SELECT count(*), count(*) FILTER (WHERE coalesce(r.pending_team_id, r.team_id) = incoming_team)
      INTO occupied_count, after_registration_count
      FROM public.riders r
      WHERE (r.team_id = incoming_team OR r.pending_team_id = incoming_team)
        AND r.is_retired IS NOT TRUE
        AND (r.id IS DISTINCT FROM departing_rider OR r.team_id IS DISTINCT FROM incoming_team);
    -- Only the winning rider can consume the exact reservation. Once the
    -- rider is owned or pending in, the reservation is no longer counted.
    own_auction := NULL;
    IF departing_rider IS NULL AND pg_has_role(current_user, 'service_role', 'USAGE') THEN
      SELECT a.id INTO own_auction FROM public.auctions a
      WHERE a.rider_id = NEW.id AND a.current_bidder_id = incoming_team
        AND a.status IN ('active', 'extended')
      ORDER BY a.id LIMIT 1;
    END IF;
    reserved := public.auction_reserved_places_8034(incoming_team, NULL, own_auction);
    IF own_auction IS NOT NULL THEN occupied_count := after_registration_count; END IF;
    IF occupied_count + reserved >= 60 THEN
      IF departing_rider IS NOT NULL AND after_registration_count + reserved < 60 THEN
        RAISE EXCEPTION USING MESSAGE = 'swap_pending_registration', ERRCODE = '23514', DETAIL = incoming_team::text;
      END IF;
      RAISE EXCEPTION USING MESSAGE = 'club_roster_full', ERRCODE = '23514', DETAIL = incoming_team::text;
    END IF;
    squad_allowance := CASE WHEN own_auction IS NULL THEN 0
      ELSE public.auction_promotion_allowance_7323(own_auction, incoming_team, incoming_squad) END;
    IF (
      SELECT count(*) FROM public.riders r
      WHERE (r.team_id = incoming_team OR r.pending_team_id = incoming_team)
        AND (own_auction IS NULL OR coalesce(r.pending_team_id, r.team_id) = incoming_team)
        AND coalesce(r.squad, 'senior') = incoming_squad
        AND r.is_retired IS NOT TRUE
        AND (r.id IS DISTINCT FROM departing_rider OR r.team_id IS DISTINCT FROM incoming_team)
    ) + public.auction_reserved_places_8034(incoming_team, incoming_squad, own_auction) >= 30 + squad_allowance THEN
      IF departing_rider IS NOT NULL THEN
        RAISE EXCEPTION USING MESSAGE = 'swap_destination_squad_full', ERRCODE = '23514', DETAIL = incoming_team::text;
      END IF;
      RAISE EXCEPTION USING MESSAGE = CASE WHEN incoming_squad = 'senior' THEN 'squad_full' ELSE 'academy_full' END,
        ERRCODE = '23514', DETAIL = incoming_team::text;
    END IF;
  END LOOP;
  RETURN NEW;
END;
$function$;

-- finalize_academy_acquisition md5(prosrc)=e00433333a18743a723a1670b2fa7808
CREATE OR REPLACE FUNCTION public.finalize_academy_acquisition(p_team_id uuid, p_rider_id uuid, p_price bigint, p_salary bigint, p_contract_length integer, p_contract_end_season integer, p_acquired_at timestamp with time zone, p_finance_payload jsonb, p_squad text, p_squad_cap integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog'
AS $function$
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

    IF v_balance < p_price THEN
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
$function$;

-- increment_balance_with_audit md5(prosrc)=eccc70768c001f1314b16fa908caf8d7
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

-- market_atomic_payments_2176 md5(prosrc)=619e9e7eab880ff62ae4245a82b5de50
CREATE OR REPLACE FUNCTION public.market_atomic_payments_2176()
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_catalog'
AS $function$
 SELECT EXISTS(SELECT 1 FROM public.app_config m WHERE m.key='market_commitment_6181'
   AND (m.value='"beta"'::jsonb OR (m.value IN ('"on"'::jsonb,'true'::jsonb)
     AND EXISTS(SELECT 1 FROM public.app_config a WHERE a.key='auto_accept_enabled'
       AND a.value IN ('"beta"'::jsonb,'"on"'::jsonb,'true'::jsonb)))))
$function$;

-- market_auction_youth_seat_9158 md5(prosrc)=f27b81f7da84ebc673cfb198e037a9e9
CREATE OR REPLACE FUNCTION public.market_auction_youth_seat_9158(p_team uuid, p_auction uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT public.market_youth_seat_available_9158(p_team, (
    SELECT a.rider_id FROM public.auctions a
    WHERE a.id = p_auction AND NOT coalesce(a.is_youth, false)
  ), p_auction);
$function$;

-- market_beta_mode_2176 md5(prosrc)=cc431a324ec620ef93b0992425b66b09
CREATE OR REPLACE FUNCTION public.market_beta_mode_2176()
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_catalog'
AS $function$
 SELECT EXISTS(SELECT 1 FROM app_config m WHERE m.key='market_commitment_6181'
   AND (m.value='"beta"'::jsonb OR (m.value IN ('"on"'::jsonb,'true'::jsonb)
     AND EXISTS(SELECT 1 FROM app_config a WHERE a.key='auto_accept_enabled' AND a.value='"beta"'::jsonb))))
$function$;

-- market_bid_issue_6181 md5(prosrc)=e760df2c4eed8e66934f1465c6302c5c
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

-- market_bid_issue_scoped_2176 md5(prosrc)=0f0fa8ac3631965b9c378ff71365fa7c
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

-- market_commitment_6181_bid_gate md5(prosrc)=b97e1fd12885c23166993213a494873e
CREATE OR REPLACE FUNCTION public.market_commitment_6181_bid_gate()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  a public.auctions;
  v_own_proxy bigint;
  v_issue text;
BEGIN
  IF NOT public.market_transport_2176() THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.team_id::text, 0));
  SELECT * INTO a FROM public.auctions WHERE id = NEW.auction_id FOR UPDATE;
  IF NOT FOUND OR a.status IS NULL OR a.status NOT IN ('active', 'extended') THEN
    RAISE EXCEPTION 'auction_not_active' USING ERRCODE = 'P0001';
  END IF;

  -- En anden byder naaede foerst (laest under raekkelaasen): prisen falder aldrig.
  IF NEW.amount < a.current_price OR
     (NEW.amount = a.current_price AND a.current_bidder_id IS NOT NULL
      AND a.current_bidder_id IS DISTINCT FROM NEW.team_id) THEN
    RAISE EXCEPTION 'market_gate_6181:price_changed' USING ERRCODE = 'P0001';
  END IF;

  SELECT max_amount INTO v_own_proxy FROM public.auction_proxy_bids
   WHERE auction_id = a.id AND team_id = NEW.team_id;

  v_issue := public.market_bid_issue_scoped_2176(
    NEW.team_id,
    a.id,
    greatest(NEW.amount, coalesce(v_own_proxy, 0)),
    NOT coalesce(a.is_youth, false) AND a.current_bidder_id IS DISTINCT FROM NEW.team_id
  );
  IF v_issue IS NOT NULL THEN
    RAISE EXCEPTION 'market_gate_6181:%', v_issue USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.auctions
     SET current_price = NEW.amount, current_bidder_id = NEW.team_id
   WHERE id = a.id
     AND (current_price IS DISTINCT FROM NEW.amount OR current_bidder_id IS DISTINCT FROM NEW.team_id);
  RETURN NEW;
END;
$function$;

-- market_commitment_6181_on md5(prosrc)=2955b5e26ffe80d5b590f5e09dd039ae
CREATE OR REPLACE FUNCTION public.market_commitment_6181_on()
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  SELECT coalesce(
    (SELECT value IN ('true'::jsonb, '"on"'::jsonb) FROM public.app_config WHERE key = 'market_commitment_6181'),
    false)
$function$;

-- market_commitment_6181_proxy_gate md5(prosrc)=98dda00e0b717593d181aa6cbc9c0f5a
CREATE OR REPLACE FUNCTION public.market_commitment_6181_proxy_gate()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  a public.auctions;
  v_issue text;
  v_standing bigint;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.max_amount <= OLD.max_amount
     AND NEW.team_id = OLD.team_id AND NEW.auction_id = OLD.auction_id THEN
    RETURN NEW;
  END IF;
  IF NOT public.market_transport_2176() THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.team_id::text, 0));
  -- An upsert fires BEFORE INSERT before its UPDATE branch. Preserve the
  -- existing release-only exemption, reading the standing ceiling under lock.
  IF TG_OP = 'INSERT' THEN
    SELECT max_amount INTO v_standing FROM public.auction_proxy_bids
     WHERE auction_id = NEW.auction_id AND team_id = NEW.team_id;
    IF FOUND AND NEW.max_amount <= v_standing THEN
      RETURN NEW;
    END IF;
  END IF;

  SELECT * INTO a FROM public.auctions WHERE id = NEW.auction_id;
  IF NOT FOUND OR a.status NOT IN ('active', 'extended') THEN
    RETURN NEW;
  END IF;

  v_issue := public.market_bid_issue_scoped_2176(
    NEW.team_id,
    a.id,
    greatest(coalesce(NEW.max_amount, 0),
             CASE WHEN a.current_bidder_id = NEW.team_id THEN coalesce(a.current_price, 0) ELSE 0 END),
    false
  );
  IF v_issue IS NOT NULL THEN
    RAISE EXCEPTION 'market_gate_6181:%', v_issue USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$function$;

-- market_commitment_6181_start_gate md5(prosrc)=e52771b1a8e48a2020bbb5eb8e353a2b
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

-- market_discretionary_finance_guard_2176 md5(prosrc)=8223e243e8c9bcf7fcd7f7efd506f018
CREATE OR REPLACE FUNCTION public.market_discretionary_finance_guard_2176()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_balance bigint; v_locked bigint;
BEGIN
 IF NOT public.market_atomic_payments_2176() OR NEW.amount>=0 THEN RETURN NEW; END IF;
 -- Youth-auction settlement shares academy_signing with optional intake. It
 -- pays an existing obligation; applying the purchase guard would count that
 -- same auction twice and could reject payment after senior placement.
 IF NEW.type='academy_signing' AND NEW.reason_code='auction_winner_payment'
    AND NEW.related_entity_type='auction' THEN RETURN NEW; END IF;
 IF NOT (NEW.type IN ('facility_purchase','scout_travel','staff_severance','academy_signing')
     OR coalesce(NEW.reason_code,'') IN ('transfer_purchase','swap_cash_delta','rider_release_buyout')) THEN RETURN NEW; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.team_id::text,0));
 IF NOT public.market_scope_2176(NEW.team_id,NULL) THEN RETURN NEW; END IF;
 SELECT balance INTO v_balance FROM teams WHERE id=NEW.team_id;
 v_locked:=public.team_market_commitment(NEW.team_id,NULL);
 IF v_locked>0 AND v_balance<v_locked THEN
   RAISE EXCEPTION 'market_gate_6181:insufficient_available_balance' USING ERRCODE='P0001',
     DETAIL=jsonb_build_object('available',greatest(coalesce(NEW.before_balance,v_balance-NEW.amount)-v_locked,0),'locked',v_locked)::text;
 END IF;
 RETURN NEW;
END; $function$;

-- market_scope_2176 md5(prosrc)=1f6a671409f2643c97c1924f61f9db32
CREATE OR REPLACE FUNCTION public.market_scope_2176(p_team_id uuid, p_auction_id uuid DEFAULT NULL::uuid, p_origin text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_stage jsonb;
BEGIN
  SELECT value INTO v_stage FROM public.app_config WHERE key='market_commitment_6181';
  IF v_stage IN ('"on"'::jsonb,'true'::jsonb) THEN RETURN true; END IF;
  IF v_stage IS DISTINCT FROM '"beta"'::jsonb OR p_team_id IS NULL THEN RETURN false; END IF;
  IF public.market_team_beta_2176(p_team_id) OR p_origin='auto_accept' THEN RETURN true; END IF;
  IF p_auction_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.auctions a
    WHERE a.id=p_auction_id AND a.origin='auto_accept' AND a.status IN ('active','extended')) THEN
    RETURN true;
  END IF;
  RETURN EXISTS (SELECT 1 FROM public.auctions a
    LEFT JOIN public.auction_proxy_bids p ON p.auction_id=a.id AND p.team_id=p_team_id
    WHERE a.origin='auto_accept' AND a.status IN ('active','extended')
      AND (a.seller_team_id=p_team_id OR a.current_bidder_id=p_team_id OR coalesce(p.max_amount,0)>0));
END; $function$;

-- market_squad_max md5(prosrc)=594448e8f3246a188d86298da8860b75
CREATE OR REPLACE FUNCTION public.market_squad_max()
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_catalog'
AS $function$ SELECT 30 $function$;

-- market_team_beta_2176 md5(prosrc)=14ff1fd9b9d84bf1243bc8300c736168
CREATE OR REPLACE FUNCTION public.market_team_beta_2176(p_team_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.teams t JOIN public.users u ON u.id=t.user_id
    WHERE t.id=p_team_id AND (u.role='admin' OR u.is_beta_tester IS TRUE))
$function$;

-- market_transport_2176 md5(prosrc)=13745a4f9d553453c0f570e7805e9b3f
CREATE OR REPLACE FUNCTION public.market_transport_2176()
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  SELECT coalesce((SELECT value IN ('"on"'::jsonb,'true'::jsonb,'"beta"'::jsonb)
    FROM public.app_config WHERE key='market_commitment_6181'),false)
$function$;

-- market_youth_seat_available_9158 md5(prosrc)=6c47b2e8a448ddc44233ddc1540c002e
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

-- match_auction_proxy_tie_6181 md5(prosrc)=e693aa201793e424ad5e52e40de00b55
CREATE OR REPLACE FUNCTION public.match_auction_proxy_tie_6181(p_auction_id uuid, p_team_id uuid, p_expected_price bigint, p_expected_leader_id uuid, p_bid_time timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  a public.auctions%ROWTYPE;
  v_cap bigint;
  v_issue text;
  v_rows integer;
BEGIN
  IF p_auction_id IS NULL OR p_team_id IS NULL OR p_expected_price IS NULL OR p_expected_price<=0
     OR p_expected_leader_id IS NULL OR p_expected_leader_id=p_team_id OR p_bid_time IS NULL THEN
    RAISE EXCEPTION 'match_auction_proxy_tie_6181: invalid argument' USING ERRCODE='22023';
  END IF;
  IF NOT public.market_transport_2176() THEN
    RAISE EXCEPTION 'market_gate_6181:price_changed' USING ERRCODE='P0001';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_team_id::text,0));
  SELECT * INTO a FROM public.auctions WHERE id=p_auction_id FOR UPDATE;
  IF NOT FOUND OR a.status IS NULL OR a.status NOT IN ('active','extended') THEN
    RAISE EXCEPTION 'auction_not_active' USING ERRCODE='P0001';
  END IF;
  SELECT max_amount INTO v_cap FROM public.auction_proxy_bids WHERE auction_id=p_auction_id AND team_id=p_team_id;
  IF a.current_price IS DISTINCT FROM p_expected_price OR a.current_bidder_id IS DISTINCT FROM p_expected_leader_id
     OR v_cap IS DISTINCT FROM p_expected_price THEN
    RAISE EXCEPTION 'market_gate_6181:price_changed' USING ERRCODE='P0001';
  END IF;
  v_issue:=public.market_bid_issue_scoped_2176(p_team_id,p_auction_id,p_expected_price,NOT coalesce(a.is_youth,false));
  IF v_issue IS NOT NULL THEN
    RAISE EXCEPTION 'market_gate_6181:%',v_issue USING ERRCODE='P0001';
  END IF;
  UPDATE public.auctions SET current_bidder_id=p_team_id
    WHERE id=p_auction_id AND status IN ('active','extended') AND current_price=p_expected_price
      AND current_bidder_id IS NOT DISTINCT FROM p_expected_leader_id;
  GET DIAGNOSTICS v_rows=ROW_COUNT;
  IF v_rows<>1 THEN RAISE EXCEPTION 'market_gate_6181:price_changed' USING ERRCODE='P0001'; END IF;
  INSERT INTO public.auction_bids(auction_id,team_id,amount,bid_time,triggered_extension,is_proxy)
    VALUES(p_auction_id,p_team_id,p_expected_price,p_bid_time,false,true);
END;
$function$;

-- place_auction_bid_6181 md5(prosrc)=676a397af0da6835702711eb384567ed
CREATE OR REPLACE FUNCTION public.place_auction_bid_6181(p_auction_id uuid, p_team_id uuid, p_amount bigint, p_bid_time timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE a public.auctions%ROWTYPE;
BEGIN
  IF p_auction_id IS NULL OR p_team_id IS NULL OR p_amount IS NULL OR p_amount<=0 OR p_bid_time IS NULL THEN
    RAISE EXCEPTION 'place_auction_bid_6181: invalid argument' USING ERRCODE='22023';
  END IF;
  IF NOT public.market_transport_2176() THEN
    RAISE EXCEPTION 'market_gate_6181:price_changed' USING ERRCODE='P0001';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_team_id::text,0));
  SELECT * INTO a FROM public.auctions WHERE id=p_auction_id FOR UPDATE;
  IF NOT FOUND OR a.status IS NULL OR a.status NOT IN ('active','extended') THEN
    RAISE EXCEPTION 'auction_not_active' USING ERRCODE='P0001';
  END IF;
  IF p_amount<a.current_price OR (p_amount=a.current_price AND a.current_bidder_id IS NOT NULL) THEN
    RAISE EXCEPTION 'market_gate_6181:price_changed' USING ERRCODE='P0001';
  END IF;
  INSERT INTO public.auction_bids(auction_id,team_id,amount,bid_time,triggered_extension,is_proxy)
    VALUES(p_auction_id,p_team_id,p_amount,p_bid_time,false,false);
  RETURN jsonb_build_object('previousLeader',a.current_bidder_id,'expectedPrice',p_amount,'expectedLeader',p_team_id,'placed',true)
    || public.try_auction_proxy_tie_6181(p_auction_id,a.current_bidder_id,p_amount,p_team_id,p_bid_time);
END;
$function$;

-- reject_late_auction_bid md5(prosrc)=92567b526a56cff406736e0eba5b11a8
CREATE OR REPLACE FUNCTION public.reject_late_auction_bid()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_calculated_end timestamptz;
  v_status text;
BEGIN
  SELECT calculated_end, status
  INTO v_calculated_end, v_status
  FROM public.auctions
  WHERE id = NEW.auction_id;

  IF v_calculated_end IS NULL THEN
    RAISE EXCEPTION 'auction_not_found' USING ERRCODE = 'P0002';
  END IF;

  -- Reject hvis bid_time >= calculated_end (samme semantik som JS isAuctionExpired:
  -- new Date() >= calculated_end). Cron'en finaliserer ved samme grænse.
  IF NEW.bid_time >= v_calculated_end THEN
    RAISE EXCEPTION 'auction_expired_at_insert (bid_time=% calculated_end=%)', NEW.bid_time, v_calculated_end
      USING ERRCODE = 'P0001';
  END IF;

  -- Reject hvis auktion ikke er aktiv. Belt-and-suspenders mod cron-finalize race
  -- (cron sætter status='completed'/'cancelled' før calculated_end-checken nødvendigvis
  -- ville fange den).
  IF v_status NOT IN ('active', 'extended') THEN
    RAISE EXCEPTION 'auction_not_active (status=%)', v_status
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$function$;

-- repay_loan_atomic md5(prosrc)=28bc70ca5b3470b9af800921c2adf51a
CREATE OR REPLACE FUNCTION public.repay_loan_atomic(p_loan_id uuid, p_team_id uuid, p_amount bigint, p_finance_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_loan loans;
  v_before_balance BIGINT;
  v_after_balance BIGINT;
  v_actual_amount BIGINT;
  v_new_remaining BIGINT;
  v_is_paid_off BOOLEAN;
  v_metadata JSONB;
  v_code_final TEXT;
  v_code_remaining TEXT;
  v_interest_paid BIGINT;
  v_principal_paid BIGINT;
BEGIN
  IF p_amount IS NULL OR p_amount < 1 THEN
    RAISE EXCEPTION 'p_amount skal være >= 1' USING ERRCODE = 'check_violation';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_team_id::text, 0));

  SELECT * INTO v_loan FROM loans WHERE id = p_loan_id FOR UPDATE;

  IF NOT FOUND OR v_loan.team_id <> p_team_id THEN
    RAISE EXCEPTION 'Lån ikke fundet' USING ERRCODE = 'no_data_found';
  END IF;

  IF v_loan.status = 'paid_off' THEN
    RAISE EXCEPTION 'Lånet er allerede betalt' USING ERRCODE = 'check_violation';
  END IF;

  v_actual_amount := LEAST(p_amount, v_loan.amount_remaining);

  SELECT balance INTO v_before_balance FROM teams WHERE id = p_team_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Team % not found', p_team_id USING ERRCODE = 'no_data_found';
  END IF;

  IF v_before_balance < v_actual_amount THEN
    RAISE EXCEPTION 'Ikke nok midler' USING ERRCODE = 'check_violation';
  END IF;

  v_new_remaining := v_loan.amount_remaining - v_actual_amount;
  v_is_paid_off := v_new_remaining <= 0;
  IF v_new_remaining < 0 THEN
    v_new_remaining := 0;
  END IF;

  -- #2326: interest-first split. GREATEST(...,0) forsvarer mod evt. negative
  -- accrued_interest-værdier fra manuelle datarettelser.
  v_interest_paid := LEAST(v_actual_amount, GREATEST(COALESCE(v_loan.accrued_interest, 0), 0));
  v_principal_paid := v_actual_amount - v_interest_paid;

  UPDATE teams
    SET balance = balance - v_actual_amount
    WHERE id = p_team_id
    RETURNING balance INTO v_after_balance;

  UPDATE loans
    SET amount_remaining = v_new_remaining,
        accrued_interest = GREATEST(COALESCE(accrued_interest, 0) - v_interest_paid, 0),
        status = CASE WHEN v_is_paid_off THEN 'paid_off' ELSE 'active' END,
        updated_at = now()
    WHERE id = p_loan_id;

  v_code_final := COALESCE(p_finance_payload->>'metadata_code_final', 'tx.loanRepaymentFinal');
  v_code_remaining := COALESCE(p_finance_payload->>'metadata_code_remaining', 'tx.loanRepaymentRemaining');

  v_metadata := CASE WHEN v_is_paid_off
    THEN jsonb_build_object('code', v_code_final, 'params', '{}'::jsonb)
    ELSE jsonb_build_object('code', v_code_remaining, 'params', jsonb_build_object('remaining', v_new_remaining))
  END;

  v_metadata := v_metadata || jsonb_build_object(
    'interest_paid', v_interest_paid,
    'principal_paid', v_principal_paid
  );

  INSERT INTO finance_transactions(
    team_id, type, amount, description,
    season_id, related_loan_id,
    actor_type, actor_id, source_path, reason_code,
    before_balance, after_balance,
    related_entity_type, related_entity_id, idempotency_key,
    metadata
  ) VALUES (
    p_team_id,
    'loan_repayment',
    -v_actual_amount,
    NULL,
    NULLIF(p_finance_payload->>'season_id', '')::UUID,
    p_loan_id,
    p_finance_payload->>'actor_type',
    NULLIF(p_finance_payload->>'actor_id', '')::UUID,
    p_finance_payload->>'source_path',
    p_finance_payload->>'reason_code',
    v_before_balance,
    v_after_balance,
    p_finance_payload->>'related_entity_type',
    NULLIF(p_finance_payload->>'related_entity_id', '')::UUID,
    NULLIF(p_finance_payload->>'idempotency_key', ''),
    v_metadata
  );

  RETURN jsonb_build_object(
    'paid', v_actual_amount,
    'remaining', v_new_remaining,
    'paid_off', v_is_paid_off,
    'balance', v_after_balance,
    'interest_paid', v_interest_paid,
    'principal_paid', v_principal_paid
  );
END;
$function$;

-- sync_legacy_auction_bid_8034 md5(prosrc)=750571b8022a7752591c504c9958bb7d
CREATE OR REPLACE FUNCTION public.sync_legacy_auction_bid_8034()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  a public.auctions;
BEGIN
  IF public.market_transport_2176() THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.team_id::text, 0));
  SELECT * INTO a FROM public.auctions WHERE id=NEW.auction_id FOR UPDATE;
  IF NOT FOUND OR a.status NOT IN ('active', 'extended') THEN
    RAISE EXCEPTION 'auction_not_active' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.amount < a.current_price OR
     (NEW.amount = a.current_price AND a.current_bidder_id IS NOT NULL
      AND a.current_bidder_id IS DISTINCT FROM NEW.team_id) THEN
    RAISE EXCEPTION 'market_gate_6181:price_changed' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.auctions SET current_price=NEW.amount, current_bidder_id=NEW.team_id
  WHERE id=a.id AND (current_price IS DISTINCT FROM NEW.amount OR current_bidder_id IS DISTINCT FROM NEW.team_id);
  RETURN NEW;
END;
$function$;

-- team_market_commitment md5(prosrc)=888285aea69652dc44723be0499efd4e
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

-- team_seat_commitment md5(prosrc)=a8d1677f0ee23f3c604e8a91855e411c
CREATE OR REPLACE FUNCTION public.team_seat_commitment(p_team_id uuid, p_exclude_auction_id uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT (SELECT count(*)::integer FROM public.riders r
          WHERE (r.team_id=p_team_id OR r.pending_team_id=p_team_id)
            AND coalesce(r.squad,'senior')='senior' AND r.is_retired IS NOT TRUE)
    + public.auction_reserved_places_8034(p_team_id, 'senior', p_exclude_auction_id);
$function$;

-- try_auction_proxy_tie_6181 md5(prosrc)=ef3558231b10334e897c2dc4ef08b610
CREATE OR REPLACE FUNCTION public.try_auction_proxy_tie_6181(p_auction_id uuid, p_incumbent_team_id uuid, p_price bigint, p_accepted_team_id uuid, p_bid_time timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_cap bigint;
  v_message text;
  v_result jsonb:=jsonb_build_object('tieResolved',true,'matchedTeam',NULL,'matchRejected',NULL);
BEGIN
  IF p_incumbent_team_id IS NULL OR p_incumbent_team_id=p_accepted_team_id THEN RETURN v_result; END IF;
  SELECT max_amount INTO v_cap FROM public.auction_proxy_bids WHERE auction_id=p_auction_id AND team_id=p_incumbent_team_id;
  IF v_cap IS DISTINCT FROM p_price THEN RETURN v_result; END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended(p_incumbent_team_id::text,0)) THEN
    RAISE EXCEPTION 'market_gate_6181:price_changed' USING ERRCODE='P0001';
  END IF;
  BEGIN
    PERFORM public.match_auction_proxy_tie_6181(p_auction_id,p_incumbent_team_id,p_price,p_accepted_team_id,p_bid_time);
    RETURN v_result||jsonb_build_object('matchedTeam',p_incumbent_team_id);
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    GET STACKED DIAGNOSTICS v_message=MESSAGE_TEXT;
    IF v_message='market_gate_6181:insufficient_available_balance' THEN
      RETURN v_result||jsonb_build_object('matchRejected','insufficient_available_balance');
    ELSIF v_message IN ('market_gate_6181:squad_full', 'market_gate_6181:club_roster_full') THEN
      RETURN v_result||jsonb_build_object('matchRejected','squad_full');
    END IF;
    RAISE;
  END;
END;
$function$;
