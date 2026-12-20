-- #9138: use the same offered-intake predicate as riders RLS for all
-- Rider Database reads, including staff sessions. Keep the underlying RLS
-- and column privileges in force and leave the admin tools on public.riders.
BEGIN;

CREATE OR REPLACE VIEW public.rider_database_riders
WITH (security_invoker = true) AS
SELECT r.id, r.firstname, r.lastname, r.birthdate, r.salary, r.market_value,
       r.prize_earnings_bonus, r.current_production_value, r.is_u25,
       r.nationality_code, r.primary_type, r.secondary_type, r.popularity,
       r.reputation, r.team_id, r.pending_team_id, r.is_retired, r.owner_is_ai,
       r.best_role, r.contract_end_season, r.best_role_rating
FROM public.riders AS r
WHERE NOT (r.id IN (SELECT public.offered_intake_rider_ids()));

REVOKE ALL ON public.rider_database_riders FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.rider_database_riders TO authenticated, service_role;

-- A single service-role request validates the full sort input. Returning a
-- scalar array keeps PostgREST's row limit from truncating the allowed IDs.
CREATE OR REPLACE FUNCTION public.rider_database_visible_ids(p_ids uuid[])
RETURNS uuid[]
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = pg_catalog
AS $$
  SELECT COALESCE(array_agg(r.id), ARRAY[]::uuid[])
  FROM public.rider_database_riders AS r
  WHERE r.id = ANY(p_ids);
$$;

REVOKE ALL ON FUNCTION public.rider_database_visible_ids(uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rider_database_visible_ids(uuid[]) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
