-- #3854 · Ægte kapacitet pr. talentspejder + præcision efter den spejder, der
-- lavede kigget (ejer-beslutning 4/12: A2).
--
-- 1) scout_actions.staff_id (nullable): hvilken spejder lavede netop dette kig.
--    NULL = standardspejderen eller et kig fra før denne migration. Bruges kun
--    når kontakten er tændt; slukket læses kolonnen ikke.
-- 2) scout_assignment_insert_guarded_3854: låser holdet, tæller aktive opgaver
--    (pr. spejder og for holdet) og indsætter kun under loftet. Lukker kapløbet
--    hvor to samtidige klik begge passerede Node-guarden (check-then-insert).
--    Bruges af Node-stien UANSET kontakten; slukket sender den kun holdloftet
--    (samme regel som i dag), tændt også spejderens eget loft.
-- 3) Beta-betalingsstiens scouting-funktion fra #2176 (slukket i prod 4/12) er
--    UÆNDRET: den låser holdet, men tjekker ikke loftet igen. Skal have samme
--    guard, før beta-betalingsstien tændes (opfølgning noteret på #3854).
-- 4) Kontakten app_config.scout_per_staff_3854 (off|beta|on), seedet "off".
--
-- Idempotent: ADD COLUMN IF NOT EXISTS, CREATE INDEX CONCURRENTLY IF NOT EXISTS,
-- CREATE OR REPLACE og ON CONFLICT DO NOTHING. Intet slettes eller omskrives.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.scout_actions
  ADD COLUMN IF NOT EXISTS staff_id uuid NULL REFERENCES public.team_staff(id) ON DELETE SET NULL;

INSERT INTO public.app_config(key, value, description)
  VALUES ('scout_per_staff_3854', '"off"'::jsonb,
          '#3854 Kapacitet pr. talentspejder + præcision efter spejderen der lavede kigget (off|beta|on)')
  ON CONFLICT (key) DO NOTHING;

-- Fælles guard. Kaldes med holdet allerede låst. NULL-loft = intet loft på den akse.
CREATE OR REPLACE FUNCTION public.scout_capacity_issue_3854(
  p_team_id uuid, p_staff_id uuid, p_staff_capacity int, p_team_capacity int)
RETURNS text LANGUAGE plpgsql STABLE SET search_path = public, pg_catalog AS $$
DECLARE v_team int; v_staff int;
BEGIN
  IF p_team_capacity IS NOT NULL THEN
    SELECT count(*) INTO v_team FROM scout_assignments
      WHERE team_id = p_team_id AND status = 'active';
    IF v_team >= p_team_capacity THEN RETURN 'capacity'; END IF;
  END IF;
  IF p_staff_capacity IS NOT NULL THEN
    SELECT count(*) INTO v_staff FROM scout_assignments
      WHERE team_id = p_team_id AND status = 'active' AND staff_id IS NOT DISTINCT FROM p_staff_id;
    IF v_staff >= p_staff_capacity THEN RETURN 'capacity'; END IF;
  END IF;
  RETURN NULL;
END; $$;
REVOKE ALL ON FUNCTION public.scout_capacity_issue_3854(uuid, uuid, int, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.scout_capacity_issue_3854(uuid, uuid, int, int) TO service_role;

-- Node-stien (legacy-betaling): lås, tjek, indsæt. Debiteringen sker bagefter
-- i Node som i dag (idempotent nøgle på assignment-id).
CREATE OR REPLACE FUNCTION public.scout_assignment_insert_guarded_3854(
  p_team_id uuid, p_assignment jsonb, p_staff_capacity int, p_team_capacity int)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
DECLARE v public.scout_assignments; v_issue text;
BEGIN
  IF p_team_id IS NULL OR (p_assignment->>'team_id')::uuid IS DISTINCT FROM p_team_id THEN
    RAISE EXCEPTION 'invalid scout assignment' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM teams WHERE id = p_team_id FOR UPDATE;
  v_issue := public.scout_capacity_issue_3854(
    p_team_id, (p_assignment->>'staff_id')::uuid, p_staff_capacity, p_team_capacity);
  IF v_issue IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'refused', 'error', v_issue);
  END IF;
  INSERT INTO scout_assignments(team_id, staff_id, kind, rider_id, target_level, mission_criteria,
                                travel_cost, started_on, ready_on, season_id)
  VALUES (p_team_id, (p_assignment->>'staff_id')::uuid, p_assignment->>'kind',
          (p_assignment->>'rider_id')::uuid, (p_assignment->>'target_level')::smallint,
          p_assignment->'mission_criteria', (p_assignment->>'travel_cost')::bigint,
          (p_assignment->>'started_on')::date, (p_assignment->>'ready_on')::date,
          (p_assignment->>'season_id')::uuid)
  RETURNING * INTO v;
  RETURN jsonb_build_object('status', 'created', 'assignment',
                            jsonb_build_object('id', v.id, 'created_at', v.created_at));
END; $$;
REVOKE ALL ON FUNCTION public.scout_assignment_insert_guarded_3854(uuid, jsonb, int, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.scout_assignment_insert_guarded_3854(uuid, jsonb, int, int) TO service_role;

COMMIT;

-- Indekset bygges uden for transaktionen med CONCURRENTLY, så spillernes læsninger
-- af scout_assignments ikke blokeres under byggeriet (lock-reglen, #6342).
CREATE INDEX CONCURRENTLY IF NOT EXISTS scout_assignments_team_active_staff_idx
  ON public.scout_assignments (team_id, staff_id) WHERE status = 'active';
