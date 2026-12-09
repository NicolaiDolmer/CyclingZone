-- Refs #9302: run the existing promotion phase while the prepared target is still upcoming.
BEGIN;

CREATE OR REPLACE FUNCTION public.promote_season_squads_7323(
  p_season_id uuid,
  p_transition_at timestamptz,
  p_moves jsonb
)
RETURNS TABLE (rider_id uuid, team_id uuid, to_squad text, firstname text, lastname text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  locked_team_id uuid;
  -- Prod's migration role may not attach a custom setting to a function
  -- (permission denied, 25/11). Set it in the body and restore the caller's
  -- value on exit. An exception rolls the local setting back with the work.
  prev_promotion text := pg_catalog.current_setting('cyclingzone.season_squad_promotion', true);
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.seasons s
    LEFT JOIN public.season_cutover_readiness ready ON ready.to_season_id = s.id
    WHERE s.id = p_season_id AND (
      s.status = 'active' OR (
        s.number >= 7 AND s.status = 'upcoming' AND ready.season_end_completed_at IS NOT NULL
        AND ready.opened_at IS NULL AND ready.worker_token IS NOT NULL AND ready.worker_expires_at > p_transition_at
      )
    )
  ) THEN
    RAISE EXCEPTION 'Youth squad promotion requires the active or preparing target season';
  END IF;
  PERFORM pg_catalog.set_config('cyclingzone.season_squad_promotion', 'on', true);

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('squad-promotion:' || p_season_id, 0));
  -- Use the same lock as voluntary squad moves and youth acquisitions.
  FOR locked_team_id IN
    SELECT DISTINCT x.team_id FROM pg_catalog.jsonb_to_recordset(p_moves) AS x(team_id uuid)
    WHERE x.team_id IS NOT NULL ORDER BY x.team_id
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(locked_team_id::text, 0));
  END LOOP;

  WITH requested AS (
    SELECT *
    FROM pg_catalog.jsonb_to_recordset(p_moves)
      AS x(rider_id uuid, team_id uuid, from_squad text, to_squad text)
    WHERE (x.from_squad = 'junior' AND x.to_squad IN ('u23', 'senior'))
       OR (x.from_squad = 'u23' AND x.to_squad = 'senior')
  ), moved AS (
    UPDATE public.riders r
    SET squad = x.to_squad, is_academy = x.to_squad <> 'senior',
        promotion_pending_to = NULL, promotion_pending_since = NULL
    FROM requested x
    WHERE r.id = x.rider_id AND r.team_id = x.team_id
      AND r.squad = x.from_squad AND r.is_retired IS NOT TRUE
      AND COALESCE(r.pending_team_id, r.team_id) = r.team_id
    RETURNING r.id, r.team_id, x.from_squad, r.squad
  )
  INSERT INTO public.academy_graduation
    (rider_id, team_id, season_id, from_squad, to_squad, status, deadline, resolved_at, automatic)
  SELECT m.id, m.team_id, p_season_id, m.from_squad, m.squad, 'promoted', p_transition_at, p_transition_at, true
  FROM moved m
  ON CONFLICT (rider_id, season_id) DO UPDATE
  SET team_id = EXCLUDED.team_id, from_squad = EXCLUDED.from_squad,
      to_squad = EXCLUDED.to_squad, status = 'promoted', resolved_at = EXCLUDED.resolved_at, automatic = true;

  UPDATE public.academy_graduation g
  SET status = CASE WHEN EXISTS (
        SELECT 1 FROM public.academy_graduation moved
        WHERE moved.season_id = p_season_id AND moved.status = 'promoted' AND moved.automatic
          AND moved.rider_id = g.rider_id AND moved.team_id = g.team_id
      ) THEN 'promoted' ELSE 'expired' END,
      resolved_at = p_transition_at
  WHERE g.status = 'pending';

  UPDATE public.riders
  SET promotion_pending_to = NULL, promotion_pending_since = NULL
  WHERE promotion_pending_to IS NOT NULL OR promotion_pending_since IS NOT NULL;

  -- Use committed history so a retried cutover can still produce its one notice.
  RETURN QUERY
  SELECT g.rider_id, g.team_id, g.to_squad, r.firstname::text, r.lastname::text
  FROM public.academy_graduation g
  JOIN public.riders r ON r.id = g.rider_id
  WHERE g.season_id = p_season_id AND g.status = 'promoted' AND g.automatic
  ORDER BY g.team_id, r.lastname, r.firstname, r.id;
  PERFORM pg_catalog.set_config('cyclingzone.season_squad_promotion', coalesce(prev_promotion, ''), true);
END;
$$;

REVOKE ALL ON FUNCTION public.promote_season_squads_7323(uuid, timestamptz, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.promote_season_squads_7323(uuid, timestamptz, jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
