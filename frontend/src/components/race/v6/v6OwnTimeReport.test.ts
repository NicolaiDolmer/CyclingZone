// #6350 · Referatets linjer på det tidspunkt, gruppen selv er fremme.
import test from "node:test";
import assert from "node:assert/strict";
import { attackStory8045, attackStoryLines8045 } from "../../../../../backend/lib/raceAttackStory8045.js";
import { buildRaceStory } from "../../../../../backend/lib/raceStory.js";
import { FILM_7861_TIMELINE } from "../../../preview/raceFilm7861PreviewMock.ts";
import type { AttackStoryLine } from "../AttackStory8045.tsx";
import { asStory, curateMoments, formatClock, type Cast, type RaceStory, type StoryLine } from "../stagePageV2/raceStoryModel.ts";
import { v6FilmClock, type V6ClockEvent } from "./v6FilmClock.ts";
import { v6ClimbAttackLines, v6ReportLines, v6SplitLines, v6WithSplitLines } from "./v6RaceFilmModel.ts";
import { v6MarkedGroup, v6OwnTimeReport, v6OwnTimeStory, type V6OwnTimeLine } from "./v6OwnTimeReport.ts";

const cast = (mine: string[] = []): Cast => ({ nameOf: (id) => id, mine: new Set(mine), rankOf: () => null, finishers: [{ riderId: "b1", rank: 1, gap: null }] });

function reportOf(events: V6ClockEvent[], mine: string[] = [], { splits = false } = {}) {
  const story = asStory(buildRaceStory({ events: events as never, timelineVersion: 2 })) as RaceStory;
  const clock = v6FilmClock(story, events);
  assert.ok(clock);
  const today = curateMoments(story, cast(mine), undefined, { events: events as never });
  const lines = splits ? v6WithSplitLines(today, v6SplitLines(story, new Set(mine))) : today;
  return { story, clock, today, report: v6OwnTimeReport(lines, clock, events, story.distance_km as number) };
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
  const film = { clock, report: v6OwnTimeReport(lines, clock, events, 168) };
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

test("grupper med samme årsag inden for to minutter er én linje, der vokser", () => {
  const film = reportOf(twoPlaces({ second: { source_group_id: "peloton-0", rider_ids: ["p3"], exact_time: 4672 } }), ["p1", "p3"]);
  const splits = (time: number) => only(shownAt(film, time), "split").filter((l) => l.km === 50).map(story);
  assert.deepEqual(splits(4622).map((l) => [l.count, l.time, l.riderIds, l.mineIds, l.data.riders]), [[1, 4622, ["p1", "p2"], ["p1"], 2]]);
  assert.deepEqual(splits(4672).map((l) => [l.count, l.time, l.riderIds, l.mineIds, l.data.riders]), [[2, 4672, ["p1", "p2", "p3"], ["p1", "p3"], 3]]);
  assert.equal(splits(4622)[0].id, splits(4672)[0].id, "samme linje, så fokus bliver stående");
});

test("dine rytteres grupper får hver årsag sin linje, og en gruppe uden dokumenteret årsag får ingen forklaring", () => {
  const near = { source_group_id: "peloton-0", rider_ids: ["p3"], exact_time: 4632 };
  const causes = (second: Record<string, unknown>) => only(shownAt(reportOf(twoPlaces({ second: { ...near, ...second } }), ["p1", "p3"]), 5000), "split")
    .filter((l) => l.km === 50).map(story).map((l) => [l.reason, l.mineIds]);
  assert.deepEqual(causes({ cause: "wprime_depleted" }), [["climb_deficit", ["p1"]], ["wprime_depleted", ["p3"]]]);
  assert.deepEqual(causes({ cause: undefined }), [["climb_deficit", ["p1"]], [null, ["p3"]]]);
  assert.deepEqual(causes({ gap_seconds: -20 }), [["climb_deficit", ["p1"]], [null, ["p3"]]], "den, der kørte frem, tabte ikke tid");
});

test("andres grupper samles for sig, og de forklares kun, når de har samme årsag", () => {
  const near = { source_group_id: "peloton-0", rider_ids: ["p3"], exact_time: 4632 };
  const lines = (cause: string, mine: string[]) => only(shownAt(reportOf(twoPlaces({ second: { ...near, cause } }), mine), 5000), "split")
    .filter((l) => l.km === 50).map(story).map((l) => [l.count, l.reason, l.riderIds, l.mineIds]);
  assert.deepEqual(lines("climb_deficit", ["p1"]), [[1, "climb_deficit", ["p1", "p2"], ["p1"]], [1, "climb_deficit", ["p3"], []]], "din rytters gruppe står for sig");
  assert.deepEqual(lines("wprime_depleted", ["p1"]), [[1, "climb_deficit", ["p1", "p2"], ["p1"]], [1, "wprime_depleted", ["p3"], []]]);
  const others = (cause: string) => { // ingen af dine ryttere: linjen er med, fordi splittet er vigtigt nok i sig selv
    const { clock, story: race } = reportOf(twoPlaces({ second: { ...near, cause } }));
    const events = twoPlaces({ second: { ...near, cause } });
    const line = curateMoments(race, cast(["p1", "p3"]), undefined, { events: events as never }).find((l) => l.kind === "split" && l.km === 50) as StoryLine;
    const anonymous = { ...line, mineIds: [], parts: line.parts?.map((x) => ({ ...x, mineIds: [] })) };
    return v6OwnTimeReport([anonymous], clock, events, 100).at(100, Infinity).map(story).map((l) => [l.count, l.reason]);
  };
  assert.deepEqual(others("climb_deficit"), [[2, "climb_deficit"]]);
  assert.deepEqual(others("wprime_depleted"), [[2, null]], "forskellige årsager siger intet samlet");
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
  const near = { source_group_id: "peloton-0", rider_ids: ["p3"], exact_time: 4672 };
  assert.deepEqual(lines(near), [[false, ["p1", "p2", "p3"]]], "to grupper i én linje");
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

test("en ordre om at køre i grupetto er privat: den forklarer kun en gruppe med dine egne ryttere alene", () => {
  const reason = (mine: string[]) => only(shownAt(reportOf(twoPlaces({ first: { cause: "grupetto" } }), mine), 5000), "split").map(story).find((l) => l.km === 50)?.reason;
  assert.equal(reason(["p1", "p2"]), "grupetto");
  assert.equal(reason(["p1"]), null, "p2 kører for et andet hold");
  assert.equal(reason(["p1", "p2", "p9"]), "grupetto");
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
  const line = (phase: AttackStoryLine["phase"], km: number) => ({ kind: "attackStory", phase, km, kmTo: null, time: 4622, known: 4622, rider_ids: ["b1"], riderId: "b1" }) as unknown as V6OwnTimeLine;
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

test("en tid, der modsiger resten af loggen, vises ikke", () => {
  const film = reportOf(twoPlaces({ first: { exact_time: 3500 } }), ["p1"]);
  const [split] = only(shownAt(film, 4500), "split").filter((l) => l.km === 50).map(story);
  assert.deepEqual([split.time, split.known], [null, null]);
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

test("der er mere, så længe en gruppe længere tilbage mangler at nå stedet", () => {
  const { report } = reportOf(twoPlaces(), ["p1", "p5"]);
  assert.equal(report.more(50, 4622), true);
  assert.equal(report.more(0, 0), true);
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

test("en top hører til frontens ur, og angrebet på stigningen har sin egen tid", () => {
  const events = twoPlaces();
  events.splice(-1, 0, { km: 70, type: "kom_passage", params: { name: "Col de Test", category: "1", top: [{ rider_id: "b1", points: 10 }] } },
    { km: 70, type: "all_out_gain", params: { rider_id: "p1", exact_km: 70, exact_time: 6600 } });
  const story2 = asStory(buildRaceStory({ events: events as never, timelineVersion: 2 })) as RaceStory;
  const clock = v6FilmClock(story2, events)!;
  const attacks = v6ClimbAttackLines(events as never, { timelineVersion: 2, climbs: [{ name: "Col de Test", crest_km: 70, length_km: 8 }] });
  const lines = v6WithSplitLines(v6ReportLines(curateMoments(story2, cast(), undefined, { events: events as never }), attacks), v6SplitLines(story2, new Set()));
  const report = v6OwnTimeReport(lines, clock, events, 100);
  const top = clock.timeAt(70);
  assert.deepEqual(only(report.at(70, top), "splitTime").map((l) => [l.km, l.time]), [[70, top]]);
  assert.deepEqual(only(report.at(70, top), "climbAttack").map((l) => [l.km, l.time]), [[62, null]], "angrebet ved foden har ingen tid");
  assert.deepEqual(only(report.at(clock.kmAt(6600), 6600), "climbAttack").map((l) => [l.km, l.time]), [[62, null], [70, 6600]]);
});
