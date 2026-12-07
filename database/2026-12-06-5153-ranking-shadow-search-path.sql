-- #5153 / Supabase-advisor function_search_path_mutable (6/12).
-- dashboard_rider_ranking_shadow (#8215) manglede fast search_path. Funktionen er
-- SECURITY INVOKER og bruger kun fuldt kvalificerede navne, saa resultatet er uaendret;
-- dette er ren haerdning. Idempotent.
ALTER FUNCTION public.dashboard_rider_ranking_shadow(uuid, integer)
  SET search_path = public, pg_temp;

-- Verify (koeres post-merge): proconfig skal indeholde search_path=public, pg_temp
-- SELECT proconfig FROM pg_proc WHERE proname = 'dashboard_rider_ranking_shadow';
