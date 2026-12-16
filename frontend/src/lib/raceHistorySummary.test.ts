import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeSummary, editionRows, editionHasResults, awardedJerseys, raceRecords, riderKey, riderIdFromKey, stageRows, lastStageByRace, normalizeTabs, divisionsByRace,
  type SummaryFinal, type RaceHistorySummary,
} from "./raceHistorySummary.ts";

const fin = (season: number, type: SummaryFinal["type"], rank: number, name: string, nat: string | null, riderId: string | null = `id-${name}`): SummaryFinal =>
  ({ raceId: `r${season}`, type, rank, riderId, name, nat, teamId: null, team: "Hold" });

const SUMMARY: RaceHistorySummary = {
  editions: [{ season: 1, raceId: "r1" }, { season: 3, raceId: "r3" }, { season: 2, raceId: "r2" }],
  finals: [
    fin(1, "gc", 1, "Ana", "CO", null), fin(1, "gc", 2, "Bo", "DK"), fin(1, "gc", 3, "Cy", "FR"),
    fin(1, "young", 1, "Ana", "CO", null),
    fin(2, "gc", 1, "Bo", "DK"), fin(2, "gc", 2, "Ana", "CO", null), fin(2, "gc", 3, "Dan", "CO"),
    fin(2, "points", 1, "Cy", "FR"), fin(2, "young", 1, "Dan", "CO"),
    fin(3, "gc", 1, "Bo", "DK"), fin(3, "gc", 2, "Cy", "FR"),
    fin(3, "young", 1, "Bo", "DK"),
  ],
  riders: [],
  stageWinRecord: [
    { key: "id-Cy", name: "Cy", nat: "FR", wins: 0, podiums: 2, jerseys: 1, stageWins: 4, stageTop3: 6, points: 0, seasons: [] },
    { key: "n:Eve", name: "Eve", nat: null, wins: 0, podiums: 0, jerseys: 0, stageWins: 4, stageTop3: 5, points: 0, seasons: [] },
  ],
};

test("#6514 riderKey matcher RPC'ens nøgle; navne uden id har ingen profil", () => {
  assert.equal(riderKey({ riderId: "abc", name: "X" }), "abc");
  assert.equal(riderKey({ riderId: null, name: "Ana" }), "n:Ana");
  assert.equal(riderIdFromKey("n:Ana"), null);
  assert.equal(riderIdFromKey("abc"), "abc");
});

test("#6514 normalizeSummary tåler tomt og delvist svar", () => {
  assert.deepEqual(normalizeSummary(null).editions, []);
  const s = normalizeSummary({ editions: [{ season: 1, raceId: "a" }], riders: [{ key: "k" }] });
  assert.deepEqual(s.finals, []);
  assert.deepEqual(s.riders[0].seasons, []);
});

test("#6514 editionRows: nyeste først, podie og trøjer pr. udgave, tomme pladser er null", () => {
  const rows = editionRows(SUMMARY);
  assert.deepEqual(rows.map((r) => r.season), [3, 2, 1]);
  assert.deepEqual(rows[0].podium.map((p) => p?.name ?? null), ["Bo", "Cy", null]);
  assert.equal(rows[1].jerseys.points?.name, "Cy");
  assert.equal(rows[1].jerseys.mountain, null);
  assert.deepEqual(awardedJerseys(rows), ["points", "young"]);
});

test("#6514 raceRecords: rekorder fra de endelige stillinger", () => {
  const r = raceRecords(SUMMARY);
  assert.equal(r.mostWins?.count, 2);
  assert.deepEqual(r.mostWins?.holders.map((h) => h.name), ["Bo"]);
  assert.equal(r.mostStageWins?.count, 4);
  assert.deepEqual(r.mostStageWins?.holders.map((h) => [h.name, h.riderId]), [["Cy", "id-Cy"], ["Eve", null]]);
  // Ana (sæson 1, uden id) og Bo (sæson 3) vandt både samlet og ungdom.
  assert.equal(r.overallAndYouth?.count, 2);
  assert.deepEqual(r.overallAndYouth?.holders.map((h) => h.name).sort(), ["Ana", "Bo"]);
  // CO: 3 podier (Ana 2, Dan 1) + 2 trøjer; DK: 3 podier + 1; CO vinder på trøjer.
  assert.deepEqual(r.strongestNation, { nat: "CO", podiums: 3, jerseys: 2, knownPodiums: 8, totalPodiums: 8 });
});

test("#6514 stærkeste nation fortæller, hvor mange podiepladser den bygger på", () => {
  const s: RaceHistorySummary = {
    ...SUMMARY,
    editions: [{ season: 1, raceId: "r1" }, { season: 2, raceId: "r2" }],
    finals: [
      fin(1, "gc", 1, "Ana", null, null), fin(1, "gc", 2, "Bo", null, null),
      fin(2, "gc", 1, "Cy", "FR"), fin(2, "gc", 2, "Dan", "FR"), fin(2, "gc", 3, "Eve", "DK"),
    ],
  };
  // 5 podiepladser er besat, 3 har en nationalitet.
  assert.deepEqual(raceRecords(s).strongestNation, { nat: "FR", podiums: 2, jerseys: 0, knownPodiums: 3, totalPodiums: 5 });
});

test("#6514 en kørt udgave uden slutplaceringer har ingen resultater", () => {
  const rows = editionRows({ ...SUMMARY, editions: [...SUMMARY.editions, { season: 4, raceId: "r4" }] });
  assert.deepEqual(rows.map((r) => [r.season, editionHasResults(r)]), [[4, false], [3, true], [2, true], [1, true]]);
});

test("#6514 raceRecords: ingen udgaver = ingen rekorder (aldrig et opdigtet tal)", () => {
  const r = raceRecords(normalizeSummary({}));
  assert.deepEqual(r, { mostWins: null, mostStageWins: null, overallAndYouth: null, strongestNation: null });
});

test('kompakt RPC-svar: manglende felter bliver null, to udgaver i samme sæson er to rækker (review 9/12)', () => {
  const s = normalizeSummary({
    editions: [{ season: 4, raceId: 'd1' }, { season: 4, raceId: 'd2' }],
    finals: [
      { raceId: 'd1', type: 'gc', rank: 1, riderId: 'a', name: 'Ana', teamId: 't', team: 'Team' },
      { raceId: 'd2', type: 'gc', rank: 1, name: 'Old Rider' },
      { raceId: 'd2', type: 'points', rank: 1, riderId: 'b', name: 'Bo', nat: 'DK' },
    ],
  });
  const f = s.finals[1];
  assert.equal(f.riderId, null);
  assert.equal(f.nat, null);
  assert.equal(f.teamId, null);
  assert.equal(f.team, null);
  const rows = editionRows(s);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.podium[0]?.name).sort(), ['Ana', 'Old Rider']);
  assert.equal(rows.find((r) => r.raceId === 'd2')?.jerseys.points?.name, 'Bo');
});

test("#6514 trin 3: fane-svaret normaliseres, tomme felter bliver null", () => {
  assert.deepEqual(normalizeTabs(null), { stageWinners: [], teams: [] });
  const t = normalizeTabs({
    stageWinners: [{ raceId: "r1", stage: 1, name: "Old Rider", team: "Gone" }],
    teams: [{ teamId: "t", wins: 1, podiums: 1, stageWins: 0, jerseys: 0, teamWins: 0, editions: 2 }],
  });
  assert.equal(t.stageWinners[0].riderId, null);
  assert.equal(t.stageWinners[0].nat, null);
  assert.equal(t.teams[0].team, null);
  assert.equal(t.teams[0].editions, 2);
});

test("#6514 trin 3: stageRows er etape x udgave, to udgaver i samme saeson er to kolonner", () => {
  const w = (raceId: string, stage: number, name: string) =>
    ({ raceId, stage, riderId: `id-${name}`, name, nat: "DK", teamId: "t", team: "Hold" });
  const rows = stageRows({ teams: [], stageWinners: [w("s2-d1", 2, "Bo"), w("s2-d1", 1, "Ana"), w("s1", 1, "Cy"), w("s2-d1", 3, "Dan"), w("s2-d2", 1, "Eva")] });
  assert.deepEqual(rows.map((r) => r.stage), [1, 2, 3]);
  assert.equal(rows[0].byRace.get("s1")?.name, "Cy");
  assert.equal(rows[0].byRace.get("s2-d1")?.name, "Ana");
  assert.equal(rows[0].byRace.get("s2-d2")?.name, "Eva");
  assert.equal(rows[2].byRace.has("s1"), false);
});

test("#6514 trin 3: lastStageByRace giver hver udgaves sidste kørte etape", () => {
  const w = (raceId: string, stage: number) =>
    ({ raceId, stage, riderId: null, name: "X", nat: null, teamId: null, team: null });
  const last = lastStageByRace({ teams: [], stageWinners: [w("s1", 21), w("s1", 3), w("s6", 17), w("s6", 2)] });
  assert.equal(last.get("s1"), 21);
  assert.equal(last.get("s6"), 17);
  assert.equal(last.has("s2"), false);
});

test("#6514 trin 3: AI-hold uden id faar en unik noegle fra navnet", () => {
  const t = normalizeTabs({ stageWinners: [], teams: [
    { teamId: "t1", team: "Real", wins: 1, podiums: 1, stageWins: 0, jerseys: 0, teamWins: 0, editions: 1 },
    { key: "n:AI Squad", teamId: null, team: "AI Squad", wins: 1, podiums: 1, stageWins: 0, jerseys: 0, teamWins: 0, editions: 1 },
  ] });
  assert.equal(t.teams[0].key, "t1");
  assert.equal(t.teams[1].key, "n:AI Squad");
  assert.equal(t.teams[1].teamId, null);
});

test("#6514 uden valgt division: samme sæson sorteres efter division, og hver udgave kender sin", () => {
  const divisions = divisionsByRace([
    { id: "b", squad: "senior", division: { tier: 4, pool_index: 1, label: "Division 4 — B" } },
    { id: "a", squad: "senior", division: { tier: 4, pool_index: 0, label: "Division 4 — A" } },
    { id: "u", squad: "u23", division: { tier: 5, pool_index: 2, label: "U23 Group C" } },
    { id: "x", squad: "senior", division: null },
  ]);
  const s = normalizeSummary({ editions: [{ season: 6, raceId: "x" }, { season: 6, raceId: "u" }, { season: 6, raceId: "b" }, { season: 6, raceId: "a" }, { season: 7, raceId: "b7" }] });
  const rows = editionRows(s, divisions);
  assert.deepEqual(rows.map((r) => r.raceId), ["b7", "a", "b", "u", "x"]);
  assert.deepEqual(rows.map((r) => r.division?.label ?? null), [null, "Division 4 — A", "Division 4 — B", "U23 Group C", null]);
  assert.deepEqual(rows.map((r) => r.division?.youth ?? null), [null, false, false, true, null]);
  // Med valgt division sendes ingen divisioner ind, og rækkerne er som før.
  assert.ok(editionRows(s).every((r) => r.division === null));
});
