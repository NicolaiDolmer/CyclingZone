// #8931 · Ren plan for ungdomspladserne (engangsoprydningen i S6 + gaten for nye hold).
import test from "node:test";
import assert from "node:assert/strict";
import {
  AI_JUNIOR_TARGET, countStartableBySquad, isRaceEligibleYouthRider, newTeamSeatDecision, loadStartableYouthCounts,
  planYouthSeatRepair, selectFreeJuniorCandidates, selectStaleYouthEntries, stableRiderOrderKey,
  youthSeatColumn,
} from "./youthSeatPlan.js";
import { MIN_RACE_ENTRIES } from "./raceAutopick.js";
import { seasonReferenceYear } from "./riderSeasonAge.js";

const SEASON = 6;
const TODAY = "2026-11-30";
const bornAtAge = (age) => `${seasonReferenceYear(SEASON) - age}-06-01`;

const pool = (id, squad, poolIndex, extra = {}) => ({ id, squad, tier: 1, pool_index: poolIndex, retired_at: null, ...extra });
const manager = (id, seats = {}, extra = {}) => ({
  id, is_ai: false, user_id: `u-${id}`, parked_at: null, retired_at: null,
  u23_league_division_id: seats.u23 ?? null, junior_league_division_id: seats.junior ?? null, ...extra,
});
const ai = (id, seats = {}, extra = {}) => ({
  id, is_ai: true, user_id: null, is_bank: false, is_frozen: false, is_test_account: false,
  parked_at: null, retired_at: null, pending_removal_at: null,
  u23_league_division_id: seats.u23 ?? null, junior_league_division_id: seats.junior ?? null, ...extra,
});

/** Grupper fyldt op til `size` med managere (navngivet pr. gruppe). */
function fillGroup(teams, poolId, squad, count, prefix, extra = {}) {
  for (let i = 0; i < count; i++) {
    const id = `${prefix}${i}`;
    const existing = teams.find((t) => t.id === id);
    if (existing) existing[youthSeatColumn(squad)] = poolId;
    else teams.push(manager(id, { [squad]: poolId }, extra));
  }
}

function applyPlan(teams, plan) {
  const byId = new Map(teams.map((t) => [t.id, { ...t }]));
  for (const r of plan.releases) byId.get(r.teamId)[youthSeatColumn(r.squad)] = null;
  for (const f of plan.fills) byId.get(f.teamId)[youthSeatColumn(f.squad)] = f.poolId;
  return [...byId.values()];
}

test("#8931 plan: parkerede pladser byttes plads for plads i samme gruppe; aktive managere flyttes aldrig", () => {
  const pools = [pool("U0", "u23", 0), pool("J0", "junior", 0)];
  const teams = [];
  fillGroup(teams, "U0", "u23", 22, "m");
  fillGroup(teams, "J0", "junior", 22, "m");
  teams.push(manager("parked1", { u23: "U0", junior: "J0" }, { parked_at: "2026-11-01T00:00:00Z" }));
  teams.push(manager("parked2", { u23: "U0", junior: "J0" }, { parked_at: "2026-11-02T00:00:00Z" }));
  teams.push(ai("ai1"), ai("ai2"), ai("ai3"));
  const startable = new Map([["ai1", { u23: 8, junior: 6 }], ["ai2", { u23: 7, junior: 4 }], ["ai3", { u23: 6, junior: 0 }]]);

  const riders = Array.from({ length: 20 }, (_, i) => `r${i}`);
  const plan = planYouthSeatRepair({ pools, teams, startable, freeJuniorCandidates: riders });

  assert.deepEqual(plan.releases.map((r) => `${r.teamId}|${r.squad}`).sort(),
    ["parked1|junior", "parked1|u23", "parked2|junior", "parked2|u23"]);
  assert.ok(plan.fills.every((f) => f.teamId.startsWith("ai")), "kun AI-hold fylder");
  assert.equal(plan.fills.filter((f) => f.squad === "u23").length, 2);
  assert.equal(plan.fills.filter((f) => f.squad === "junior").length, 2);
  for (const g of plan.groups) assert.equal(g.sizeAfter, 24, `${g.squad} gruppe forbliver 24`);

  const after = applyPlan(teams, plan);
  for (const t of teams.filter((x) => x.is_ai === false && x.parked_at == null)) {
    const a = after.find((x) => x.id === t.id);
    assert.equal(a.u23_league_division_id, t.u23_league_division_id, `${t.id} flyttet i U23`);
    assert.equal(a.junior_league_division_id, t.junior_league_division_id, `${t.id} flyttet i junior`);
  }
});

test("#8931 plan: et managerhold uden startbar trup bliver siddende; kun parkerede frigives", () => {
  const pools = [pool("U0", "u23", 0)];
  const teams = [manager("weak", { u23: "U0" }), ai("aiX")];
  const plan = planYouthSeatRepair({ pools, teams, startable: new Map([["aiX", { u23: 9, junior: 0 }]]), groupSize: 2 });
  assert.equal(plan.releases.length, 0);
  assert.deepEqual(plan.fills.map((f) => f.teamId), ["aiX"], "ledig plads fyldes, managerholdet bliver");
});

test("#8931 plan: AI der kun sidder i én trup tager den anden først; gruppeløse til junior efter flest egne juniorer", () => {
  const pools = [pool("U0", "u23", 0), pool("J0", "junior", 0)];
  const teams = [
    manager("p1", { u23: "U0", junior: "J0" }, { parked_at: "2026-11-01T00:00:00Z" }),
    manager("p2", { u23: "U0", junior: "J0" }, { parked_at: "2026-11-01T00:00:00Z" }),
    manager("p3", { junior: "J0" }, { parked_at: "2026-11-01T00:00:00Z" }),
    ai("aiU23only", { u23: "U0" }),
    ai("aiJonly", { junior: "J0" }),
    ai("aiFewJ"), ai("aiManyJ"),
  ];
  const startable = new Map([
    ["aiU23only", { u23: 8, junior: 1 }], ["aiJonly", { u23: 7, junior: 3 }],
    ["aiFewJ", { u23: 6, junior: 1 }], ["aiManyJ", { u23: 6, junior: 5 }],
  ]);
  const riders = Array.from({ length: 30 }, (_, i) => `r${i}`);
  const plan = planYouthSeatRepair({ pools, teams, startable, freeJuniorCandidates: riders, groupSize: 4 });
  const juniorFills = plan.fills.filter((f) => f.squad === "junior").map((f) => f.teamId);
  assert.deepEqual(juniorFills, ["aiU23only", "aiManyJ", "aiFewJ"], "U23-only først, så flest egne juniorer");
  const u23Fills = plan.fills.filter((f) => f.squad === "u23").map((f) => f.teamId);
  assert.equal(u23Fills[0], "aiJonly", "junior-only tager U23-pladsen først");
});

test("#8931 plan: ikke-startbare, race-bundne og udfasede AI-hold vælges ikke til U23", () => {
  const pools = [pool("U0", "u23", 0)];
  const teams = [
    manager("p1", { u23: "U0" }, { parked_at: "2026-11-01T00:00:00Z" }),
    ai("aiWeak"), ai("aiBound"), ai("aiLeaving", {}, { pending_removal_at: "2026-11-20T00:00:00Z" }), ai("aiOk"),
  ];
  const startable = new Map([
    ["aiWeak", { u23: MIN_RACE_ENTRIES - 1, junior: 0 }], ["aiBound", { u23: 9, junior: 0 }],
    ["aiLeaving", { u23: 9, junior: 0 }], ["aiOk", { u23: 6, junior: 0 }],
  ]);
  const plan = planYouthSeatRepair({ pools, teams, startable, raceBoundTeamIds: new Set(["aiBound"]), groupSize: 1 });
  assert.deepEqual(plan.fills.map((f) => f.teamId), ["aiOk"]);
});

test("#8931 plan: gruppen med færrest startende får først", () => {
  const pools = [pool("U0", "u23", 0), pool("U1", "u23", 1)];
  const teams = [
    manager("strong0", { u23: "U0" }), manager("strong1", { u23: "U0" }),
    manager("weak0", { u23: "U1" }), manager("weak1", { u23: "U1" }),
    manager("pA", { u23: "U0" }, { parked_at: "2026-11-01T00:00:00Z" }),
    manager("pB", { u23: "U1" }, { parked_at: "2026-11-01T00:00:00Z" }),
    ai("aiA"), ai("aiB"),
  ];
  const startable = new Map([
    ["strong0", { u23: 7, junior: 0 }], ["strong1", { u23: 7, junior: 0 }],
    ["aiA", { u23: 7, junior: 0 }], ["aiB", { u23: 7, junior: 0 }],
  ]);
  const plan = planYouthSeatRepair({ pools, teams, startable, groupSize: 3 });
  assert.deepEqual(plan.fills.map((f) => `${f.teamId}>${f.poolId}`), ["aiA>U1", "aiB>U0"]);
  const u1 = plan.groups.find((g) => g.poolId === "U1");
  assert.equal(u1.startersBefore, 0);
  assert.equal(u1.startersAfter, 1);
});

test("#8931 plan: Train only tæller ikke som startende manager", () => {
  const pools = [pool("U0", "u23", 0)];
  const teams = [manager("m0", { u23: "U0" })];
  const plan = planYouthSeatRepair({
    pools, teams, startable: new Map([["m0", { u23: 8, junior: 0 }]]), isTrainOnly: (id, s) => id === "m0" && s === "u23", groupSize: 1,
  });
  assert.equal(plan.groups[0].startersBefore, 0);
});

test("#8931 plan: juniorer fordeles round-robin efter størst mangel, op til målet og under lofterne", () => {
  const pools = [pool("J0", "junior", 0)];
  const teams = [ai("aiA", { junior: "J0" }), ai("aiB", { junior: "J0" }), ai("aiFull", { junior: "J0" })];
  const startable = new Map([["aiA", { u23: 0, junior: 1 }], ["aiB", { u23: 0, junior: 4 }], ["aiFull", { u23: 0, junior: 2 }]]);
  // aiFull har kun plads til én rytter mere i klubben.
  const rosterCounts = new Map([["aiFull", { total: 59, junior: 2 }]]);
  const riders = Array.from({ length: 20 }, (_, i) => `r${String(i).padStart(2, "0")}`);
  const plan = planYouthSeatRepair({ pools, teams, startable, rosterCounts, freeJuniorCandidates: riders, groupSize: 3 });

  const got = (id) => plan.riderAssignments.filter((a) => a.teamId === id).length;
  assert.equal(got("aiA"), AI_JUNIOR_TARGET - 1);
  assert.equal(got("aiB"), AI_JUNIOR_TARGET - 4);
  assert.equal(got("aiFull"), 1, "klubloftet respekteres");
  assert.deepEqual(plan.riderAssignments.slice(0, 3).map((a) => a.teamId), ["aiA", "aiA", "aiA"], "størst mangel først");
  assert.deepEqual(plan.shortfalls.juniorAiBelowMin, ["aiFull"]);
  assert.equal(new Set(plan.riderAssignments.map((a) => a.riderId)).size, plan.riderAssignments.length, "ingen rytter to gange");
});

test("#8931 plan: et gruppeløst AI-hold der ikke kan nå gulvet under lofterne får ingen juniorplads", () => {
  const pools = [pool("J0", "junior", 0)];
  const teams = [manager("p", { junior: "J0" }, { parked_at: "2026-11-01T00:00:00Z" }), ai("aiCapped"), ai("aiRoom")];
  const startable = new Map([["aiCapped", { u23: 0, junior: 2 }], ["aiRoom", { u23: 0, junior: 0 }]]);
  const plan = planYouthSeatRepair({
    pools, teams, startable, rosterCounts: new Map([["aiCapped", { total: 58, junior: 2 }]]), groupSize: 1,
    freeJuniorCandidates: Array.from({ length: 10 }, (_, i) => `r${i}`),
  });
  assert.deepEqual(plan.fills.map((f) => f.teamId), ["aiRoom"]);
});

test("#8931 ejer 30/11 (Codex P1): for få ledige juniorer giver ingen plads; AI-hold ender aldrig under gulvet", () => {
  const pools = [pool("J0", "junior", 0)];
  const teams = [
    manager("p1", { junior: "J0" }, { parked_at: "2026-11-01T00:00:00Z" }),
    manager("p2", { junior: "J0" }, { parked_at: "2026-11-01T00:00:00Z" }),
    ai("aiNeeds6"), ai("aiNeeds4"),
  ];
  const startable = new Map([["aiNeeds6", { u23: 0, junior: 0 }], ["aiNeeds4", { u23: 0, junior: 2 }]]);
  // Kun 5 ledige: nok til aiNeeds4 (mangler 4), ikke også aiNeeds6 (mangler 6).
  const plan = planYouthSeatRepair({
    pools, teams, startable, groupSize: 2, freeJuniorCandidates: ["r1", "r2", "r3", "r4", "r5"],
  });
  assert.deepEqual(plan.fills.map((f) => f.teamId), ["aiNeeds4"]);
  assert.deepEqual(plan.shortfalls.juniorAiBelowMin, []);
  assert.equal(plan.juniorAi.find((r) => r.teamId === "aiNeeds4").after >= MIN_RACE_ENTRIES, true);
});

test("#8931 ejer 30/11: siddende AI-hold reserverer først; nye pladser får kun det, der er tilbage", () => {
  const pools = [pool("J0", "junior", 0)];
  const teams = [
    ai("aiSeated", { junior: "J0" }),
    manager("p1", { junior: "J0" }, { parked_at: "2026-11-01T00:00:00Z" }),
    ai("aiNew"),
  ];
  const startable = new Map([["aiSeated", { u23: 0, junior: 1 }], ["aiNew", { u23: 0, junior: 3 }]]);
  // 6 ledige: aiSeated mangler 5 og reserverer dem; aiNew mangler 3, men kun 1 er tilbage.
  const plan = planYouthSeatRepair({
    pools, teams, startable, groupSize: 2, freeJuniorCandidates: ["r1", "r2", "r3", "r4", "r5", "r6"],
  });
  assert.deepEqual(plan.fills, []);
  assert.equal(plan.riderAssignments.filter((a) => a.teamId === "aiSeated").length >= 5, true);
  assert.deepEqual(plan.shortfalls.juniorAiBelowMin, []);
});

test("#8931 plan: idempotent - planen anvendt giver en ny plan uden skrivninger", () => {
  const pools = [pool("U0", "u23", 0), pool("J0", "junior", 0)];
  const teams = [
    manager("m0", { u23: "U0", junior: "J0" }),
    manager("p0", { u23: "U0", junior: "J0" }, { parked_at: "2026-11-01T00:00:00Z" }),
    ai("ai0"), ai("ai1"),
  ];
  const startable = new Map([["ai0", { u23: 7, junior: 3 }], ["ai1", { u23: 7, junior: 2 }]]);
  const first = planYouthSeatRepair({ pools, teams, startable, freeJuniorCandidates: ["r1", "r2", "r3", "r4"], groupSize: 3 });
  assert.ok(first.writeCount > 0);
  const after = applyPlan(teams, first);
  const startableAfter = new Map(startable);
  for (const a of first.riderAssignments) {
    const s = startableAfter.get(a.teamId);
    startableAfter.set(a.teamId, { ...s, junior: s.junior + 1 });
  }
  const used = new Set(first.riderAssignments.map((a) => a.riderId));
  const second = planYouthSeatRepair({
    pools, teams: after, startable: startableAfter,
    freeJuniorCandidates: ["r1", "r2", "r3", "r4"].filter((id) => !used.has(id)), groupSize: 3,
  });
  assert.equal(second.writeCount, 0, JSON.stringify(second));
});

test("#8931 plan: lukkede grupper og pensionerede hold røres ikke", () => {
  const pools = [pool("U0", "u23", 0, { retired_at: "2026-10-01T00:00:00Z" })];
  const teams = [manager("p0", { u23: "U0" }, { parked_at: "2026-11-01T00:00:00Z" }), manager("gone", { u23: "U0" }, { parked_at: "2026-09-01T00:00:00Z", retired_at: "2026-09-02T00:00:00Z" })];
  const plan = planYouthSeatRepair({ pools, teams });
  assert.equal(plan.releases.length, 0);
  assert.equal(plan.fills.length, 0);
});

test("#8931 ledige juniorer: kun juniorloftets alder, aldrig yngre, aldrig toppen på markedsværdi, ikke spærrede/skadede", () => {
  const riders = [];
  for (let i = 0; i < 20; i++) riders.push({ id: `a${i}`, team_id: null, is_retired: false, pending_team_id: null, birthdate: bornAtAge(18), market_value: 100 + i });
  riders.push({ id: "young", team_id: null, is_retired: false, pending_team_id: null, birthdate: bornAtAge(17), market_value: 1 });
  riders.push({ id: "owned", team_id: "x", is_retired: false, pending_team_id: null, birthdate: bornAtAge(18), market_value: 1 });
  riders.push({ id: "pending", team_id: null, is_retired: false, pending_team_id: "y", birthdate: bornAtAge(18), market_value: 1 });
  riders.push({ id: "retired", team_id: null, is_retired: true, pending_team_id: null, birthdate: bornAtAge(18), market_value: 1 });
  const res = selectFreeJuniorCandidates({
    riders, seasonNumber: SEASON, todayStr: TODAY,
    blockedRiderIds: new Set(["a0"]), injuredUntilByRider: new Map([["a1", TODAY]]),
  });
  assert.equal(res.poolSize, 19, "20 ledige 18-årige minus den spærrede");
  assert.equal(res.keptOnMarket, 2, "toppen bliver på markedet");
  assert.ok(!res.candidates.includes("a19") && !res.candidates.includes("a18"), "de mest værdifulde tildeles ikke");
  for (const id of ["young", "owned", "pending", "retired", "a0", "a1"]) assert.ok(!res.candidates.includes(id), `${id} må ikke tildeles`);
  assert.equal(res.candidates.length, 16);
  const sorted = [...res.candidates].sort((x, y) => stableRiderOrderKey(x).localeCompare(stableRiderOrderKey(y)));
  assert.deepEqual(res.candidates, sorted, "deterministisk rækkefølge");
});

test("#8931 startbar: alder, trup, skade og afventende holdskifte afgør", () => {
  const riders = [
    { id: "ok", team_id: "t", squad: "junior", is_academy: true, is_retired: false, birthdate: bornAtAge(18), pending_team_id: null },
    { id: "old", team_id: "t", squad: "junior", is_academy: true, is_retired: false, birthdate: bornAtAge(19), pending_team_id: null },
    { id: "hurt", team_id: "t", squad: "junior", is_academy: true, is_retired: false, birthdate: bornAtAge(17), pending_team_id: null },
    { id: "sold", team_id: "t", squad: "u23", is_academy: true, is_retired: false, birthdate: bornAtAge(20), pending_team_id: "z" },
    { id: "u", team_id: "t", squad: "u23", is_academy: true, is_retired: false, birthdate: bornAtAge(20), pending_team_id: null },
    { id: "senior", team_id: "t", squad: "senior", is_academy: false, is_retired: false, birthdate: bornAtAge(20), pending_team_id: null },
  ];
  const counts = countStartableBySquad(riders, { seasonNumber: SEASON, todayStr: TODAY, injuredUntilByRider: new Map([["hurt", TODAY]]) });
  assert.deepEqual(counts.get("t"), { u23: 1, junior: 1 });
  assert.equal(isRaceEligibleYouthRider(riders[0], { squad: "junior", seasonNumber: SEASON, todayStr: TODAY }), true);
});

test("#8931 gate for nye hold: ingen plads uden startbar trup", () => {
  assert.deepEqual(newTeamSeatDecision(MIN_RACE_ENTRIES), { allowed: true, missing: 0 });
  const no = newTeamSeatDecision(2);
  assert.equal(no.allowed, false);
  assert.equal(no.missing, MIN_RACE_ENTRIES - 2);
  assert.equal(newTeamSeatDecision(undefined).allowed, false);
});

test("#8931 læse-adapter: tæller holdets løbsberettigede ungdomsryttere med samme filter som generatoren", async () => {
  const rows = {
    riders: [
      ...Array.from({ length: 6 }, (_, i) => ({ id: `j${i}`, team_id: "t", squad: "junior", is_academy: true, is_retired: false, birthdate: bornAtAge(17), pending_team_id: null })),
      { id: "jOld", team_id: "t", squad: "junior", is_academy: true, is_retired: false, birthdate: bornAtAge(19), pending_team_id: null },
      { id: "jSold", team_id: "t", squad: "junior", is_academy: true, is_retired: false, birthdate: bornAtAge(17), pending_team_id: "x" },
      { id: "u0", team_id: "t", squad: "u23", is_academy: true, is_retired: false, birthdate: bornAtAge(20), pending_team_id: null },
      { id: "other", team_id: "o", squad: "junior", is_academy: true, is_retired: false, birthdate: bornAtAge(17), pending_team_id: null },
    ],
    rider_condition: [{ rider_id: "j0", injured_until: TODAY }],
  };
  const db = {
    from(table) {
      const f = [];
      const api = {
        select: () => api,
        eq: (c, v) => { f.push((r) => r[c] === v); return api; },
        in: (c, v) => { f.push((r) => v.includes(r[c])); return api; },
        is: (c, v) => { f.push((r) => (r[c] ?? null) === v); return api; },
        gte: (c, v) => { f.push((r) => r[c] != null && r[c] >= v); return api; },
        or: () => { f.push((r) => r.is_retired !== true); return api; },
        order: () => api,
        range: (a, b) => Promise.resolve({ data: rows[table].filter((r) => f.every((p) => p(r))).slice(a, b + 1), error: null }),
      };
      return api;
    },
  };
  const counts = await loadStartableYouthCounts({ supabase: db, teamIds: ["t"], seasonNumber: SEASON, todayStr: TODAY });
  assert.deepEqual(counts.get("t"), { u23: 1, junior: 5 }, "for gammel, solgt og skadet tæller ikke");
  assert.equal(newTeamSeatDecision(counts.get("t").junior).allowed, false);
});

test("#8931 tilmeldinger: kun parkerede holds auto-rækker i ikke-startede ungdomsløb slettes", () => {
  const races = [
    { id: "U1", squad: "u23", status: "scheduled", stages_completed: 0 },
    { id: "U2", squad: "u23", status: "active", stages_completed: 1 },
    { id: "S1", squad: "senior", status: "scheduled", stages_completed: 0 },
  ];
  const entries = [
    { race_id: "U1", rider_id: "a", team_id: "p", is_auto_filled: true },
    { race_id: "U1", rider_id: "b", team_id: "p", is_auto_filled: false },
    { race_id: "U2", rider_id: "c", team_id: "p", is_auto_filled: true },
    { race_id: "S1", rider_id: "d", team_id: "p", is_auto_filled: true },
    { race_id: "U1", rider_id: "e", team_id: "m", is_auto_filled: true },
  ];
  const res = selectStaleYouthEntries({ entries, races, releasedTeamIds: new Set(["p"]) });
  assert.deepEqual(res.toDelete.map((e) => e.rider_id), ["a"]);
  assert.deepEqual(res.manualKept.map((e) => e.rider_id), ["b"]);
});
