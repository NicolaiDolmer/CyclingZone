-- #9684: proposal only. Drain workers on the old protocol before rollout.
-- Existing claims keep their lease until expiry. Every new attempt gets its own ID.
ALTER TABLE public.race_stage_claims ADD COLUMN IF NOT EXISTS lease_id uuid;

CREATE OR REPLACE FUNCTION public.try_stage_claim_9684(
  p_race_id uuid, p_stage_index integer, p_host text, p_lease_ms integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE
  acquired uuid;
BEGIN
  IF p_stage_index < 0 OR p_lease_ms IS NULL OR p_lease_ms <= 0 THEN
    RAISE EXCEPTION 'Invalid stage claim';
  END IF;
  INSERT INTO public.race_stage_claims AS c(race_id,stage_index,claimed_at,claimed_by,lease_id)
    VALUES(p_race_id,p_stage_index,clock_timestamp(),p_host,gen_random_uuid())
    ON CONFLICT (race_id,stage_index) DO UPDATE
      SET claimed_at=clock_timestamp(), claimed_by=excluded.claimed_by, lease_id=excluded.lease_id
      WHERE c.claimed_at <= clock_timestamp() - p_lease_ms * interval '1 millisecond'
    RETURNING lease_id INTO acquired;
  IF acquired IS NULL THEN
    RETURN jsonb_build_object('held_by', (SELECT claimed_by FROM public.race_stage_claims
      WHERE race_id=p_race_id AND stage_index=p_stage_index));
  END IF;
  RETURN jsonb_build_object('lease_id',acquired);
END;
$$;

-- The claim row stays locked until the protected operation commits. A takeover
-- waits and rechecks the refreshed lease. Neither host nor timestamp is an ID.
CREATE OR REPLACE FUNCTION public.stage_claim_write_9684(
  p_race_id uuid, p_stage_index integer, p_lease_id uuid, p_action text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE
  stage_no integer := p_stage_index + 1;
  total integer := (p_payload->>'p_total_stages')::integer;
BEGIN
  UPDATE public.race_stage_claims SET claimed_at=clock_timestamp()
    WHERE race_id=p_race_id AND stage_index=p_stage_index AND lease_id=p_lease_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Stage ownership changed' USING ERRCODE='P9684';
  END IF;
  CASE p_action
    WHEN 'renew' THEN RETURN 'true'::jsonb;
    WHEN 'apply_stage_result' THEN
      RETURN public.apply_stage_result(p_race_id,p_stage_index,stage_no,total,p_payload->'p_result_rows');
    WHEN 'apply_stage_result_with_finalize_9615' THEN
      -- #9654 owns the choice of write path. Never retry a failed write on another path.
      RETURN public.apply_stage_result_with_finalize_9615(p_race_id,p_stage_index,stage_no,total,p_payload->'p_result_rows');
    WHEN 'checkpoint' THEN
      UPDATE public.races SET finalize_state=p_payload->'state',
        finalize_updated_at=CASE WHEN p_payload ? 'state' THEN clock_timestamp() END
        WHERE id=p_race_id AND stages_completed IN (p_stage_index,stage_no);
    WHEN 'complete' THEN
      UPDATE public.races SET status='completed'
        WHERE id=p_race_id AND stages_completed=stage_no AND total=stage_no;
    WHEN 'cancel_race_without_field' THEN
      RETURN to_jsonb(public.cancel_race_without_field(p_race_id,(p_payload->>'at')::timestamptz));
    WHEN 'cancel_race_missed_date' THEN
      RETURN to_jsonb(public.cancel_race_missed_date(p_race_id,(p_payload->>'at')::timestamptz));
    ELSE RAISE EXCEPTION 'Unknown stage claim operation';
  END CASE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Stage progress mismatch' USING ERRCODE='P9686';
  END IF;
  RETURN 'true'::jsonb;
END;
$$;

REVOKE ALL ON FUNCTION public.try_stage_claim_9684(uuid,integer,text,integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.stage_claim_write_9684(uuid,integer,uuid,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.try_stage_claim_9684(uuid,integer,text,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.stage_claim_write_9684(uuid,integer,uuid,text,jsonb) TO service_role;

-- Even a multi-request step can outlive a lease. Lock at each statement,
-- before a stale DELETE or INSERT can modify the successor's stage data.
CREATE OR REPLACE FUNCTION public.guard_stage_write_9684()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE
  tag jsonb := (nullif(current_setting('request.headers',true),'')::jsonb ->> 'x-cz-stage-claim')::jsonb;
BEGIN
  IF tag IS NULL THEN RETURN NULL; END IF;
  PERFORM 1 FROM public.race_stage_claims
    WHERE race_id=(tag->>'race')::uuid AND stage_index=(tag->>'stage')::integer
      AND lease_id=(tag->>'lease')::uuid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Stage ownership changed' USING ERRCODE='P9684';
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_stage_write_9684() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guard_stage_write_9684() TO service_role;

DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'races','notifications','race_entries','race_simulation_runs','race_simulation_rider_scores',
    'race_stage_engine_inputs','race_stage_passages','race_incidents',
    'board_profiles','board_satisfaction_events',
    'race_stage_moments','race_stage_timelines','rider_condition','training_race_loads'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS guard_stage_write_9684 ON public.%I',target);
    EXECUTE format('CREATE TRIGGER guard_stage_write_9684 BEFORE INSERT OR UPDATE OR DELETE ON public.%I
      FOR EACH STATEMENT EXECUTE FUNCTION public.guard_stage_write_9684()',target);
  END LOOP;
END;
$$;
