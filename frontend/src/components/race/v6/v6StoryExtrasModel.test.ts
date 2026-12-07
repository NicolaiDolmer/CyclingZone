// #8383: Din dag-sætningen og spoiler-reglen 7/11 under løbsfilmen i Historie (mellemtiderne er linjer i referatet, #8343).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ResultRow } from "../stagePageV2/stagePageV2Model.ts";
import { markV6ResultsSeen, v6DaySentences, v6ExtrasView, v6FilmStartKm, v6ResultsSeen, v6ResultsShown } from "./v6StoryExtrasModel.ts";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8").replace(/\r\n/g, "\n");

const MINE = "team-me";
const OTHER = "team-x";
function row(id: string, type: string, stage: number, rank: number, rider: string, team: string, gap: string): ResultRow {
  const [firstname, lastname] = rider.split(" ");
  return { id, result_type: type, stage_number: stage, rank, rider_id: `rid-${rider}`, team_id: team, finish_time: gap, rider: { firstname, lastname, nationality_code: "dk" } };
}
const RESULTS: ResultRow[] = [
  row("s1", "stage", 2, 1, "Carl Rojas", OTHER, "+0:00"),
  row("s2", "stage", 2, 2, "Luca Marchetti", OTHER, "+0:12"),
  row("s3", "stage", 2, 3, "Simon Kranjc", OTHER, "+0:24"),
  row("s6", "stage", 2, 6, "Ana Ibarra", MINE, "+1:10"),
];

test("Din dag-sætningen: vinderen, hullet til nummer to og din bedste, som YourDayCard", () => {
  const out = v6DaySentences({ results: RESULTS, stageNumber: 2, isStageRace: true, myTeamId: MINE });
  assert.deepEqual(out.map((s) => s.key), ["stagePageV2.yourDay.whyGap", "stagePageV2.yourDay.mineLine"]);
  assert.deepEqual(out[0].params, { winner: "Carl Rojas", gap: "+0:12", second: "Luca Marchetti" });
  assert.deepEqual(out[1].params, { name: "Ana Ibarra", rank: 6, gap: "+1:10" });
});

test("Din dag-sætningen: samme tid giver whySame, din vinder giver mineWon, ingen egne = kun vinderen", () => {
  const same = RESULTS.map((r) => (r.id === "s2" ? { ...r, finish_time: "+0:00" } : r));
  assert.equal(v6DaySentences({ results: same, stageNumber: 2, isStageRace: true, myTeamId: null })[0].key, "stagePageV2.yourDay.whySame");
  const won = v6DaySentences({ results: RESULTS, stageNumber: 2, isStageRace: true, myTeamId: OTHER });
  assert.equal(won.at(-1)?.key, "stagePageV2.yourDay.mineWon");
  assert.equal(v6DaySentences({ results: RESULTS, stageNumber: 2, isStageRace: true, myTeamId: "nobody" }).length, 1);
});

test("Din dag-sætningen: et ulæseligt hul giver ingen vinder-sætning (gætter ikke)", () => {
  const odd = RESULTS.map((r) => (r.id === "s2" ? { ...r, finish_time: "s.t." } : r));
  assert.deepEqual(v6DaySentences({ results: odd, stageNumber: 2, isStageRace: true, myTeamId: null }), []);
});

test("7/11-reglen: før mål står hverken Din dag eller målet; i mål står de; Resultater set åbner kun Din dag", () => {
  const before = v6ExtrasView({ km: 100, distanceKm: 160, spoilerActive: false, resultsSeen: false });
  assert.deepEqual(before, { full: false, day: false });
  assert.deepEqual(v6ExtrasView({ km: 159.8, distanceKm: 160, spoilerActive: false, resultsSeen: false }), { full: false, day: false }, "afrundet km før distancen er ikke i mål");
  assert.deepEqual(v6ExtrasView({ km: 160, distanceKm: 160, spoilerActive: false, resultsSeen: false }), { full: true, day: true });
  assert.deepEqual(v6ExtrasView({ km: 20, distanceKm: 160, spoilerActive: false, resultsSeen: true }), { full: false, day: true });
});

test("spoiler-skjoldet: intet afslørende, heller ikke når Resultater er set", () => {
  assert.deepEqual(v6ExtrasView({ km: 160, distanceKm: 160, spoilerActive: true, resultsSeen: true }), { full: false, day: false });
});

test("Resultater set huskes pr. løb og etape, aldrig uden løb", () => {
  assert.equal(v6ResultsSeen("race-a", 3), false);
  markV6ResultsSeen("race-a", 3);
  assert.equal(v6ResultsSeen("race-a", 3), true);
  assert.equal(v6ResultsSeen("race-a", 4), false);
  assert.equal(v6ResultsSeen("race-b", 3), false);
  markV6ResultsSeen(null, 3);
  assert.equal(v6ResultsSeen(null, 3), false);
});

test("kobling: filmen viser delene under sig, siden husker Resultater og sender de udgåede", () => {
  const film = read("./V6RaceFilm.tsx");
  assert.match(film, /extras\?\.\(\{ km, distanceKm: D, lines: storyLines, timeTrial \}\)/);
  const page = read("./RacePageV6.tsx");
  assert.match(page, /useEffect\(\(\) => \{ if \(resultsShown\) markV6ResultsSeen\(raceId, selectedStage\); \}/);
  assert.doesNotMatch(page, /if \(activeTab === "results"\) markV6ResultsSeen/);
  assert.match(page, /<V6RaceFilm [^\n]*dnfRows=\{dnfRows\}/);
  const extras = read("./V6StoryExtras.tsx");
  // Den gamle sides egne dele, ikke kopier: tabt tid og vejret (mellemtiderne er linjer i referatet, #8343).
  assert.doesNotMatch(extras, /SplitTable/);
  assert.match(extras, /import \{ LossRow \} from "\.\.\/StageSplitTimes\.jsx";/);
  assert.match(extras, /import \{ WeatherTag, weatherSentenceKey \} from "\.\.\/stagePageV2\/WeatherTag\.tsx";/);
});

test("#8387: Resultater tæller kun som set, når de rigtige resultater står på skærmen", () => {
  const base = { activeTab: "results", phase: "after", stageLoaded: true, shielded: false, stageState: "loaded" as const };
  assert.equal(v6ResultsShown(base), true);
  assert.equal(v6ResultsShown({ ...base, stageLoaded: false }), false, "pladsholder under indlæsning");
  assert.equal(v6ResultsShown({ ...base, stageState: "loading" }), false, "etapen hentes stadig");
  assert.equal(v6ResultsShown({ ...base, stageState: "failed" }), false, "fejlet indlæsning");
  assert.equal(v6ResultsShown({ ...base, shielded: true }), false, "skjoldets Show results-flade");
  assert.equal(v6ResultsShown({ ...base, phase: "before" }), false, "kommende etape");
  assert.equal(v6ResultsShown({ ...base, activeTab: "stage" }), false, "Historie er åben");
});

test("#8383 til dørs 6/12: resultatet er set, så filmen åbner i mål med alt under sig", () => {
  assert.equal(v6FilmStartKm({ distanceKm: 170, spoilerActive: false, resultsSeen: false }), 0, "F6: ellers ved start");
  assert.equal(v6FilmStartKm({ distanceKm: 170, spoilerActive: false, resultsSeen: true }), 170);
  assert.equal(v6FilmStartKm({ distanceKm: 170, spoilerActive: true, resultsSeen: true }), 0, "skjoldet vinder altid");
  assert.equal(v6FilmStartKm({ distanceKm: 0, spoilerActive: false, resultsSeen: true }), 0, "ukendt distance");
  // I mål er hele fladen åben: mellemtiderne (referatets linjer), referat-afsnittet, tabt tid og kildelinjen.
  assert.deepEqual(v6ExtrasView({ km: 170, distanceKm: 170, spoilerActive: false, resultsSeen: true }), { full: true, day: true });
  const film = read("./V6RaceFilm.tsx");
  assert.match(film, /useState\(\(\) => v6FilmStartKm\(\{ distanceKm: D, spoilerActive: spoiler\.active, resultsSeen \}\)\)/);
  assert.match(film, /resultsSeen=\{v6ResultsSeen\(raceId, stageNumber\)\}/);
});

test("#8383: enkeltstartens sætninger får kildelinjen under sig", () => {
  assert.match(read("./V6StoryExtras.tsx"), /const right = showReport \|\| showLoss \|\| \(view\.full && !timeTrial\) \|\| Boolean\(ttWords\);/);
});
