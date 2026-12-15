-- Refs #9302. Apply the board counters and their durable season receipt atomically.
BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.board_plan_snapshots
  ADD COLUMN IF NOT EXISTS cutover_committed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS cutover_effects_completed_at timestamptz;

-- data-api-access: {"table":"public.season_cutover_board_replay","roles":{"anon":[],"authenticated":[],"service_role":[]},"reason":"The original board inputs are only read through the service RPC on restart"}
CREATE TABLE IF NOT EXISTS public.season_cutover_board_replay (
  board_id uuid NOT NULL REFERENCES public.board_profiles(id) ON DELETE CASCADE,
  season_id uuid NOT NULL REFERENCES public.seasons(id),
  basis jsonb NOT NULL,
  PRIMARY KEY (board_id, season_id)
);
ALTER TABLE public.season_cutover_board_replay ADD COLUMN IF NOT EXISTS replacement_result jsonb;
ALTER TABLE public.season_cutover_board_replay ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.season_cutover_board_replay FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.read_cutover_board_replay(p_team_id uuid,p_season_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('board_id',snapshot.board_id,
    'cutover_effects_completed_at',snapshot.cutover_effects_completed_at,'basis',replay.basis)), '[]'::jsonb)
  FROM public.board_plan_snapshots snapshot
  JOIN public.season_cutover_board_replay replay USING (board_id,season_id)
  WHERE snapshot.team_id = p_team_id AND snapshot.season_id = p_season_id AND snapshot.cutover_committed;
$$;

REVOKE ALL ON FUNCTION public.read_cutover_board_replay(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_cutover_board_replay(uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.commit_cutover_board_season_end(
  p_season_id uuid, p_expected_updated_at timestamptz, p_snapshot jsonb, p_patch jsonb, p_replay jsonb DEFAULT '{}'::jsonb
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  snapshot public.board_plan_snapshots%ROWTYPE;
  patch public.board_profiles%ROWTYPE;
  board public.board_profiles%ROWTYPE;
BEGIN
  snapshot := jsonb_populate_record(NULL::public.board_plan_snapshots, p_snapshot);
  patch := jsonb_populate_record(NULL::public.board_profiles, p_patch);
  SELECT * INTO board FROM public.board_profiles WHERE id = snapshot.board_id FOR UPDATE;
  IF NOT FOUND OR board.team_id IS DISTINCT FROM snapshot.team_id
      OR p_season_id IS NULL OR snapshot.season_id IS DISTINCT FROM p_season_id THEN
    RAISE EXCEPTION 'Invalid cutover board snapshot identity' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.board_plan_snapshots
    WHERE board_id = board.id AND season_id = p_season_id AND cutover_committed
  ) THEN
    RETURN 'already_applied';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.seasons
    WHERE id = p_season_id AND status = 'active' AND number >= 6 AND number = snapshot.season_number
  ) THEN
    RAISE EXCEPTION 'Board cutover requires the active outgoing season' USING ERRCODE = '55000';
  END IF;
  IF board.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'Board changed during season-end preparation' USING ERRCODE = '40001';
  END IF;

  INSERT INTO public.board_plan_snapshots (
    team_id, board_id, season_id, season_number, season_within_plan, stage_wins, gc_wins,
    division_rank, satisfaction_delta, goals_met, goals_total, u25_stat_sum, u25_count, cutover_committed
  )
  VALUES (
    snapshot.team_id, snapshot.board_id, p_season_id, snapshot.season_number, snapshot.season_within_plan,
    snapshot.stage_wins, snapshot.gc_wins, snapshot.division_rank, snapshot.satisfaction_delta, snapshot.goals_met,
    snapshot.goals_total, snapshot.u25_stat_sum, snapshot.u25_count, true
  )
  ON CONFLICT (board_id, season_id) DO NOTHING;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Board has a season snapshot without an atomic receipt' USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.season_cutover_board_replay (board_id,season_id,basis)
  VALUES (snapshot.board_id,p_season_id,p_replay);

  UPDATE public.board_profiles SET
    satisfaction = patch.satisfaction, budget_modifier = patch.budget_modifier,
    seasons_completed = patch.seasons_completed, cumulative_stage_wins = patch.cumulative_stage_wins,
    cumulative_gc_wins = patch.cumulative_gc_wins,
    negotiation_status = COALESCE(patch.negotiation_status, board.negotiation_status),
    plan_start_season_number = COALESCE(patch.plan_start_season_number, board.plan_start_season_number),
    plan_end_season_number = COALESCE(patch.plan_end_season_number, board.plan_end_season_number),
    updated_at = patch.updated_at
  WHERE id = board.id;
  RETURN 'applied';
END;
$$;

REVOKE ALL ON FUNCTION public.commit_cutover_board_season_end(uuid, timestamptz, jsonb, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_cutover_board_season_end(uuid, timestamptz, jsonb, jsonb, jsonb) TO service_role;
CREATE OR REPLACE FUNCTION public.commit_cutover_chairman_replacement(
  p_season_id uuid,p_board_id uuid,p_team_id uuid,p_expected_counter integer,p_counter integer,
  p_replacement jsonb,p_result jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  receipt public.season_cutover_board_replay%ROWTYPE;
  current_counter integer;
BEGIN
  SELECT replay.* INTO receipt FROM public.season_cutover_board_replay replay
  JOIN public.board_profiles board ON board.id = replay.board_id
  WHERE replay.board_id = p_board_id AND replay.season_id = p_season_id AND board.team_id = p_team_id
  FOR UPDATE OF replay;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No board cutover receipt for chairman replacement' USING ERRCODE = '55000';
  END IF;
  IF receipt.replacement_result IS NOT NULL THEN
    RETURN receipt.replacement_result;
  END IF;
  SELECT COALESCE(consecutive_low_satisfaction_expirations,0) INTO current_counter
  FROM public.teams WHERE id = p_team_id FOR UPDATE;
  IF NOT FOUND OR current_counter IS DISTINCT FROM p_expected_counter THEN
    RAISE EXCEPTION 'Chairman replacement counter changed during preparation' USING ERRCODE = '40001';
  END IF;
  IF p_replacement IS NOT NULL AND p_replacement <> 'null'::jsonb THEN
    DELETE FROM public.team_board_members
    WHERE id = (p_replacement->>'old_id')::uuid AND team_id = p_team_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Chairman changed during replacement preparation' USING ERRCODE = '40001';
    END IF;
    INSERT INTO public.team_board_members(team_id,archetype_key,selection_kind,alignment_score,is_chairman)
    VALUES (p_team_id,p_replacement->>'new_key','identity',(p_replacement->>'alignment')::numeric,true);
  END IF;
  UPDATE public.teams SET consecutive_low_satisfaction_expirations = p_counter WHERE id = p_team_id;
  UPDATE public.season_cutover_board_replay SET replacement_result = p_result
  WHERE board_id = p_board_id AND season_id = p_season_id;
  RETURN p_result;
END;
$$;

REVOKE ALL ON FUNCTION public.commit_cutover_chairman_replacement(uuid,uuid,uuid,integer,integer,jsonb,jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_cutover_chairman_replacement(uuid,uuid,uuid,integer,integer,jsonb,jsonb)
  TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
