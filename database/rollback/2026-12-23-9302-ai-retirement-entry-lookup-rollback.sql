-- The way back from 2026-12-23-9302-ai-retirement-entry-lookup.sql. Not run by auto-migrate.
-- Puts the old wording back in the six functions as they stand. No rows, rules or grants change.
-- Can be run while the game is open: each function is replaced in one short transaction.
BEGIN;
SET LOCAL lock_timeout = '3s';

DO $migration$
DECLARE
  -- \3 is the team: a parameter, a loop variable or t.id.
  old_form CONSTANT text := '(\me\.rider_id\s+)IN\s*(\(\s*SELECT\s+id\s+FROM\s+public\.riders\s+WHERE\s+team_id\s*=\s*([a-z_.]+)\s*\))';
  new_form CONSTANT text := '(\me\.rider_id\s+)= ANY\(ARRAY(\(\s*SELECT\s+id\s+FROM\s+public\.riders\s+WHERE\s+team_id\s*=\s*[a-z_.]+\s*\))\)';
  old_exists CONSTANT text := '\mEXISTS\s*\(\s*SELECT\s+1\s+(FROM\s+public\.race_entries\s+e\s+JOIN\M)';
  new_exists CONSTANT text := '0 < \(SELECT count\(\*\) (FROM\s+public\.race_entries\s+e\s+JOIN\M)';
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
    IF regexp_count(def, new_form) + regexp_count(def, new_exists) > 0 THEN
      def := regexp_replace(def, new_form, '\1IN \2', 'g');
      EXECUTE regexp_replace(def, new_exists, 'EXISTS (SELECT 1 \1', 'g');
    END IF;
  END LOOP;
END;
$migration$;

COMMIT;
