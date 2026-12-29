-- #9993: roller og ordrer i ét gem. Enten bliver hele planen gemt, eller også intet.
--
-- Et gem fra taktikfanen var to kald: rollerne blev skrevet, og blev ordren afvist bagefter, stod holdet
-- med en halv plan. Funktionen her kalder den eksisterende save_race_tactics_7864 to gange i SAMME
-- transaktion: først rollerne, så ordrerne. Fejler én etape, rulles alt tilbage. Alle regler (lås ved
-- start, versionstjek, tilmeldte ryttere) bliver i den gamle funktion.
--
-- Låserækkefølge: alle etapers advisory-lås tages først, i stigende orden, præcis som i den gamle funktion.
-- Ændrer ingen rækker. Idempotent. APPLY IKKE her: auto-migrate.yml applier post-merge (#2642).
-- Før den er kørt, gemmer serveren i to kald som før.
-- ROLLBACK: DROP FUNCTION IF EXISTS public.save_race_tactics_plan_9993(uuid, uuid, jsonb, jsonb, timestamptz);
-- VERIFY:   SELECT count(*) = 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'save_race_tactics_plan_9993';
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.save_race_tactics_plan_9993(
  p_team_id uuid, p_race_id uuid, p_role_plans jsonb, p_order_plans jsonb, p_now timestamptz
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_stage integer;
  v_roles jsonb := '{"applied":[]}'::jsonb;
  v_orders jsonb;
BEGIN
  IF p_team_id IS NULL OR p_race_id IS NULL
    OR jsonb_typeof(p_role_plans) IS DISTINCT FROM 'array'
    OR jsonb_typeof(p_order_plans) IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_order_plans) = 0 THEN
    RAISE EXCEPTION 'team_orders_invalid_body';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_role_plans || p_order_plans) x
    WHERE coalesce(x->>'stage_number','') !~ '^[1-9][0-9]*$') THEN
    RAISE EXCEPTION 'team_orders_invalid_body';
  END IF;

  FOR v_stage IN SELECT DISTINCT (x->>'stage_number')::integer FROM jsonb_array_elements(p_role_plans || p_order_plans) x ORDER BY 1 LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('race-tactics:' || p_team_id::text || ':' || p_race_id::text || ':' || v_stage::text, 0));
  END LOOP;

  IF jsonb_array_length(p_role_plans) > 0 THEN
    v_roles := public.save_race_tactics_7864(p_team_id, p_race_id, 'roles', p_role_plans, p_now);
  END IF;
  v_orders := public.save_race_tactics_7864(p_team_id, p_race_id, 'orders', p_order_plans, p_now);
  RETURN jsonb_build_object('roles', v_roles->'applied', 'orders', v_orders->'applied');
END;
$function$;
REVOKE ALL ON FUNCTION public.save_race_tactics_plan_9993(uuid, uuid, jsonb, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_race_tactics_plan_9993(uuid, uuid, jsonb, jsonb, timestamptz) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
