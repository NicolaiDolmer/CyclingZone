-- #9307, phase 1: a signup and the AI replacement share one transaction.
-- Installs server-side functions only. Does not repair or change production rows.
BEGIN;

CREATE SCHEMA IF NOT EXISTS cyclingzone_internal;
REVOKE ALL ON SCHEMA cyclingzone_internal FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA cyclingzone_internal TO service_role;

CREATE OR REPLACE FUNCTION cyclingzone_internal.finish_reserved_ai_retirement(p_team_id uuid, p_now timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_team public.teams%ROWTYPE;
  v_reason text;
  v_rider_ids uuid[];
BEGIN
  -- Callers hold the pool lock, the advisory team lock and the relevant race
  -- locks before entering. The reservation and eligibility are still checked.
  SELECT * INTO v_team FROM public.teams
  WHERE id = p_team_id AND is_ai IS TRUE AND user_id IS NULL
    AND NOT coalesce(is_bank, false) AND NOT coalesce(is_frozen, false)
    AND NOT coalesce(is_test_account, false) AND retired_at IS NULL
    AND pending_removal_at IS NOT NULL AND league_division_id IS NOT NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('retired', false, 'reason', 'not_reserved', 'ridersRetired', 0);
  END IF;

  PERFORM 1 FROM public.riders WHERE team_id = p_team_id ORDER BY id FOR UPDATE;
  v_reason := public.ai_team_retirement_reason(p_team_id);
  IF v_reason IS NOT NULL THEN
    RETURN jsonb_build_object('retired', false, 'reason', v_reason, 'ridersRetired', 0);
  END IF;
  SELECT coalesce(array_agg(id), '{}'::uuid[]) INTO v_rider_ids FROM public.riders WHERE team_id = p_team_id;

  -- Historical results, teams and offers retain their original identities.
  INSERT INTO public.notifications (user_id, type, title, message, related_id, metadata)
    SELECT w.user_id, 'watchlist_departed', 'Rider has left the game',
      concat_ws(' ', r.firstname, r.lastname) || ' has left the game and was removed from your watchlist.', r.id,
      jsonb_build_object('riderId', r.id, 'titleCode', 'notif.watchlistDeparted.title', 'titleParams', '{}'::jsonb,
        'messageCode', 'notif.watchlistDeparted.message',
        'messageParams', jsonb_build_object('rider', concat_ws(' ', r.firstname, r.lastname)))
    FROM public.rider_watchlist w JOIN public.riders r ON r.id = w.rider_id
    WHERE w.rider_id = ANY(v_rider_ids);
  DELETE FROM public.rider_watchlist WHERE rider_id = ANY(v_rider_ids);
  UPDATE public.riders SET is_retired = true, team_id = NULL, pending_team_id = NULL WHERE id = ANY(v_rider_ids);
  UPDATE public.teams SET retired_at = p_now, league_division_id = NULL, pending_removal_at = NULL,
    pending_removal_blocked_reason = NULL, pending_removal_blocked_since = NULL WHERE id = p_team_id;
  RETURN jsonb_build_object('retired', true, 'ridersRetired', cardinality(v_rider_ids));
END;
$$;

CREATE OR REPLACE FUNCTION public.retire_ai_pool_team(p_team_id uuid, p_now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE v_pool bigint;
BEGIN
  IF NOT public.ai_pool_retirement_enabled() THEN
    RETURN jsonb_build_object('retired', false, 'reason', 'disabled', 'ridersRetired', 0);
  END IF;
  SELECT league_division_id INTO v_pool FROM public.teams WHERE id = p_team_id AND is_ai = true
    AND user_id IS NULL AND NOT coalesce(is_bank, false) AND NOT coalesce(is_frozen, false)
    AND NOT coalesce(is_test_account, false) AND retired_at IS NULL;
  IF v_pool IS NULL THEN
    RETURN jsonb_build_object('retired', false, 'reason', 'not_active_ai', 'ridersRetired', 0);
  END IF;
  PERFORM 1 FROM public.league_divisions WHERE id = v_pool FOR NO KEY UPDATE;
  PERFORM public.reserve_ai_pool_retirements(v_pool, p_now);
  IF NOT EXISTS (SELECT 1 FROM public.plan_ai_pool_retirements(v_pool, p_now) WHERE team_id = p_team_id) THEN
    RETURN jsonb_build_object('retired', false, 'reason', 'not_excess', 'ridersRetired', 0);
  END IF;
  PERFORM 1 FROM public.teams WHERE id = p_team_id AND league_division_id = v_pool FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('retired', false, 'reason', 'pool_changed', 'ridersRetired', 0);
  END IF;
  RETURN cyclingzone_internal.finish_reserved_ai_retirement(p_team_id, p_now);
END;
$$;

CREATE OR REPLACE FUNCTION public.smart_place_signup(
  p_user_id uuid, p_name text, p_manager_name text, p_division integer,
  p_balance integer, p_sponsor_income integer, p_now timestamptz
)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_team public.teams%ROWTYPE;
  v_vacant_pool_id bigint;
  v_candidate record;
  v_result jsonb;
BEGIN
  IF p_user_id IS NULL OR p_now IS NULL OR p_division IS NULL OR p_division NOT IN (3, 4) THEN
    RAISE EXCEPTION 'Invalid smart signup arguments' USING ERRCODE = '22023';
  END IF;

  -- A user retries the same placement even if the entry-division read changed.
  PERFORM pg_catalog.pg_advisory_xact_lock(93070, pg_catalog.hashtext(p_user_id::text));
  SELECT * INTO v_team FROM public.teams WHERE user_id = p_user_id;
  IF FOUND THEN
    RETURN jsonb_build_object('status', 'placed', 'created', false, 'team', to_jsonb(v_team));
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(93071, p_division);
  -- Existing placement and retirement also take these locks. Lock all affected
  -- senior pools in id order before ranking, including any earlier extra pool.
  PERFORM 1 FROM public.league_divisions
    WHERE tier = p_division AND coalesce(squad, 'senior') = 'senior' AND retired_at IS NULL
    ORDER BY id FOR NO KEY UPDATE;

  -- Keep empty pools on the calendar activation path. Fill an occupied pool's
  -- actual vacant seat before considering an AI retirement in this division.
  SELECT d.id INTO v_vacant_pool_id
  FROM public.league_divisions d
  JOIN public.teams t ON t.league_division_id = d.id AND t.is_bank IS NOT TRUE
  WHERE d.tier = p_division AND coalesce(d.squad, 'senior') = 'senior' AND d.retired_at IS NULL
  GROUP BY d.id, d.pool_index
  HAVING count(t.id) < 24
  ORDER BY count(t.id) DESC, d.pool_index, d.id
  LIMIT 1;

  IF FOUND THEN
    INSERT INTO public.teams (user_id, name, manager_name, division, league_division_id, balance, sponsor_income, is_ai)
    VALUES (p_user_id, p_name, p_manager_name, p_division, v_vacant_pool_id, p_balance, p_sponsor_income, false)
    RETURNING * INTO v_team;
    RETURN jsonb_build_object('status', 'placed', 'created', true, 'team', to_jsonb(v_team), 'retired_team_id', NULL);
  END IF;

  IF NOT public.ai_pool_retirement_enabled() THEN
    RETURN jsonb_build_object('status', 'needs_overflow');
  END IF;

  FOR v_candidate IN
    WITH population AS (
      SELECT d.id, d.pool_index,
        count(t.id) FILTER (WHERE t.is_bank IS NOT TRUE) AS teams,
        count(t.id) FILTER (WHERE t.is_ai IS TRUE AND t.is_bank IS NOT TRUE) AS ai_teams
      FROM public.league_divisions d
      LEFT JOIN public.teams t ON t.league_division_id = d.id
      WHERE d.tier = p_division AND coalesce(d.squad, 'senior') = 'senior' AND d.retired_at IS NULL
      GROUP BY d.id, d.pool_index
    )
    SELECT t.id, p.id AS pool_id
    FROM population p JOIN public.teams t ON t.league_division_id = p.id
    WHERE p.teams = 24 AND t.is_ai IS TRUE AND t.user_id IS NULL
      AND NOT coalesce(t.is_bank, false) AND NOT coalesce(t.is_frozen, false)
      AND NOT coalesce(t.is_test_account, false) AND t.retired_at IS NULL
      AND public.ai_team_retirement_reason(t.id) IS NULL
    ORDER BY p.ai_teams DESC, p.pool_index, p.id, t.pending_removal_at NULLS LAST, t.id
  LOOP
    -- A failed attempt uses its own subtransaction so locks and reservation
    -- changes for its candidate do not leak into the next attempt.
    BEGIN
      PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(v_candidate.id::text));
      PERFORM 1 FROM public.teams WHERE id = v_candidate.id AND league_division_id = v_candidate.pool_id FOR UPDATE;
      PERFORM 1 FROM public.races r WHERE r.id IN (
        SELECT e.race_id FROM public.race_entries e WHERE e.team_id = v_candidate.id
          OR e.rider_id IN (SELECT id FROM public.riders WHERE team_id = v_candidate.id)
      ) ORDER BY r.id FOR SHARE;
      IF public.ai_team_retirement_reason(v_candidate.id) IS NOT NULL THEN
        RAISE EXCEPTION USING ERRCODE = 'CZ307', MESSAGE = 'AI replacement acquired an obligation';
      END IF;
      UPDATE public.teams SET pending_removal_at = coalesce(pending_removal_at, p_now) WHERE id = v_candidate.id;
      DELETE FROM public.race_entries e USING public.races r WHERE r.id = e.race_id
        AND r.status = 'scheduled' AND r.stages_completed = 0
        AND NOT EXISTS (SELECT 1 FROM public.race_stage_claims c WHERE c.race_id = r.id)
        AND (e.team_id = v_candidate.id OR e.rider_id IN (SELECT id FROM public.riders WHERE team_id = v_candidate.id));
      UPDATE public.transfer_listings SET status = 'withdrawn' WHERE status IN ('open', 'negotiating')
        AND (seller_team_id = v_candidate.id OR rider_id IN (SELECT id FROM public.riders WHERE team_id = v_candidate.id));
      v_result := cyclingzone_internal.finish_reserved_ai_retirement(v_candidate.id, p_now);
      IF v_result->'retired' IS DISTINCT FROM 'true'::jsonb THEN
        RAISE EXCEPTION USING ERRCODE = 'CZ307', MESSAGE = 'AI replacement deferred';
      END IF;
    EXCEPTION WHEN SQLSTATE 'CZ307' THEN
      CONTINUE;
    END;

    INSERT INTO public.teams (user_id, name, manager_name, division, league_division_id, balance, sponsor_income, is_ai)
    VALUES (p_user_id, p_name, p_manager_name, p_division, v_candidate.pool_id, p_balance, p_sponsor_income, false)
    RETURNING * INTO v_team;
    RETURN jsonb_build_object('status', 'placed', 'created', true, 'team', to_jsonb(v_team),
      'retired_team_id', v_candidate.id);
  END LOOP;

  RETURN jsonb_build_object('status', 'needs_overflow');
END;
$$;

REVOKE ALL ON FUNCTION cyclingzone_internal.finish_reserved_ai_retirement(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.retire_ai_pool_team(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.smart_place_signup(uuid, text, text, integer, integer, integer, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION cyclingzone_internal.finish_reserved_ai_retirement(uuid, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.retire_ai_pool_team(uuid, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.smart_place_signup(uuid, text, text, integer, integer, integer, timestamptz)
  TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
