-- Refs #9302: commit an academy intake cohort with its receipt in one transaction.
BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.academy_season_intake_runs
  ADD COLUMN IF NOT EXISTS cutover_rider_ids uuid[],
  ADD COLUMN IF NOT EXISTS cutover_derived_at timestamptz;

CREATE OR REPLACE FUNCTION public.commit_cutover_academy_intake(
  p_team_id uuid, p_season_id uuid, p_candidates jsonb
) RETURNS uuid[]
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  candidate jsonb;
  rider public.riders%ROWTYPE;
  inserted_id uuid;
  inserted_ids uuid[] := ARRAY[]::uuid[];
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.seasons season
    JOIN public.season_cutover_readiness ready ON ready.to_season_id = season.id
    WHERE season.id = p_season_id AND season.status = 'upcoming'
      AND ready.season_end_completed_at IS NOT NULL AND ready.opened_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Academy cutover requires a preparing season' USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.academy_season_intake_runs(team_id, season_id)
  VALUES (p_team_id, p_season_id)
  ON CONFLICT (team_id, season_id) DO NOTHING;
  IF NOT FOUND THEN
    RETURN ARRAY[]::uuid[];
  END IF;

  FOR candidate IN SELECT value FROM jsonb_array_elements(p_candidates)
  LOOP
    rider := jsonb_populate_record(NULL::public.riders, candidate->'rider');
    INSERT INTO public.riders (
      firstname, lastname, birthdate, nationality_code, height, weight, potentiale, generation_tag, archetype_draw,
      base_talent, talent_ceiling, stat_fl, stat_bj, stat_kb, stat_bk, stat_tt, stat_prl, stat_bro, stat_sp,
      stat_acc, stat_ned, stat_udh, stat_mod, stat_res, stat_ftr
    ) VALUES (
      rider.firstname, rider.lastname, rider.birthdate, rider.nationality_code, rider.height, rider.weight,
      rider.potentiale, rider.generation_tag, rider.archetype_draw, rider.base_talent, rider.talent_ceiling,
      rider.stat_fl, rider.stat_bj, rider.stat_kb, rider.stat_bk, rider.stat_tt, rider.stat_prl, rider.stat_bro,
      rider.stat_sp, rider.stat_acc, rider.stat_ned, rider.stat_udh, rider.stat_mod, rider.stat_res, rider.stat_ftr
    ) RETURNING id INTO inserted_id;
    INSERT INTO public.academy_intake(team_id, rider_id, season_id, is_serious, status)
    VALUES (p_team_id, inserted_id, p_season_id, (candidate->>'is_serious')::boolean, 'offered');
    inserted_ids := array_append(inserted_ids, inserted_id);
  END LOOP;
  UPDATE public.academy_season_intake_runs SET cutover_rider_ids = inserted_ids
  WHERE team_id = p_team_id AND season_id = p_season_id;
  RETURN inserted_ids;
END;
$$;

REVOKE ALL ON FUNCTION public.commit_cutover_academy_intake(uuid,uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_cutover_academy_intake(uuid,uuid,jsonb) TO service_role;
CREATE OR REPLACE FUNCTION public.read_unfinished_cutover_academy_intake(p_season_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('team_id', team_id, 'cutover_rider_ids', cutover_rider_ids) ORDER BY team_id),
    '[]'::jsonb)
  FROM public.academy_season_intake_runs
  WHERE season_id = p_season_id AND cutover_rider_ids IS NOT NULL AND cutover_derived_at IS NULL;
$$;
REVOKE ALL ON FUNCTION public.read_unfinished_cutover_academy_intake(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_unfinished_cutover_academy_intake(uuid) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
