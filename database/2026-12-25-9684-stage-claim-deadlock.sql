-- #9684: workers on the same stage could wait for each other (40P01) while old and new servers overlap.
-- Nothing changes until CZ_STAGE_CLAIM_9684 is "on": the old protocol never sets lease_id, and
-- without the x-cz-stage-claim header the guard returns at once.
--
-- The cause: while a row is being replaced, PostgreSQL can lock an old version of it and then wait
-- for the new version, if that transaction ends just then. Two places counted on that never happening.
--
-- 1. The old takeover holds the claim when it asks for the race. It asked with SKIP LOCKED, so that it
--    would never wait, but then it could: for the owner, who had the race and asked for the claim.
--    Now they agree on an advisory lock first, and a try on that one always answers at once. The
--    owner's writes share it. The old takeover needs it alone, and is told "held" if it cannot have it.
--    While the old takeover has it, no owner can hold the race and wait for the claim.
-- 2. The guard took the weakest lock on the race (KEY SHARE), which lets the row be replaced meanwhile.
--    The write could then have an old version and wait for the new one, while a worker with the new one
--    waited for the old. FOR SHARE keeps the row as it is until the write is done. It still lets one
--    worker's parallel writes through together, and every function that locks the race to change it
--    waited for the guard already.
--
-- try_stage_claim_9684 needs no change: it never waits for a claim while it holds the race.
-- Three functions are replaced. No table is locked, and the triggers stay as they are.
-- The way back: run the same three functions from 2026-12-24-9684-stage-claim-lease.sql.
BEGIN;
SET LOCAL lock_timeout = '800ms';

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
  -- Nothing is locked yet, so it is safe to wait here for an old takeover to finish.
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('stage-claim-9684:'||p_race_id::text,0));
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
  -- The owner is writing, so it is not silent: the old takeover changes no row this time.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('stage-claim-9684:'||OLD.race_id::text,0)) THEN RETURN NULL; END IF;
  -- The same if somebody else is writing to the race. This can wait in a rare case (see the top), but
  -- never for a worker that waits for the claim: none of those can hold the race now.
  PERFORM 1 FROM public.races WHERE id=OLD.race_id FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  NEW.lease_id := NULL;
  RETURN NEW;
END;
$$;

-- A step with many requests can outlive its lease. Check at each statement, before a stale
-- DELETE or INSERT can touch the successor's stage. The locks are shared, so one worker's
-- parallel writes do not wait for each other.
CREATE OR REPLACE FUNCTION public.guard_stage_write_9684()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  tag jsonb := (nullif(current_setting('request.headers',true),'')::jsonb ->> 'x-cz-stage-claim')::jsonb;
BEGIN
  IF tag IS NULL THEN RETURN NULL; END IF;
  -- An old takeover has the claim in its hands. Never wait for it: this transaction may hold the race.
  -- It only takes a claim that has been silent for 15 minutes, so this attempt has lost the stage.
  IF NOT pg_try_advisory_xact_lock_shared(hashtextextended('stage-claim-9684:'||(tag->>'race'),0)) THEN
    RAISE EXCEPTION 'Stage ownership changed' USING ERRCODE='P9684';
  END IF;
  -- Take the strength the statement itself needs. Raising it later in the same transaction could
  -- deadlock, so a function that writes to these tables and to the race must lock the race first.
  IF TG_TABLE_NAME = 'races' THEN
    PERFORM 1 FROM public.races WHERE id=(tag->>'race')::uuid FOR NO KEY UPDATE;
  ELSE
    PERFORM 1 FROM public.races WHERE id=(tag->>'race')::uuid FOR SHARE;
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

REVOKE ALL ON FUNCTION public.stage_claim_write_9684(uuid,integer,uuid,text,jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.keep_stage_lease_9684() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_stage_write_9684() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.stage_claim_write_9684(uuid,integer,uuid,text,jsonb) TO service_role;

COMMIT;
