// Replay the successful synthetic ballot captured by #9043's browser test.
// Run after fixture setup. A private database copy keeps the preview stable.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { localLeaderboardApi, readRows } from "./local-api.mjs";

const ballot = JSON.parse(await readFile(process.argv[2], "utf8"));
assert.equal(ballot.actor, "queue-test-manager");
assert.equal(ballot.item, "queue-36");
assert.equal(ballot.idea_score, 4);
assert.equal(ballot.importance_score, 6);
const container = "cz-roadmap-preview-pg17";
assert.equal(execFileSync("docker", ["inspect", "-f", "{{.HostConfig.NetworkMode}}", container], {encoding:"utf8"}).trim(), "none");
const database = "replay_" + randomBytes(8).toString("hex");
function sql(statement, target = database) {
  return execFileSync("docker", ["exec", "-i", container, "psql", "-XqAt", "-v", "ON_ERROR_STOP=1",
    "-U", "postgres", "-d", target], {input: statement, encoding: "utf8"});
}
const server = createServer(localLeaderboardApi(period => readRows(period, database)));
sql(`CREATE DATABASE ${database} TEMPLATE leaderboard_draft`, "postgres");
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  async function check(period, expected) {
    const response = await fetch(origin + "/api/local-roadmap-contributions?period=" + period);
    assert.equal(response.status, 200);
    const {rows} = await response.json();
    assert.deepEqual(rows.filter(row => row.handle.startsWith("QueueFixture")), expected.map(
      ([handle,rated,shipped,strong,authored]) => ({handle,rated,shipped,strong,authored})));
  }
  sql(`INSERT INTO leaderboard_private.manager VALUES (301,'QueueFixtureA'),(302,'QueueFixtureB'),(303,'QueueFixtureC');
    INSERT INTO leaderboard_private.canonical_idea VALUES (301);
    INSERT INTO leaderboard_private.vote_observation VALUES ('queue-browser',301,301,'2026-01-05Z',1,${ballot.idea_score},${ballot.importance_score});
    INSERT INTO leaderboard_private.vote_observation VALUES ('importance-only',301,303,'2026-01-05Z',1,NULL,6);`);
  await check("all", [["QueueFixtureA",1,0,0,0]]);
  // #9051 source projection at the verified acceptance event. A duplicate has
  // the same item_id; the partial canonical index excludes that duplicate.
  sql(`CREATE TEMP TABLE phase2_row(author int,item_id int,status text,public_name boolean);
    INSERT INTO phase2_row VALUES (302,301,'voting',false),(303,301,'duplicate',true);
    CREATE TEMP TABLE followers(item_id int,user_id int);
    INSERT INTO followers VALUES (301,303);
    INSERT INTO leaderboard_private.accepted_suggestion
      SELECT item_id,author,'2026-01-07Z' FROM phase2_row
      WHERE status='voting' AND author IS NOT NULL;
    INSERT INTO leaderboard_private.vote_observation VALUES ('queue-edit',301,301,'2026-01-08Z',1,5,2);`);
  // Planned/beta has no confirmed public launch event.
  await check("season", []);
  sql(`SELECT leaderboard_private.record_launch(301,'2026-02-08Z',2,'[{"manager_id":301,"idea_score":5}]');`);
  const delivered = [["QueueFixtureA",0,1,1,0],["QueueFixtureB",0,0,0,1]];
  await check("season", delivered);
  sql(`INSERT INTO leaderboard_private.vote_observation VALUES ('post-live-edit',301,301,'2026-02-09Z',2,2,6);`);
  await check("season", delivered);
  await check("all", [["QueueFixtureA",1,1,1,0],["QueueFixtureB",0,0,0,1]]);
  console.log("Queue ballot replay passed: private canonical source, duplicate/follower, beta, first live, cross-season, post-live edit and public HTTP shape.");
} finally {
  server.closeAllConnections();
  server.close();
  sql(`DROP DATABASE ${database}`, "postgres");
}
