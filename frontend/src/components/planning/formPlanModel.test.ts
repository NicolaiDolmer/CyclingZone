// #8419 · Form: Trup og Loeb er den samme plan i to raekkefoelger.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  FORM_VIEW_STORAGE_KEY,
  otherRaces,
  planRaceBlocks,
  planRiders,
  readStoredFormView,
  riderChoicesFor,
  riderEntries,
  storeFormView,
  suggestionsLockingNow,
  type PlanPeak,
  type PlanRace,
  type PlanRider,
} from "./formPlanModel.ts";
import { dateToOrdinal } from "../planner/plannerShared.js";

const TODAY = (dateToOrdinal as (d: string) => number)("2026-12-31");
const race = (id: string, date: string, windowStart: string, extra: Partial<PlanRace> = {}) => ({
  id, name: id, date, dateEnd: date, isMine: true, started: false, demandVector: { climbing: 1 },
  peakWindow: { window_start: windowStart, window_end: date }, ...extra,
});
const RACES = [race("late", "2027-01-20", "2027-01-18"), race("soon", "2027-01-01", "2026-12-31"), race("mid", "2027-01-08", "2027-01-06"), race("run", "2026-12-28", "2026-12-26", { started: true })];
const suggestion = (id: string, targetRaceId: string, windowStart: string): PlanPeak => ({ id, targetRaceId, targetRaceName: targetRaceId, isSuggestion: true, windowStart });
const own = (id: string, targetRaceId: string, windowStart: string): PlanPeak => ({ id, targetRaceId, targetRaceName: targetRaceId, isSuggestion: false, windowStart });
const rider = (id: string, rating: number, climbing: number, peaks: PlanPeak[], extra = {}): PlanRider => ({ id, lastname: id, rating, form: 50, abilities: { climbing }, peaks, ...extra });
const RIDERS = [
  rider("low", 20, 80, [suggestion("s1", "soon", "2026-12-31"), suggestion("s2", "late", "2027-01-18")]),
  rider("top", 60, 40, [own("p1", "late", "2027-01-18"), suggestion("s3", "soon", "2026-12-31")]),
  rider("free", 40, 60, []),
  rider("full", 30, 60, [own("p2", "late", "2027-01-18"), own("p3", "run", "2026-12-26")]),
];

test("begge visninger viser præcis de samme formtoppe og forslag", () => {
  const { senior } = planRiders(RIDERS);
  assert.deepEqual(senior.map((r) => r.id), ["top", "free", "full", "low"]);
  const squad = senior.flatMap((r) => riderEntries(r).map((e) => `${r.id}:${e.kind}:${e.peak.targetRaceId}`)).sort();
  const byRace = planRaceBlocks(senior, RACES).flatMap((b) => b.rows.map((row) => `${row.rider.id}:${row.entry.kind}:${b.id}`)).sort();
  assert.deepEqual(byRace, squad);
  assert.equal(squad.length, 6);
});

test("løbene står i datoorden, og rytterne i truppens rækkefølge", () => {
  const blocks = planRaceBlocks(planRiders(RIDERS).senior, RACES);
  assert.deepEqual(blocks.map((b) => [b.id, b.rows.map((row) => row.rider.id)]), [["run", ["full"]], ["soon", ["top", "low"]], ["late", ["top", "full", "low"]]]);
});

test("et løb uden for kalenderen beholder navn og plads fra selve formtoppen", () => {
  const blocks = planRaceBlocks([rider("a", 1, 1, [own("p", "gone", "2027-01-02")])], RACES);
  assert.equal(blocks[0].name, "gone");
  assert.equal(blocks[0].race, null);
});

test("ungdomsryttere planlægges ikke, men en gammel formtop kan stadig fjernes", () => {
  const { senior, youthWithPeaks } = planRiders([...RIDERS, rider("u", 90, 90, [own("py", "late", "2027-01-18")], { squad: "u23" })]);
  assert.equal(senior.some((r) => r.id === "u"), false);
  assert.deepEqual(youthWithPeaks.map((r) => r.id), ["u"]);
});

test("Vælg rytter: kun ryttere med en ledig plads, bedste match først, og advarslen står ved valget", () => {
  const { senior } = planRiders(RIDERS);
  const choices = (id: string) => riderChoicesFor({ race: RACES.find((r) => r.id === id)!, senior, races: RACES, maxPerRider: 2, paybackDays: 7, todayOrd: TODAY });
  assert.deepEqual(choices("mid").map((c) => c.rider.id), ["low", "free", "top"], "full har ingen ledig plads");
  assert.deepEqual(choices("soon").map((c) => [c.rider.id, c.warning]), [["free", "locksNow"]]);
  assert.deepEqual(choices("run"), [], "et løb i gang kan ikke vælges");
});

test("Andre løb: kun kommende løb uden egen blok, og kun når en rytter har plads", () => {
  const { senior } = planRiders(RIDERS);
  const blocks = planRaceBlocks(senior, RACES);
  assert.deepEqual(otherRaces({ blocks, senior, races: RACES, maxPerRider: 2, todayOrd: TODAY }).map((r) => r.id), ["mid"]);
  const full = senior.filter((r) => r.id === "full");
  assert.deepEqual(otherRaces({ blocks, senior: full, races: RACES, maxPerRider: 2, todayOrd: TODAY }), []);
});

test("Acceptér alle: tæller kun forslag, hvis formtop er begyndt", () => {
  assert.deepEqual(suggestionsLockingNow({ riders: RIDERS, races: RACES, todayOrd: TODAY }), { count: 2, byRace: [{ id: "soon", name: "soon", count: 2 }] });
  assert.equal(suggestionsLockingNow({ riders: RIDERS, races: RACES, todayOrd: TODAY - 1 }).count, 0);
});

test("valget huskes; Trup er valgt første gang og efter et ukendt valg", () => {
  const saved = new Map<string, string>();
  const storage = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v) };
  assert.equal(readStoredFormView(storage), "squad");
  storeFormView(storage, "race");
  assert.equal(readStoredFormView(storage), "race");
  saved.set(FORM_VIEW_STORAGE_KEY, "andet");
  assert.equal(readStoredFormView(storage), "squad");
  assert.equal(readStoredFormView(null), "squad");
});

test("alle fem sprog har de samme nøgler i Forms nye tekster", () => {
  const keys = (o: object): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === "object" ? keys(v).map((x) => `${k}.${x}`) : [k])).sort();
  const read = (lang: string) => JSON.parse(readFileSync(new URL(`../../../public/locales/${lang}/planner.json`, import.meta.url), "utf8"));
  for (const lang of ["da", "es", "fr", "nl"]) {
    assert.deepEqual(keys(read(lang).formPlan), keys(read("en").formPlan), lang);
    assert.ok(read(lang).tabs.race, lang);
  }
});
