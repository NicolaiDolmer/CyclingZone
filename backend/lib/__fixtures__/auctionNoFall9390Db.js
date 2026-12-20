// #9390: minimal tables and the prod triggers (pg_get_triggerdef, 20/12) for the
// auction no-fall tests (PGlite and PostgreSQL 17).
// Fixed test timeline (AGENTS rule 16). Auctions end far in the future unless a
// scenario sets the end itself, so the wall clock never decides a result.
export const FUTURE = "2099-01-01T00:00:00Z";

export const SCHEMA = `
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  CREATE TABLE public.app_config(key text PRIMARY KEY, value jsonb);
  CREATE TABLE public.users(id uuid PRIMARY KEY, role text);
  CREATE TABLE public.teams(id uuid PRIMARY KEY, user_id uuid, is_ai boolean DEFAULT false, is_bank boolean DEFAULT false,
    is_frozen boolean DEFAULT false, transfer_frozen boolean DEFAULT false, balance bigint DEFAULT 0, division integer DEFAULT 3);
  CREATE TABLE public.seasons(id uuid PRIMARY KEY, status text, number integer);
  CREATE TABLE public.riders(id uuid PRIMARY KEY, team_id uuid, ai_team_id uuid, pending_team_id uuid, squad text,
    is_academy boolean DEFAULT false, is_retired boolean DEFAULT false, birthdate date, pending_academy_signing boolean DEFAULT false,
    market_value bigint, base_value bigint, salary bigint);
  CREATE TABLE public.auctions(id uuid PRIMARY KEY, rider_id uuid, seller_team_id uuid, current_bidder_id uuid, status text,
    is_youth boolean DEFAULT false, reservation_squad text, created_at timestamptz DEFAULT '2031-03-01T12:00:00Z',
    starting_price bigint DEFAULT 0, current_price bigint DEFAULT 0, min_increment bigint DEFAULT 1,
    calculated_end timestamptz DEFAULT '${FUTURE}', requested_start timestamptz, actual_end timestamptz, origin text,
    is_guaranteed_sale boolean DEFAULT false, guaranteed_price bigint, is_flash boolean DEFAULT false, extension_count integer DEFAULT 0);
  CREATE TABLE public.auction_bids(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), auction_id uuid, team_id uuid, amount bigint,
    bid_time timestamptz DEFAULT now(), triggered_extension boolean DEFAULT false, is_proxy boolean DEFAULT false);
  CREATE TABLE public.auction_proxy_bids(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), auction_id uuid, team_id uuid,
    max_amount bigint, created_at timestamptz DEFAULT now(), UNIQUE (auction_id, team_id));
  CREATE TABLE public.finance_transactions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid, type text, amount bigint,
    description text, season_id uuid, race_id uuid, created_at timestamptz DEFAULT now(), related_loan_id uuid, actor_type text,
    actor_id uuid, source_path text, reason_code text, before_balance bigint, after_balance bigint, related_entity_type text,
    related_entity_id uuid, idempotency_key text UNIQUE, metadata jsonb);
  CREATE TABLE public.academy_intake(id uuid PRIMARY KEY, team_id uuid, rider_id uuid, season_id uuid, status text,
    resolved_at timestamptz, signing_fee bigint, source text);
  CREATE TABLE public.academy_graduation(id uuid PRIMARY KEY, team_id uuid, rider_id uuid, status text, resolved_at timestamptz,
    from_squad text, to_squad text, automatic boolean DEFAULT false);
  CREATE TABLE public.loans(id uuid PRIMARY KEY, team_id uuid, status text, amount_remaining bigint, accrued_interest bigint DEFAULT 0,
    updated_at timestamptz);
`;

// The prod triggers that these scenarios pass through (pg_get_triggerdef, 20/12).
export const PROD_TRIGGERS = `
  CREATE TRIGGER reject_late_auction_bid_trigger BEFORE INSERT ON public.auction_bids FOR EACH ROW EXECUTE FUNCTION public.reject_late_auction_bid();
  CREATE TRIGGER trg_market_commitment_6181_bid BEFORE INSERT ON public.auction_bids FOR EACH ROW EXECUTE FUNCTION public.market_commitment_6181_bid_gate();
  CREATE TRIGGER trg_sync_legacy_auction_bid_8034 BEFORE INSERT ON public.auction_bids FOR EACH ROW EXECUTE FUNCTION public.sync_legacy_auction_bid_8034();
  CREATE TRIGGER trg_market_commitment_6181_proxy BEFORE INSERT OR UPDATE OF max_amount, team_id, auction_id ON public.auction_proxy_bids FOR EACH ROW EXECUTE FUNCTION public.market_commitment_6181_proxy_gate();
  CREATE TRIGGER a_market_commitment_6181_start BEFORE INSERT ON public.auctions FOR EACH ROW EXECUTE FUNCTION public.market_commitment_6181_start_gate();
  CREATE TRIGGER enforce_club_opening_bid_cap_8034 BEFORE INSERT OR UPDATE OF current_bidder_id, status, reservation_squad ON public.auctions FOR EACH ROW WHEN (((new.current_bidder_id IS NOT NULL) AND (new.status = ANY (ARRAY['active'::text, 'extended'::text])))) EXECUTE FUNCTION public.enforce_club_opening_bid_cap_8034();
  CREATE TRIGGER market_discretionary_finance_guard_2176 BEFORE INSERT ON public.finance_transactions FOR EACH ROW EXECUTE FUNCTION public.market_discretionary_finance_guard_2176();
  CREATE TRIGGER enforce_club_roster_cap_8034 BEFORE INSERT OR UPDATE OF team_id, pending_team_id, is_retired, squad ON public.riders FOR EACH ROW EXECUTE FUNCTION public.enforce_club_roster_cap_8034();
`;

