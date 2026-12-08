-- Refs #9302. Apply only as part of the reviewed season-transition release.
-- data-api-access: {"table":"public.global_rank_rollover_claims","roles":{"anon":[],"authenticated":[],"service_role":[]},"reason":"Only the owner of the rollover RPC reads and inserts claims"}
BEGIN;

CREATE TABLE IF NOT EXISTS public.global_rank_rollover_claims (
  completed_season_id uuid PRIMARY KEY REFERENCES public.seasons (id)
);
ALTER TABLE public.global_rank_rollover_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.global_rank_rollover_claims FROM PUBLIC, anon, authenticated, service_role;

-- Preserve the installed scoring and publication function, including #5692.
DO $$
BEGIN
  IF to_regprocedure('public.apply_global_rank_season_rollover_unclaimed(uuid)') IS NULL THEN
    ALTER FUNCTION public.apply_global_rank_season_rollover(uuid)
      RENAME TO apply_global_rank_season_rollover_unclaimed;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_global_rank_season_rollover_unclaimed(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.apply_global_rank_season_rollover(p_completed_season_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  next_season_id uuid;
BEGIN
  -- Use the same lock as publication to serialize rollover and rank refresh.
  PERFORM pg_advisory_xact_lock(hashtextextended('cz-ranking-refresh', 0));

  IF EXISTS (
    SELECT 1 FROM public.global_rank_rollover_claims
    WHERE completed_season_id = p_completed_season_id
  ) THEN
    RETURN 'already_applied';
  END IF;

  SELECT current_season.id INTO next_season_id
  FROM public.seasons AS previous
  JOIN public.seasons AS current_season ON current_season.number = previous.number + 1
  WHERE previous.id = p_completed_season_id
    AND previous.number >= 6
    AND previous.status = 'completed'
    AND current_season.status = 'active'
    AND NOT EXISTS (
      SELECT 1 FROM public.seasons AS other_active
      WHERE other_active.status = 'active' AND other_active.id <> current_season.id
    );

  IF next_season_id IS NULL THEN
    RAISE EXCEPTION 'Rollover requires the completed predecessor of the active season'
      USING ERRCODE = '55000';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.global_rank_season_start_snapshot WHERE season_id = next_season_id
  ) THEN
    RAISE EXCEPTION 'Season-start ranking snapshot exists without a rollover claim'
      USING ERRCODE = '55000';
  END IF;

  -- A failed scoring or publication statement rolls back the claim too.
  INSERT INTO public.global_rank_rollover_claims (completed_season_id)
  VALUES (p_completed_season_id);
  PERFORM public.apply_global_rank_season_rollover_unclaimed(p_completed_season_id);
  RETURN 'applied';
END;
$$;

REVOKE ALL ON FUNCTION public.apply_global_rank_season_rollover(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_global_rank_season_rollover(uuid) TO service_role;
NOTIFY pgrst, 'reload schema';

COMMIT;

