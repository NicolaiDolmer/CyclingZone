-- #9684: every attempt at a stage gets its own lease, checked in the same transaction as the write.
-- Nothing changes until CZ_STAGE_CLAIM_9684 is "on": the old protocol never sets lease_id, and
-- without the x-cz-stage-claim header the guard returns at once.
--
-- One lock order for the new functions and the guard: races first, then race_stage_claims.
-- One statement cannot follow it: the old takeover is an UPDATE on race_stage_claims, so it holds
-- the claim when the #4753 trigger asks for the race. Whoever meets it must not wait, or the two
-- would wait for each other: try_stage_claim_9684 skips a claim that is locked, and
-- keep_stage_lease_9684 skips the old takeover when the race is locked. Both then answer "held",
-- and the next tick tries again.
--
-- Old and new workers can overlap, both when the switch is turned on and when it is turned off:
-- see keep_stage_lease_9684 and keep_stage_claim_9684. No worker has to be drained by hand.
BEGIN;
-- Eighteen busy tables get a trigger. Take every lock first, in one statement with one limit for all
-- of them: races last, because the game asks for it all the time. The limit is below the
-- database's deadlock_timeout (1s), so if a game transaction and this one wait for each other, it is
-- always this one that gives up. Nothing is left behind then, and the file can simply be run again.
SET LOCAL lock_timeout = '800ms';
SET LOCAL statement_timeout = '800ms';
DO $$
BEGIN
  LOCK TABLE public.seasons, public.race_entries, public.race_withdrawals, public.race_simulation_runs,
    public.race_simulation_rider_scores, public.race_stage_engine_inputs, public.race_stage_passages,
    public.race_stage_moments, public.race_stage_timelines, public.race_incidents, public.rider_condition,
    public.training_race_loads, public.rider_career_events, public.rider_reputation_events, public.board_profiles,
    public.board_satisfaction_events, public.notifications IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.race_stage_claims IN ACCESS EXCLUSIVE MODE;
  LOCK TABLE public.races IN SHARE ROW EXCLUSIVE MODE;
END;
$$;
SET LOCAL statement_timeout TO DEFAULT;

ALTER TABLE public.race_stage_claims ADD COLUMN IF NOT EXISTS lease_id uuid;

CREATE OR REPLACE FUNCTION public.try_stage_claim_9684(
  p_race_id uuid, p_stage_index integer, p_host text, p_lease_ms integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  lease interval := p_lease_ms * interval '1 millisecond';
  acquired uuid;
  holder record;
BEGIN
  IF p_stage_index IS NULL OR p_stage_index < 0 OR p_lease_ms IS NULL OR p_lease_ms <= 0 THEN
    RAISE EXCEPTION 'Invalid stage claim';
  END IF;
  -- A live claim is the normal answer. Give it without waiting for the owner's writes.
  SELECT claimed_at, claimed_by INTO holder FROM public.race_stage_claims
    WHERE race_id=p_race_id AND stage_index=p_stage_index;
  IF FOUND AND holder.claimed_at > clock_timestamp() - lease THEN
    RETURN jsonb_build_object('held_by',holder.claimed_by);
  END IF;

  PERFORM set_config('cz.stage_claim_9684','on',true);
  PERFORM 1 FROM public.races WHERE id=p_race_id FOR UPDATE;
  SELECT claimed_at INTO holder FROM public.race_stage_claims
    WHERE race_id=p_race_id AND stage_index=p_stage_index FOR UPDATE SKIP LOCKED;
  IF FOUND THEN
    UPDATE public.race_stage_claims SET claimed_at=clock_timestamp(), claimed_by=p_host, lease_id=gen_random_uuid()
      WHERE race_id=p_race_id AND stage_index=p_stage_index AND holder.claimed_at <= clock_timestamp() - lease
      RETURNING lease_id INTO acquired;
  ELSE
    -- No claim, or one that somebody is taking or releasing right now.
    INSERT INTO public.race_stage_claims(race_id,stage_index,claimed_at,claimed_by,lease_id)
      VALUES(p_race_id,p_stage_index,clock_timestamp(),p_host,gen_random_uuid())
      ON CONFLICT DO NOTHING RETURNING lease_id INTO acquired;
  END IF;
  IF acquired IS NULL THEN
    RETURN jsonb_build_object('held_by', (SELECT claimed_by FROM public.race_stage_claims
      WHERE race_id=p_race_id AND stage_index=p_stage_index));
  END IF;
  RETURN jsonb_build_object('lease_id',acquired);
END;
$$;

-- Both rows stay locked until the operation commits, so a takeover waits and then sees a fresh lease.
-- P9684: another attempt owns the stage (expected, no alarm). P9686: the progress does not fit (alarm).
CREATE OR REPLACE FUNCTION public.stage_claim_write_9684(
  p_race_id uuid, p_stage_index integer, p_lease_id uuid, p_action text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  stage_no integer := p_stage_index + 1;
  total integer := (p_payload->>'p_total_stages')::integer;
  progress integer;
BEGIN
  PERFORM set_config('cz.stage_claim_9684','on',true);
  SELECT stages_completed INTO progress FROM public.races WHERE id=p_race_id FOR UPDATE;
  UPDATE public.race_stage_claims SET claimed_at=clock_timestamp()
    WHERE race_id=p_race_id AND stage_index=p_stage_index AND lease_id=p_lease_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Stage ownership changed' USING ERRCODE='P9684';
  END IF;
  CASE p_action
    WHEN 'renew' THEN RETURN 'true'::jsonb;
    WHEN 'release' THEN
      DELETE FROM public.race_stage_claims
        WHERE race_id=p_race_id AND stage_index=p_stage_index AND lease_id=p_lease_id;
      RETURN 'true'::jsonb;
    WHEN 'apply_stage_result' THEN
      RETURN public.apply_stage_result(p_race_id,p_stage_index,stage_no,total,p_payload->'p_result_rows');
    WHEN 'apply_stage_result_with_finalize_9615' THEN
      -- #9654 owns the choice of write path. Never retry a failed write on another path.
      RETURN public.apply_stage_result_with_finalize_9615(p_race_id,p_stage_index,stage_no,total,p_payload->'p_result_rows');
    WHEN 'checkpoint' THEN
      IF progress IS NULL OR progress < p_stage_index THEN
        RAISE EXCEPTION 'Stage progress mismatch' USING ERRCODE='P9686';
      END IF;
      -- A later stage has written its result, so the marker is that stage's now. Never overwrite it.
      IF progress > stage_no THEN RETURN 'false'::jsonb; END IF;
      UPDATE public.races SET finalize_state=p_payload->'state',
        finalize_updated_at=CASE WHEN p_payload ? 'state' THEN clock_timestamp() END
        WHERE id=p_race_id;
      RETURN 'true'::jsonb;
    WHEN 'complete' THEN
      IF progress IS NULL OR progress < stage_no OR total IS DISTINCT FROM stage_no THEN
        RAISE EXCEPTION 'Stage progress mismatch' USING ERRCODE='P9686';
      END IF;
      UPDATE public.races SET status='completed', stages_completed=total WHERE id=p_race_id;
      RETURN 'true'::jsonb;
    WHEN 'cancel_race_without_field' THEN
      RETURN to_jsonb(public.cancel_race_without_field(p_race_id,(p_payload->>'at')::timestamptz));
    WHEN 'cancel_race_missed_date' THEN
      RETURN to_jsonb(public.cancel_race_missed_date(p_race_id,(p_payload->>'at')::timestamptz));
    ELSE RAISE EXCEPTION 'Unknown stage claim operation';
  END CASE;
END;
$$;

-- The old takeover updates claimed_at and leaves lease_id alone. Without this the attempt it took the
-- stage from could go on writing. The new functions mark their own transaction with the local setting.
CREATE OR REPLACE FUNCTION public.keep_stage_lease_9684()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF current_setting('cz.stage_claim_9684',true) = 'on' THEN RETURN NEW; END IF;
  -- Somebody is writing to the race, so it is not silent: the old takeover changes no row this time.
  PERFORM 1 FROM public.races WHERE id=OLD.race_id FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  NEW.lease_id := NULL;
  RETURN NEW;
END;
$$;

-- The old release deletes the claim whoever owns it. A live lease is only released by its owner.
-- An expired lease, an old claim and a race that is being deleted go as before.
CREATE OR REPLACE FUNCTION public.keep_stage_claim_9684()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF current_setting('cz.stage_claim_9684',true) = 'on'
    OR OLD.claimed_at <= clock_timestamp() - interval '15 minutes'
    OR NOT EXISTS (SELECT 1 FROM public.races WHERE id=OLD.race_id) THEN RETURN OLD; END IF;
  RETURN NULL;
END;
$$;

-- Fires before the #4753 trigger (triggers run in the order of their names).
CREATE OR REPLACE TRIGGER keep_stage_lease_9684 BEFORE UPDATE ON public.race_stage_claims
  FOR EACH ROW WHEN (OLD.lease_id IS NOT NULL AND NEW.claimed_at IS DISTINCT FROM OLD.claimed_at)
  EXECUTE FUNCTION public.keep_stage_lease_9684();
CREATE OR REPLACE TRIGGER keep_stage_claim_9684 BEFORE DELETE ON public.race_stage_claims
  FOR EACH ROW WHEN (OLD.lease_id IS NOT NULL)
  EXECUTE FUNCTION public.keep_stage_claim_9684();

-- A step with many requests can outlive its lease. Check at each statement, before a stale
-- DELETE or INSERT can touch the successor's stage. The locks are shared, so one worker's
-- parallel writes do not wait for each other.
CREATE OR REPLACE FUNCTION public.guard_stage_write_9684()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  tag jsonb := (nullif(current_setting('request.headers',true),'')::jsonb ->> 'x-cz-stage-claim')::jsonb;
BEGIN
  IF tag IS NULL THEN RETURN NULL; END IF;
  -- Take the strength the statement itself needs. Raising it later in the same transaction could
  -- deadlock, so a function that writes to these tables and to the race must lock the race first.
  IF TG_TABLE_NAME = 'races' THEN
    PERFORM 1 FROM public.races WHERE id=(tag->>'race')::uuid FOR NO KEY UPDATE;
  ELSE
    PERFORM 1 FROM public.races WHERE id=(tag->>'race')::uuid FOR KEY SHARE;
  END IF;
  PERFORM 1 FROM public.race_stage_claims
    WHERE race_id=(tag->>'race')::uuid AND stage_index=(tag->>'stage')::integer
      AND lease_id=(tag->>'lease')::uuid FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Stage ownership changed' USING ERRCODE='P9684';
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.try_stage_claim_9684(uuid,integer,text,integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.stage_claim_write_9684(uuid,integer,uuid,text,jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.keep_stage_lease_9684() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.keep_stage_claim_9684() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_stage_write_9684() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.try_stage_claim_9684(uuid,integer,text,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.stage_claim_write_9684(uuid,integer,uuid,text,jsonb) TO service_role;

-- The same list as STAGE_WRITE_TABLES in backend/lib/stageClaim.js (a test compares them).
DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'races','seasons','race_entries','race_withdrawals','race_simulation_runs',
    'race_simulation_rider_scores','race_stage_engine_inputs','race_stage_passages','race_stage_moments',
    'race_stage_timelines','race_incidents','rider_condition','training_race_loads','rider_career_events',
    'rider_reputation_events','board_profiles','board_satisfaction_events','notifications'
  ] LOOP
    EXECUTE format('CREATE OR REPLACE TRIGGER guard_stage_write_9684 BEFORE INSERT OR UPDATE OR DELETE ON public.%I
      FOR EACH STATEMENT EXECUTE FUNCTION public.guard_stage_write_9684()',target);
  END LOOP;
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
