-- Refs #9302. Preserve the audit claim while letting a later worker finish.
BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.season_cutover_readiness
  ADD COLUMN IF NOT EXISTS standings_completed_at timestamptz,
  ADD COLUMN IF NOT EXISTS movement_completed_at timestamptz,
  ADD COLUMN IF NOT EXISTS sponsor_objectives_completed_at timestamptz,
  ADD COLUMN IF NOT EXISTS start_completed_at timestamptz,
  ADD COLUMN IF NOT EXISTS finalization_completed_at timestamptz,
  ADD COLUMN IF NOT EXISTS worker_token uuid,
  ADD COLUMN IF NOT EXISTS worker_expires_at timestamptz;

CREATE OR REPLACE FUNCTION public.claim_season_cutover(
  p_from uuid, p_to uuid, p_token uuid, p_now timestamptz
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  receipt public.season_cutover_readiness%ROWTYPE;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_token IS NULL OR p_now IS NULL THEN
    RAISE EXCEPTION 'Missing season cutover claim input' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('season-cutover:' || p_from::text,0));
  SELECT * INTO receipt FROM public.season_cutover_readiness WHERE from_season_id = p_from FOR UPDATE;
  IF FOUND AND receipt.to_season_id <> p_to THEN
    RAISE EXCEPTION 'Season cutover target changed' USING ERRCODE = '55000';
  END IF;
  IF receipt.finalization_completed_at IS NOT NULL THEN
    RETURN jsonb_build_object('status','already_published');
  END IF;
  IF receipt.opened_at IS NULL AND NOT EXISTS (
    SELECT 1 FROM public.seasons old JOIN public.seasons next ON next.number = old.number + 1
    WHERE old.id = p_from AND next.id = p_to AND old.status = 'active' AND next.status = 'upcoming'
      AND old.number >= 6
  ) THEN
    RAISE EXCEPTION 'Season cutover requires an active source and upcoming successor' USING ERRCODE = '55000';
  END IF;
  IF receipt.worker_token IS DISTINCT FROM p_token AND receipt.worker_expires_at > p_now THEN
    RETURN jsonb_build_object('status','busy');
  END IF;

  IF receipt.from_season_id IS NULL THEN
    INSERT INTO public.season_end_claims (season_id, claimed_at) VALUES (p_from,p_now)
    ON CONFLICT (season_id) DO NOTHING;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Outstanding legacy season-end claim has unknown progress' USING ERRCODE = '55000';
    END IF;
    INSERT INTO public.season_cutover_readiness (from_season_id,to_season_id)
    VALUES (p_from,p_to);
  END IF;
  UPDATE public.season_cutover_readiness
  SET worker_token = p_token, worker_expires_at = p_now + interval '30 minutes'
  WHERE from_season_id = p_from
  RETURNING * INTO receipt;
  RETURN jsonb_build_object('status','claimed','standings_completed_at',receipt.standings_completed_at,
    'season_end_completed_at',receipt.season_end_completed_at,'movement_completed_at',receipt.movement_completed_at,'start_completed_at',receipt.start_completed_at,
    'sponsor_objectives_completed_at',receipt.sponsor_objectives_completed_at,'opened_at',receipt.opened_at);
END;
$$;

CREATE OR REPLACE FUNCTION public.record_season_cutover_progress(
  p_from uuid, p_to uuid, p_token uuid, p_phase text, p_now timestamptz
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  receipt public.season_cutover_readiness%ROWTYPE;
BEGIN
  SELECT * INTO receipt FROM public.season_cutover_readiness
  WHERE from_season_id = p_from AND to_season_id = p_to FOR UPDATE;
  IF NOT FOUND OR p_token IS NULL OR p_now IS NULL OR receipt.worker_token IS DISTINCT FROM p_token
      OR receipt.worker_expires_at IS NULL OR receipt.worker_expires_at <= p_now THEN
    RAISE EXCEPTION 'Season cutover worker no longer owns the claim' USING ERRCODE = '55000';
  END IF;
  IF p_phase = 'standings' AND receipt.opened_at IS NULL THEN
    UPDATE public.season_cutover_readiness SET standings_completed_at = COALESCE(standings_completed_at,p_now)
    WHERE from_season_id = p_from;
  ELSIF p_phase = 'movement' AND receipt.standings_completed_at IS NOT NULL AND receipt.opened_at IS NULL THEN
    UPDATE public.season_cutover_readiness SET movement_completed_at = COALESCE(movement_completed_at,p_now)
    WHERE from_season_id = p_from;
  ELSIF p_phase = 'season_end' AND receipt.standings_completed_at IS NOT NULL AND receipt.opened_at IS NULL THEN
    UPDATE public.season_cutover_readiness SET season_end_completed_at = COALESCE(season_end_completed_at,p_now)
    WHERE from_season_id = p_from;
  ELSIF p_phase = 'sponsor_objectives' AND receipt.season_end_completed_at IS NOT NULL AND receipt.opened_at IS NULL THEN
    UPDATE public.season_cutover_readiness SET sponsor_objectives_completed_at = COALESCE(sponsor_objectives_completed_at,p_now)
    WHERE from_season_id = p_from;
  ELSIF p_phase = 'season_start' AND receipt.season_end_completed_at IS NOT NULL AND receipt.opened_at IS NULL THEN
    UPDATE public.season_cutover_readiness SET start_completed_at = COALESCE(start_completed_at,p_now)
    WHERE from_season_id = p_from;
  ELSIF p_phase = 'finalization' AND receipt.opened_at IS NOT NULL THEN
    UPDATE public.season_cutover_readiness SET finalization_completed_at = COALESCE(finalization_completed_at,p_now),
      worker_token = NULL, worker_expires_at = NULL
    WHERE from_season_id = p_from;
  ELSIF p_phase = 'release' THEN
    UPDATE public.season_cutover_readiness SET worker_token = NULL, worker_expires_at = NULL
    WHERE from_season_id = p_from;
  ELSE
    RAISE EXCEPTION 'Season cutover phase is out of order' USING ERRCODE = '55000';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_season_cutover(uuid,uuid,uuid,timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_season_cutover_progress(uuid,uuid,uuid,text,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_season_cutover(uuid,uuid,uuid,timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_season_cutover_progress(uuid,uuid,uuid,text,timestamptz) TO service_role;
CREATE OR REPLACE FUNCTION public.move_cutover_team(
  p_from uuid, p_token uuid, p_now timestamptz, p_team_id uuid, p_division integer, p_pool_id integer
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM 1 FROM public.season_cutover_readiness ready
  WHERE ready.from_season_id = p_from AND ready.worker_token = p_token AND ready.worker_expires_at > p_now
    AND ready.opened_at IS NULL AND ready.movement_completed_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Season cutover worker no longer owns division movement' USING ERRCODE = '55000';
  END IF;
  UPDATE public.teams SET division = p_division, league_division_id = p_pool_id WHERE id = p_team_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing team for cutover division movement' USING ERRCODE = '55000'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.move_cutover_team(uuid,uuid,timestamptz,uuid,integer,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.move_cutover_team(uuid,uuid,timestamptz,uuid,integer,integer) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
