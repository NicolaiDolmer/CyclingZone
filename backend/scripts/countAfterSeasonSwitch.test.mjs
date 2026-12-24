import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { transport } from "../lib/__fixtures__/trainingEngineTransport.js";
import { countMissing, exitCode, loadAfter, parseArgs, readOnlyFetch, report, takeCopy } from "./countAfterSeasonSwitch.mjs";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const S6 = id(6), S7 = id(7), HUMAN = id(101), AI = id(102), OWNER = id(201);
const BEFORE = new Date("2026-12-26T15:50:00Z"), DURING = "2026-12-26T16:05:00Z";
// 1 pensioneres, 2 ældes kun, 3 pensioneres på et computerhold, 4 er pensioneret i forvejen, 5 mangler evner.
const RIDERS = [[1, HUMAN, "1995-01-01"], [2, HUMAN, "2008-01-01"], [3, AI, "1995-01-01"], [4, null, "1990-01-01"], [5, HUMAN, "2008-01-01"]];

async function world(t, { begun = false } = {}) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE seasons(id uuid PRIMARY KEY, number int, status text);
    CREATE TABLE teams(id uuid PRIMARY KEY, name text, user_id uuid, is_ai bool, is_bank bool, is_frozen bool, is_test_account bool, retired_at timestamptz);
    CREATE TABLE readiness(from_season_id uuid, to_season_id uuid);
    CREATE FUNCTION read_season_cutover_preparation(p_from_season_id uuid, p_to_season_id uuid) RETURNS jsonb LANGUAGE sql STABLE AS
      'SELECT to_jsonb(r) FROM readiness r WHERE from_season_id = p_from_season_id AND to_season_id = p_to_season_id';
    CREATE TABLE riders(id uuid PRIMARY KEY, primary_type text, secondary_type text, potentiale numeric, birthdate text, is_u25 bool,
      is_retired bool, team_id uuid, firstname text, lastname text, retirement_notice_season int, retirement_notice_after_season bool, retirement_notice_given_at timestamptz);
    CREATE TABLE rider_derived_abilities(rider_id uuid PRIMARY KEY);
    CREATE TABLE rider_development_log(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rider_id uuid, season_id uuid, retired_this_season bool);
    CREATE TABLE rider_derived_ability_history(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rider_id uuid, source text, season_number int);
    CREATE TABLE rider_ownership_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rider_id uuid, from_team_id uuid, to_team_id uuid, reason text, occurred_at timestamptz);
    CREATE TABLE notifications(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, type text, related_id uuid, created_at timestamptz);
    INSERT INTO seasons VALUES ('${S6}', 6, 'active'), ('${S7}', 7, 'upcoming');
    INSERT INTO teams VALUES ('${HUMAN}','Hold','${OWNER}',false,false,false,false), ('${AI}','Computer',NULL,true,false,false,false);`);
  for (const [n, team, born] of RIDERS) {
    await db.query("INSERT INTO riders(id,primary_type,potentiale,birthdate,is_retired,team_id,firstname,lastname) VALUES ($1,'climber',4,$2,$3,$4,'Rytter',$5)", [id(n), born, n === 4, team, String(n)]);
    if (n !== 5) await db.query("INSERT INTO rider_derived_abilities VALUES ($1)", [id(n)]);
  }
  const supabase = transport(db);
  if (begun) { await db.exec(`INSERT INTO readiness VALUES ('${S6}','${S7}')`); return { supabase }; }
  const copy = await takeCopy({ supabase, season: 7, now: BEFORE });
  /** Skiftet, som det skal ende: 1, 2 og 3 ældet, 1 og 3 pensioneret og frigivet, beskeden sendt. */
  await db.exec(`
    INSERT INTO rider_development_log(rider_id, season_id, retired_this_season) VALUES ('${id(1)}','${S7}',true),('${id(2)}','${S7}',false),('${id(3)}','${S7}',true);
    INSERT INTO rider_derived_ability_history(rider_id, source, season_number) SELECT rider_id,'season_transition',7 FROM rider_development_log;
    INSERT INTO rider_derived_ability_history(rider_id, source, season_number) VALUES ('${id(2)}','daily_training',7);
    UPDATE riders SET is_retired=true, team_id=NULL WHERE id IN ('${id(1)}','${id(3)}');
    INSERT INTO rider_ownership_events(rider_id, from_team_id, reason, occurred_at) VALUES ('${id(1)}','${HUMAN}','retirement','${DURING}'),('${id(3)}','${AI}','retirement','${DURING}');
    INSERT INTO notifications(user_id, type, related_id, created_at) VALUES ('${OWNER}','rider_retired','${id(1)}','${DURING}');
    UPDATE seasons SET status = CASE number WHEN 7 THEN 'active' ELSE 'completed' END;`);
  return { db, copy, supabase, count: async () => countMissing(copy, await loadAfter({ supabase, copy })) };
}

test("kopien har rytter, hold, alder og pension, og den kan ikke tages, når skiftet er begyndt", async (t) => {
  const { copy, supabase } = await world(t);
  assert.deepEqual(copy.riders.map((r) => [r.teamId, r.age, r.retired, r.willAge]), [
    [HUMAN, 37, false, true], [HUMAN, 24, false, true], [AI, 37, false, true], [null, null, true, false], [HUMAN, 24, false, false]]);
  await assert.rejects(takeCopy({ supabase, season: 7, now: BEFORE }), /allerede begyndt/);
  await assert.rejects(takeCopy({ supabase, season: 9, now: BEFORE }), /ikke den aktive sæson/);
});

test("kopien nægter også mellem skiftets start og den første ældede rytter", async (t) => {
  const { supabase } = await world(t, { begun: true });
  await assert.rejects(takeCopy({ supabase, season: 7, now: BEFORE }), /allerede begyndt/);
  await assert.rejects(takeCopy({ supabase, season: 8, now: BEFORE }), /ikke den aktive sæson/);
});

test("et computerhold, skiftet lukker, er ikke en mangel, men en ægte mangel ved siden af bliver fundet", async (t) => {
  const { db, count } = await world(t);
  await db.exec(`DELETE FROM rider_development_log WHERE rider_id='${id(3)}'; UPDATE teams SET retired_at='${DURING}' WHERE id='${AI}'`);
  let r = await count();
  assert.deepEqual([r.leftWithClosedTeam.map((m) => m.riderId), r.neverAged, exitCode(r)], [[id(3)], [], 0]);
  assert.match(report(r), /lukket computerhold: 1 ryttere på 1 hold/);
  await db.exec(`DELETE FROM rider_development_log WHERE rider_id='${id(2)}'`);
  r = await count();
  assert.deepEqual([r.leftWithClosedTeam.length, r.neverAged.map((m) => m.riderId), exitCode(r)], [1, [id(2)], 1]);
  // Stadig aktiv på et lukket hold, eller et hold lukket før kopien: det er en mangel.
  await db.exec(`UPDATE riders SET is_retired=false WHERE id='${id(3)}'`);
  assert.equal((await count()).neverAged.length, 2);
  await db.exec(`UPDATE riders SET is_retired=true WHERE id='${id(3)}'; UPDATE teams SET retired_at='2026-12-01' WHERE id='${AI}'`);
  assert.equal((await count()).neverAged.length, 2);
});

test("et helt skifte giver 0 manglende", async (t) => {
  const r = await (await world(t)).count();
  assert.deepEqual([r.aged, r.retired, r.withoutManager, exitCode(r)], [3, 2, 1, 0]);
  assert.deepEqual(r.perTeam, [{ teamId: HUMAN, team: "Hold", retired: 1, messages: 1 }]);
});

test("et afbrudt skifte: manglende besked, punkt og ældning bliver fundet hver for sig", async (t) => {
  const { db, count } = await world(t);
  await db.exec(`DELETE FROM notifications; DELETE FROM rider_derived_ability_history WHERE rider_id='${id(2)}' AND source='season_transition'; DELETE FROM rider_development_log WHERE rider_id='${id(3)}'`);
  const r = await count();
  assert.deepEqual([r.missingMessages.map((m) => m.riderId), r.missingPoints, r.neverAged.map((m) => m.riderId), exitCode(r)], [[id(1)], [id(2)], [id(3)], 1]);
  assert.match(report(r), /MANGLER BESKED: 1 ryttere på 1 hold[\s\S]*Send intet, før ejeren har set listen/);
});

test("en gammel besked eller en andens besked tæller ikke, og en dobbelt besked bliver nævnt", async (t) => {
  const { db, count } = await world(t);
  await db.exec("UPDATE notifications SET created_at='2026-12-01'");
  assert.equal((await count()).missingMessages.length, 1);
  await db.exec(`UPDATE notifications SET created_at='${DURING}', user_id='${id(999)}'`);
  assert.equal((await count()).missingMessages.length, 1);
  await db.exec(`UPDATE notifications SET user_id='${OWNER}'; INSERT INTO notifications(user_id,type,related_id,created_at) SELECT user_id,type,related_id,created_at FROM notifications`);
  const r = await count();
  assert.deepEqual([r.missingMessages.length, r.duplicateMessages, exitCode(r)], [0, 1, 1]);
});

test("mangler loggen over holdskifter, bruges holdet fra kopien; en udløbet kontrakt venter ingen pensionsbesked", async (t) => {
  const { db, count } = await world(t);
  await db.exec(`DELETE FROM notifications; DELETE FROM rider_ownership_events WHERE rider_id='${id(1)}'`);
  assert.equal((await count()).missingMessages[0].teamId, HUMAN);
  await db.exec(`INSERT INTO rider_ownership_events(rider_id, from_team_id, reason, occurred_at) VALUES ('${id(1)}','${HUMAN}','release','${DURING}')`);
  const r = await count();
  assert.deepEqual([r.missingMessages.length, r.withoutManager], [0, 2]);
});

test("en rytter midt i et etapeløb venter, og en lukket sæson giver ikke grønt", async (t) => {
  const { db, count } = await world(t);
  await db.exec(`DELETE FROM notifications; DELETE FROM rider_ownership_events WHERE rider_id='${id(1)}'; UPDATE riders SET is_retired=false, team_id='${HUMAN}' WHERE id='${id(1)}'`);
  let r = await count();
  assert.deepEqual([r.waitingForRace.length, r.missingMessages.length, exitCode(r)], [1, 0, 2]);
  await db.exec("UPDATE seasons SET status='upcoming'");
  r = await count();
  assert.match(report(r), /IKKE ÅBEN ENDNU/);
});

test("kun læsning, og argumenterne er strenge", async () => {
  const seen = [];
  const get = readOnlyFetch((url, init) => { seen.push(init.method); return "ok"; });
  assert.equal(get("x", { method: "GET" }), "ok");
  for (const method of ["POST", "PATCH", "DELETE", "PUT"]) assert.throws(() => get("x", { method }), /Kun læsning/);
  assert.deepEqual(seen, ["GET"]);
  assert.deepEqual(parseArgs(["--before", "--season=7"]), { mode: "before", season: 7 });
  assert.deepEqual(parseArgs(["--after", "--copy=a.json"]), { mode: "after", copy: "a.json" });
  for (const bad of [[], ["--before"], ["--after"], ["--after", "--copy=../a.json"], ["--before", "--season=7", "--send"]]) assert.throws(() => parseArgs(bad), /Brug:/);
});
