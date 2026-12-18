-- #9258 · Systemets udskudte frigivelse afgoeres i een transaktion.
--
-- Problemet: backenden udskoed systemets frigivelse (pension, kontraktudloeb, akademi)
-- midt i et etapeloeb i tre kald: indsaet raekken, laes om han er solgt, annuller igen.
-- Doede backenden imellem, eller var handlen endnu ikke committet, stod baade handlen
-- og frigivelsen, og frigivelsen vandt: koeberen fik aldrig rytteren.
--
-- To dele:
--   1. defer_system_release_9258(...): laaser rytteren, afgoer handel eller frigivelse og
--      skriver, alt i een transaktion. Svar (status):
--        pending             raekken er oprettet, aabne salgsopslag og tilbud er lukket
--        already_pending     han venter allerede (ogsaa managerens egen bestilling, #8153)
--        kept_deal           han er solgt og venter paa holdskiftet; handlen leveres
--                            (kun med p_keep_agreed_deal, dvs. ikke ved pension)
--        rider_on_auction    han er paa en aktiv auktion; intet er skrevet
--        rider_state_changed han er ikke laengere paa holdet; intet er skrevet
--   2. Vagt paa auctions: en rytter med en ventende frigivelse kan ikke saettes paa
--      auktion. Sammen med del 1 (og order_rider_release_8153, som ogsaa afviser en
--      rytter paa auktion) findes der aldrig en aktiv auktion og en ventende frigivelse
--      paa samme rytter. Derfor kan ingen byde paa en rytter, der er paa vej vaek.
--
-- Laaseraekkefoelge, som order_/execute_pending_rider_release_8153, auto_accept_* og
-- settle_sale_escrow: holdlaasen (auto_accept_lock_teams), saa rytter-raekken, til sidst
-- bestillings-raekken.
--   * En handel parkerer med UPDATE riders og holder rytter-raekken, til den committer.
--     Kom handlen foerst, venter funktionen og laeser bagefter den nye pending_team_id.
--     Kom funktionen foerst, venter handlen, og vagten fra #8153 afviser den.
--   * En ny auktion: vagten tager KEY SHARE paa rytteren (samme laas som fremmednoeglen),
--     som er i konflikt med funktionens FOR UPDATE. Vagten hedder zz_, saa den koerer
--     efter pengevagterne paa auctions (trg_market_commitment_6181_*), der tager
--     holdlaasen: raekkefoelgen er stadig hold foer rytter.
--
-- ADDITIV OG IDEMPOTENT. Applies post-merge af auto-migrate.yml (#2642). Ingen data
-- roeres. Mangler funktionen de foerste minutter efter deploy, fejler backenden lukket:
-- rytteren bliver paa holdet, fasen melder fejl og koeres igen.
--
-- POST-VERIFY (read-only, efter apply):
--   1. SELECT has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
--             has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth,
--             has_function_privilege('service_role', p.oid, 'EXECUTE') AS service
--        FROM pg_proc p WHERE p.proname = 'defer_system_release_9258';  -- false, false, true
--   2. SELECT tgenabled FROM pg_trigger WHERE tgrelid = 'public.auctions'::regclass
--        AND tgname = 'zz_pending_release_auction_guard_9258';  -- 1 raekke: O
--   3. SELECT count(*) FROM public.auctions a JOIN public.pending_rider_releases p
--        ON p.rider_id = a.rider_id AND p.status = 'pending'
--       WHERE a.status IN ('active','extended');  -- 0
--
-- Rollback:
--   DROP TRIGGER IF EXISTS zz_pending_release_auction_guard_9258 ON public.auctions;
--   DROP FUNCTION IF EXISTS public.pending_release_auction_guard_9258();
--   DROP FUNCTION IF EXISTS public.defer_system_release_9258(uuid, uuid, uuid, boolean, timestamptz);
--
-- Refs #9258

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.defer_system_release_9258(
  p_rider_id uuid,
  p_team_id uuid,
  p_race_id uuid,
  p_keep_agreed_deal boolean,
  p_now timestamptz
) RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, pg_catalog
AS $$
DECLARE
  r public.riders;
  v_existing public.pending_rider_releases;
  v_status text := 'pending';
BEGIN
  IF p_rider_id IS NULL OR p_team_id IS NULL OR p_race_id IS NULL
     OR p_keep_agreed_deal IS NULL OR p_now IS NULL THEN
    RAISE EXCEPTION 'defer_system_release_9258: invalid argument' USING ERRCODE = '22023';
  END IF;

  PERFORM public.auto_accept_lock_teams(p_team_id, p_team_id);
  SELECT * INTO r FROM public.riders WHERE id = p_rider_id FOR UPDATE;
  IF NOT FOUND OR r.team_id IS DISTINCT FROM p_team_id THEN
    RETURN jsonb_build_object('status', 'rider_state_changed');
  END IF;

  SELECT * INTO v_existing FROM public.pending_rider_releases
   WHERE rider_id = r.id AND status = 'pending';
  IF FOUND THEN
    v_status := 'already_pending';
  ELSIF p_keep_agreed_deal AND r.pending_team_id IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'kept_deal');
  ELSIF EXISTS (SELECT 1 FROM public.auctions a
                 WHERE a.rider_id = r.id AND a.status IN ('active', 'extended')) THEN
    RETURN jsonb_build_object('status', 'rider_on_auction');
  ELSE
    INSERT INTO public.pending_rider_releases (rider_id, team_id, race_id, fee, ordered_at, ordered_by)
    VALUES (r.id, p_team_id, p_race_id, 0, p_now, NULL);
  END IF;

  -- Han kan ikke handles, mens han venter (samme oprydning som order_rider_release_8153).
  UPDATE public.transfer_listings SET status = 'withdrawn'
   WHERE rider_id = r.id AND status IN ('open', 'negotiating');
  UPDATE public.transfer_offers SET status = 'withdrawn'
   WHERE rider_id = r.id AND status IN ('pending', 'countered', 'awaiting_confirmation');
  UPDATE public.swap_offers SET status = 'withdrawn'
   WHERE (offered_rider_id = r.id OR requested_rider_id = r.id)
     AND status IN ('pending', 'countered', 'awaiting_confirmation');

  RETURN jsonb_build_object('status', v_status);
END;
$$;

REVOKE ALL ON FUNCTION public.defer_system_release_9258(uuid, uuid, uuid, boolean, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.defer_system_release_9258(uuid, uuid, uuid, boolean, timestamptz) TO service_role;

-- SECURITY DEFINER som vagten fra #8153: en sti uden rettigheder paa tabellen faar den
-- rigtige afvisning og ikke en rettighedsfejl.
CREATE OR REPLACE FUNCTION public.pending_release_auction_guard_9258()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
BEGIN
  -- Vent paa en igangvaerende bestilling, foer der laeses.
  PERFORM 1 FROM public.riders WHERE id = NEW.rider_id FOR KEY SHARE;
  IF EXISTS (SELECT 1 FROM public.pending_rider_releases p
              WHERE p.rider_id = NEW.rider_id AND p.status = 'pending') THEN
    RAISE EXCEPTION 'rider_pending_release_8153: rider % is leaving his team after a stage race and cannot be auctioned', NEW.rider_id
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.pending_release_auction_guard_9258() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS zz_pending_release_auction_guard_9258 ON public.auctions;
CREATE TRIGGER zz_pending_release_auction_guard_9258
  BEFORE INSERT ON public.auctions
  FOR EACH ROW
  WHEN (NEW.status IN ('active', 'extended'))
  EXECUTE FUNCTION public.pending_release_auction_guard_9258();

NOTIFY pgrst, 'reload schema';
COMMIT;
