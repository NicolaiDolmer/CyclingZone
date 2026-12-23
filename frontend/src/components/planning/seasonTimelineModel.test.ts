import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildSeasonTimeline, layoutTimeline, twoLines, type TimelineBand } from "./seasonTimelineModel.ts";

const dayDates = Array.from({ length: 28 }, (_, i) => ({ gameDay: i + 1, date: `2026-07-${String(i + 1).padStart(2, "0")}` }));
const races = [
  { id: "tour", name: "Tour des Hauts Plateaux", raceClass: "OtherWorldTourA", stages: 8, gameDayStart: 3, gameDayEnd: 10 },
  { id: "one", name: "E3 Saxo Classic", raceClass: "Class1", stages: 1, gameDayStart: 5, gameDayEnd: 5 },
  { id: "mon", name: "Ronde", raceClass: "Monuments", stages: 1, gameDayStart: 1, gameDayEnd: 1 },
  { id: "last", name: "Chrono des Nations", raceClass: "Class1", stages: 1, gameDayStart: 28, gameDayEnd: 28 },
];

const measure = (text: string) => text.length * 6.5;
const longNames = [
  { id: "a", name: "Kasseienklassieker van Geraardsbergen", stages: 1, gameDayStart: 4, gameDayEnd: 4 },
  { id: "b", name: "Omloop van de Denderstreek", stages: 1, gameDayStart: 5, gameDayEnd: 5 },
  { id: "c", name: "Coppa Appenninica", stages: 1, gameDayStart: 6, gameDayEnd: 6 },
  { id: "d", name: "Gran Premio di Rovigo", stages: 2, gameDayStart: 27, gameDayEnd: 28 },
  { id: "e", name: "Klassieker van de Kempen", stages: 1, gameDayStart: 28, gameDayEnd: 28 },
];

test("hvert løb får sin farve: monument, etapeløb, gemt trup, ingen trup", () => {
  const model = buildSeasonTimeline(races, dayDates, ["one", "tour"], "2026-07-04");
  assert.deepEqual(model?.spans.map((b) => [b.id, b.kind]), [["tour", "stageRace"], ["one", "saved"], ["mon", "monument"], ["last", "open"]]);
});

for (const width of [660, 850, 1000, 1140, 1500]) {
  test(`${width} px: hvert navn har plads, linjen slutter ved kanten, og ingen løb dækker hinanden`, () => {
    const model = buildSeasonTimeline([...races, ...longNames], dayDates, [], "2026-07-04");
    assert.ok(model);
    const { bands, dayWidth, laneCount } = layoutTimeline(model, width, measure);
    assert.equal(bands.length, races.length + longNames.length);
    bands.forEach((a: TimelineBand, i) => {
      assert.equal(a.lines.join(" "), a.name);
      assert.ok(a.lines.length + (a.stages > 1 ? 1 : 0) <= 2, `${a.id} har højst to linjer`);
      for (const line of a.lines) assert.ok(measure(line) + 18 <= a.width, `${a.id}: ${line}`);
      assert.ok(a.left + a.width <= width, `${a.id} slutter ved ${a.left + a.width}`);
      assert.ok(Math.abs(a.left - a.day * dayWidth) < 0.01, `${a.id} begynder på sin egen dag`);
      assert.ok(a.lane < laneCount);
      for (const b of bands.slice(i + 1)) if (a.lane === b.lane) assert.ok(a.left + a.width <= b.left || b.left + b.width <= a.left, `${a.id}/${b.id}`);
    });
  });
}

test("et navn deles kun ved mellemrum, og et kort navn bliver på én linje", () => {
  assert.deepEqual(twoLines("Kasseienklassieker van Geraardsbergen", measure), ["Kasseienklassieker", "van Geraardsbergen"]);
  assert.deepEqual(twoLines("Ronde", measure), ["Ronde"]);
});

test("i dag vises kun inden for sæsonen, og løb uden dato bliver ikke gættet ind", () => {
  assert.equal(buildSeasonTimeline(races, dayDates, [], "2026-08-20")?.today, null);
  assert.equal(buildSeasonTimeline(races, dayDates, [], "2026-07-04")?.today, 3);
  assert.equal(buildSeasonTimeline(races, dayDates, [], "2026-07-04")?.ticks.at(-1)?.iso, "2026-07-28");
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
