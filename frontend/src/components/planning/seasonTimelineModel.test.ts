import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildSeasonTimeline, type TimelineBand } from "./seasonTimelineModel.ts";

const dayDates = Array.from({ length: 28 }, (_, i) => ({ gameDay: i + 1, date: `2026-07-${String(i + 1).padStart(2, "0")}` }));
const races = [
  { id: "tour", name: "Tour des Hauts Plateaux", raceClass: "OtherWorldTourA", stages: 8, gameDayStart: 3, gameDayEnd: 10 },
  { id: "one", name: "E3 Saxo Classic", raceClass: "Class1", stages: 1, gameDayStart: 5, gameDayEnd: 5 },
  { id: "mon", name: "Ronde", raceClass: "Monuments", stages: 1, gameDayStart: 1, gameDayEnd: 1 },
  { id: "last", name: "Chrono des Nations", raceClass: "Class1", stages: 1, gameDayStart: 28, gameDayEnd: 28 },
];

test("hvert løb får sin farve: monument, etapeløb, gemt trup, ingen trup", () => {
  const model = buildSeasonTimeline(races, dayDates, ["one", "tour"], "2026-07-04");
  assert.deepEqual(model?.bands.map((b) => [b.id, b.kind]), [["mon", "monument"], ["tour", "stageRace"], ["one", "saved"], ["last", "open"]]);
});

test("løb på samme dage deler aldrig række, og sæsonens sidste løb får plads til sit navn", () => {
  const model = buildSeasonTimeline(races, dayDates, [], "2026-07-04");
  assert.ok(model);
  const bands: TimelineBand[] = model.bands;
  bands.forEach((a, i) => bands.slice(i + 1).filter((b) => b.lane === a.lane).forEach((b) => {
    assert.ok(a.leftPct + a.widthPct <= b.leftPct + 0.001 || b.leftPct + b.widthPct <= a.leftPct + 0.001, `${a.id}/${b.id}`);
  }));
  const width = (id: string) => model.bands.find((b) => b.id === id)?.widthPct ?? 0;
  assert.ok(Math.abs(width("last") - width("one")) < 0.001);
  assert.equal(model.ticks.at(-1)?.iso, "2026-07-28", "slutdatoen er den rigtige, ikke den forlængede linje");
});

test("i dag vises kun inden for sæsonen, og løb uden dato bliver ikke gættet ind", () => {
  assert.equal(buildSeasonTimeline(races, dayDates, [], "2026-08-20")?.todayPct, null);
  assert.ok((buildSeasonTimeline(races, dayDates, [], "2026-07-04")?.todayPct ?? 0) > 0);
  assert.equal(buildSeasonTimeline([{ id: "x", name: "X", gameDayStart: 90 }], dayDates, [], "2026-07-04"), null);
  assert.equal(buildSeasonTimeline([], [], [], "2026-07-04"), null);
});

test("den nye side: ingen versaler, ingen gul boks, og boksen om sæsonskiftet står nederst", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  const src = read("./SeasonTimeline.tsx");
  assert.doesNotMatch(src, /uppercase|tracking-|dayPanel/);
  const view = read("./SeasonMatrixView.tsx");
  assert.ok(view.indexOf("<SeasonTimeline ") < view.indexOf("<Segmented"));
  assert.ok(view.indexOf("<FormLens key") < view.indexOf("<SeasonChangeoverNote"));
  for (const lng of ["en", "da", "es", "fr", "nl"]) {
    const m = JSON.parse(read(`../../../public/locales/${lng}/races.json`)).matrix.timeline;
    for (const key of ["label", "today", "stageRace", "monument"]) assert.ok(m[key], `${lng} ${key}`);
  }
});
