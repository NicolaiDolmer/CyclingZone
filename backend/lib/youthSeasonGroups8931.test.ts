// #8931: ungdomsgrupperne til en ny sæson. Ejerens krav er prøvet ét for ét.
import assert from "node:assert/strict";
import test from "node:test";

import { balanceYouthGroups, buildYouthSeasonPlan, selectYouthSeats, strengthSpreadPct, youthStrengths } from "./youthSeasonGroups8931.ts";
import { applySeasonRollover, computeGlobalPoints } from "./globalRankFormula.js";
import type { YouthPool, YouthTeam } from "./youthSeasonGroups8931.ts";
import { planYouthSeason, youthTeamsForSeason } from "./youthSeasonState8931.ts";
import type { RiderRow, TeamRow, YouthSeasonState } from "./youthSeasonState8931.ts";
import { formatYouthSeasonReport, parseSeason } from "../scripts/planYouthSeason8931.mjs";

const team = (id: string, over: Partial<YouthTeam> = {}): YouthTeam => ({ id, isAi: false, poolId: null, trainOnly: false, riders: 6, fillable: 0, ...over });
const many = (n: number, prefix: string, over: (i: number) => Partial<YouthTeam>) => Array.from({ length: n }, (_, i) => team(`${prefix}${String(i).padStart(3, "0")}`, over(i)));
const pools: YouthPool[] = Array.from({ length: 6 }, (_, index) => ({ id: 26 + index, index, squad: "junior" as const }));
const rules = { groupCount: 4, groupSize: 24, minStarters: 6, aiTarget: 7 };

test("styrke: samme regel som ranglisten, og et hold uden løb er ukendt og ikke 0 point", () => {
  const seasons = new Map([["s4", 4], ["s5", 5], ["s6", 6], ["s7", 7]]);
  const row = (team_id: string, season_id: string, total_points: number, races: number, squad = "junior") => ({ team_id, season_id, total_points, races, squad });
  const got = youthStrengths({
    squad: "junior", latestSeason: 6, seasonNumberById: seasons,
    rows: [row("a", "s6", 100, 5), row("a", "s5", 40, 5), row("a", "s4", 40, 5), row("nul", "s6", 0, 4), row("aldrig", "s6", 0, 0), row("a", "s7", 999, 1), row("u", "s6", 50, 3, "u23")],
  });
  assert.equal(got.get("a"), computeGlobalPoints(applySeasonRollover(applySeasonRollover(0, 40), 40), 100));
  assert.equal(got.get("nul"), 0);
  assert.equal(got.get("aldrig"), null);
  assert.equal(got.has("u"), false);
});

test("plads: kun managerhold, der har ryttere nok og stiller op, og de to grunde holdes adskilt", () => {
  const got = selectYouthSeats({
    strengths: new Map(), seats: 10, minStarters: 6, aiTarget: 7,
    teams: [
      team("klar", { poolId: 26 }), team("ny"), team("fem", { poolId: 26, riders: 5 }), team("tom", { poolId: 27, riders: 0 }),
      team("traener", { poolId: 26, trainOnly: true }), team("traener-og-faa", { poolId: 26, riders: 5, trainOnly: true }), team("traener-uden-plads", { trainOnly: true }),
    ],
  });
  assert.deepEqual(got.managersKept, ["klar", "ny"]);
  assert.deepEqual(got.managersWithoutSeat, ["fem", "tom", "traener-og-faa"]);
  assert.deepEqual(got.managersTrainOnly, ["traener"]);
});

test("et managerhold på Train only giver pladsen videre, og beholder den, hvis manageren skifter tilbage", () => {
  const planFor = (trainOnly: boolean) => buildYouthSeasonPlan({
    squad: "junior", pools, strengths: new Map(), ...rules,
    teams: [...many(20, "m", (i) => ({ poolId: 26 + (i % 4), trainOnly: trainOnly && i < 3 })), ...many(100, "c", () => ({ isAi: true, riders: 7 }))],
  });
  const away = planFor(true), back = planFor(false);
  const seated = (p: typeof away) => new Set(p.groups.flatMap((g) => g.teamIds));
  const three = ["m000", "m001", "m002"];
  assert.deepEqual(away.managersTrainOnly, three);
  assert.deepEqual(three.map((id) => away.updates.find((u) => u.teamId === id)?.to), [null, null, null]);
  assert.deepEqual([back.managersTrainOnly, three.every((id) => seated(back).has(id))], [[], true]);
  for (const p of [away, back]) assert.deepEqual([p.violations, p.groups.map((g) => g.starters)], [[], [24, 24, 24, 24]]);
  assert.equal([...seated(away)].filter((id) => id.startsWith("c")).length, 79, "tre computerhold mere end de 76");
});

test("computerhold vælges efter startklar trup, så mangel, så styrke, aldrig efter id", () => {
  const got = selectYouthSeats({
    seats: 4, minStarters: 6, aiTarget: 7, strengths: new Map([["z-staerk", 90], ["a-svag", 1], ["b-klar", 0]]),
    teams: [
      team("a-svag", { isAi: true, riders: 0, fillable: 7 }), team("z-staerk", { isAi: true, riders: 0, fillable: 7 }),
      team("y-naesten", { isAi: true, riders: 4, fillable: 7 }), team("b-klar", { isAi: true, riders: 7 }), team("0-kan-ikke", { isAi: true, riders: 2, fillable: 3 }),
    ],
  });
  assert.deepEqual(got.aiSeated, ["b-klar", "y-naesten", "z-staerk", "a-svag"]);
  assert.deepEqual([...got.ridersNeeded], [["y-naesten", 3], ["z-staerk", 7], ["a-svag", 7]]);
});

test("grupperne er lige store og næsten lige stærke, og hver slags hold er spredt", () => {
  const teams = [...many(18, "m", () => ({})), ...many(78, "c", (i) => ({ isAi: true, riders: i % 3 ? 0 : 7, fillable: 7 }))];
  const strengths = new Map(teams.map((t, i) => [t.id, i % 10 === 9 ? null : Math.round(1000 / (1 + i % 40))] as const));
  const naive = Array.from({ length: 4 }, (_, g) => ({ strength: teams.filter((_t, i) => Math.floor(i / 24) === g).reduce((n, t) => n + (strengths.get(t.id) ?? 0), 0) }));
  const input = { teams, strengths, groupCount: 4, minStarters: 6, startsAfterFill: () => true };
  const groups = balanceYouthGroups(input);
  assert.deepEqual(groups.map((g) => g.teamIds.length), [24, 24, 24, 24]);
  assert.equal(new Set(groups.flatMap((g) => g.teamIds)).size, 96);
  for (const key of ["managers", "unknown"] as const) {
    const values = groups.map((g) => g[key]);
    assert.ok(Math.max(...values) - Math.min(...values) <= 1, `${key}: ${values}`);
  }
  assert.ok(strengthSpreadPct(naive) > 10, "kontrolprøven skal være skæv");
  assert.ok(strengthSpreadPct(groups) < 2, `${strengthSpreadPct(groups)}`);
  assert.deepEqual(balanceYouthGroups({ ...input, teams: [...teams].reverse() }), groups, "rækkefølgen hold læses i, må ikke ændre planen");
});

test("to grupper får aldrig mere end ét holds forskel af samme slags, heller ikke hen over en omgang", () => {
  // 3 + 2 hold af hver sin slags: frem og tilbage (0 1 2 3 3 2 1 0) ville lægge begge i sidste gruppe.
  const teams = [...many(5, "m", () => ({})), ...many(7, "c", () => ({ isAi: true, riders: 7 }))];
  const strengths = new Map(teams.map((t, i) => [t.id, i === 3 || i === 4 ? null : 1] as const));
  const groups = balanceYouthGroups({ teams, strengths, groupCount: 4, minStarters: 6 });
  assert.deepEqual(groups.map((g) => g.unknown).sort(), [0, 0, 1, 1]);
  assert.deepEqual(groups.map((g) => g.teamIds.length), [3, 3, 3, 3]);
});

test("ukendte hold spredes samlet, også når de både er manager- og computerhold", () => {
  const teams = [...many(8, "m", () => ({})), ...many(88, "c", () => ({ isAi: true, riders: 7 }))];
  const unknown = new Set(["m003", "m005", "c010", "c077"]);
  const strengths = new Map(teams.map((t, i) => [t.id, unknown.has(t.id) ? null : 300 - i] as const));
  const groups = balanceYouthGroups({ teams, strengths, groupCount: 4, minStarters: 6 });
  assert.deepEqual(groups.map((g) => [g.teamIds.length, g.managers, g.unknown]), Array(4).fill([24, 2, 1]));
});

test("alle blandinger: højst ét holds forskel i managerhold og ukendte", () => {
  for (let n = 0; n < 60; n += 1) {
    const groupCount = 4 + (n % 2), managers = 3 + ((n * 7) % 40);
    const teams = [...many(managers, "m", () => ({})), ...many(groupCount * 24 - managers, "c", () => ({ isAi: true, riders: 7 }))];
    const strengths = new Map(teams.map((t, i) => [t.id, (i * 11 + n) % 13 < 3 ? null : (i * 37 + n * 17) % 400] as const));
    const groups = balanceYouthGroups({ teams, strengths, groupCount, minStarters: 6 });
    for (const key of ["managers", "unknown"] as const) {
      const values = groups.map((g) => g[key]);
      assert.ok(Math.max(...values) - Math.min(...values) <= 1, `${n} ${key}: ${values}`);
    }
  }
});

test("før-tallet for Train only tæller kun hold, der har ryttere nok", () => {
  const s = state({
    teams: [teamRow("nok"), teamRow("for-faa"), teamRow("koerer")], trainOnly: new Set(["nok|junior", "for-faa|junior"]),
    riders: [...riders("nok", 6), ...riders("for-faa", 5), ...riders("koerer", 6)], pools: [...pools, ...pools.map((p) => ({ ...p, id: p.id - 10, squad: "u23" as const }))],
  });
  const [first] = planYouthSeason(s).before.junior.groups;
  assert.deepEqual([first.teams, first.starters, first.trainOnly], [3, 2, 1]);
});

test("planen: 4 fulde grupper i de eksisterende gruppenumre, resten lukkes, og ulovlige pladser frigives", () => {
  const teams = [...many(7, "m", (i) => ({ poolId: 26 + (i % 6) })), ...many(60, "u", (i) => ({ poolId: 26 + (i % 6), riders: 0 })), ...many(100, "c", (i) => ({ isAi: true, riders: 0, fillable: 7, poolId: i < 40 ? 26 + (i % 6) : null }))];
  const plan = buildYouthSeasonPlan({ squad: "junior", pools, teams, strengths: new Map(), ineligibleSeats: [{ id: "parkeret", poolId: 30 }], ...rules });
  assert.deepEqual(plan.violations, []);
  assert.deepEqual(plan.groups.map((g) => [g.poolId, g.teamIds.length, g.starters]), [[26, 24, 24], [27, 24, 24], [28, 24, 24], [29, 24, 24]]);
  assert.deepEqual(plan.closedPoolIds, [30, 31]);
  assert.equal(plan.managersWithoutSeat.length, 60);
  assert.equal(plan.ridersNeeded.length, 89);

  // Skriv planen, og læg den igen: intet må flytte sig anden gang.
  const seat = new Map(teams.map((t) => [t.id, t.poolId]).concat([["parkeret", 30]]) as [string, number | null][]);
  for (const u of plan.updates) { assert.equal(seat.get(u.teamId), u.from); seat.set(u.teamId, u.to); }
  assert.ok([...seat.values()].every((p) => p === null || (p >= 26 && p <= 29)), "ingen må sidde i en lukket gruppe");
  assert.equal(seat.get("parkeret"), null);
  const after = teams.map((t) => ({ ...t, poolId: seat.get(t.id) ?? null, riders: t.riders + (plan.ridersNeeded.find((r) => r.teamId === t.id)?.count ?? 0) }));
  assert.deepEqual(buildYouthSeasonPlan({ squad: "junior", pools, teams: after, strengths: new Map(), ...rules }).updates, []);
});

test("for få startklare hold er et brud, og for få grupper med kalender er et stop", () => {
  const teams = many(90, "c", () => ({ isAi: true, riders: 0, fillable: 7 }));
  const plan = buildYouthSeasonPlan({ squad: "junior", pools, teams, strengths: new Map(), ...rules });
  assert.ok(plan.violations.some((v) => /skal have 24/.test(v)));
  assert.throws(() => buildYouthSeasonPlan({ squad: "junior", pools: pools.slice(0, 3), teams, strengths: new Map(), ...rules }), /4 grupper kræves/);
  assert.throws(() => selectYouthSeats({ teams: many(5, "m", () => ({})), strengths: new Map(), seats: 4, minStarters: 6, aiTarget: 7 }), /5 startklare managerhold/);
});

const teamRow = (id: string, over: Partial<TeamRow> = {}): TeamRow => ({ id, is_ai: false, is_bank: false, is_frozen: false, is_test_account: false, parked_at: null, retired_at: null, pending_removal_at: null, u23_league_division_id: null, junior_league_division_id: 26, ...over });
const riders = (team_id: string, n: number, over: Partial<RiderRow> = {}): RiderRow[] => Array.from({ length: n }, (_, i) => ({ id: `${team_id}-${over.birthdate ?? "x"}-${i}`, team_id, squad: "junior", birthdate: "2015-05-05", is_retired: false, pending_team_id: null, contract_end_season: 8, ...over }));
const state = (over: Partial<YouthSeasonState>): YouthSeasonState => ({
  today: "2026-12-22", activeSeason: 6, targetSeason: 7, seasonNumberById: new Map([["s6", 6]]), pools, teams: [], riders: [], injuredIds: new Set(), leavingIds: new Set(), trainOnly: new Set(), standings: [], ...over,
});
const byTeam = (s: YouthSeasonState, squad: "junior" | "u23") => new Map(youthTeamsForSeason(s, squad).map((t) => [t.id, t]));

test("før skiftet regnes oprykning, udløb og alder frem; efter skiftet læses de, som de står", () => {
  const born18 = "2014-05-05", born19 = "2013-05-05", born23 = "2009-05-05"; // alder i sæson 7
  const base = {
    teams: [teamRow("m"), teamRow("ai", { is_ai: true })],
    riders: [
      ...riders("m", 6, { birthdate: born18 }), ...riders("m", 3, { birthdate: born19 }), ...riders("m", 2, { birthdate: "2015-01-01", contract_end_season: 6 }),
      ...riders("m", 2, { birthdate: born23, squad: "u23" }), ...riders("ai", 2, { birthdate: born18, contract_end_season: 6 }), ...riders("ai", 7, { birthdate: born19 }),
    ],
  };
  const before = state(base);
  assert.equal(byTeam(before, "junior").get("m")?.riders, 6, "19-årige rykker op, og udløbne kontrakter falder væk");
  assert.equal(byTeam(before, "u23").get("m")?.riders, 3, "oprykkede juniorer tæller med, 23-årige gør ikke");
  assert.equal(byTeam(before, "junior").get("ai")?.riders, 2, "computerhold forlænger selv");
  assert.equal(byTeam(before, "u23").get("ai")?.riders, 7);
  assert.equal(byTeam(state({ ...base, activeSeason: 7 }), "junior").get("m")?.riders, 8, "efter skiftet er udløbne kontrakter allerede ryddet");
});

test("parkerede, frosne, bank-, test- og pensionerede hold får aldrig en plads og mister den, de har", () => {
  const out: [string, Partial<TeamRow>][] = [
    ["parkeret", { parked_at: "2026-12-01" }], ["frosset", { is_frozen: true }], ["bank", { is_bank: true }],
    ["test", { is_test_account: true }], ["pensioneret", { retired_at: "2026-12-01" }],
  ];
  const cases = [...out.flatMap(([name, over]) => [teamRow(`m-${name}`, over), teamRow(`ai-${name}`, { is_ai: true, ...over })]), teamRow("ai-fjernes", { is_ai: true, pending_removal_at: "2026-12-01" })];
  const s = state({ teams: [teamRow("ok"), teamRow("ai-ok", { is_ai: true }), ...cases], riders: cases.flatMap((t) => riders(t.id, 7)), pools: [...pools, ...pools.map((p) => ({ ...p, id: p.id - 10, squad: "u23" as const }))] });
  for (const squad of ["junior", "u23"] as const) assert.deepEqual([...byTeam(s, squad).keys()].sort(), ["ai-ok", "ok"], squad);
  const junior = planYouthSeason(s).plans.find((p) => p.squad === "junior");
  for (const t of cases) assert.deepEqual(junior?.updates.find((u) => u.teamId === t.id), { teamId: t.id, from: 26, to: null }, t.id);
});

test("en rytter, der er stoppet eller på vej væk fra holdet, tæller ikke med", () => {
  const s = state({ teams: [teamRow("m")], riders: [...riders("m", 6), ...riders("m", 2, { is_retired: true }), ...riders("m", 3, { pending_team_id: "andet" })] });
  assert.equal(byTeam(s, "junior").get("m")?.riders, 6);
  // Udløbet kontrakt, men han kører et etapeløb færdigt først. Gælder også efter skiftet.
  assert.equal(byTeam({ ...s, activeSeason: 7, leavingIds: new Set([s.riders[0].id]) }, "junior").get("m")?.riders, 5);
});

test("en skade koster ikke manageren pladsen, men et computerhold skal have raske ryttere", () => {
  const all = [...riders("m", 6), ...riders("ai", 6)];
  const got = byTeam(state({ teams: [teamRow("m"), teamRow("ai", { is_ai: true })], riders: all, injuredIds: new Set([all[0].id, all[6].id]) }), "junior");
  assert.equal(got.get("m")?.riders, 6);
  assert.equal(got.get("ai")?.riders, 5);
  assert.equal(got.get("ai")?.fillable, 7);
});

test("U23: der laves kun ryttere, når der mangler startklare hold, kun så mange der mangler og kun til computerhold", () => {
  const born20 = "2012-05-05";
  const u23Pools: YouthPool[] = Array.from({ length: 6 }, (_, index) => ({ id: 16 + index, index, squad: "u23" }));
  const planFor = (ready: number) => {
    const managers = Array.from({ length: 30 }, (_, i) => teamRow(`m${i}`)), ai = Array.from({ length: 130 }, (_, i) => teamRow(`c${i}`, { is_ai: true }));
    // 29 managerhold er klar; det sidste har fem ryttere og må ikke få den sjette.
    const u23 = (id: string, n: number) => riders(id, n, { squad: "u23", birthdate: born20 });
    const s = state({
      teams: [...managers, ...ai], pools: [...pools, ...u23Pools],
      riders: [...managers.flatMap((t, i) => u23(t.id, i < 29 ? 6 : 5)), ...ai.slice(0, ready - 29).flatMap((t) => u23(t.id, 6))],
    });
    return planYouthSeason(s).plans.find((p) => p.squad === "u23") as NonNullable<ReturnType<typeof planYouthSeason>["plans"][number]>;
  };
  assert.deepEqual([planFor(120).ridersNeeded, planFor(125).ridersNeeded], [[], []]);
  const short = planFor(117);
  assert.equal(short.ridersNeeded.length, 3);
  assert.ok(short.ridersNeeded.every((r) => r.teamId.startsWith("c") && r.count === 6));
  assert.deepEqual(short.managersWithoutSeat, []);
  for (const p of [planFor(120), short]) assert.deepEqual([p.violations, p.groups.map((g) => g.starters)], [[], [24, 24, 24, 24, 24]]);
});

test("computerhold fyldes op til 7 juniorer og 6 U23-ryttere, og aldrig over klubloftet tilsammen", () => {
  const fill = (seniors: number) => {
    const s = state({ teams: [teamRow("c", { is_ai: true })], riders: riders("c", seniors, { squad: "senior", birthdate: "2000-01-01" }) });
    return (["junior", "u23"] as const).map((squad) => byTeam(s, squad).get("c")?.fillable);
  };
  assert.deepEqual([fill(20), fill(49), fill(56)], [[7, 6], [7, 4], [4, 0]]);
});

test("en skadet junior erstattes, så hans plads trækkes fra, før U23 får nye ryttere", () => {
  // Født 2015 er 17 (junior), født 2012 er 20 (U23) i sæson 7.
  const added = (seniors: number, juniors: number, hurt: number, u23: number) => {
    const young = riders("c", juniors), all = [...riders("c", seniors, { squad: "senior", birthdate: "2000-01-01" }), ...young, ...riders("c", u23, { squad: "u23", birthdate: "2012-05-05" })];
    const s: YouthSeasonState = { ...state({ teams: [teamRow("c", { is_ai: true })], riders: all }), injuredIds: new Set(young.slice(0, hurt).map((r) => r.id)) };
    const [j, u] = (["junior", "u23"] as const).map((squad) => byTeam(s, squad).get("c")!);
    return { junior: Math.min(j.fillable, Math.max(0, 7 - j.riders)), u23: Math.min(u.fillable, Math.max(0, 6 - u.riders)), before: all.length };
  };
  assert.deepEqual(added(47, 7, 2, 5), { junior: 1, u23: 0, before: 59 });
  assert.deepEqual(added(40, 7, 2, 5), { junior: 2, u23: 1, before: 52 });
  for (let seniors = 40; seniors <= 50; seniors += 1) for (let hurt = 0; hurt <= 7; hurt += 1) for (let u23 = 0; u23 <= 3; u23 += 1) {
    const a = added(seniors, 7, hurt, u23);
    assert.ok(a.before + a.junior + a.u23 <= 60, `${seniors} seniorer, ${hurt} skadede, ${u23} U23: ${JSON.stringify(a)}`);
  }
});

test("hele vejen: rapporten viser før og efter uden id'er og siger STOP ved brud", () => {
  const teams = [teamRow("hemmeligt-hold"), ...Array.from({ length: 95 }, (_, i) => teamRow(`ai${i}`, { is_ai: true, junior_league_division_id: null }))];
  const u23Pools: YouthPool[] = Array.from({ length: 6 }, (_, index) => ({ id: 16 + index, index, squad: "u23" }));
  const lines = formatYouthSeasonReport(planYouthSeason(state({ teams, riders: riders("hemmeligt-hold", 6), pools: [...pools, ...u23Pools] })));
  const text = lines.join("\n");
  assert.match(text, /efter: 4 grupper · 24 hold · 24 kan starte · 0-1 managerhold i hver/);
  assert.match(text, /665 nye ryttere til 95 computerhold · 2 grupper lukkes/);
  assert.match(text, /STOP: u23: gruppe 16 har 19 hold/);
  assert.doesNotMatch(text, /hemmeligt/);
  assert.equal(parseSeason(["--season=8"]), 8);
  assert.throws(() => parseSeason(["--apply"]), /Ukendt argument/);
});
