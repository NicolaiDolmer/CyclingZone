-- Local contract experiment, deliberately outside the migration directory.
BEGIN;
DO $$
BEGIN
  IF current_database() <> 'leaderboard_draft' OR current_setting('server_version_num')::int / 10000 <> 17 THEN
    RAISE EXCEPTION 'Use the disposable leaderboard_draft database on PostgreSQL 17';
  END IF;
END $$;

CREATE ROLE leaderboard_reader NOLOGIN;
CREATE ROLE leaderboard_publisher NOLOGIN;
CREATE SCHEMA leaderboard_private;
CREATE SCHEMA leaderboard_api;
REVOKE ALL ON SCHEMA leaderboard_private, leaderboard_api FROM PUBLIC;

-- The directory adapter supplies only verified, public game handles. Never derive
-- a display value from an email, account ID, card byline or submission text.
CREATE TABLE leaderboard_private.manager (
  manager_id integer PRIMARY KEY,
  handle text COLLATE "C" UNIQUE NOT NULL CHECK (btrim(handle) <> '' AND handle !~ '[@[:cntrl:]]')
);
CREATE TABLE leaderboard_private.canonical_idea (idea_id integer PRIMARY KEY);

-- Only a trusted server-side adapter may attest an observation and its game
-- season. Ved ikke has neither axis. Only the numeric idea axis establishes an idea rating.
-- No alias or speculative duplicate mapping is accepted at this boundary.
CREATE TABLE leaderboard_private.vote_observation (
  event_key text PRIMARY KEY,
  idea_id integer NOT NULL REFERENCES leaderboard_private.canonical_idea,
  manager_id integer NOT NULL REFERENCES leaderboard_private.manager,
  observed_at timestamptz NOT NULL,
  season integer NOT NULL CHECK (season > 0),
  idea_score smallint CHECK (idea_score BETWEEN 1 AND 6),
  importance_score smallint CHECK (importance_score BETWEEN 1 AND 6)
);

-- Accepted canonical author only. Phase 2 owns this relationship. It does
-- not include followers, alias submitters, unaccepted suggestions or bylines.
CREATE TABLE leaderboard_private.accepted_suggestion (
  idea_id integer PRIMARY KEY REFERENCES leaderboard_private.canonical_idea,
  author_id integer NOT NULL REFERENCES leaderboard_private.manager,
  accepted_at timestamptz NOT NULL
);
CREATE TABLE leaderboard_private.live_release (
  idea_id integer PRIMARY KEY REFERENCES leaderboard_private.canonical_idea,
  live_at timestamptz NOT NULL,
  season integer NOT NULL CHECK (season > 0)
);

-- Exact score captured by the trusted publisher at verified first live release.
-- A missing snapshot is unknown, including when an older known vote was a 6.
CREATE TABLE leaderboard_private.launch_vote (
  idea_id integer REFERENCES leaderboard_private.live_release,
  manager_id integer REFERENCES leaderboard_private.manager,
  idea_score smallint CHECK (idea_score BETWEEN 1 AND 6),
  supported_before_live boolean NOT NULL,
  PRIMARY KEY (idea_id, manager_id)
);

-- The release receipt and complete available snapshot commit together. Direct
-- table writes are never granted to readers or the future publisher.
CREATE FUNCTION leaderboard_private.record_launch(
  canonical_id integer, actual_live_at timestamptz, release_season integer, snapshot jsonb
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  INSERT INTO leaderboard_private.live_release VALUES (canonical_id, actual_live_at, release_season);
  INSERT INTO leaderboard_private.launch_vote
    SELECT canonical_id, s.manager_id, s.idea_score,
           coalesce(s.idea_score BETWEEN 5 AND 6 AND prior.matches_snapshot, false)
    FROM jsonb_to_recordset(snapshot) AS s(manager_id integer, idea_score smallint)
    LEFT JOIN LATERAL (
      -- Keep all events at the latest instant. Conflicting tied events and
      -- withdrawals cannot prove the exact high score was already in effect.
      SELECT bool_and(last_vote.idea_score IS NOT DISTINCT FROM s.idea_score) AS matches_snapshot
      FROM (
        SELECT v.idea_score FROM leaderboard_private.vote_observation v
        WHERE v.idea_id = canonical_id AND v.manager_id = s.manager_id
          AND v.observed_at < actual_live_at
        ORDER BY v.observed_at DESC FETCH FIRST 1 ROW WITH TIES
      ) last_vote
    ) prior ON true;
END $$;

CREATE FUNCTION leaderboard_private.reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Verified evidence is immutable';
END $$;
DO $$
DECLARE rel text;
BEGIN
  FOREACH rel IN ARRAY ARRAY['vote_observation', 'live_release', 'launch_vote', 'accepted_suggestion'] LOOP
    EXECUTE format('CREATE TRIGGER immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON leaderboard_private.%I FOR EACH STATEMENT EXECUTE FUNCTION leaderboard_private.reject_mutation()', rel);
  END LOOP;
END $$;

CREATE FUNCTION leaderboard_api.tallies(selected_season integer)
RETURNS TABLE(handle text, rated integer, shipped integer, strong integer, authored integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  WITH dated_ratings AS (
    SELECT v.manager_id, v.idea_id, v.observed_at, v.season
    FROM leaderboard_private.vote_observation v
    WHERE v.idea_score IS NOT NULL
    UNION ALL
    SELECT s.manager_id, s.idea_id, r.live_at, r.season
    FROM leaderboard_private.launch_vote s JOIN leaderboard_private.live_release r USING (idea_id)
    WHERE s.idea_score IS NOT NULL
  ), first_rating AS (
    SELECT DISTINCT ON (manager_id, idea_id) manager_id, idea_id, observed_at, season
    FROM dated_ratings ORDER BY manager_id, idea_id, observed_at, season
  ), credits(manager_id, season, rated, shipped, strong, authored) AS (
    SELECT f.manager_id, f.season, 1, 0, 0, 0 FROM first_rating f
    UNION ALL
    SELECT f.manager_id, r.season, 0, 1, 0, 0
    FROM first_rating f
    JOIN leaderboard_private.live_release r ON r.idea_id = f.idea_id AND f.observed_at < r.live_at
    UNION ALL
    SELECT s.manager_id, r.season, 0, 0, 1, 0
    FROM leaderboard_private.launch_vote s JOIN leaderboard_private.live_release r USING (idea_id)
    WHERE s.supported_before_live
    UNION ALL
    SELECT a.author_id, r.season, 0, 0, 0, 1
    FROM leaderboard_private.accepted_suggestion a JOIN leaderboard_private.live_release r USING (idea_id)
    WHERE a.accepted_at <= r.live_at
  )
  SELECT m.handle, sum(c.rated)::integer, sum(c.shipped)::integer, sum(c.strong)::integer, sum(c.authored)::integer
  FROM credits c JOIN leaderboard_private.manager m USING (manager_id)
  WHERE selected_season IS NULL OR c.season = selected_season
  GROUP BY m.handle ORDER BY m.handle COLLATE "C";
$$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA leaderboard_private, leaderboard_api FROM PUBLIC;
GRANT USAGE ON SCHEMA leaderboard_private TO leaderboard_publisher;
GRANT EXECUTE ON FUNCTION leaderboard_private.record_launch(integer,timestamptz,integer,jsonb) TO leaderboard_publisher;
GRANT USAGE ON SCHEMA leaderboard_api TO leaderboard_reader;
GRANT EXECUTE ON FUNCTION leaderboard_api.tallies(integer) TO leaderboard_reader;
COMMIT;
