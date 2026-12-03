-- Run with ON_ERROR_STOP=1 after schema.sql and fixtures.sql, in the same DB.
BEGIN;
CREATE TEMP TABLE expected(handle text, rated integer, shipped integer, strong integer, authored integer);
INSERT INTO expected VALUES
 ('DraftAster',1,2,1,0), ('DraftBirch',3,2,0,0), ('DraftCedar',1,0,0,1),
 ('DraftDune',2,0,0,0), ('DraftElm',0,0,0,1), ('DraftFern',1,0,0,0);
GRANT SELECT ON expected TO leaderboard_reader;
SET LOCAL ROLE leaderboard_reader;
DO $$
DECLARE public_rows jsonb;
BEGIN
  IF EXISTS (
    (TABLE expected EXCEPT ALL SELECT * FROM leaderboard_api.tallies(2))
    UNION ALL (SELECT * FROM leaderboard_api.tallies(2) EXCEPT ALL TABLE expected)
  ) THEN RAISE EXCEPTION 'Season 2 aggregates differ'; END IF;
  IF EXISTS (SELECT * FROM leaderboard_api.tallies(3)) THEN RAISE EXCEPTION 'Empty season'; END IF;
  IF (SELECT jsonb_agg(to_jsonb(t)) FROM leaderboard_api.tallies(1) t)
     IS DISTINCT FROM '[{"handle":"DraftAster","rated":1,"shipped":0,"strong":0,"authored":0}]'::jsonb
  THEN RAISE EXCEPTION 'First numeric season'; END IF;
  SELECT jsonb_agg(to_jsonb(t) ORDER BY handle) INTO public_rows FROM leaderboard_api.tallies(NULL) t;
  IF public_rows IS DISTINCT FROM (
    SELECT jsonb_agg(to_jsonb(e) || jsonb_build_object('rated', rated + (handle='DraftAster')::int) ORDER BY handle) FROM expected e
  ) THEN RAISE EXCEPTION 'All-time totals or public fields differ'; END IF;
  BEGIN
    PERFORM * FROM leaderboard_private.launch_vote;
    RAISE EXCEPTION 'Public role could access individual scores';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM * FROM leaderboard_private.accepted_suggestion;
    RAISE EXCEPTION 'Public role could access private author links';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM leaderboard_private.record_launch(21, '2026-03-01Z', 3, '[]');
    RAISE EXCEPTION 'Public role could publish';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
SET LOCAL ROLE leaderboard_publisher;
DO $$
BEGIN
  PERFORM leaderboard_private.record_launch(20, '2026-03-01 12:00Z', 3, '[]');
  BEGIN
    INSERT INTO leaderboard_private.launch_vote VALUES (20, 1, 6, true);
    RAISE EXCEPTION 'Publisher appended a score to a frozen release';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM leaderboard_private.record_launch(20, '2026-03-02 12:00Z', 3, '[{"manager_id":1,"idea_score":6}]');
    RAISE EXCEPTION 'Publisher changed a frozen release';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  IF has_table_privilege(current_user,'leaderboard_private.launch_vote','SELECT,UPDATE,DELETE,TRUNCATE') OR
     has_table_privilege(current_user,'leaderboard_private.live_release','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
  THEN RAISE EXCEPTION 'Publisher direct table privileges'; END IF;
END $$;
RESET ROLE;
DO $$
BEGIN
  IF EXISTS (SELECT FROM leaderboard_private.launch_vote WHERE idea_id=20) OR
     NOT EXISTS (SELECT FROM leaderboard_private.live_release WHERE idea_id=20 AND live_at='2026-03-01 12:00Z')
  THEN RAISE EXCEPTION 'Duplicate release did not preserve original snapshot'; END IF;
END $$;
-- Snapshot-only before this edit. A subsequent dated ballot must preserve
-- the original rated season and cannot establish strictly pre-live participation.
INSERT INTO leaderboard_private.vote_observation VALUES ('late-edit',17,4,'2026-03-01 12:00Z',3,4,NULL);
DO $$
BEGIN
  IF EXISTS (SELECT FROM leaderboard_api.tallies(3) WHERE handle = 'DraftDune') OR
     NOT EXISTS (SELECT FROM leaderboard_api.tallies(2) WHERE handle = 'DraftDune' AND rated=2 AND shipped=0 AND strong=0)
  THEN RAISE EXCEPTION 'Later edit moved a launch snapshot across seasons'; END IF;
END $$;
DO $$
DECLARE before_change jsonb;
BEGIN
  BEGIN
    UPDATE leaderboard_private.launch_vote SET idea_score = 5 WHERE idea_id=11;
    RAISE EXCEPTION 'Snapshot changed';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'Verified evidence is immutable' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM leaderboard_private.record_launch(11, '2026-03-01Z', 3, '[]');
    RAISE EXCEPTION 'Repeated live milestone counted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    PERFORM leaderboard_private.record_launch(21, '2026-03-01Z', 3, '[{"manager_id":1,"idea_score":7}]');
    RAISE EXCEPTION 'Invalid partial snapshot committed';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF EXISTS (SELECT FROM leaderboard_private.live_release WHERE idea_id=21) THEN RAISE EXCEPTION 'Partial release'; END IF;
  SELECT jsonb_agg(to_jsonb(t) ORDER BY handle) INTO before_change FROM leaderboard_api.tallies(NULL) t;
  UPDATE leaderboard_private.rejected_source SET value='true' WHERE source='optional card byline';
  IF before_change IS DISTINCT FROM (SELECT jsonb_agg(to_jsonb(t) ORDER BY handle) FROM leaderboard_api.tallies(NULL) t)
  THEN RAISE EXCEPTION 'Byline leaked into credit'; END IF;
END $$;
-- Strong support must be proved before first public release and frozen there.
INSERT INTO leaderboard_private.vote_observation VALUES
  ('high-low',18,1,'2026-02-01Z',2,6,6), ('low',18,1,'2026-02-02Z',2,2,6),
  ('low-high',18,2,'2026-02-01Z',2,2,6), ('high',18,2,'2026-02-02Z',2,5,2),
  ('withdraw-high',18,3,'2026-02-01Z',2,5,1), ('withdrawn',18,3,'2026-02-02Z',2,NULL,NULL),
  ('different-high',18,4,'2026-02-01Z',2,5,NULL),
  ('tied-high',18,5,'2026-02-01Z',2,5,NULL), ('tied-low',18,5,'2026-02-01Z',2,2,NULL);
SELECT leaderboard_private.record_launch(18,'2026-02-03Z',2,
  '[{"manager_id":1,"idea_score":6},{"manager_id":2,"idea_score":5},{"manager_id":3,"idea_score":5},
    {"manager_id":4,"idea_score":6},{"manager_id":5,"idea_score":5},{"manager_id":6,"idea_score":5}]');
-- Later discovery of an older event cannot reconstruct launch-time support.
INSERT INTO leaderboard_private.vote_observation VALUES ('late-import',18,6,'2026-02-01Z',2,5,5);
DO $$
BEGIN
  IF (SELECT array_agg(manager_id ORDER BY manager_id) FROM leaderboard_private.launch_vote
       WHERE idea_id=18 AND supported_before_live) IS DISTINCT FROM ARRAY[2]
  THEN RAISE EXCEPTION 'Unproved pre-live score or mutable support'; END IF;
  IF EXISTS (SELECT FROM leaderboard_private.launch_vote WHERE idea_id=12 AND supported_before_live)
  THEN RAISE EXCEPTION 'Null snapshot credited'; END IF;
END $$;
ROLLBACK;
