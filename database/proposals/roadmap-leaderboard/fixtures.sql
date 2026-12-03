-- Synthetic private inputs. The ignored source tables model data a real
-- adapter must reject; they are intentionally outside the evidence relations.
BEGIN;
INSERT INTO leaderboard_private.manager VALUES
  (1, 'DraftAster'), (2, 'DraftBirch'), (3, 'DraftCedar'), (4, 'DraftDune'),
  (5, 'DraftElm'), (6, 'DraftFern'), (7, 'DraftGale');
INSERT INTO leaderboard_private.canonical_idea SELECT generate_series(11, 21);
INSERT INTO leaderboard_private.vote_observation(event_key, idea_id, manager_id, observed_at, season, idea_score) VALUES
  ('v1', 11, 1, '2026-01-01 12:00Z', 1, NULL),
  ('v2', 11, 1, '2026-01-02 12:00Z', 1, 5),
  ('v3', 11, 1, '2026-02-01 12:00Z', 2, 6),
  ('v4', 11, 1, '2026-02-03 12:00Z', 2, 1), -- after release
  ('v5', 12, 1, '2026-02-03 12:00Z', 2, 6),
  ('v6', 12, 1, '2026-02-04 12:00Z', 2, NULL), -- withdrawal before release
  ('v7', 11, 2, '2026-02-01 12:00Z', 2, 2),
  ('v8', 13, 2, '2026-02-02 12:00Z', 2, 5), -- first observation at launch
  ('v9', 14, 2, '2026-02-03 12:00Z', 2, 6), -- exact score at launch unknown
  ('v10', 15, 3, '2026-02-03 12:00Z', 2, 3), -- item withdrawn before launch
  ('v11', 16, 4, '2026-01-03 12:00Z', 1, NULL),
  ('v12', 12, 4, '2026-02-06 12:00Z', 2, 5), -- post-live only
  ('v13', 15, 6, '2026-02-03 12:00Z', 2, 3);
INSERT INTO leaderboard_private.vote_observation VALUES
  ('v14', 17, 6, '2026-02-01 12:00Z', 2, NULL, 6); -- importance-only
INSERT INTO leaderboard_private.accepted_suggestion VALUES
  (11, 3, '2026-01-15 12:00Z'), (13, 5, '2026-02-01 12:00Z'), (15, 1, '2026-02-01 12:00Z'),
  (14, 7, '2026-02-10 12:00Z'); -- accepted only after the launch: no author credit
SELECT leaderboard_private.record_launch(11, '2026-02-02 12:00Z', 2, '[{"manager_id":1,"idea_score":6},{"manager_id":2,"idea_score":2}]');
SELECT leaderboard_private.record_launch(12, '2026-02-05 12:00Z', 2, '[{"manager_id":1,"idea_score":null}]');
SELECT leaderboard_private.record_launch(13, '2026-02-02 12:00Z', 2, '[]');
SELECT leaderboard_private.record_launch(14, '2026-02-04 12:00Z', 2, '[]');
SELECT leaderboard_private.record_launch(17, '2026-02-02 12:00Z', 2, '[{"manager_id":6,"idea_score":null},{"manager_id":4,"idea_score":5}]');
CREATE TABLE leaderboard_private.rejected_source (source text, idea integer, manager integer, value text);
INSERT INTO leaderboard_private.rejected_source VALUES
 ('duplicate historical ballot', 1011, 1, '6'), ('latest legacy upsert / client time', 14, 7, '6'),
 ('high importance receipt', 14, 2, '6'), ('duplicate submitter', 11, 7, 'accepted'),
 ('follower', 11, 4, 'joined'), ('optional card byline', 13, 5, 'false'),
 ('beta-only exposure', 15, 1, 'beta'), ('withdrawn before launch', 15, 1, 'submitted'), ('retired after launch', 11, 3, 'retired');
COMMIT;
