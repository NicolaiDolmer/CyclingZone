import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildSeasonTimeline, layoutTimeline, squadCount, twoLines, COUNT_GAP, type TimelineBand } from "./seasonTimelineModel.ts";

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

const stateOf = (race: object, picked: number, options = {}) => {
  const model = buildSeasonTimeline([{ id: "r", name: "R", stages: 1, gameDayStart: 5, gameDayEnd: 5, sizeMax: 6, status: "scheduled", ...race }], dayDates, { r: picked }, "2026-07-04", options);
  const [span] = model!.spans;
  return [span.readiness.state, squadCount(span)];
};

test("farven følger truppen, også på etapeløb: samme regel som løbslisten", () => {
  assert.deepEqual(stateOf({ stages: 4, sizeMax: 8 }, 8), ["ready", "8/8"]);
  assert.deepEqual(stateOf({ stages: 4, sizeMax: 8 }, 5), ["missing", "5/8"]);
  assert.deepEqual(stateOf({}, 3), ["missing", "3/6"]);
  assert.deepEqual(stateOf({}, 0), ["missing", "0/6"]);
  assert.deepEqual(stateOf({}, 6), ["ready", "6/6"]);
});

test("et låst, kørt eller afmeldt løb beder ikke om noget", () => {
  assert.deepEqual(stateOf({ lineupLocked: true }, 3), ["locked", "3/6"]);
  assert.deepEqual(stateOf({ status: "completed" }, 3), ["locked", "3/6"]);
  assert.deepEqual(stateOf({ lineupLocked: true }, 0, { withdrawn: ["r"] }), ["withdrawn", null]);
  assert.deepEqual(stateOf({ didNotStart: true, lineupLocked: true }, 3, { withdrawn: ["r"] }), ["didNotStart", null]);
});

test("en kladde ændrer hverken antallet eller afmeldingen: kun det gemte tæller", () => {
  assert.deepEqual(stateOf({ withdrawn: false, rejoining: true }, 0, { withdrawn: ["r"] }), ["withdrawn", null]);
  assert.deepEqual(stateOf({ withdrawn: true }, 6), ["ready", "6/6"]);
});

test("en skrivebeskyttet sæson beder ikke om ryttere og viser intet antal", () => {
  assert.deepEqual(stateOf({}, 0, { readOnly: true }), ["planned", null]);
  assert.deepEqual(stateOf({ status: "completed" }, 3, { readOnly: true }), ["locked", "3/6"]);
  assert.deepEqual(stateOf({}, 0, { readOnly: true, withdrawn: ["r"] }), ["withdrawn", null]);
});

test("et monument kan stadig kendes", () => {
  assert.deepEqual(buildSeasonTimeline(races, dayDates, {}, "2026-07-04")!.spans.filter((b) => b.monument).map((b) => b.id), ["mon"]);
});

for (const width of [660, 850, 1000, 1140, 1500]) {
  test(`${width} px: hvert navn har plads, linjen slutter ved kanten, og ingen løb dækker hinanden`, () => {
    const model = buildSeasonTimeline([...races, ...longNames].map((r) => ({ ...r, sizeMax: 8 })), dayDates, {}, "2026-07-04");
    assert.ok(model);
    const { bands, dayWidth, laneCount } = layoutTimeline(model, width, measure, (n) => `${n} etaper`);
    assert.equal(bands.length, races.length + longNames.length);
    bands.forEach((a: TimelineBand, i) => {
      assert.equal(a.lines.join(" "), a.name);
      assert.ok(a.lines.length + (a.stages > 1 ? 1 : 0) <= 2, `${a.id} har højst to linjer`);
      const count = COUNT_GAP + measure(squadCount(a)!);
      a.lines.forEach((line, n) => assert.ok(measure(line) + (n && a.countInline ? count : 0) + 18 <= a.width, `${a.id}: ${line}`));
      if (a.stages > 1) assert.ok(measure(`${a.stages} etaper`) + count + 18 <= a.width, `${a.id}: etaper og antal`);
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
  assert.equal(buildSeasonTimeline(races, dayDates, {}, "2026-08-20")?.today, null);
  assert.equal(buildSeasonTimeline(races, dayDates, {}, "2026-07-04")?.today, 3);
  assert.equal(buildSeasonTimeline(races, dayDates, {}, "2026-07-04")?.ticks.at(-1)?.iso, "2026-07-28");
  assert.equal(buildSeasonTimeline([{ id: "x", name: "X", gameDayStart: 90 }], dayDates, {}, "2026-07-04"), null);
  assert.equal(buildSeasonTimeline([], [], {}, "2026-07-04"), null);
});

test("den nye side: ingen versaler, ingen gul boks, og boksen om sæsonskiftet står nederst", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  const src = read("./SeasonTimeline.tsx");
  assert.doesNotMatch(src, /uppercase|tracking-|dayPanel\.(meta|openBoard)/);
  const view = read("./SeasonMatrixView.tsx");
  assert.ok(view.indexOf("<SeasonTimeline ") < view.indexOf("<Segmented"));
  assert.ok(view.indexOf("<FormLens key") < view.indexOf("<SeasonChangeoverNote"));
  for (const lng of ["en", "da", "es", "fr", "nl"]) {
    const m = JSON.parse(read(`../../../public/locales/${lng}/races.json`)).matrix.timeline;
    for (const key of ["label", "today", "monument"]) assert.ok(m[key], `${lng} ${key}`);
  }
});

test("alle tekster i tidslinjen findes på de fem sprog", () => {
  const source = readFileSync(new URL("./SeasonTimeline.tsx", import.meta.url), "utf8");
  const keys = [...source.matchAll(/\b(tp?)\("([\w.]+)"/g)].map(([, fn, key]) => [fn === "tp" ? "planning" : "races", key]);
  assert.ok(keys.length >= 6);
  for (const lang of ["en", "da", "es", "fr", "nl"]) {
    for (const [ns, key] of keys) {
      const texts = JSON.parse(readFileSync(new URL(`../../../public/locales/${lang}/${ns}.json`, import.meta.url), "utf8"));
      const value = key.split(".").reduce((node, part) => node?.[part], texts);
      assert.equal(typeof value, "string", `${lang}/${ns}: ${key}`);
    }
  }
});

test("løbsdagen tælles fra sæsonens første dag på tværs af puljer, ikke fra holdets eget første løb", () => {
  const model = buildSeasonTimeline([races[1]], dayDates, {}, "2026-07-04")!;
  assert.equal(model.spans[0].seasonDay, 5);
  assert.equal(model.seasonDays, 28);
  assert.equal(model.dateOf(5), "2026-07-05");
});
