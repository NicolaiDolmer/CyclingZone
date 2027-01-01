// #6350 · Referatets linjer på det tidspunkt, gruppen selv er fremme.
import test from "node:test";
import assert from "node:assert/strict";
import { attackStory8045, attackStoryLines8045 } from "../../../../../backend/lib/raceAttackStory8045.js";
import { buildRaceStory } from "../../../../../backend/lib/raceStory.js";
import { effectiveEffortByRider } from "../../../lib/stageSplitTimes.ts";
import { FILM_7861_TIMELINE } from "../../../preview/raceFilm7861PreviewMock.ts";
import type { AttackStoryLine } from "../AttackStory8045.tsx";
import { chaseLines } from "./chaseFilmModel.ts";
import { asStory, curateMoments, formatClock, type Cast, type RaceStory, type StoryLine } from "../stagePageV2/raceStoryModel.ts";
import { v6FilmClock, type V6ClockEvent } from "./v6FilmClock.ts";
import { v6ClimbAttackLines, v6ReportLines, v6SplitLines, v6WithSplitLines, type V6SplitLine } from "./v6RaceFilmModel.ts";
import { v6MarkedGroup, v6OwnTimeHighlights, v6OwnTimeReport, v6OwnTimeStory, type V6OwnOrders, type V6OwnTimeLine } from "./v6OwnTimeReport.ts";

const cast = (mine: string[] = []): Cast => ({ nameOf: (id) => id, mine: new Set(mine), rankOf: () => null, finishers: [{ riderId: "b1", rank: 1, gap: null }] });

/** Dine egne ordrer er kendt, og ingen af dine ryttere har fået en. */
const NO_ORDERS: V6OwnOrders = new Map<string, string>();

function reportOf(events: V6ClockEvent[], mine: string[] = [], { splits = false, orders = NO_ORDERS }: { splits?: boolean; orders?: V6OwnOrders | null } = {}) {
  const story = asStory(buildRaceStory({ events: events as never, timelineVersion: 2 })) as RaceStory;
  const own = v6OwnTimeStory(story);
  const clock = v6FilmClock(own, events);
  assert.ok(clock);
  const today = curateMoments(story, cast(mine), undefined, { events: events as never, teamNameById: new Map([["t-x", "Team X"]]) });
  const told = v6OwnTimeHighlights(story, cast(mine), { events: events as never, teamNameById: new Map([["t-x", "Team X"]]) });
  const lines = splits ? v6WithSplitLines(told, v6SplitLines(own, new Set(mine))) : told;
  return { story, clock, today, report: v6OwnTimeReport(lines, clock, events, story.distance_km as number, orders) };
}
/** Linjerne, når uret viser tiden og fronten er dér. */
const shownAt = ({ clock, report }: Pick<ReturnType<typeof reportOf>, "clock" | "report">, time: number) => report.at(clock.kmAt(time), time);
const only = (lines: readonly V6OwnTimeLine[], kind: string) => lines.filter((l) => l.kind === kind);
const story = (line: V6OwnTimeLine | undefined) => line as unknown as StoryLine & { known: number | null; reason: string | null };

/** Et udbrud foran feltet, og en gruppe ti minutter bag feltet. Begge bliver delt på km 50. */
function twoPlaces({ first = {}, second = {} }: { first?: Record<string, unknown>; second?: Record<string, unknown> } = {}): V6ClockEvent[] {
  return [
    { km: 0, type: "stage_start", params: { field_count: 20, distance_km: 100, profile_type: "mountain", exact_km: 0, exact_time: 0 } },
    { km: 10, type: "breakaway_formed", params: { group_id: "breakaway-0", rider_ids: ["b1", "b2"], exact_km: 10, exact_time: 900 } },
    { km: 30, type: "peloton_splits", params: { group_id: "chase-900", source_group_id: "peloton-0", rider_ids: ["p5", "p6", "p7"], cause: "mixed", gap_seconds: 300, exact_km: 20, exact_time: 1880 } },
    { km: 40, type: "gap_update", params: { group_id: "breakaway-0", gap_seconds: 0, exact_km: 40, exact_time: 3600 } },
    { km: 40, type: "gap_update", params: { group_id: "peloton-0", gap_seconds: 120, exact_km: 40, exact_time: 3720 } },
    { km: 40, type: "gap_update", params: { group_id: "chase-900", gap_seconds: 720, exact_km: 40, exact_time: 4320 } },
    { km: 60, type: "peloton_splits", params: { group_id: "gruppetto-1000", source_group_id: "peloton-0", rider_ids: ["p1", "p2"], cause: "climb_deficit", gap_seconds: 40, exact_km: 50, exact_time: 4622, ...first } },
    { km: 60, type: "peloton_splits", params: { group_id: "gruppetto-1001", source_group_id: "chase-900", rider_ids: ["p5"], cause: "climb_deficit", gap_seconds: 60, exact_km: 50, exact_time: 5222, ...second } },
    { km: 60, type: "gap_update", params: { group_id: "breakaway-0", gap_seconds: 0, exact_km: 60, exact_time: 5400 } },
    { km: 60, type: "gap_update", params: { group_id: "peloton-0", gap_seconds: 120, exact_km: 60, exact_time: 5520 } },
    { km: 60, type: "gap_update", params: { group_id: "gruppetto-1000", gap_seconds: 160, exact_km: 60, exact_time: 5560 } },
    { km: 60, type: "gap_update", params: { group_id: "chase-900", gap_seconds: 720, exact_km: 60, exact_time: 6120 } },
    { km: 60, type: "gap_update", params: { group_id: "gruppetto-1001", gap_seconds: 780, exact_km: 60, exact_time: 6180 } },
    { km: 100, type: "finish", params: { exact_km: 100, exact_time: 9000 } },
  ];
}

test("Settimana etape 2: Halvorsen og Damgaards split er skjult til 2:50:05,30 og siger så hvorfor", () => {
  const mine = ["rider-702", "rider-704", "rider-705", "rider-706"];
  const race = asStory(FILM_7861_TIMELINE.story) as RaceStory;
  const events = FILM_7861_TIMELINE.events as unknown as V6ClockEvent[];
  const clock = v6FilmClock(race, events)!;
  const lines = curateMoments(race, cast(mine), undefined, { profileType: "hilly", events: events as never });
  const film = { clock, report: v6OwnTimeReport(lines, clock, events, 168, NO_ORDERS) };
  for (const time of [10112.23, 10157.27, 10202.31, 10205.28]) {
    assert.deepEqual(only(shownAt(film, time), "split"), [], `skjult kl. ${formatClock(time)}`);
  }
  for (const time of [10205.3, 10205.4, 10333.4]) {
    const [split] = only(shownAt(film, time), "split").map(story);
    assert.deepEqual([split.km, split.time, split.known, split.reason, split.mineIds], [119.5, 10205.3, 10205.3, "climb_deficit", ["rider-702", "rider-704"]]);
  }
  const [split] = only(shownAt(film, 10205.3), "split");
  assert.deepEqual(film.report.film(split), { km: 119.5, known_time: 10205.3 });
  // Tilbage før splittet er linjen væk igen, også når fronten står et øjeblik før.
  assert.deepEqual(only(film.report.at(119.5, 10205.2), "split"), []);
});

test("to grupper på samme sted får hver sin linje på hver sin tid", () => {
  const film = reportOf(twoPlaces(), ["p1", "p5"]);
  assert.equal(film.today.filter((l) => l.kind === "split" && l.km === 50).length, 1, "i dag er de én linje");
  assert.deepEqual(only(shownAt(film, 4600), "split").filter((l) => l.km === 50), []);
  const early = only(shownAt(film, 4622), "split").filter((l) => l.km === 50).map(story);
  assert.deepEqual(early.map((l) => [l.time, l.count, l.riderIds, l.mineIds]), [[4622, 1, ["p1", "p2"], ["p1"]]]);
  const late = only(shownAt(film, 5222), "split").filter((l) => l.km === 50).map(story);
  assert.deepEqual(late.map((l) => [l.time, l.count, l.riderIds, l.mineIds]), [[4622, 1, ["p1", "p2"], ["p1"]], [5222, 1, ["p5"], ["p5"]]]);
  assert.equal(new Set(late.map((l) => l.id)).size, 2, "hver linje har sit eget id");
  // Et tryk på den bageste gruppe: fronten er samtidig ti kilometer længere fremme.
  const place = film.report.film(late[1] as unknown as V6OwnTimeLine);
  assert.equal(place.known_time, 5222);
  assert.equal(place.km, film.clock.kmAt(5222));
  assert.ok(place.km > 57);
});

test("grupper med samme årsag inden for to minutter er én linje, der først kommer, når den sidste er sat, og så står fast", () => {
  const splits = (second: number) => {
    const film = reportOf(twoPlaces({ second: { source_group_id: "peloton-0", rider_ids: ["p3"], exact_time: second } }), ["p1", "p3"]);
    return (time: number) => only(shownAt(film, time), "split").filter((l) => l.km === 50);
  };
  const near = splits(4672);
  assert.deepEqual(near(4671), [], "linjen kommer ikke halvt færdig");
  assert.deepEqual(near(4672).map(story).map((l) => [l.count, l.time, l.riderIds, l.mineIds, l.data.riders]), [[2, 4672, ["p1", "p2", "p3"], ["p1", "p3"], 3]]);
  assert.deepEqual(near(9000), near(4672), "linjen ændrer sig aldrig");
  const far = splits(4622 + 121);
  assert.deepEqual(far(4622).map(story).map((l) => l.riderIds), [["p1", "p2"]]);
  assert.deepEqual(far(4743).map(story).map((l) => l.riderIds), [["p1", "p2"], ["p3"]]);
  assert.deepEqual(far(4743)[0], far(4622)[0]);
});

test("mange små afsætninger lige efter hinanden fylder ikke referatet med ens linjer", () => {
  const events = twoPlaces();
  events.splice(-1, 0, ...Array.from({ length: 8 }, (_, i): V6ClockEvent => ({ km: 80, type: "peloton_splits",
    params: { group_id: `g-${i}`, source_group_id: "peloton-0", rider_ids: [`x${i}`], cause: "climb_deficit", gap_seconds: 10, exact_km: 70 + i * 0.05, exact_time: 6500.13 + i * 7.31 } })));
  const rows = only(reportOf(events).report.at(100, Infinity), "split").filter((l) => l.km >= 70 && l.km < 71).map(story);
  assert.deepEqual(rows.map((l) => [l.count, l.riderIds.length]), [[8, 8]]);
});

test("efter mål viser et tryk altid linjen, også når et angreb holdt hjem, og afstanden først blev kendt senere", () => {
  const { clock } = reportOf(twoPlaces());
  const at = (id: string, phase: string, time: number, known_time: number) => ({ id, kind: "attackStory", phase, at: "finish", km: 100, kmTo: null, time, known_time, rider_ids: [id], mineIds: [] }) as unknown as AttackStoryLine;
  const report = v6OwnTimeReport([at("vinder", "held", 9000, 9200), at("hentet", "caught", 9050, 9050), at("treer", "held", 9190, 9200)], clock, twoPlaces(), 100);
  const all = report.at(100, Infinity);
  assert.deepEqual(all.map((l) => [l.id, l.time]), [["hentet", 9050], ["vinder", null], ["treer", 9190]], "uret går ikke tilbage, og ingen får en anden tid end sin egen");
  assert.deepEqual(all.map((l) => l.race.earlier ?? false), [false, true, false], "hans tid er kendt, den ligger bare før linjen over");
  for (const line of all) {
    const to = report.film(line);
    assert.ok(report.at(to.km, to.known_time as number).some((l) => l.id === line.id), `${line.id} mangler efter et tryk`);
  }
});

test("en afsætning mister ikke sin plads i referatet, fordi et ryk fremad bliver filtreret fra", () => {
  const events = twoPlaces({ second: { rider_ids: ["p3"], gap_seconds: -20 } });
  const extras = Array.from({ length: 8 }, (_, i): V6ClockEvent => ({
    type: "incident",
    km: 61 + i,
    params: { exact_km: 61 + i, exact_time: (61 + i) * 90, rider_id: `test-rider-${i}`, kind: "crash", outcome: "time_loss", time_loss_seconds: 50 },
  }));
  events.splice(-1, 0, ...extras);
  const { report, today, story: race } = reportOf(events, ["p3"]);
  assert.equal(today.length, 8);
  assert.ok(today.some((l) => l.kind === "split" && l.riderIds.includes("p3")));
  assert.ok(!curateMoments(v6OwnTimeStory(race), cast(["p3"])).some((l) => l.kind === "split"), "den ægte afsætning falder ellers ud af kurateringen");
  const final = report.at(100, Infinity);
  assert.equal(final.length, 8);
  assert.ok(final.some((l) => l.kind === "finish"));
  const dropped = only(final, "split").map(story);
  assert.equal(dropped.length, 1);
  assert.deepEqual(dropped[0].riderIds, ["p1", "p2"]);
  assert.ok(!reportOf(events).report.at(100, Infinity).some((l) => l.kind === "split"), "en tidligere fravalgt afsætning indsættes ikke");
});

test("samtidige grupper samles fra første visning, også efter et tryk", () => {
  // Fronten er på km 65 kl. 5850. Loggen har stemplet de to delinger lige før, den sidste først. Linjen siger, hvornår løbet er der.
  const split = (group: string, rider: string, exact_km: number, exact_time: number): V6ClockEvent => ({ km: 80, type: "peloton_splits", params: { group_id: group, source_group_id: "peloton-0", rider_ids: [rider], cause: "climb_deficit", gap_seconds: 10, exact_km, exact_time } });
  const log = (first: V6ClockEvent, second: V6ClockEvent): V6ClockEvent[] => [
    { km: 0, type: "stage_start", params: { field_count: 20, distance_km: 100, profile_type: "mountain", exact_km: 0, exact_time: 0 } },
    { km: 65, type: "gap_update", params: { group_id: "peloton-0", gap_seconds: 0, exact_km: 65, exact_time: 5850 } },
    first, second,
    { km: 80, type: "gap_update", params: { group_id: "peloton-0", gap_seconds: 0, exact_km: 80, exact_time: 7200 } },
    { km: 100, type: "finish", params: { exact_km: 100, exact_time: 9000 } },
  ];
  const film = reportOf(log(split("g-1", "p1", 65, 5849), split("g-2", "p2", 65, 5846)));
  assert.deepEqual(only(shownAt(film, 5849), "split"), []);
  const [line] = only(film.report.at(100, Infinity), "split");
  assert.equal(story(line).count, 2);
  const to = film.report.film(line);
  assert.deepEqual(to, { km: 65, known_time: 5850 });
  assert.deepEqual(only(film.report.at(to.km, 5850), "split"), [line]);

  // To nærliggende steder med modstridende tider giver ikke én måling.
  const contradictory = reportOf(log(split("g-1", "p1", 64.99, 5849.05), split("g-2", "p2", 65, 5846)));
  const rows = only(contradictory.report.at(100, Infinity), "split");
  assert.deepEqual(rows.map((l) => [story(l).count, l.time == null ? null : Math.round(l.time * 100)]), [[1, 584910], [1, null]]);
});

test("dine rytteres grupper får hver årsag sin linje, og en gruppe uden dokumenteret årsag får ingen forklaring", () => {
  const near = { source_group_id: "peloton-0", rider_ids: ["p3"], exact_time: 4632 };
  const causes = (second: Record<string, unknown>) => only(shownAt(reportOf(twoPlaces({ second: { ...near, ...second } }), ["p1", "p3"]), 5000), "split")
    .filter((l) => l.km === 50).map(story).map((l) => [l.reason, l.mineIds]);
  assert.deepEqual(causes({ cause: "wprime_depleted" }), [["climb_deficit", ["p1"]], ["wprime_depleted", ["p3"]]]);
  assert.deepEqual(causes({ cause: undefined }), [["climb_deficit", ["p1"]], [null, ["p3"]]]);
  assert.deepEqual(causes({ gap_seconds: -20 }), [["climb_deficit", ["p1"]]], "den, der kørte frem, blev ikke sat");
});

test("andres grupper samles for sig og forklares aldrig, uanset hvad loggen siger", () => {
  // En manglende forklaring må ikke kunne læses. Kom den kun, når årsagen var en ordre, stod ordren i referatet.
  const near = { source_group_id: "peloton-0", rider_ids: ["p3"], exact_time: 4632 };
  const seen = (cause: string | undefined, first: string | undefined, mine: string[]) => shownAt(reportOf(twoPlaces({ first: { cause: first }, second: { ...near, cause } }), mine), 9000)
    .map(story).filter((l) => l.km === 50 && l.kind === "split").map((l) => [l.count, l.reason, l.time, l.riderIds, l.mineIds]);
  for (const cause of ["climb_deficit", "wprime_depleted", "mixed", "grupetto", "cobbles_sector", undefined]) {
    assert.deepEqual(seen(cause, "climb_deficit", ["p1"]), [[1, "climb_deficit", 4622, ["p1", "p2"], ["p1"]], [1, null, 4632, ["p3"], []]], `${cause}: din rytters gruppe står for sig`);
    // Ingen af dine ryttere er med, og linjen er der, fordi splittet er vigtigt nok i sig selv.
    const events = twoPlaces({ first: { cause }, second: { ...near, cause } });
    const { clock, story: race } = reportOf(events);
    const line = curateMoments(race, cast(["p1", "p3"]), undefined, { events: events as never }).find((l) => l.kind === "split" && l.km === 50) as StoryLine;
    const anonymous = { ...line, mineIds: [], parts: line.parts?.map((x) => ({ ...x, mineIds: [] })) };
    assert.deepEqual(v6OwnTimeReport([anonymous], clock, events, 100, NO_ORDERS).at(100, Infinity).map(story).map((l) => [l.count, l.reason]), [[2, null]], String(cause));
  }
});

test("kører din rytter sammen med andre, afhænger forklaringen kun af din egen ordre til ham", () => {
  const reason = (cause: string, orders: V6OwnOrders | null, leg: V6ClockEvent[] = []) => {
    const events = twoPlaces({ first: { cause } });
    events.splice(6, 0, ...leg);
    return only(shownAt(reportOf(events, ["p1"], { orders }), 5000), "split").map(story).find((l) => l.km === 50)?.reason;
  };
  const CAUSES = ["climb_deficit", "wprime_depleted", "mixed"];
  for (const cause of CAUSES) {
    assert.equal(reason(cause, NO_ORDERS), cause);
    assert.equal(reason(cause, new Map([["p1", "save"]])), cause);
    assert.equal(reason(cause, new Map([["p1", "grupetto"]])), null, `${cause}: du har selv bedt ham køre i grupetto`);
    assert.equal(reason(cause, null), null, `${cause}: dine ordrer er ikke hentet endnu`);
  }
  // Loggen skriver kun grupetto, når alle i gruppen havde ordren. Så er tavsheden den samme som for enhver anden årsag.
  assert.equal(reason("grupetto", new Map([["p1", "grupetto"]])), null);
  assert.equal(reason("grupetto", NO_ORDERS), null);
  // En etapeplan: opgaven gælder, når den er begyndt før stykket, hvor gruppen blev sat (loggen stempler splittet på km 60).
  const plan = effectiveEffortByRider([], { orders: [{ stage_number: 1, riders: [{ rider_id: "p1", plan: [{ task: "shelter_leader" }, { task: "grupetto" }] }] }] }, 1, { v4: true });
  const leg = (km: number): V6ClockEvent[] => [{ km, type: "stage_plan_leg", params: { rider_id: "p1", leg: 1, task: "grupetto" } }];
  for (const cause of CAUSES) {
    assert.equal(reason(cause, plan), cause, `${cause}: planen er ikke nået til grupetto`);
    assert.equal(reason(cause, plan, leg(40)), null, `${cause}: planen siger grupetto`);
    assert.equal(reason(cause, plan, leg(55)), null, `${cause}: planen skiftede inde på stykket`);
    assert.equal(reason(cause, plan, leg(60)), cause, `${cause}: opgaven skiftede først efter stykket`);
  }
  // Kører to af dine med en fra et andet hold, er én ordre om grupetto nok.
  const two = (orders: V6OwnOrders) => only(shownAt(reportOf(twoPlaces({ first: { rider_ids: ["p1", "p2", "p3"] } }), ["p1", "p2"], { orders }), 5000), "split").map(story).find((l) => l.km === 50)?.reason;
  assert.deepEqual([two(NO_ORDERS), two(new Map([["p2", "grupetto"]]))], ["climb_deficit", null]);
  // Også når den ene først blev hentet og derfor har sin egen linje: det er stadig samme gruppe.
  const apart = (orders: V6OwnOrders) => only(shownAt(reportOf(caughtThenDropped(["b1", "p5", "p6"]), ["b1", "p5"], { orders }), 9000), "split").map(story).map((l) => [l.mineIds, l.reason]);
  assert.deepEqual(apart(NO_ORDERS), [[["p5"], "climb_deficit"], [["b1"], "climb_deficit"]]);
  for (const id of ["b1", "p5"]) assert.deepEqual(apart(new Map([[id, "grupetto"]])), [[["p5"], null], [["b1"], null]], `${id} har ordren`);
});

test("en blandet årsag forklarer gruppen, aldrig en enkelt rytter", () => {
  const mixed = (rider_ids: string[]) => only(shownAt(reportOf(twoPlaces({ first: { rider_ids, cause: "mixed" } }), ["p1"]), 5000), "split")
    .map(story).find((l) => l.km === 50)?.reason;
  assert.equal(mixed(["p1", "p2"]), "mixed");
  assert.equal(mixed(["p1"]), null);
});

test("en rytter, der bliver sat alene, kendes på linjen; en gruppe og et ukendt hul gør ikke", () => {
  const lines = (second: Record<string, unknown>, time = 5300) => only(shownAt(reportOf(twoPlaces({ second }), ["p1", "p3", "p5"]), time), "split")
    .filter((l) => l.km === 50).map((l) => [l.alone, story(l).riderIds]);
  assert.deepEqual(lines({}), [[false, ["p1", "p2"]], [true, ["p5"]]]);
  assert.deepEqual(lines({ cause: undefined }), [[false, ["p1", "p2"]], [true, ["p5"]]], "også uden kendt årsag");
  assert.deepEqual(lines({ gap_seconds: undefined }), [[false, ["p1", "p2"]], [false, ["p5"]]], "loggen siger ikke, om han kørte frem eller tilbage");
  const simultaneous = { source_group_id: "peloton-0", rider_ids: ["p3"], exact_time: 4622 };
  assert.deepEqual(lines(simultaneous), [[false, ["p1", "p2", "p3"]]], "to samtidige grupper i én linje");
});

test("et ryk fremad er ikke en gruppe, der bliver sat", () => {
  const attack = { source_group_id: "peloton-0", rider_ids: ["p3"], exact_time: 4632, gap_seconds: -20 };
  const { story: race } = reportOf(twoPlaces({ second: attack }));
  const splits = (from: RaceStory) => curateMoments(from, cast(["p1", "p3"])).filter((l) => l.kind === "split" && l.km === 50).map((l) => [l.count, l.riderIds]);
  assert.deepEqual(splits(race), [[2, ["p1", "p2", "p3"]]], "sådan tæller filmen det i dag");
  assert.deepEqual(splits(v6OwnTimeStory(race)), [[1, ["p1", "p2"]]]);
  assert.equal(v6OwnTimeStory(race).moments.length, race.moments.length - 1, "intet andet falder ud");
  const { story: unknown } = reportOf(twoPlaces({ second: { ...attack, gap_seconds: undefined } }));
  assert.deepEqual(splits(v6OwnTimeStory(unknown)), [[2, ["p1", "p2", "p3"]]], "siger loggen intet om hullet, står linjen som i dag");
});

/** Feltet henter udbruddet ved km 95. Loggen skriver bagefter et split med b1 i, men sætter stedet til km 80. */
function caughtThenDropped(rider_ids: string[], cause = "climb_deficit", more: V6ClockEvent[] = []): V6ClockEvent[] {
  const gap = (km: number, group_id: string, gap_seconds: number): V6ClockEvent => ({ km, type: "gap_update", params: { group_id, gap_seconds, exact_km: km, exact_time: km * 90 + gap_seconds } });
  const caught = { group_id: "breakaway-0", rider_ids: ["b1", "b2"], exact_km: 95, exact_time: 8640 };
  return [
    ...twoPlaces().slice(0, 2), gap(60, "breakaway-0", 0), gap(60, "peloton-0", 120),
    { km: 100, type: "breakaway_caught", params: { ...caught, chase_group_id: "peloton-0" } },
    { km: 100, type: "group_merged", params: { ...caught, into_group_id: "peloton-0" } },
    { km: 100, type: "peloton_splits", params: { group_id: "gruppetto-3000", source_group_id: "peloton-0", rider_ids, cause, gap_seconds: 200, exact_km: 80, exact_time: 7303 } },
    ...more, gap(100, "peloton-0", 0), gap(100, "gruppetto-3000", 200),
    { km: 100, type: "finish", params: { exact_km: 100, exact_time: 9000 } },
  ];
}

test("en rytter bliver ikke sat af en gruppe, der endnu ikke har hentet ham", () => {
  const film = reportOf(caughtThenDropped(["b1", "p5", "p6"]), ["b1"]);
  const groups = (time: number) => Object.fromEntries(film.clock.groupsAt(time, cast()).map((g) => [g.groupId, g.includesRest ? g.size : g.riderIds]));
  assert.deepEqual(groups(7400), { "breakaway-0": ["b1", "b2"], "peloton-0": 16, "gruppetto-3000": ["p5", "p6"] }, "han kører stadig forrest");
  assert.deepEqual(groups(8639), { "breakaway-0": ["b1", "b2"], "peloton-0": 16, "gruppetto-3000": ["p5", "p6"] });
  assert.deepEqual(groups(8641), { "peloton-0": 17, "gruppetto-3000": ["b1", "p5", "p6"] }, "derefter gælder loggens grupper");
  const lines = (time: number) => shownAt(film, time).map(story).filter((l) => l.kind === "split" || l.kind === "caught").map((l) => [l.kind, l.time, l.riderIds, l.mineIds]);
  assert.deepEqual(lines(7400), [["split", 7303, ["p5", "p6"], []]]);
  assert.deepEqual(lines(8639), [["split", 7303, ["p5", "p6"], []]]);
  assert.deepEqual(lines(8641), [["split", 7303, ["p5", "p6"], []], ["caught", 8640, ["b1", "b2"], ["b1"]], ["split", null, ["b1"], ["b1"]]]);
});

test("når han er hentet, siger filmen, at han blev sat: ved det sted og uden en tid", () => {
  const film = reportOf(caughtThenDropped(["b1", "p5", "p6"]), ["b1"]);
  const about = (lines: V6OwnTimeLine[]) => only(lines, "split").filter((l) => l.mineIds.includes("b1"));
  assert.deepEqual(about(film.report.at(100, 8639)), [], "heller ikke, når fronten er forbi stedet");
  const [line] = about(shownAt(film, 8640));
  assert.deepEqual([story(line).km, line.time, line.known, line.reason], [95, null, 8640, "climb_deficit"]);
  assert.deepEqual(film.report.film(line), { km: 95, known_time: 8640 }, "et tryk viser filmen, da han blev hentet");
  // Kun når loggen satte ham af alene, handler sætningen og forklaringen om ham. Ellers er det gruppens.
  const [single] = about(shownAt(reportOf(caughtThenDropped(["b1"]), ["b1"]), 8640));
  assert.deepEqual([line.alone, single.alone], [false, true]);
  // Uden egne ryttere i gruppen står det samme.
  const others = (riders: string[]) => only(shownAt(reportOf(caughtThenDropped(riders)), 9000), "split").map(story).map((l) => [l.km, l.time, l.count, l.riderIds]);
  assert.deepEqual(others(["b1", "p5", "p6"]), [[80, 7303, 1, ["p5", "p6"]], [95, null, 1, ["b1"]]]);
  assert.deepEqual(others(["b1", "b2"]), [[95, null, 1, ["b1", "b2"]]], "hele gruppen");
});

test("filmen vælger de samme højst otte linjer som i dag, også når en af dem først bliver fortalt senere", () => {
  for (const mine of [[], ["b1"], ["p5"], ["b1", "p5"]]) for (const riders of [["b1", "p5", "p6"], ["b1", "b2"]]) {
    const { story: race } = reportOf(caughtThenDropped(riders), mine);
    const chosen = (from: RaceStory) => curateMoments(from, cast(mine)).map((l) => [l.id, l.riderIds.length, l.mineIds]);
    assert.deepEqual(chosen(v6OwnTimeStory(race)), chosen(race), `${riders} set af ${mine}`);
  }
});

test("et tryk på den, der blev sat, da han blev hentet, markerer hans nye gruppe", () => {
  const events = caughtThenDropped(["b1"]).map((e) => (e.params?.group_id === "gruppetto-3000" && e.type === "peloton_splits" ? { ...e, params: { ...e.params, exact_km: 94.5, exact_time: 8595 } } : e));
  const film = reportOf(events, ["b1"]);
  const [line] = only(shownAt(film, 8640), "split");
  assert.equal(line.time, null);
  assert.equal(v6MarkedGroup(line, film.clock.groupsAt(line.known as number, cast(["b1"]))), "gruppetto-3000");
});

test("er han sat videre til en ny gruppe imens, er det den, han kommer i, når hans udbrud er hentet", () => {
  const film = reportOf(caughtThenDropped(["b1", "p5", "p6"], "climb_deficit", [
    { km: 100, type: "peloton_splits", params: { group_id: "chase-3001", source_group_id: "gruppetto-3000", rider_ids: ["b1"], cause: "climb_deficit", gap_seconds: 60, exact_km: 85, exact_time: 7830 } },
  ]), ["b1"]);
  const groupOf = (time: number) => film.clock.groupsAt(time, cast()).find((g) => g.riderIds.includes("b1"))?.groupId;
  assert.deepEqual([groupOf(7400), groupOf(8000), groupOf(8641)], ["breakaway-0", "breakaway-0", "chase-3001"]);
  assert.deepEqual(only(shownAt(film, 9000), "split").map(story).map((l) => [l.km, l.count, l.riderIds]), [[80, 1, ["p5", "p6"]], [95, 1, ["b1"]]], "han bliver kun sat én gang i filmen");
});

test("går hans udbrud op i en gruppe, som derefter bliver hentet, følger han med hele vejen", () => {
  // Udbruddet bliver hentet af forfølgerne ved km 90, og de bliver hentet af feltet ved km 95.
  const chase = { group_id: "breakaway-1", rider_ids: ["c1", "c2"] };
  const [start, formed, ...rest] = caughtThenDropped(["b1", "p5"]);
  const events = [start, formed, { km: 20, type: "breakaway_formed", params: { ...chase, exact_km: 20, exact_time: 1860 } },
    ...rest.flatMap((e): V6ClockEvent[] => (e.type === "breakaway_caught" ? [] : e.type !== "group_merged" ? [e] : [
      { km: 100, type: "group_merged", params: { ...e.params, into_group_id: chase.group_id, exact_km: 90, exact_time: 8160 } },
      { km: 100, type: "group_merged", params: { ...chase, rider_ids: ["b1", "b2", "c1", "c2"], into_group_id: "peloton-0", exact_km: 95, exact_time: 8640 } }]))];
  const film = reportOf(events, ["b1"]);
  const groupOf = (time: number) => film.clock.groupsAt(time, cast()).find((g) => g.riderIds.includes("b1"))?.groupId;
  assert.deepEqual([groupOf(8000), groupOf(8159), groupOf(8161), groupOf(8639), groupOf(8641)], ["breakaway-0", "breakaway-0", "breakaway-1", "breakaway-1", "gruppetto-3000"]);
  assert.deepEqual(only(shownAt(film, 9000), "split").map(story).map((l) => [l.km, l.known, l.mineIds]), [[80, 7303, []], [95, 8640, ["b1"]]]);
});

test("bliver han imens sat af sit eget udbrud, er han i den gruppe fra da af", () => {
  const dropped: V6ClockEvent = { km: 100, type: "peloton_splits", params: { group_id: "chase-3001", source_group_id: "breakaway-0", rider_ids: ["b1"], cause: "climb_deficit", gap_seconds: 60, exact_km: 85, exact_time: 7650 } };
  const film = reportOf(caughtThenDropped(["b1", "p5", "p6"], "climb_deficit", [dropped]), ["b1"]);
  const groupOf = (time: number) => film.clock.groupsAt(time, cast()).find((g) => g.riderIds.includes("b1"))?.groupId;
  assert.deepEqual([groupOf(7400), groupOf(7640), groupOf(7660), groupOf(8641)], ["breakaway-0", "breakaway-0", "chase-3001", "chase-3001"]);
  const splits = (from: typeof film, time: number) => only(shownAt(from, time), "split").map(story).map((l) => [l.km, l.time, l.mineIds]);
  for (const time of [7700, 9000]) assert.deepEqual(splits(film, time), [[80, 7303, []], [85, 7650, ["b1"]]], `kl. ${time}`);
  assert.deepEqual(splits(reportOf(caughtThenDropped(["b1"], "climb_deficit", [dropped]), ["b1"]), 9000), [[85, 7650, ["b1"]]], "var han den eneste, er der kun ét split at fortælle");
});

test("bliver alle i den nye gruppe først hentet senere, kører de derefter dér, hvor gruppen er", () => {
  const events = caughtThenDropped(["b1"]).map((e) => (e.params?.group_id === "gruppetto-3000" && e.type === "peloton_splits" ? { ...e, params: { ...e.params, exact_time: undefined } } : e));
  const group = reportOf(events).clock.groupsAt(8760, cast()).find((g) => g.riderIds.includes("b1"));
  assert.deepEqual([group?.groupId, group?.front], ["gruppetto-3000", false]);
  // Loggen kender ikke tiden for splittet. Gruppen var hos feltet, 120 sekunder efter, ved km 80, og 200 sekunder efter ved km 100.
  assert.ok((group?.gapS ?? 0) > 120 && (group?.gapS ?? 0) < 200, `${group?.gapS}`);
});

test("var andre holds ryttere med i loggens gruppe, forklarer linjen ikke, at det var en ordre", () => {
  // b1 kører stadig i udbruddet, så linjen handler kun om p5. Men årsagen "grupetto" gælder også b1's ordre.
  const reason = (mine: string[]) => only(shownAt(reportOf(caughtThenDropped(["b1", "p5"], "grupetto"), mine), 7400), "split").map(story).map((l) => [l.riderIds, l.reason]);
  assert.deepEqual(reason(["p5"]), [[["p5"], null]]);
});

test("skriver loggen et split i to halvdele, er det én gruppe: også ryttere i den anden halvdel tæller som andres", () => {
  const halves = (cause: string, mine: string[]) => {
    const events = twoPlaces({ first: { cause, rider_ids: ["p1"] } });
    const late = { group_id: "gruppetto-1000", source_group_id: "peloton-0", rider_ids: ["p2"], cause, gap_seconds: 40, own_line: true, exact_km: 52, exact_time: 4822 };
    events.splice(7, 0, { km: 60, type: "peloton_splits", params: late });
    const orders = new Map([["p1", "grupetto"], ["p2", "grupetto"]]);
    return only(shownAt(reportOf(events, mine, { orders }), 5200), "split").map(story).filter((l) => l.mineIds.length && l.km < 53).map((l) => [l.mineIds, l.reason]);
  };
  for (const cause of ["grupetto", "climb_deficit"]) {
    assert.deepEqual(halves(cause, ["p1"]), [[["p1"], null]], `${cause}: den anden halvdel kører for et andet hold`);
    assert.deepEqual(halves(cause, ["p2"]), [[["p2"], null]], cause);
    assert.deepEqual(halves(cause, ["p1", "p2"]).map(([, reason]) => reason), [cause, cause], "alle er dine");
  }
});

test("bliver to af dine sat af udbruddet af hver sin grund, står den enes årsag aldrig for dem begge", () => {
  const drop = (group_id: string, rider: string, cause: string, exact_km: number): V6ClockEvent[] => ["peloton_splits", "breakaway_dropped"].map((type) => ({
    km: 60, type, params: { group_id, source_group_id: "breakaway-0", rider_ids: [rider], cause, gap_seconds: 40, exact_km, exact_time: exact_km * 90 },
  }));
  const [start, formed, front, field, ...rest] = twoPlaces().filter((e) => !JSON.stringify(e).includes("chase-900") && !JSON.stringify(e).includes("gruppetto"));
  const film = (second: number) => reportOf([start, { ...formed, params: { ...formed.params, rider_ids: ["b1", "b2", "b3"] } }, front, field, ...drop("chase-1000", "b2", "climb_deficit", 50), ...drop("chase-1001", "b3", "wprime_depleted", second), ...rest], ["b2", "b3"]);
  const dropped = (second: number, time: number) => only(shownAt(film(second), time), "dropped").map(story).map((l) => [l.count, l.reason]);
  assert.deepEqual(dropped(50, 4500), [[2, null]], "samme sted og tid: én linje uden årsag");
  assert.deepEqual([dropped(50.4, 4500), dropped(50.4, 4590)], [[], [[2, null]]], "tæt på hinanden: én linje uden årsag, når begge er sat");
  assert.deepEqual(dropped(51, 4590), [[1, "climb_deficit"], [1, "wprime_depleted"]], "en kilometer fra hinanden: hver sin linje og sin årsag");
});

test("den, der først blev hentet og så sat, får sin egen linje, også når andre blev sat kort før", () => {
  // Feltet sætter p5 ved km 94 kl. 8563. b1 bliver hentet ved km 95 kl. 8640, 77 sekunder senere.
  const events = caughtThenDropped(["b1", "p5"]).map((e) => (e.type === "peloton_splits" ? { ...e, params: { ...e.params, exact_km: 94, exact_time: 8563 } } : e));
  const lines = (time: number) => only(shownAt(reportOf(events, ["b1", "p5"]), time), "split").map(story).map((l) => [l.km, l.time, l.mineIds]);
  assert.deepEqual(lines(8564), [[94, 8563, ["p5"]]]);
  assert.deepEqual(lines(8641), [[94, 8563, ["p5"]], [95, null, ["b1"]]], "den første beholder sin tid");
});

test("har to halvdele af et split hver sin årsag, står der ingen", () => {
  const half = (rider_ids: string[], cause: string): V6ClockEvent => ({ km: 60, type: "peloton_splits", params: { group_id: "gruppetto-1000", source_group_id: "peloton-0", rider_ids, cause, gap_seconds: 40, exact_km: 50, exact_time: 4622 } });
  const reason = (second: string) => {
    const events = twoPlaces().flatMap((e) => (e.params?.group_id === "gruppetto-1000" && e.type === "peloton_splits" ? [half(["p1"], "climb_deficit"), half(["p2"], second)] : [e]));
    return only(shownAt(reportOf(events, ["p1", "p2"]), 5000), "split").map(story).find((l) => l.km === 50)?.reason;
  };
  assert.deepEqual([reason("climb_deficit"), reason("wprime_depleted")], ["climb_deficit", null]);
});

test("er alle i gruppen dine, står loggens årsag der, også din egen ordre om grupetto", () => {
  const reason = (cause: string, mine: string[], orders: V6OwnOrders | null) => only(shownAt(reportOf(twoPlaces({ first: { cause } }), mine, { orders }), 5000), "split").map(story).find((l) => l.km === 50)?.reason;
  for (const orders of [NO_ORDERS, null, new Map([["p1", "grupetto"], ["p2", "grupetto"]])]) {
    for (const cause of ["climb_deficit", "wprime_depleted", "mixed", "grupetto"]) {
      assert.equal(reason(cause, ["p1", "p2"], orders), cause);
      assert.equal(reason(cause, ["p1", "p2", "p9"], orders), cause);
    }
  }
  assert.equal(reason("grupetto", ["p1"], new Map([["p1", "grupetto"]])), null, "p2 kører for et andet hold");
});

test("en årsag, filmen ikke har ord for, giver ingen forklaring", () => {
  const film = reportOf(twoPlaces({ first: { cause: "something_new" } }), ["p1"]);
  assert.equal(only(shownAt(film, 5000), "split").map(story).find((l) => l.km === 50)?.reason, null);
});

test("angrebets linje beholder sin egen årsag og får sin egen tid", () => {
  const events = twoPlaces();
  events.splice(-1, 0,
    { km: 80, type: "attack_story", params: { phase: "started", rider_id: "p3", exact_km: 66, exact_time: 6060, reference_group_id: "peloton-0" } },
    { km: 80, type: "peloton_splits", params: { group_id: "gruppetto-1002", source_group_id: "peloton-0", rider_ids: ["p3"], cause: "wprime_depleted", gap_seconds: 30, exact_km: 72, exact_time: 6610 } },
    { km: 80, type: "all_out_cracked", params: { rider_id: "p3", exact_km: 72, exact_time: 6610 } });
  const { clock } = reportOf(events);
  const entries = attackStory8045(events, { timelineVersion: 2, climbs: [{ name: "Col de Test", crest_km: 80, length_km: 16 }], distanceKm: 100 });
  const attacks = attackStoryLines8045(entries).map((l) => ({ ...l, mineIds: [] })) as AttackStoryLine[];
  const dropped = attacks.find((l) => l.phase === "dropped") as AttackStoryLine;
  assert.equal(dropped?.cause, "cracked", "prøven har en linje med en årsag");
  const report = v6OwnTimeReport(attacks, clock, events, 100);
  const shown = report.at(100, Infinity).find((l) => l.id === dropped.id) as unknown as AttackStoryLine & { reason: string | null };
  assert.deepEqual([shown.cause, shown.reason, shown.time], ["cracked", null, 6610]);
  assert.equal(report.at(72, 6609.9).some((l) => l.id === dropped.id), false);
});

test("holder et angreb hjem, står rytterens egen måltid på linjen, også når afstanden først kendes senere", () => {
  const events = twoPlaces();
  const at = (group_id: string, gap_seconds: number): V6ClockEvent => ({ km: 100, type: "gap_update", params: { group_id, gap_seconds, exact_km: 100, exact_time: 9000 + gap_seconds } });
  events.splice(-1, 0, { km: 80, type: "attack_story", params: { phase: "started", rider_id: "p3", exact_km: 66, exact_time: 6060, reference_group_id: "peloton-0", group_id: "solo-1" } },
    at("solo-1", 100), at("peloton-0", 130));
  const { clock } = reportOf(events);
  const attacks = attackStoryLines8045(attackStory8045(events, { timelineVersion: 2, climbs: null, distanceKm: 100 })).map((l) => ({ ...l, mineIds: [] })) as AttackStoryLine[];
  const held = attacks.find((l) => l.phase === "held") as AttackStoryLine;
  assert.deepEqual([held?.km, held?.time, held?.known_time], [100, 9100, 9130], "prøven har et angreb, der holder hjem");
  const report = v6OwnTimeReport(attacks, clock, events, 100);
  const shown = report.at(100, Infinity).find((l) => l.id === held.id) as V6OwnTimeLine & { time: number | null };
  assert.deepEqual([shown.time, shown.known], [9100, 9130]);
  assert.equal(report.at(100, 9129).some((l) => l.id === held.id), false, "afstanden er ikke målt endnu");
});

test("et tryk på en linje med tid finder gruppen, hændelsen handler om, dér hvor den skete", () => {
  const film = reportOf(twoPlaces(), ["p1", "p5"], { splits: true });
  const marked = (line: V6OwnTimeLine) => {
    const { km, known_time } = film.report.film(line);
    const groups = film.clock.groupsAt(known_time ?? film.clock.timeAt(km), cast(["p1", "p5"]));
    return groups.find((g) => g.groupId === v6MarkedGroup(line, groups));
  };
  const [front, back] = only(shownAt(film, 5222), "split").filter((l) => l.km === 50);
  assert.equal(marked(front)?.groupId, "gruppetto-1000");
  assert.ok(Math.abs((marked(front)?.km ?? 0) - 50) < 0.05);
  assert.equal(marked(back)?.groupId, "gruppetto-1001");
  assert.ok(Math.abs((marked(back)?.km ?? 0) - 50) < 0.05);
  assert.equal(marked(only(shownAt(film, 900), "formed")[0])?.groupId, "breakaway-0");
});

test("kører hændelsens ryttere videre i flere grupper, markeres den, hvor de fleste er", () => {
  const groups = reportOf(twoPlaces()).clock.groupsAt(4622, cast());
  const marked = (latest: string[]) => v6MarkedGroup({ kind: "caught", km: 50, kmTo: null, time: 4622, known: 4622, latest } as unknown as V6OwnTimeLine, groups);
  assert.equal(marked(["p1"]), "gruppetto-1000");
  assert.equal(marked(["p1", "p8", "p9"]), "peloton-0", "to af de tre er i feltet, som loggen ikke nævner ved navn");
  assert.equal(marked(["p8", "p1", "p2"]), "gruppetto-1000");
});

test("et tryk på vinderen viser løbet i mål, også det, der skete efter vinderens tid", () => {
  const late = { km: 98, type: "peloton_splits", params: { group_id: "gruppetto-1002", source_group_id: "gruppetto-1001", rider_ids: ["p5"], cause: "wprime_depleted", gap_seconds: 20, exact_km: 97, exact_time: 9700 } };
  const events = twoPlaces({ second: { rider_ids: ["p5", "p6"] } });
  events.splice(-1, 0, late);
  const { report } = reportOf(events, ["p5"]);
  const home = report.at(100, Infinity), finish = home.find((l) => l.kind === "finish") as V6OwnTimeLine;
  assert.deepEqual([finish.kind, finish.time], ["finish", 9000]);
  assert.deepEqual(report.film(finish), { km: 100, known_time: null }, "målets tid skjuler ikke det, der kom efter den");
  // Vinderen er først i mål. Gruppen delte sig efter vinderens tid, og linjen siger, hvor langt den havde hjem.
  assert.deepEqual(home.slice(-2).map((l) => [l.kind, l.race]), [
    ["finish", { km: 100, joined: false, atKm: null, behindKm: null, measured: true, home: true }],
    ["split", { km: 100, joined: true, atKm: 97, behindKm: 3, measured: false, home: true }],
  ]);
  assert.equal(report.at(100, 9000).some((l) => l.km === 97), false, "gruppen er der først mere end elleve minutter efter vinderen");
  assert.equal(report.at(100, Infinity).some((l) => l.km === 97), true);
});

test("en linje uden tid og en udgået rytter får ingen markeret gruppe", () => {
  const untimed = reportOf(twoPlaces({ first: { exact_time: undefined } }), ["p1"]);
  const line = only(shownAt(untimed, 5000), "split").find((l) => l.km === 50) as V6OwnTimeLine;
  assert.equal(v6MarkedGroup(line, untimed.clock.groupsAt(4500, cast(["p1"]))), null, "stedet passer ikke med gruppens plads");
  const events = twoPlaces();
  events.splice(6, 0, { km: 60, type: "incident", params: { rider_id: "b1", kind: "crash", outcome: "abandoned", exact_km: 45 } });
  const out = reportOf(events);
  const [crash] = only(shownAt(out, 4100), "incident");
  assert.equal(story(crash).data.outcome, "abandoned");
  assert.equal(v6MarkedGroup(crash, out.clock.groupsAt(4050, cast())), null);
});

test("er gruppen et helt andet sted end hændelsen, markeres ingen: så passer loggens tid og sted ikke sammen", () => {
  const film = reportOf(twoPlaces(), ["p1", "p5"]);
  const [line] = only(shownAt(film, 4622), "split").filter((l) => l.km === 50);
  const groups = film.clock.groupsAt(4622, cast(["p1"]));
  const moved = (km: number | null) => v6MarkedGroup(line, groups.map((g) => (g.groupId === "gruppetto-1000" ? { ...g, km } : g)));
  assert.equal(moved(50.9), "gruppetto-1000");
  assert.equal(moved(49.1), "gruppetto-1000");
  assert.equal(moved(51.1), null);
  assert.equal(moved(48.9), null);
  assert.equal(moved(null), "gruppetto-1000", "uden et målt sted kan gruppen stadig findes på listen");
});

test("en angribers afstand kendes først, når gruppen bagved er målt. Han markeres, selv om han er kørt videre imens", () => {
  const groups = reportOf(twoPlaces()).clock.groupsAt(4622, cast());
  const line = (phase: AttackStoryLine["phase"], km: number) => ({ kind: "attackStory", phase, km, kmTo: null, time: 4622, known: 4622, rider_ids: ["b1"], latest: ["b1"] }) as unknown as V6OwnTimeLine;
  const ahead = groups.find((g) => g.groupId === "breakaway-0")!.km as number;
  for (const phase of ["held", "checkpoint"] as const) assert.equal(v6MarkedGroup(line(phase, ahead - 3), groups), "breakaway-0");
  assert.equal(v6MarkedGroup(line("held", ahead + 1.1), groups), null, "han kan ikke være bag det sted, han holdt hjem til");
  assert.equal(v6MarkedGroup(line("started", ahead - 3), groups), null, "et afsæt sker dér, hvor han er");
});

test("uden en egen tid i loggen følger linjen kilometeren og viser ingen tid", () => {
  const film = reportOf(twoPlaces({ first: { exact_time: undefined }, second: { exact_km: 55, exact_time: 5670 } }), ["p1", "p5"]);
  const split = (time: number) => only(shownAt(film, time), "split").map(story).find((l) => l.km === 50);
  assert.equal(split(4499), undefined);
  assert.deepEqual([split(4500)?.time, split(4500)?.known], [null, null]);
  assert.deepEqual(film.report.film(split(4500) as unknown as V6OwnTimeLine), { km: 50, known_time: null });
});

/** Linjerne om split på km 50 med egne ryttere, når uret viser tiden: [tiden på linjen, hvornår den kom]. */
const splitsAt50 = (film: ReturnType<typeof reportOf>, time: number) => only(shownAt(film, time), "split").map(story).filter((l) => l.km === 50 && l.mineIds.length).map((l) => [l.time, l.known]);

test("modsiger resten af loggen tiden, viser linjen ingen tid og venter, til gruppen selv er på stedet", () => {
  // Feltet er på km 40 kl. 3720 og kan ikke deles på km 50 kl. 3500. Det er på km 50 to minutter efter fronten.
  const film = reportOf(twoPlaces({ first: { exact_time: 3500 } }), ["p1"]);
  assert.deepEqual([4501, 4619, 4620].map((time) => splitsAt50(film, time)), [[], [], [[null, 4620]]]);
});

test("en tid før fronten er på stedet vises ikke, når fronten er målt lige før og lige efter", () => {
  // 100 sekunder før fronten. Gruppens egne målinger siger det ikke imod, men uret kan ikke være så forkert her.
  const front = (km: number): V6ClockEvent => ({ km, type: "gap_update", params: { group_id: "breakaway-0", gap_seconds: 0, exact_km: km, exact_time: km * 90 } });
  const events = twoPlaces({ first: { exact_time: 4400 } });
  events.splice(6, 0, front(49.9), front(50.1));
  const film = reportOf(events, ["p1"]);
  assert.deepEqual([4501, 4619, 4620].map((time) => splitsAt50(film, time)), [[], [], [[null, 4620]]]);
});

test("kan tiden for en indhentning ikke passe, kommer linjen, når grupperne i filmen skifter", () => {
  // Feltet er på km 90 kl. 8220. Så har det ikke hentet ham på km 80 kl. 8200. Det var der kl. 7320.
  const caught = { group_id: "chase-1500", rider_ids: ["b2"], exact_km: 80, exact_time: 8200 };
  const events = twoPlaces();
  events.splice(-1, 0, { km: 80, type: "peloton_splits", params: { group_id: "chase-1500", source_group_id: "breakaway-0", rider_ids: ["b2"], cause: "wprime_depleted", gap_seconds: 60, exact_km: 70, exact_time: 6300 } },
    { km: 90, type: "breakaway_caught", params: { ...caught, chase_group_id: "peloton-0" } }, { km: 90, type: "group_merged", params: { ...caught, into_group_id: "peloton-0" } },
    { km: 90, type: "gap_update", params: { group_id: "peloton-0", gap_seconds: 120, exact_km: 90, exact_time: 8220 } });
  const film = reportOf(events);
  const now = (time: number) => [film.clock.groupsAt(time, cast()).some((g) => g.groupId === "chase-1500"), only(shownAt(film, time), "caught").map((l) => [l.time, l.known])];
  assert.deepEqual([7201, 7319, 7321].map(now), [[true, []], [true, []], [false, [[null, 7320]]]]);
  const press = film.report.film(only(shownAt(film, 7321), "caught")[0]);
  assert.deepEqual([Math.round(film.clock.timeAt(press.km)), press.known_time], [7320, 7320], "et tryk viser filmen, da han blev hentet");
});

test("en tid, gruppens egne målinger modsiger, står ikke på linjen, heller ikke når gruppen er der", () => {
  // Gruppen ti minutter bag feltet er på km 40 kl. 4320. Den kan ikke være på km 50 kl. 4550. Den er der kl. 5220.
  const film = reportOf(twoPlaces({ second: { exact_time: 4550 } }), ["p5"]);
  assert.deepEqual([4501, 5219, 5220].map((time) => splitsAt50(film, time)), [[], [], [[null, 5220]]]);
  // Det samme gælder et angreb: gruppen bag feltet er på km 60 kl. 6120, ikke på km 66 kl. 6000.
  const attack = (exact_time: number, changed: Partial<AttackStoryLine> = {}) => {
    const events = twoPlaces();
    events.splice(-1, 0, { km: 80, type: "finale_attack", params: { group_id: "solo-2000", rider_ids: ["p6"], exact_km: 66, exact_time } },
      { km: 80, type: "attack_story", params: { phase: "started", rider_id: "p6", exact_km: 66, exact_time, reference_group_id: "chase-900" } });
    const { clock } = reportOf(events);
    const lines = attackStoryLines8045(attackStory8045(events, { timelineVersion: 2, climbs: [{ name: "Col de Test", crest_km: 80, length_km: 16 }], distanceKm: 100 }))
      .map((l) => ({ ...l, mineIds: [], ...changed })) as AttackStoryLine[];
    const started = v6OwnTimeReport(lines, clock, events, 100, NO_ORDERS).at(100, Infinity).find((l) => l.kind === "attackStory" && (l as unknown as AttackStoryLine).phase === "started");
    return [started?.time, started?.known];
  };
  assert.deepEqual(attack(6000), [null, 6660]);
  assert.deepEqual(attack(6700), [6700, 6700]);
  assert.deepEqual(attack(6700, { known_time: 5000 }), [null, null], "fronten er først på km 66 kl. 5940");
});

test("en afstand kendes først, når den bageste gruppe er målt", () => {
  const events = twoPlaces();
  events.splice(3, 0,
    { km: 32, type: "gap_update", params: { group_id: "breakaway-0", gap_seconds: 0, exact_km: 32, exact_time: 2880 } },
    { km: 32, type: "gap_update", params: { group_id: "peloton-0", gap_seconds: 10, exact_km: 32, exact_time: 2890 } });
  const film = reportOf(events);
  const gaps = (time: number) => only(shownAt(film, time), "gap").map(story).map((l) => [l.km, l.time, l.data.after]);
  assert.deepEqual(gaps(3719), []);
  assert.deepEqual(gaps(3720), [[40, 3720, 120]]);
});

test("et uheld uden egen tid viser kun en tid, når rytterens gruppe selv førte", () => {
  const crash = (rider: string): V6ClockEvent[] => {
    const events = twoPlaces();
    events.splice(6, 0, { km: 60, type: "incident", params: { rider_id: rider, kind: "crash", outcome: "time_loss", time_loss_seconds: 80, exact_km: 45 } });
    return events;
  };
  const time = (rider: string) => { const film = reportOf(crash(rider)); return only(shownAt(film, 4100), "incident").map(story)[0]?.time; };
  assert.equal(time("p9"), null, "feltet var to minutter efter fronten");
  assert.equal(time("b1"), 4050, "udbruddet førte");
});

test("i mål står de samme ryttere og grupper som i dag, og målet står sidst", () => {
  for (const events of [twoPlaces(), twoPlaces({ second: { cause: "mixed", exact_time: 4640 } }), twoPlaces({ second: { exact_time: 9500 } })]) {
    const { today, report } = reportOf(events, ["p1", "p5"]);
    const shown = report.at(100, Infinity).map(story);
    for (const line of today) {
      const same = shown.filter((l) => l.id === line.id || l.id.startsWith(`${line.id}~`));
      assert.deepEqual([...new Set(same.flatMap((l) => l.riderIds))].sort(), [...line.riderIds].sort(), line.id);
      if (line.kind === "split") assert.equal(same.reduce((n, l) => n + l.count, 0), line.count);
    }
    assert.equal(shown.at(-1)?.kind, "finish");
    assert.equal(report.more(100, Infinity), false);
  }
});

test("linjerne står i den rækkefølge, de skete", () => {
  const { report } = reportOf(twoPlaces(), ["p1", "p5"], { splits: true });
  const lines = report.at(100, Infinity).map(story);
  const known = lines.filter((l) => l.time != null).map((l) => l.time as number);
  assert.ok(known.length >= 4);
  assert.deepEqual(known, [...known].sort((a, b) => a - b));
});

test("en gruppe langt tilbage står efter det, der imens er sket længere fremme på ruten", () => {
  const events = twoPlaces();
  events.splice(8, 0, { km: 60, type: "incident", params: { rider_id: "b1", kind: "crash", outcome: "time_loss", exact_km: 55, exact_time: 4950 } });
  const lines = reportOf(events, ["p1", "p5"]).report.at(100, Infinity).map(story).filter((l) => l.km === 50 || l.km === 55);
  assert.deepEqual(lines.map((l) => [l.kind, l.km, l.time]), [["split", 50, 4622], ["incident", 55, 4950], ["split", 50, 5222]]);
});

test("der er mere, så længe en gruppe længere tilbage mangler at nå stedet", () => {
  const { report } = reportOf(twoPlaces(), ["p1", "p5"]);
  assert.equal(report.more(50, 4622), true);
  assert.equal(report.more(0, 0), true);
  // Også når det er den sidste gruppe på en linje, der først kommer, når alle er sat.
  const events = twoPlaces({ second: { source_group_id: "peloton-0", rider_ids: ["p3"], exact_time: 4672 } }), { clock, today } = reportOf(events, ["p1", "p3"]);
  const split = v6OwnTimeReport(today.filter((l) => l.kind === "split" && l.km === 50), clock, events, 100, NO_ORDERS);
  assert.deepEqual([4650, 4680].map((time) => [split.at(50, time).map(story).map((l) => l.count), split.more(50, time)]), [[[], true], [[2], false]]);
});

test("filmen kan gå fra melding til melding efter vinderen, til alt er fortalt", () => {
  const late = (group_id: string, source_group_id: string, rider: string, exact_time: number): V6ClockEvent =>
    ({ km: 99, type: "peloton_splits", params: { group_id, source_group_id, rider_ids: [rider], cause: "wprime_depleted", gap_seconds: 20, exact_km: 99, exact_time } });
  const events = twoPlaces();
  events.splice(-1, 0, late("gruppetto-1002", "peloton-0", "p2", 9050), late("gruppetto-1003", "chase-900", "p6", 9640));
  const { report } = reportOf(events, ["p2", "p6"]);
  const winner = 9000, first = report.next(winner), second = report.next(first?.known_time as number);
  assert.deepEqual([first, second].map((c) => [c?.km, c?.known_time]), [[100, 9050], [100, 9640]]);
  assert.ok(report.at(100, 9050).some((l) => l.id === first?.id), "linjen, der er nået, står i referatet");
  assert.equal(report.more(100, 9640), false);
  assert.equal(report.next(9640), null);
});

test("kapitlerne begynder, når udbruddet bliver til, og når det bliver hentet", () => {
  const events = twoPlaces();
  events.splice(-1, 0, { km: 90, type: "breakaway_caught", params: { group_id: "breakaway-0", chase_group_id: "peloton-0", rider_ids: ["b1", "b2"], exact_km: 80, exact_time: 7300 } },
    { km: 90, type: "group_merged", params: { group_id: "breakaway-0", into_group_id: "peloton-0", rider_ids: ["b1", "b2"], exact_km: 80, exact_time: 7300 } });
  const { clock, report } = reportOf(events);
  assert.deepEqual(report.chapters.find((c) => c.kind === "formed"), { kind: "formed", km: 10 });
  const caught = report.chapters.find((c) => c.kind === "caught");
  assert.ok(Math.abs(clock.timeAt(caught?.km ?? 0) - 7300) < 0.01);
  assert.ok(only(report.at(caught?.km ?? 0, clock.timeAt(caught?.km ?? 0)), "caught").length === 1);
});

test("bliver en udbryder hentet bag fronten, begynder kapitlet dér, hvor fronten var imens", () => {
  const events = twoPlaces();
  events.splice(-1, 0, { km: 80, type: "peloton_splits", params: { group_id: "chase-1500", source_group_id: "breakaway-0", rider_ids: ["b2"], cause: "wprime_depleted", gap_seconds: 60, exact_km: 70, exact_time: 6300 } },
    { km: 90, type: "breakaway_caught", params: { group_id: "chase-1500", chase_group_id: "peloton-0", rider_ids: ["b2"], exact_km: 80, exact_time: 7350 } },
    { km: 90, type: "group_merged", params: { group_id: "chase-1500", into_group_id: "peloton-0", rider_ids: ["b2"], exact_km: 80, exact_time: 7350 } });
  const { clock, report } = reportOf(events);
  const caught = report.chapters.find((c) => c.kind === "caught");
  assert.ok((caught?.km ?? 0) > 81, `fronten er kørt videre, da han bliver hentet ved km 80: ${caught?.km}`);
  assert.equal(only(report.at(caught?.km as number, clock.timeAt(caught?.km as number)), "caught").length, 1, "kapitlet viser det, det hedder");
});

test("bliver et udbrud hentet i to dele med samme årsag, har hver linje sin årsag, og den står kun én gang", () => {
  const caught = (km: number, time: number, group: string, rider: string): V6ClockEvent[] => [
    { km, type: "breakaway_caught", params: { group_id: group, rider_ids: [rider], exact_km: km, exact_time: time } },
    { km, type: "group_merged", params: { group_id: group, into_group_id: "peloton-0", rider_ids: [rider], exact_km: km, exact_time: time } }];
  const causesWhen = (lastTime: number, lastKm = 71.5) => {
    const events: V6ClockEvent[] = [
      { km: 0, type: "stage_start", params: { field_count: 20, distance_km: 100, profile_type: "hilly", exact_km: 0, exact_time: 0 } },
      { km: 10, type: "breakaway_formed", params: { group_id: "breakaway-0", rider_ids: ["b1", "b2"], exact_km: 10, exact_time: 900 } },
      { km: 30, type: "gc_reaction", params: { team_id: "t-x", protected_rider_id: "p1", rider_ids: ["b1", "b2"], status: "started", reason: "threat", exact_km: 30, exact_time: 2700 } },
      { km: 40, type: "gap_update", params: { group_id: "breakaway-0", gap_seconds: 0, exact_km: 40, exact_time: 3600 } },
      { km: 40, type: "gap_update", params: { group_id: "peloton-0", gap_seconds: 120, exact_km: 40, exact_time: 3720 } },
      { km: 60, type: "peloton_splits", params: { group_id: "chase-1500", source_group_id: "breakaway-0", rider_ids: ["b2"], cause: "wprime_depleted", gap_seconds: 60, exact_km: 50, exact_time: 4560 } },
      ...caught(70, 6300, "chase-1500", "b2"), ...caught(lastKm, lastTime, "breakaway-0", "b1"),
      { km: 100, type: "finish", params: { exact_km: 100, exact_time: 9000 } },
    ];
    const film = reportOf(events);
    assert.equal(film.today.find((l) => l.kind === "caught")?.parts?.length, 2, "i dag er det én linje");
    return only(shownAt(film, 9000), "caught").map(story).map((l) => [l.km, l.narratives?.map((n) => n.key)]);
  };
  assert.deepEqual(causesWhen(6500), [[70, ["cause.gc_threat"]], [71.5, ["cause.gc_threat"]]], "længe imellem: to linjer");
  assert.deepEqual(causesWhen(6400), [[70, ["cause.gc_threat"]], [71.5, ["cause.gc_threat"]]], "hver sit sted: to linjer, for en linje siger kun ét sted");
  assert.deepEqual(causesWhen(6400, 70.4), [[70.4, ["cause.gc_threat"]]], "tæt på hinanden: én linje");
  assert.deepEqual(causesWhen(6300, 70), [[70, ["cause.gc_threat"]]], "samme øjeblik: årsagen står én gang");
});

test("en top hører til frontens ur, og angrebet på stigningen har sin egen tid", () => {
  const events = twoPlaces();
  events.splice(1, 0, { km: 5, type: "kom_passage", params: { name: "Côte de Test", category: "4", top: [{ rider_id: "p9", points: 1 }] } });
  events.splice(-1, 0, { km: 70, type: "kom_passage", params: { name: "Col de Test", category: "1", top: [{ rider_id: "b1", points: 10 }] } },
    { km: 70, type: "all_out_gain", params: { rider_id: "p1", exact_km: 70, exact_time: 6600 } });
  const story2 = asStory(buildRaceStory({ events: events as never, timelineVersion: 2 })) as RaceStory;
  const clock = v6FilmClock(story2, events)!;
  const attacks = v6ClimbAttackLines(events as never, { timelineVersion: 2, climbs: [{ name: "Col de Test", crest_km: 70, length_km: 8 }] });
  const lines = v6WithSplitLines(v6ReportLines(curateMoments(story2, cast(), undefined, { events: events as never }), attacks), v6SplitLines(story2, new Set()));
  const report = v6OwnTimeReport(lines, clock, events, 100);
  const top = clock.timeAt(70);
  const passages = only(report.at(70, top), "splitTime");
  assert.deepEqual(passages.map((l) => [l.km, l.time, v6MarkedGroup(l, clock.groupsAt(clock.timeAt(l.km), cast()))]),
    [[5, clock.timeAt(5), "peloton-0"], [70, top, "breakaway-0"]], "et tryk viser gruppen, der kom først, også når det er et samlet felt uden navne");
  assert.deepEqual(only(report.at(70, top), "climbAttack").map((l) => [l.km, l.time]), [[62, null]], "angrebet ved foden har ingen tid");
  assert.deepEqual(only(report.at(clock.kmAt(6600), 6600), "climbAttack").map((l) => [l.km, l.time]), [[62, null], [70, 6600]]);
});

test("mellemtiden siger det samme om din bedste, som filmen viser, når han er på stedet", () => {
  // Feltet er 2:00 efter ved km 40 og 0:20 ved km 60. Spurten ved km 50 er ikke et målested: loggen har kun det gamle tal.
  const sprint = (more: V6ClockEvent[] = []): V6ClockEvent[] => [
    { type: "stage_start", km: 0, params: { distance_km: 100, field_count: 8, exact_time: 0 } },
    { type: "breakaway_formed", km: 10, params: { group_id: "breakaway-0", rider_ids: ["b1", "b2"], exact_km: 10, exact_time: 900 } },
    ...[[40, 3600, 120], [60, 5400, 20]].flatMap(([km, time, gap]) => [
      { type: "gap_update", km, params: { group_id: "breakaway-0", gap_seconds: 0, exact_km: km, exact_time: time } },
      { type: "gap_update", km, params: { group_id: "peloton-0", gap_seconds: gap, exact_km: km, exact_time: time + gap } }]),
    { type: "intermediate_sprint", km: 50, params: { name: "Sprint", exact_km: 50, top: [{ rider_id: "b1", points: 5 }] } },
    ...more,
    { type: "finish", km: 100, params: { exact_time: 9000, win_type: "solo_win", top: [{ rider_id: "b1", rank: 1, gap: 0 }] } },
  ];
  const splitAt = (film: ReturnType<typeof reportOf>) =>
    film.report.at(100, Infinity).find((l) => l.kind === "splitTime") as unknown as V6SplitLine;
  const film = reportOf(sprint(), ["m1"], { splits: true });
  assert.equal(v6SplitLines(film.story, new Set(["m1"]))[0].myGap?.gapS, 120, "i dag står det gamle tal");
  const line = splitAt(film);
  assert.ok(line.myGap && line.time != null);
  assert.equal(Math.round(line.myGap.gapS), 70);
  const own = film.clock.groupsAt(line.time + line.myGap.gapS, cast(["m1"])).find((g) => g.mine.length);
  assert.ok(own);
  assert.deepEqual([Math.round(own.gapS), Math.round((own.km ?? 0) * 10) / 10], [70, 50]);
  // Er han selv i front, siger linjen det, og et sted, hvor loggen har målt, beholder sit tal.
  assert.equal(splitAt(reportOf(sprint(), ["b2"], { splits: true })).myGap?.inFront, true);
  const measured = sprint([{ type: "gap_update", km: 50, params: { group_id: "peloton-0", gap_seconds: 90, exact_km: 50, exact_time: 4590 } }]);
  assert.equal(Math.round(splitAt(reportOf(measured, ["m1"], { splits: true })).myGap?.gapS ?? 0), 90);
});

test("er kun en anden gruppe målt på stedet, følger både din bedste og førerne på linjen filmen", () => {
  // Udbruddet kører væk på toppen og er målt dér. Loggen nævner ikke feltet, og historien tror, at det stadig er i front.
  const gap = (km: number, group_id: string, time: number, gap_seconds: number): V6ClockEvent => ({ type: "gap_update", km, params: { group_id, gap_seconds, exact_km: km, exact_time: time + gap_seconds } });
  const events: V6ClockEvent[] = [
    { type: "stage_start", km: 0, params: { distance_km: 100, field_count: 8, exact_time: 0 } },
    { type: "breakaway_formed", km: 5, params: { group_id: "solo-1", rider_ids: ["s1"], exact_km: 5, exact_time: 450 } },
    gap(35, "peloton-0", 3150, 0), gap(35, "solo-1", 3150, 40),
    { type: "breakaway_formed", km: 50, params: { group_id: "breakaway-0", rider_ids: ["b1", "b2"], exact_km: 50, exact_time: 4500 } },
    gap(50, "breakaway-0", 4500, 0), gap(50, "solo-1", 4500, 60),
    { type: "kom_passage", km: 50, params: { name: "Top", exact_km: 50, top: [{ rider_id: "b1", points: 5 }] } },
    gap(60, "breakaway-0", 5400, 0), gap(60, "peloton-0", 5400, 40), gap(60, "solo-1", 5400, 80),
    { type: "finish", km: 100, params: { exact_time: 9000, win_type: "solo_win", top: [{ rider_id: "b1", rank: 1, gap: 0 }] } },
  ];
  const film = reportOf(events, ["m1"], { splits: true });
  assert.equal(v6SplitLines(film.story, new Set(["m1"]))[0].myGap?.inFront, true, "i dag står feltet i front");
  const line = film.report.at(100, Infinity).find((l) => l.kind === "splitTime") as unknown as V6SplitLine;
  assert.deepEqual([line.mineIds, line.myGap?.inFront, line.riderIds, line.leaderSize, line.leaderIsPeloton], [["m1"], false, ["b1", "b2"], 2, false]);
});

test("har loggen målt på stedet, står dens eget tal, også når feltet deles præcis dér", () => {
  const events: V6ClockEvent[] = [
    { type: "stage_start", km: 0, params: { distance_km: 100, field_count: 8, exact_time: 0 } },
    { type: "gap_update", km: 40, params: { group_id: "peloton-0", gap_seconds: 0, exact_km: 40, exact_time: 3600 } },
    { type: "peloton_splits", km: 50, params: { group_id: "gruppetto-1", source_group_id: "peloton-0", rider_ids: ["m1", "m2"], cause: "climb_deficit", gap_seconds: 90, exact_km: 50, exact_time: 4590 } },
    { type: "gap_update", km: 50, params: { group_id: "peloton-0", gap_seconds: 0, exact_km: 50, exact_time: 4500 } },
    { type: "gap_update", km: 50, params: { group_id: "gruppetto-1", gap_seconds: 90, exact_km: 50, exact_time: 4590 } },
    { type: "kom_passage", km: 50, params: { name: "Top", exact_km: 50, top: [{ rider_id: "b1", points: 5 }] } },
    { type: "finish", km: 100, params: { exact_time: 9000, win_type: "solo_win", top: [{ rider_id: "b1", rank: 1, gap: 0 }] } },
  ];
  const film = reportOf(events, ["m1", "m2"], { splits: true });
  const [today] = v6SplitLines(film.story, new Set(["m1", "m2"]));
  assert.deepEqual(today.myGap, { gapS: 90, inFront: false });
  const line = film.report.at(100, Infinity).find((l) => l.kind === "splitTime") as unknown as V6SplitLine;
  assert.deepEqual([line.mineIds, line.myGap], [today.mineIds, today.myGap]);
});

test("#8824: en føring i jagten står i filmen, når hjælperne selv er forbi, og uden en målt tid følger den kilometeren", () => {
  const events = [...twoPlaces(),
    { km: 60, type: "valley_chase_8824", params: { exact_km: 60, role: "chase", group_id: "chase-900", rider_ids: ["p6"], known_time: 6120 } },
    { km: 60, type: "valley_chase_8824", params: { exact_km: 60, role: "defend", group_id: "peloton-0", rider_ids: ["p9"] } },
  ] as V6ClockEvent[];
  const { clock } = reportOf(events);
  const film = { clock, report: v6OwnTimeReport(chaseLines(events as never, cast(), 2, 100), clock, events, 100, NO_ORDERS) };
  const told = (time: number) => shownAt(film, time).map((l) => [(l as { role?: string }).role, l.known, l.time]);
  assert.deepEqual(told(5399), []);
  assert.deepEqual(told(5401), [["defend", null, null]], "ingen opdigtet tid");
  assert.deepEqual(told(6119), [["defend", null, null]], "fronten er forbi, men jagtgruppen er ikke fremme");
  assert.deepEqual(told(6121), [["defend", null, null], ["chase", 6120, 6120]]);
});

test("sted og tid på en linje er løbets: de forreste er længere fremme, når gruppen bagved deler sig", () => {
  const film = reportOf(twoPlaces(), ["p1", "p5"]);
  const lines = only(film.report.at(100, Infinity), "split").filter((l) => l.km === 50);
  assert.deepEqual(lines.map((l) => l.time), [4622, 5222], "to grupper på samme sted, ti minutter fra hinanden");
  for (const line of lines) {
    assert.equal(line.race.km, Math.round(film.clock.kmAt(line.time as number) * 10) / 10, "det samme sted, som filmen står ved efter et tryk");
    assert.equal(line.race.atKm, 50, "linjen siger, hvor det skete");
    assert.equal(line.race.behindKm, Math.round((line.race.km - 50) * 10) / 10, "de tre tal på linjen passer sammen");
  }
  assert.ok(lines[0].race.km > 50 && lines[1].race.km > lines[0].race.km);
});

test("en afstand mellem to grupper siger, hvor den er målt. Kender loggen ikke hullet, siger den ikke, at den er bag de forreste", () => {
  const { clock } = reportOf(twoPlaces());
  const at = (phase: AttackStoryLine["phase"]) => ({ id: phase, kind: "attackStory", phase, km: 50, kmTo: null, time: 5222, rider_ids: ["p5"], mineIds: [] }) as unknown as AttackStoryLine;
  const lines = v6OwnTimeReport([at("started"), at("failed"), at("caught"), at("held"), at("checkpoint")], clock, twoPlaces(), 100, NO_ORDERS).at(100, Infinity);
  const race = new Map(lines.map((l) => [(l as unknown as AttackStoryLine).phase, l.race]));
  for (const phase of ["started", "failed", "caught"] as const) assert.deepEqual([race.get(phase)?.atKm, race.get(phase)?.behindKm, race.get(phase)?.measured], [50, 8, false]);
  for (const phase of ["held", "checkpoint"] as const) assert.deepEqual([race.get(phase)?.atKm, race.get(phase)?.behindKm, race.get(phase)?.measured], [50, null, true]);
  // Hos de forreste er linjens kilometer stedet, og der står intet ekstra.
  const [formed] = only(reportOf(twoPlaces()).report.at(100, Infinity), "formed");
  assert.deepEqual([formed.race.atKm, formed.race.behindKm], [null, null]);
});

test("er begge grupper i en målt afstand langt bag de forreste, siger linjen det", () => {
  // Fronten er på km 50 ved 4500. Den bageste gruppe er der ved 5222, ti minutter efter.
  const held = (gap_seconds: number | null) => attacksAt({ phase: "held", km: 50, time: 5222, gap_seconds })[0].race;
  const near = held(20);
  assert.deepEqual([near.measured, near.atKm, near.behindKm], [true, 50, 8], "gruppen foran var der tyve sekunder før, også længe efter fronten");
  // Var gruppen foran selv de forreste, er de ikke otte kilometer bag nogen.
  assert.deepEqual([held(722).behindKm, held(700).behindKm, held(null).behindKm], [null, null, null]);
});

test("bliver et udbrud til længere tilbage end de forreste, siger linjen også dér, hvor det skete", () => {
  const events = twoPlaces();
  events.splice(6, 0, { km: 50, type: "breakaway_formed", params: { group_id: "breakaway-1", rider_ids: ["p8", "p9"], reformation: true, exact_km: 45, exact_time: 4350 } });
  const formed = only(reportOf(events).report.at(100, Infinity), "formed").find((l) => story(l).riderIds.includes("p8"));
  assert.ok(formed);
  assert.deepEqual([formed.race.atKm, formed.race.measured, formed.race.behindKm], [45, false, Math.round((formed.race.km - 45) * 10) / 10]);
  assert.ok(formed.race.km > 46);
});

test("under en kilometer bag de forreste siger linjen stadig, hvor det skete", () => {
  const [near] = attacksAt({ phase: "caught", km: 50, time: 4545 }), [level] = attacksAt({ phase: "caught", km: 50, time: 4500 });
  assert.deepEqual([near.race.km, near.race.atKm, near.race.behindKm], [50.5, 50, null]);
  assert.deepEqual([level.race.km, level.race.atKm], [50, null]);
});

/** Løsthængende angrebslinjer på det samme løb: kun sted og tid betyder noget. */
const attacksAt = (...told: { phase: AttackStoryLine["phase"]; km: number; time: number | null; known_time?: number; gap_seconds?: number | null }[]) => {
  const { clock } = reportOf(twoPlaces());
  const lines = told.map((t, i) => ({ id: `a${i}`, kind: "attackStory", kmTo: null, rider_ids: ["p5"], mineIds: [], ...t }) as unknown as AttackStoryLine);
  return v6OwnTimeReport(lines, clock, twoPlaces(), 100, NO_ORDERS).at(100, Infinity);
};

test("en linje uden tid siger, hvor det skete, men ikke hvor langt bagude: stedet er loggens, afstanden ville være filmens eget skøn", () => {
  // Gruppens egne målinger modsiger loggens tid. Filmen skønner, at den er der ti minutter efter fronten.
  const film = reportOf(twoPlaces({ second: { exact_time: 4550 } }), ["p5"]);
  const [line] = only(film.report.at(100, Infinity), "split").filter((l) => l.km === 50 && l.mineIds.length);
  assert.equal(line.time, null);
  assert.ok(film.report.film(line).km - 50 > 1, "prøven har en front, der er langt fremme");
  assert.deepEqual([line.race.atKm, line.race.behindKm], [50, null]);
});

test("tiden går heller ikke tilbage, når loggen er et par sekunder foran fronten: den er tidligst, når fronten er der", () => {
  const lines = attacksAt({ phase: "started", km: 54.94, time: 4953 }, { phase: "started", km: 55.06, time: 4951 });
  assert.deepEqual(lines.map((l) => l.race.km), [55, 55.1]);
  assert.ok((lines[1].time as number) >= (lines[0].time as number), `${lines.map((l) => l.time)}`);
});

test("i mål står linjerne, som de blev kendt, og uret går aldrig tilbage", () => {
  const lines = attacksAt({ phase: "caught", km: 100, time: 9115 }, { phase: "held", km: 100, time: 9100, known_time: 9130 });
  assert.deepEqual(lines.map((l) => [(l as unknown as AttackStoryLine).phase, l.time]), [["caught", 9115], ["held", null]], "hans egen måltid ligger før linjen over, så feltet står tomt");
});

test("vinderen står efter toppen og det, der skete senest samtidig med ham, og før det, der skete efter", () => {
  // Toppen er mål. b1 vinder på 2:30:00, p5's angreb holder også til kl. 2:30:00, og p6 kommer ni sekunder efter.
  const events = twoPlaces();
  events.splice(-1, 0, { km: 100, type: "kom_passage", params: { name: "Col de Test", category: "1", top: [{ rider_id: "b1", points: 10 }], exact_km: 100, exact_time: 9000 } });
  const { clock, report } = reportOf(events, [], { splits: true });
  const home = report.at(100, Infinity).filter((l) => l.race.km === 100);
  assert.deepEqual(home.map((l) => l.kind), ["splitTime", "finish"]);
  const held = (id: string, time: number) => ({ id, kind: "attackStory", phase: "held", at: "finish", km: 100, kmTo: null, time, known_time: 9130, rider_ids: [id], mineIds: [] }) as unknown as AttackStoryLine;
  const winner = home.at(-1) as V6OwnTimeLine;
  const all = v6OwnTimeReport([held("p6", 9009), winner, held("b1", 9000.3)], clock, events, 100).at(100, Infinity);
  assert.deepEqual(all.map((l) => l.id), [winner.id, "b1", "p6"], "afstandene er først målt, når gruppen bagved er i mål");
  assert.deepEqual(all.slice(1).map((l) => l.time), [9000.3, 9009], "tiden er rytterens egen");
});

test("en jagtlinje siger, at hullet er målt dér, og en reaktion, at den skete dér", () => {
  const { clock } = reportOf(twoPlaces());
  const turn = (role: string) => ({ id: role, kind: "chase8824", role, km: 50, known_time: 4622, mineIds: [], riderIds: ["p1"], names: ["P"] }) as never;
  const lines = v6OwnTimeReport([turn("chase"), turn("defend"), turn("reaction")], clock, twoPlaces(), 100).at(100, Infinity);
  assert.deepEqual(lines.map((l) => [l.id, l.time, l.race.atKm, l.race.measured]), [["chase", 4622, 50, true], ["defend", 4622, 50, false], ["reaction", 4622, 50, false]]);
});
