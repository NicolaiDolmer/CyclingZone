-- #9302: closing an AI team asked "is this team, or any of its riders, entered in a race?" as
--   e.team_id = X OR e.rider_id IN (SELECT id FROM public.riders WHERE team_id = X)
-- PostgreSQL cannot use an index for that OR, so every question read all of race_entries. The
-- season cutover closes the extra signup pools in ONE call (consolidate_signup_overflow), which
-- asks several times per AI team, and took most of the 60 seconds service_role has.
--
-- Same question, same answer, written so both indexes are used:
--   e.team_id = X OR e.rider_id = ANY(ARRAY(SELECT id FROM public.riders WHERE team_id = X))
-- riders.id is the primary key, so there are no NULLs that could tell the two apart.
--
-- Three of the ten places only ask yes or no: EXISTS (SELECT 1 FROM race_entries ...). There the
-- planner expects to meet a match early and reads the table anyway, although the usual answer is
-- no. They count instead: 0 < (SELECT count(*) ...). Do not turn it back into EXISTS.
--
-- Only these expressions change, in the functions as they stand in the database. No rows, rules,
-- grants or time limits are touched. Idempotent. Rollback: the same loop with the two texts
-- swapped, or re-run the bodies from 2026-09-09-4753, 2026-10-22-7039 and 2026-12-08-9307.
BEGIN;
SET LOCAL lock_timeout = '3s';

DO $migration$
DECLARE
  -- \3 is the team: a parameter, a loop variable or t.id.
  old_form CONSTANT text := '(\me\.rider_id\s+)IN\s*(\(\s*SELECT\s+id\s+FROM\s+public\.riders\s+WHERE\s+team_id\s*=\s*([a-z_.]+)\s*\))';
  new_form CONSTANT text := '\me\.rider_id\s+= ANY\(ARRAY\(\s*SELECT\s+id\s+FROM\s+public\.riders\s+WHERE\s+team_id\s*=\s*[a-z_.]+\s*\)\)';
  old_exists CONSTANT text := '\mEXISTS\s*\(\s*SELECT\s+1\s+(FROM\s+public\.race_entries\s+e\s+JOIN\M)';
  new_exists CONSTANT text := '0 < \(SELECT count\(\*\) FROM\s+public\.race_entries\s+e\s+JOIN\M';
  target record;
  def text;
  oid_now oid;
BEGIN
  FOR target IN SELECT * FROM (VALUES
    ('public.ai_team_retirement_reason(uuid)', 1, 1),
    ('public.plan_ai_pool_retirements(bigint,timestamptz)', 1, 0),
    ('public.reserve_ai_pool_retirements(bigint,timestamptz)', 2, 0),
    ('public.replace_retired_ai_youth_group(uuid,timestamptz)', 2, 2),
    ('public.smart_place_signup(uuid,text,text,integer,integer,integer,timestamptz)', 2, 0),
    ('public.consolidate_signup_overflow(uuid,jsonb,jsonb,timestamptz)', 2, 0)
  ) AS f(signature, places, questions) LOOP
    oid_now := to_regprocedure(target.signature);
    IF oid_now IS NULL THEN RAISE EXCEPTION '#9302: % is missing', target.signature; END IF;
    def := pg_get_functiondef(oid_now);
    IF regexp_count(def, old_form) + regexp_count(def, new_form) <> target.places
       OR regexp_count(def, old_exists) + regexp_count(def, new_exists) <> target.questions THEN
      RAISE EXCEPTION '#9302: % is not the version this migration was written for', target.signature;
    END IF;
    IF regexp_count(def, old_form) + regexp_count(def, old_exists) > 0 THEN
      def := regexp_replace(def, old_form, '\1= ANY(ARRAY\2)', 'g');
      EXECUTE regexp_replace(def, old_exists, '0 < (SELECT count(*) \1', 'g');
    END IF;
  END LOOP;
END;
$migration$;

COMMIT;
