-- #9684: the way back from database/2026-12-24-9684-stage-claim-lease.sql, also after
-- database/2026-12-25-9684-stage-claim-deadlock.sql, which only replaces three of its functions.
--
-- Run by hand only, and only if the column and the triggers themselves must go. The first step is
-- always the switch: set CZ_STAGE_CLAIM_9684 to "off", and wait until the old server version has
-- stopped, not only until the new one is up. With the switch off the triggers let everything
-- through, so there is no hurry with this file. An old server that is still at work with the switch
-- on would not notice that its lease is gone, and could write over the next attempt.
--
-- It refuses while a lease is less than 15 minutes old. A finished stage keeps its lease that long,
-- so this can also happen when nothing is at work: wait, and run it again. Claims, results and every
-- other row are untouched. The file can be run again.
--
-- It lies outside auto-migrate (database/2026-*.sql). To put the migrations back, run both by hand,
-- the oldest first: auto-migrate skips them, because their names are still in schema_migrations.
BEGIN;
SET LOCAL lock_timeout = '800ms';

-- The same careful way as the migration: never wait for the game while holding a lock. Removing a
-- trigger also keeps readers out, so all locks are taken at once and held for a few milliseconds.
DO $$
DECLARE
  -- The same list as in the migration (a test compares the database before and after).
  tables text[] := ARRAY[
    'races','seasons','race_entries','race_withdrawals','race_simulation_runs',
    'race_simulation_rider_scores','race_stage_engine_inputs','race_stage_passages','race_stage_moments',
    'race_stage_timelines','race_incidents','rider_condition','training_race_loads','rider_career_events',
    'rider_reputation_events','board_profiles','board_satisfaction_events','notifications'
  ];
  target text;
  live integer := 0;
BEGIN
  FOR attempt IN 1..100 LOOP
    BEGIN
      EXECUTE 'LOCK TABLE ' || (SELECT string_agg(format('public.%I',name),', ') FROM unnest(tables) AS name)
        || ', public.race_stage_claims IN ACCESS EXCLUSIVE MODE NOWAIT';
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF attempt = 100 THEN RAISE; END IF;
    END;
    PERFORM pg_sleep(0.1);
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='public.race_stage_claims'::regclass
      AND attname='lease_id' AND NOT attisdropped) THEN
    EXECUTE 'SELECT count(*) FROM public.race_stage_claims
      WHERE lease_id IS NOT NULL AND claimed_at > clock_timestamp() - interval ''15 minutes''' INTO live;
  END IF;
  IF live > 0 THEN
    RAISE EXCEPTION '#9684: % stage(s) have a lease less than 15 minutes old. Turn CZ_STAGE_CLAIM_9684 off, wait 15 minutes and run this again', live;
  END IF;

  FOREACH target IN ARRAY tables LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS guard_stage_write_9684 ON public.%I',target);
  END LOOP;
  DROP TRIGGER IF EXISTS keep_stage_lease_9684 ON public.race_stage_claims;
  DROP TRIGGER IF EXISTS keep_stage_claim_9684 ON public.race_stage_claims;
  ALTER TABLE public.race_stage_claims DROP COLUMN IF EXISTS lease_id;
END;
$$;

DROP FUNCTION IF EXISTS public.guard_stage_write_9684();
DROP FUNCTION IF EXISTS public.keep_stage_lease_9684();
DROP FUNCTION IF EXISTS public.keep_stage_claim_9684();
DROP FUNCTION IF EXISTS public.stage_claim_write_9684(uuid,integer,uuid,text,jsonb);
DROP FUNCTION IF EXISTS public.try_stage_claim_9684(uuid,integer,text,integer);

NOTIFY pgrst, 'reload schema';
COMMIT;
