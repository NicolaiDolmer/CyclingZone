// #9499: en rytter, der er låst af "Træn nu" og skal køre i dag, må ikke miste sin plads.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { findLockedRiderRace, loadMoveRaceImpact, lockedRiderIssueById } from "./lockedRiderRace9499.js";
import { partitionClearTargets } from "./raceDistribution.js";
import { trainNowKeptRaceIds } from "./youthRaceOptOut.ts";
import { loadRaceTrainNowLock, lockedRidersForSelection, trainNowSelectionViolations } from "./trainNowLock.js";

const RACE = { id: "leman", name: "Tour du Léman", squad: "senior", status: "scheduled", stages_completed: 0 };
const RIDER = { id: "r1", firstname: "Test", lastname: "Rytter", team_id: "t1", squad: "senior", is_academy: false, birthdate: "2007-01-01" };

// Lille tabel-mock: filtrerer på de kolonner, rækkerne har, og folder races/riders ud.
function db({ race = RACE, races = [race], entries, locks, riders = [RIDER], withdrawals = [], conditions = [], schedule } = {}) {
  const tables = {
    riders,
    races,
    race_entries: entries ?? [{ race_id: "leman", rider_id: "r1", team_id: "t1" }],
    race_stage_schedule: schedule ?? [
      { race_id: "leman", stage_number: 1, scheduled_at: "2026-12-17T14:00:00Z" },
      { race_id: "leman", stage_number: 2, scheduled_at: "2026-12-18T14:00:00Z" },
    ],
    training_train_now_locks: locks ?? [{ rider_id: "r1", team_id: "t1", tick_date: "2026-12-17", pressed_at: "2026-12-17T09:04:00Z", instant_entry_snapshot: { raceIds: ["leman"], slots: [] } }],
    race_withdrawals: withdrawals,
    rider_condition: conditions,
  };
  return {
    from(table) {
      let rows = tables[table].map((row) => (table === "race_entries"
        ? { ...row, races: races.find((r) => r.id === row.race_id), riders: riders.find((r) => r.id === row.rider_id) } : row));
      const api = {
        select: () => api, order: () => api, limit: () => api,
        eq: (col, val) => { rows = rows.filter((r) => r[col] === val); return api; },
        in: (col, vals) => { rows = rows.filter((r) => vals.includes(r[col])); return api; },
        gte: (col, val) => { rows = rows.filter((r) => r[col] >= val); return api; },
        range: (from, to) => { rows = rows.slice(from, to + 1); return api; },
        maybeSingle: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
        then: (resolve, reject) => Promise.resolve({ data: rows, error: null }).then(resolve, reject),
      };
      return api;
    },
  };
}
const NOW = new Date("2026-12-17T10:00:00Z");
const find = (supabase, squad = "senior") => findLockedRiderRace(supabase, { riderId: "r1", teamId: "t1", squad });

test("låst rytter med plads i dagens løb: løbet findes med navn og starttid", async () => {
  assert.deepEqual(await find(db()), { raceId: "leman", name: "Tour du Léman", startsAt: "2026-12-17T14:00:00Z" });
});

test("fri rytter: ikke låst, startet, aflyst, afmeldt eller en anden trups løb spærrer ikke", async () => {
  assert.equal(await find(db({ locks: [] })), null, "ikke låst");
  assert.equal(await find(db({ race: { ...RACE, stages_completed: 1 } })), null, "i gang: rider_in_stage_race ejer reglen");
  assert.equal(await find(db({ race: { ...RACE, status: "completed" } })), null, "slut eller aflyst (#9205)");
  assert.equal(await find(db({ withdrawals: [{ race_id: "leman", team_id: "t1" }] })), null, "holdet har meldt afbud");
  assert.equal(await find(db(), "u23"), null, "gammel plads i en anden trups løb");
  assert.equal(await find(db({ locks: [{ rider_id: "r1", team_id: "t1", tick_date: "2026-12-16", pressed_at: "x" }] })), null, "gårsdagens lås");
});

test("svaret nævner rytter, løb og tid i dansk tid, og fyring har sin egen kode", async () => {
  const args = { riderId: "r1", teamId: "t1", seasonNumber: 2 };
  const move = await lockedRiderIssueById(db(), args);
  assert.equal(move.status, 409);
  assert.equal(move.body.errorCode, "rider_locked_for_race_move");
  assert.deepEqual(move.body.errorParams, { rider: "Test Rytter", race: "Tour du Léman", time: "15:00" });
  const release = await lockedRiderIssueById(db(), { ...args, action: "release" });
  assert.equal(release.body.errorCode, "rider_locked_for_race_release");
  assert.equal(await lockedRiderIssueById(db(), { ...args, teamId: "t2" }), null, "ruten svarer selv not_owned");
});

test("en læsefejl slipper aldrig flytningen igennem", async () => {
  const broken = db();
  const from = broken.from;
  broken.from = (table) => (table === "race_entries"
    ? { select: () => ({ eq: () => Promise.resolve({ data: null, error: { message: "timeout" } }) }) } : from(table));
  await assert.rejects(() => find(broken), /timeout/);
});

test("dialogen: løb, starttid og hvor mange der er tilbage, kun berettigede ryttere tælles", async () => {
  const mates = ["a", "b", "c", "d", "e"].map((id) => ({ ...RIDER, id }));
  const ghost = { ...RIDER, id: "ghost", squad: "u23", is_academy: true };
  const supabase = db({
    locks: [], riders: [RIDER, ...mates, ghost],
    entries: [RIDER, ...mates, ghost].map((r) => ({ race_id: "leman", rider_id: r.id, team_id: "t1" })),
  });
  const impact = await loadMoveRaceImpact(supabase, { rider: RIDER, teamId: "t1", targetSquad: "u23", seasonAge: 20, minRiders: 6, now: NOW });
  assert.equal(impact.locked, null);
  assert.deepEqual(impact.races, [{ raceId: "leman", name: "Tour du Léman", startsAt: "2026-12-17T14:00:00Z", ridersLeft: 5 }]);
  const injured = await loadMoveRaceImpact(db({
    locks: [], riders: [RIDER, ...mates], conditions: [{ rider_id: "a", injured_until: "2026-12-17" }, { rider_id: "b", injured_until: "2026-12-16" }],
    entries: [RIDER, ...mates].map((r) => ({ race_id: "leman", rider_id: r.id, team_id: "t1" })),
  }), { rider: RIDER, teamId: "t1", targetSquad: "u23", seasonAge: 20, minRiders: 6, now: NOW });
  assert.equal(injured.races[0].ridersLeft, 4, "en skadet rytter tæller ikke, en rask igen gør");
  const healed = await loadMoveRaceImpact(db({
    locks: [], riders: [RIDER, ...mates], conditions: [{ rider_id: "a", injured_until: "2026-12-17" }],
    entries: [RIDER, ...mates].map((r) => ({ race_id: "leman", rider_id: r.id, team_id: "t1" })),
    schedule: [{ race_id: "leman", stage_number: 1, scheduled_at: "2026-12-18T14:00:00Z" }],
  }), { rider: RIDER, teamId: "t1", targetSquad: "u23", seasonAge: 20, minRiders: 6, now: NOW });
  assert.equal(healed.races[0].ridersLeft, 5, "skaden måles på løbsdagen: rask til løbet i morgen tæller med");
  const locked = await loadMoveRaceImpact(db(), { rider: RIDER, teamId: "t1", targetSquad: "u23", seasonAge: 20, minRiders: 6, now: NOW });
  assert.equal(locked.locked.errorCode, "rider_locked_for_race_move");
});

test("en mistet plads kan tages igen, men kun i løbet fra trykket, og derefter er han låst igen", async () => {
  const load = (locks) => loadRaceTrainNowLock({ supabase: db({ locks }), raceId: "leman", riderIds: ["r1"], teamId: "t1", withRejoin: true });
  const row = { rider_id: "r1", team_id: "t1", tick_date: "2026-12-17", pressed_at: "2026-12-17T09:04:00Z" };
  const known = await load([{ ...row, instant_entry_snapshot: { raceIds: ["leman"] } }]);
  assert.deepEqual(lockedRidersForSelection({ lock: known, enteredRiderIds: [] }), [], "uden plads: fri til at blive valgt");
  assert.deepEqual(lockedRidersForSelection({ lock: known, enteredRiderIds: ["r1"] }), ["r1"], "med plads: låst");
  assert.deepEqual(trainNowSelectionViolations({ lockedRiderIds: lockedRidersForSelection({ lock: known }), currentRiderIds: [], nextRiderIds: ["r1"] }), []);
  for (const snapshot of [{ raceIds: ["andet"] }, { raceIds: [] }, null]) {
    const lock = await load([{ ...row, instant_entry_snapshot: snapshot }]);
    assert.deepEqual(lockedRidersForSelection({ lock }), ["r1"], JSON.stringify(snapshot));
  }
  const sold = await load([{ ...row, team_id: "t2", instant_entry_snapshot: { raceIds: ["leman"] } }]);
  assert.deepEqual(lockedRidersForSelection({ lock: sold }), ["r1"], "en anden trykkede: køberen får ikke pladsen (#9500)");
  const twoPresses = await load([{ ...row, instant_entry_snapshot: { raceIds: ["leman"] } }, { ...row, tick_date: "2026-12-18", instant_entry_snapshot: { raceIds: [] } }]);
  assert.deepEqual(lockedRidersForSelection({ lock: twoPresses }), ["r1"], "alle tryk på løbets datoer skal kende løbet");
});

test("ryd (dag og alt) springer et løb over, når en udtagen rytter er låst", async () => {
  assert.deepEqual([...await trainNowKeptRaceIds(db(), { teamId: "t1", raceIds: ["leman"] })], ["leman"]);
  assert.deepEqual([...await trainNowKeptRaceIds(db({ locks: [] }), { teamId: "t1", raceIds: ["leman"] })], []);
  const cols = [{ id: "leman", train_now_locked: true }, { id: "frit" }];
  assert.deepEqual(partitionClearTargets({ cols }), { target: [cols[1]], skipped: 1 });
  const api = readFileSync(new URL("../routes/api.js", import.meta.url), "utf8");
  for (const route of ['router.post("/races/distribution/clear"', 'router.get("/races/distribution/clear-preview"']) {
    const start = api.indexOf(route);
    assert.match(api.slice(start, api.indexOf("\nrouter.", start + 10)), /train_now_locked: trainNowKept\.has\(r\.id\)/, route);
  }
});

test("alle ruter, der flytter eller fyrer en rytter, spørger vagten", () => {
  const api = readFileSync(new URL("../routes/api.js", import.meta.url), "utf8");
  for (const [route, action] of [
    ['router.get("/riders/:id/release-quote"', "release"], ['router.post("/riders/:id/release"', "release"],
    ['router.get("/riders/:id/academy-release-quote"', "release"], ['router.post("/riders/:id/academy-release"', "release"],
    ['router.post("/academy/promote"', "move"], ['router.post("/academy/demote"', "move"],
  ]) {
    const start = api.indexOf(route);
    const block = api.slice(start, api.indexOf("\nrouter.", start + 10));
    assert.match(block, /lockedRiderIssueById\(/, route);
    assert.match(block, /if \((\w+)\) return res\.status\(\1\.status\)\.json\(\1\.body\)/, `${route} skal svare med afvisningen`);
    if (action === "release") assert.match(block, /lockedRiderIssueById\([^;]*action: "release"/, route);
  }
});
