-- #9031: rejected training commits roll back. Persist their alert in a separate
-- transaction, on the same retryable owner-alarm outbox as reconciliation.
BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.training_condition_timeout_outbox
  ADD COLUMN IF NOT EXISTS race_slot_conflicts jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE OR REPLACE FUNCTION public.enqueue_training_race_slot_alarm(
  p_team_id uuid,p_season_id uuid,p_tick_date date,p_game_day integer,p_now timestamptz
) RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.training_date_work w
    WHERE (w.team_id,w.season_id,w.tick_date)=(p_team_id,p_season_id,p_tick_date)
      AND p_game_day=ANY(w.game_days)
  ) THEN
    RAISE EXCEPTION 'Registered race day required for training alarm' USING ERRCODE='23514';
  END IF;
  INSERT INTO public.training_condition_timeout_outbox AS outbox
    (team_id,season_id,tick_date,payload,race_slot_conflicts,created_at,updated_at)
    VALUES(p_team_id,p_season_id,p_tick_date,'{}',jsonb_build_object(p_game_day::text,true),p_now,clock_timestamp())
  ON CONFLICT(team_id,season_id,tick_date) DO UPDATE SET
    race_slot_conflicts=outbox.race_slot_conflicts||EXCLUDED.race_slot_conflicts,
    updated_at=GREATEST(outbox.updated_at,EXCLUDED.updated_at),delivered_at=NULL
  WHERE NOT (outbox.race_slot_conflicts ? p_game_day::text);
END;
$$;
REVOKE ALL ON FUNCTION public.enqueue_training_race_slot_alarm(uuid,uuid,date,integer,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_training_race_slot_alarm(uuid,uuid,date,integer,timestamptz) TO service_role;

-- An older worker can still acknowledge ordinary reconciliation during deploy.
-- Leave the new conflict detail for a worker which has actually read it.
CREATE OR REPLACE FUNCTION public.mark_training_condition_alert_attempt(
  p_tick_date date,p_cutoff timestamptz,p_attempted_at timestamptz,p_delivered boolean,p_error text DEFAULT NULL
) RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE affected integer;
BEGIN
  UPDATE public.training_condition_timeout_outbox SET attempts=attempts+1,last_attempt_at=p_attempted_at,last_error=p_error,
    delivered_at=CASE WHEN p_delivered THEN p_attempted_at ELSE NULL END
  WHERE tick_date=p_tick_date AND delivered_at IS NULL AND updated_at<=p_cutoff AND race_slot_conflicts='{}'::jsonb;
  GET DIAGNOSTICS affected=ROW_COUNT;
  RETURN affected;
END;
$$;
REVOKE ALL ON FUNCTION public.mark_training_condition_alert_attempt(date,timestamptz,timestamptz,boolean,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.mark_training_condition_alert_attempt(date,timestamptz,timestamptz,boolean,text) TO service_role;

-- A transport acknowledgement must match the rows the sender actually saw.
CREATE OR REPLACE FUNCTION public.mark_training_date_alarm_observations(
  p_tick_date date,p_observed jsonb,p_attempted_at timestamptz,p_delivered boolean,p_error text
) RETURNS integer LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE v_count integer;
BEGIN
  UPDATE public.training_condition_timeout_outbox AS outbox SET
    attempts=outbox.attempts+1,last_attempt_at=p_attempted_at,last_error=p_error,
    delivered_at=CASE WHEN p_delivered THEN p_attempted_at ELSE NULL END
  FROM jsonb_to_recordset(p_observed) AS seen(id uuid,updated_at timestamptz,payload jsonb,race_slot_conflicts jsonb)
  WHERE outbox.id=seen.id AND outbox.tick_date=p_tick_date AND outbox.delivered_at IS NULL
    AND outbox.updated_at=seen.updated_at AND outbox.payload=seen.payload
    AND outbox.race_slot_conflicts=seen.race_slot_conflicts;
  GET DIAGNOSTICS v_count=ROW_COUNT;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.mark_training_date_alarm_observations(date,jsonb,timestamptz,boolean,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.mark_training_date_alarm_observations(date,jsonb,timestamptz,boolean,text) TO service_role;

NOTIFY pgrst,'reload schema';
COMMIT;
