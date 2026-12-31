// #7880/#3374: startopstilling og "udtag aldrig" i den fælles udvælgelse. Uden dem er alt præcis som før.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { autopickTeamSelection } from "./raceAutopick.js";

const KEYS = ["climbing", "time_trial", "sprint", "punch", "endurance", "cobblestone", "acceleration", "recovery", "tactics", "positioning"];
const flat = { stage_number: 1, profile_type: "flat", demand_vector: { sprint: 0.8, endurance: 0.2, randomness: 0.5 } };
const mountain = { stage_number: 2, profile_type: "mountain", demand_vector: { climbing: 0.9, endurance: 0.1, randomness: 0.4 } };
const abilities = (over = {}) => ({ ...Object.fromEntries(KEYS.map((k) => [k, 50])), ...over });
/** r1 er bedst i bjergene, r9 dårligst. r9 er den bedste sprinter. */
const team = Array.from({ length: 9 }, (_, i) => ({ rider_id: `r${i + 1}`, fatigue: 0, abilities: abilities({ climbing: 90 - i * 5, sprint: 40 + i * 5 }) }));
const six = { min: 6, max: 6 };
const slot = (role: string, riderId: string | null = null) => ({ role, riderId });
const pick = (over = {}) => autopickTeamSelection({ riders: team, stages: [mountain], sizeRule: six, ...over } as any) as Array<{ rider_id: string; race_role: string }>;
const roles = (rows: Array<{ rider_id: string; race_role: string }>) => Object.fromEntries(rows.map((r) => [r.rider_id, r.race_role]));
const ids = (rows: Array<{ rider_id: string }>) => rows.map((r) => r.rider_id).sort();

test("#7880 facit: 400 tilfældige trupper får samme ryttere og roller som før startopstillingen", () => {
  let seed = 7880;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const seen = Array.from({ length: 400 }, () => {
    const riders = Array.from({ length: Math.floor(rnd() * 14) }, (_, i) => ({
      rider_id: `r${i}`, fatigue: Math.floor(rnd() * 100), abilities: Object.fromEntries(KEYS.map((k) => [k, Math.floor(rnd() * 99)])) }));
    const some = () => riders.filter(() => rnd() < 0.3).map((r) => r.rider_id);
    const preference = rnd() < 0.5 ? null : { isTargetRace: rnd() < 0.5, aChain: some(), captains: some(),
      roleRules: Object.fromEntries(some().map((id) => [id, rnd() < 0.5 ? "always_captain" : "always_sprint_captain_if_present"])) };
    const max = 6 + Math.floor(rnd() * 3);
    return autopickTeamSelection({ riders, stages: [[flat], [mountain], [flat, mountain]][Math.floor(rnd() * 3)], sizeRule: { min: max, max }, preference } as any);
  });
  assert.equal(createHash("sha256").update(JSON.stringify(seen)).digest("hex"), "d379753ae76d4a64ae054c47b4c863acd7855a7083d44f7def701476cdb8b747");
});

test("#7880: tom startopstilling og tom udtag aldrig ændrer intet", () => {
  assert.deepEqual(pick({ lineup: null, neverPick: null }), pick());
  assert.deepEqual(pick({ lineup: [], neverPick: [] }), pick());
});

test("#7880: faste ryttere kommer med i deres rolle, og resten vælges som i dag", () => {
  const rows = pick({ lineup: [slot("captain", "r9"), slot("hunter", "r8"), slot("helper")] });
  assert.deepEqual(ids(rows), ["r1", "r2", "r3", "r4", "r8", "r9"]);
  assert.deepEqual(roles(rows), { r9: "captain", r8: "hunter", r1: "helper", r2: "helper", r3: "helper", r4: "helper" });
});

test("#7880: en skadet kaptajn giver en åben kaptajnplads, og de andre faste beholder deres rolle", () => {
  const rows = pick({ riders: team.filter((r) => r.rider_id !== "r9"), lineup: [slot("captain", "r9"), slot("helper", "r1"), slot("sprint_captain", "r7")] });
  assert.equal(rows.length, 6);
  assert.deepEqual([roles(rows).r1, roles(rows).r7, roles(rows).r2], ["helper", "sprint_captain", "captain"]);
});

test("#7880: kan ingen anden, bliver en fast rytter kaptajn, så holdet altid har én", () => {
  const all = ["r1", "r2", "r3", "r4", "r5", "r6"].map((id) => slot("helper", id));
  const rows = pick({ lineup: all });
  assert.deepEqual(rows.filter((r) => r.race_role === "captain").map((r) => r.rider_id), ["r1"]);
});

test("#7880: åbne pladser får den rolle, spilleren har sat på dem", () => {
  const got = roles(pick({ lineup: [slot("captain"), slot("sprint_captain"), slot("free_role"), slot("helper", "r8")] }));
  assert.deepEqual([got.r1, got.r8, Object.values(got).filter((r) => r === "free_role").length], ["captain", "helper", 1]);
  assert.equal(got.r5, "sprint_captain", "den bedste sprinter blandt dem, assistenten valgte");
  assert.ok(!Object.values(roles(pick({ stages: [flat], lineup: [slot("captain", "r1"), slot("helper")] }))).includes("sprint_captain"),
    "uden en sprinterplads laver assistenten ikke en");
});

test("#7880: færre pladser end faste: kaptajnen først, så spillerens rækkefølge, så pladsernes", () => {
  const lineup = ["r1", "r2", "r3", "r4", "r5", "r6", "r7"].map((id) => slot("helper", id)).concat(slot("captain", "r9"));
  assert.deepEqual(ids(pick({ lineup })), ["r1", "r2", "r3", "r4", "r5", "r9"]);
  assert.deepEqual(ids(pick({ lineup, preference: { isTargetRace: false, aChain: ["r7", "r6"] } })), ["r1", "r2", "r3", "r6", "r7", "r9"]);
});

test("#7880: startopstillingens rolle går forud for Holdstrategis kaptajn", () => {
  const preference = { isTargetRace: false, captains: ["r1"], roleRules: { r1: "always_captain" } };
  assert.equal(roles(pick({ preference, lineup: [slot("captain", "r9"), slot("helper", "r1")] })).r9, "captain");
  assert.equal(roles(pick({ preference: { isTargetRace: false, captains: ["r3"] }, lineup: [slot("captain"), slot("helper", "r8")] })).r3, "captain",
    "en åben kaptajnplads følger stadig Holdstrategi");
});

test("#3374: udtag aldrig gælder altid, også når holdet så ikke kan stille op", () => {
  assert.deepEqual(ids(pick({ neverPick: ["r1", "r2"] })), ["r3", "r4", "r5", "r6", "r7", "r8"]);
  assert.equal(pick({ neverPick: ["r1", "r2", "r3", "r4"] }).length, 5);
  const preference = { isTargetRace: true, aChain: ["r1"], captains: ["r1"], roleRules: { r1: "always_captain" } };
  assert.ok(!ids(pick({ neverPick: ["r1"], preference, lineup: [slot("captain", "r1")] })).includes("r1"));
  assert.deepEqual(pick({ neverPick: team.map((r) => r.rider_id) }), []);
});

test("#7880: hver rolle uddeles højst én gang, også i små og store løb", () => {
  const lineup = [slot("captain", "r2"), slot("sprint_captain"), slot("hunter"), slot("co_captain", "r5"), slot("luxury_helper"), slot("helper"), slot("free_role"), slot("helper")];
  for (const max of [6, 7, 8]) {
    const rows = pick({ sizeRule: { min: max, max }, lineup });
    assert.equal(rows.length, max);
    const special = rows.map((r) => r.race_role).filter((r) => r !== "helper" && r !== "free_role");
    assert.equal(new Set(special).size, special.length, special.join());
    assert.equal(roles(rows).r2, "captain");
  }
});
