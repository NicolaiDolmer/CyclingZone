-- P14b, Refs #9240 #9231. The #6470 candidate check is used both before and under lock.
-- The two incident dates use the owner-approved repair path exclusively.
BEGIN;

CREATE OR REPLACE FUNCTION public.training_quarantine_heal_candidates(p_team_id uuid,p_season_id uuid,p_tick_date date)
RETURNS TABLE(rider_id uuid,prior_tick_date date) LANGUAGE sql STABLE SECURITY INVOKER SET search_path=public,pg_temp AS $$
  SELECT q.rider_id,prior.tick_date
  FROM public.training_date_work w
  CROSS JOIN LATERAL unnest(w.quarantined_rider_ids) q(rider_id)
  JOIN public.riders r ON r.id=q.rider_id AND r.team_id IS NOT NULL AND r.is_retired IS NOT TRUE
  JOIN public.rider_condition c ON c.rider_id=q.rider_id
  CROSS JOIN LATERAL(
    SELECT s.tick_date,s.status,s.opening_condition,s.applied_condition FROM public.training_condition_settlements s
    WHERE s.rider_id=q.rider_id AND s.season_id=w.season_id AND s.tick_date<w.tick_date ORDER BY s.tick_date DESC LIMIT 1
  ) prior
  WHERE w.team_id=p_team_id AND w.season_id=p_season_id AND w.tick_date=p_tick_date
    AND p_tick_date NOT IN (DATE '2026-12-04', DATE '2026-12-05')
    AND w.status IN('needs_reconciliation','partial')
    -- quarantined only for the state check, before any receipt on the date
    AND EXISTS(SELECT 1 FROM jsonb_array_elements(w.quarantine_evidence) e WHERE e->>'rider_id'=q.rider_id::text)
    AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(w.quarantine_evidence) e WHERE e->>'rider_id'=q.rider_id::text
      AND (e->>'reason' IS DISTINCT FROM 'unsafe_current_state' OR jsonb_array_length(COALESCE(e->'applied_receipt_days','[]'::jsonb))>0))
    -- once per rider and date
    AND NOT EXISTS(SELECT 1 FROM public.training_quarantine_heals h WHERE h.rider_id=q.rider_id AND h.season_id=w.season_id AND h.tick_date=w.tick_date)
    -- the frozen state is exactly the opening of his latest earlier date, which settled cleanly
    AND prior.status='complete'
    AND prior.opening_condition=w.opening_conditions->(q.rider_id::text)
    -- and his state now is exactly what that settlement wrote
    AND c.form IS NOT DISTINCT FROM (prior.applied_condition->>'form')::integer
    AND c.fatigue IS NOT DISTINCT FROM (prior.applied_condition->>'fatigue')::integer
    AND public.training_condition_injury_state(to_jsonb(c)) IS NOT DISTINCT FROM public.training_condition_injury_state(prior.applied_condition)
    -- nothing on this date or later has used or hurt him since (same crash rule as the commit)
    AND NOT EXISTS(SELECT 1 FROM public.training_rider_ticks t WHERE t.rider_id=q.rider_id AND t.tick_date>=w.tick_date)
    AND NOT EXISTS(SELECT 1 FROM public.training_condition_settlements s WHERE s.rider_id=q.rider_id AND s.tick_date>=w.tick_date)
    AND NOT EXISTS(SELECT 1 FROM public.race_incidents i JOIN public.race_stage_schedule s ON s.race_id=i.race_id AND s.stage_number=i.stage_number
      WHERE i.rider_id=q.rider_id AND i.kind='crash' AND (i.outcome='abandon' OR i.injury_days>0)
        AND (s.scheduled_at AT TIME ZONE 'Europe/Copenhagen')::date>=w.tick_date)
    -- #6439: no other team holds him on the date
    AND NOT EXISTS(SELECT 1 FROM public.training_date_work o WHERE o.season_id=w.season_id AND o.tick_date=w.tick_date
      AND o.team_id<>w.team_id AND q.rider_id=ANY(o.expected_rider_ids) AND NOT q.rider_id=ANY(o.quarantined_rider_ids))
  ORDER BY q.rider_id;
$$;
REVOKE ALL ON FUNCTION public.training_quarantine_heal_candidates(uuid,uuid,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.training_quarantine_heal_candidates(uuid,uuid,date) TO service_role;

COMMIT;
