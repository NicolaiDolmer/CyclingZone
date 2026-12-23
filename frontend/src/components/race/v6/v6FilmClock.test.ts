// #6350 · Filmens ur og grupperne på samme tid.
import test from "node:test";
import assert from "node:assert/strict";
import { buildRaceStory } from "../../../../../backend/lib/raceStory.js";
import { FILM_7861_TIMELINE } from "../../../preview/raceFilm7861PreviewMock.ts";
import { asStory, type Cast, type RaceStory } from "../stagePageV2/raceStoryModel.ts";
import { v6FilmClock, type V6ClockEvent } from "./v6FilmClock.ts";

const HALVORSEN = "rider-702";
const cast = (mine: string[] = []): Cast => ({ nameOf: (id) => id, mine: new Set(mine), rankOf: () => null, finishers: [] });

function clockOf(events: V6ClockEvent[]) {
  const story = asStory(buildRaceStory({ events: events as never, timelineVersion: 2 })) as RaceStory;
  const clock = v6FilmClock(story, events);
  assert.ok(clock, "loggen har præcise tider");
  return { story, clock };
}
const at = (clock: NonNullable<ReturnType<typeof v6FilmClock>>, time: number, mine: string[] = []) =>
  new Map(clock.groupsAt(time, cast(mine)).map((g) => [g.groupId, g]));

/** Et udbrud på to foran feltet; to ryttere bliver sat af feltet ved km 50, to minutter efter fronten. */
const BEHIND: V6ClockEvent[] = [
  { km: 0, type: "stage_start", params: { field_count: 20, distance_km: 100, profile_type: "flat", exact_km: 0, exact_time: 0 } },
  { km: 10, type: "breakaway_formed", params: { group_id: "breakaway-0", rider_ids: ["b1", "b2"], exact_km: 10, exact_time: 900 } },
  { km: 40, type: "gap_update", params: { group_id: "breakaway-0", gap_seconds: 0, exact_km: 40, exact_time: 3600 } },
  { km: 40, type: "gap_update", params: { group_id: "peloton-0", gap_seconds: 120, exact_km: 40, exact_time: 3720 } },
  { km: 60, type: "peloton_splits", params: { group_id: "gruppetto-1000", source_group_id: "peloton-0", rider_ids: ["p1", "p2"], cause: "wprime_depleted", gap_seconds: 40, exact_km: 50, exact_time: 4622 } },
  { km: 60, type: "gap_update", params: { group_id: "breakaway-0", gap_seconds: 0, exact_km: 60, exact_time: 5400 } },
  { km: 60, type: "gap_update", params: { group_id: "peloton-0", gap_seconds: 120, exact_km: 60, exact_time: 5520 } },
  { km: 60, type: "gap_update", params: { group_id: "gruppetto-1000", gap_seconds: 160, exact_km: 60, exact_time: 5560 } },
  { km: 100, type: "gap_update", params: { group_id: "peloton-0", gap_seconds: 90, exact_km: 100, exact_time: 9090 } },
  { km: 100, type: "finish", params: { exact_km: 100, exact_time: 9000 } },
];

test("en log uden præcise tider har intet filmur", () => {
  const events: V6ClockEvent[] = [
    { km: 0, type: "stage_start", params: { field_count: 20, distance_km: 100, profile_type: "flat" } },
    { km: 50, type: "peloton_splits", params: { group_id: "gruppetto-1000", source_group_id: "peloton-0", rider_ids: ["p1"], gap_seconds: 40 } },
    { km: 100, type: "finish", params: {} },
  ];
  const story = asStory(buildRaceStory({ events: events as never, timelineVersion: 2 })) as RaceStory;
  assert.equal(v6FilmClock(story, events), null);
});

test("Settimana etape 2: uret viser 2:50:05,30, når fronten selv er ved splittet på km 119,5", () => {
  const story = asStory(FILM_7861_TIMELINE.story) as RaceStory;
  const clock = v6FilmClock(story, FILM_7861_TIMELINE.events as unknown as V6ClockEvent[])!;
  assert.equal(clock.timeAt(119.5), 10205.3);
  assert.equal(clock.timeAt(118.2), 10094.28, "indhentningen af udbruddet rammer også uret");
  assert.equal(clock.kmAt(10205.3), 119.5);
  // De målte tider står fast.
  assert.equal(clock.timeAt(100), 8372);
  assert.equal(clock.timeAt(121), 10292.4);
  assert.equal(clock.timeAt(168), 14347.2);
});

test("Settimana etape 2: Halvorsen og Damgaard kører i feltet, til de bliver sat kl. 2:50:05,30", () => {
  const story = asStory(FILM_7861_TIMELINE.story) as RaceStory;
  const clock = v6FilmClock(story, FILM_7861_TIMELINE.events as unknown as V6ClockEvent[])!;
  for (const time of [10112.23, 10157.27, 10202.31, 10205.28]) {
    const groups = at(clock, time, [HALVORSEN, "rider-704"]);
    assert.ok(!groups.has("chase-1"), `gruppen findes ikke kl. ${time}`);
    assert.deepEqual(groups.get("peloton-0")?.mine, [HALVORSEN, "rider-704"]);
    // 16 minus rider-708: hans gruppe kender loggen ikke, fra han fik defekt på km 91, til han bliver sat med de andre.
    assert.equal(groups.get("peloton-0")?.size, 15);
  }
  const split = at(clock, 10205.3, [HALVORSEN, "rider-704"]);
  assert.deepEqual([split.get("chase-1")?.km, split.get("chase-1")?.size, split.get("chase-1")?.mine], [119.5, 6, [HALVORSEN, "rider-704"]]);
  assert.equal(split.get("peloton-0")?.front, true, "gruppen de blev sat af, fører");
  assert.equal(split.get("chase-1")?.front, false);
  assert.equal(split.get("peloton-0")?.size, 10);
  // Når gruppen selv er på toppen, er den 41 sekunder efter.
  const top = at(clock, 10333.4);
  assert.equal(top.get("chase-1")?.km, 121);
  assert.equal(Math.round(top.get("chase-1")?.gapS ?? 0), 41);
});

test("en gruppe bag fronten bliver først delt, når den selv er på stedet", () => {
  const { clock } = clockOf(BEHIND);
  assert.equal(clock.timeAt(50), 4500, "to sekunders forskel flytter ikke uret");
  for (const time of [4500, 4600, 4621.9]) {
    const groups = at(clock, time, ["p1"]);
    assert.ok(!groups.has("gruppetto-1000"), `ikke delt kl. ${time}`);
    assert.deepEqual([groups.get("peloton-0")?.size, groups.get("peloton-0")?.mine], [18, ["p1"]]);
  }
  const groups = at(clock, 4622, ["p1"]);
  assert.deepEqual([groups.get("gruppetto-1000")?.km, groups.get("gruppetto-1000")?.size, groups.get("gruppetto-1000")?.mine], [50, 2, ["p1"]]);
  assert.equal(groups.get("peloton-0")?.size, 16);
  assert.equal(groups.get("breakaway-0")?.front, true);
  assert.ok((groups.get("breakaway-0")?.km ?? 0) > 51, "fronten er samtidig længere fremme");
  assert.equal(groups.get("breakaway-0")?.km, clock.kmAt(4622));
});

test("hver rytter er i præcis én gruppe, og grupperne summerer til feltet hele vejen", () => {
  const { clock } = clockOf(BEHIND);
  for (let time = 0; time < 9000; time += 45) {
    const groups = clock.groupsAt(time, cast());
    assert.equal(groups.reduce((sum, g) => sum + (g.size ?? 0), 0), 20, `kl. ${time}`);
    const riders = groups.flatMap((g) => g.riderIds);
    assert.equal(new Set(riders).size, riders.length);
    assert.equal(groups.filter((g) => g.front).length, 1);
    for (const g of groups) assert.ok((g.km ?? 0) <= clock.kmAt(time) + 1e-9, "ingen gruppe er foran fronten");
  }
});

test("en tid i loggen, som fronten umuligt kan nå, sætter ingen gruppe foran fronten", () => {
  const events = BEHIND.map((e) => (e.type === "peloton_splits" ? { ...e, params: { ...e.params, exact_time: 3500 } } : e));
  const { clock } = clockOf(events);
  assert.equal(clock.timeAt(50), 4500, "uret følger målingerne, ikke den umulige tid");
  for (let time = 3500; time <= 5400; time += 20) for (const g of clock.groupsAt(time, cast())) {
    assert.ok((g.km ?? 0) <= clock.kmAt(time) + 1e-9, `${g.groupId} kl. ${time}`);
  }
  assert.ok(!at(clock, 4400).has("gruppetto-1000"));
  assert.equal(at(clock, 4500).get("gruppetto-1000")?.size, 2);
});

/** Udbruddet hentes ved foden af en stigning. Målingerne ligger før og efter, så den jævne linje er 16 minutter forkert. */
const CLIMB: V6ClockEvent[] = [
  { km: 0, type: "stage_start", params: { field_count: 20, distance_km: 60, profile_type: "mountain", exact_km: 0, exact_time: 0 } },
  { km: 5, type: "breakaway_formed", params: { group_id: "breakaway-0", rider_ids: ["b1", "b2"], exact_km: 5, exact_time: 450 } },
  { km: 10, type: "gap_update", params: { group_id: "breakaway-0", gap_seconds: 0, exact_km: 10, exact_time: 900 } },
  { km: 10, type: "gap_update", params: { group_id: "peloton-0", gap_seconds: 60, exact_km: 10, exact_time: 960 } },
  { km: 50, type: "breakaway_caught", params: { group_id: "breakaway-0", chase_group_id: "peloton-0", rider_ids: ["b1", "b2"], exact_km: 40, exact_time: 3300 } },
  { km: 50, type: "group_merged", params: { group_id: "breakaway-0", into_group_id: "peloton-0", rider_ids: ["b1", "b2"], exact_km: 40, exact_time: 3300 } },
  { km: 50, type: "peloton_splits", params: { group_id: "gruppetto-2000", source_group_id: "peloton-0", rider_ids: ["p1", "p2"], cause: "climb_deficit", gap_seconds: 100, exact_km: 42, exact_time: 3900 } },
  { km: 50, type: "gap_update", params: { group_id: "gruppetto-2000", gap_seconds: 100, exact_km: 50, exact_time: 5500 } },
  { km: 60, type: "finish", params: { exact_km: 60, exact_time: 6000 } },
];

test("uret rettes, hvor loggens egne tider modsiger den jævne linje", () => {
  const { story, clock } = clockOf(CLIMB);
  assert.deepEqual(story.leader_line.map((p) => p.km), [0, 10, 50, 60]);
  assert.equal(clock.timeAt(40), 3300);
  assert.equal(clock.timeAt(42), 3900);
  assert.equal(clock.kmAt(3300), 40);
  assert.equal(clock.timeAt(50), 5400);
  const caught = at(clock, 3300);
  assert.ok(!caught.has("breakaway-0"), "udbruddet er hentet kl. 3300");
  assert.deepEqual([caught.get("peloton-0")?.km, caught.get("peloton-0")?.front], [40, true]);
  assert.ok(at(clock, 3299).has("breakaway-0"));
});

test("feltet fører, til udbruddet bliver til, selv om det er langt efter ved næste måling", () => {
  const { clock } = clockOf(BEHIND);
  assert.equal(clock.timeAt(10), 900);
  const before = at(clock, 450);
  assert.deepEqual([...before.keys()], ["peloton-0"]);
  assert.deepEqual([before.get("peloton-0")?.km, before.get("peloton-0")?.front], [5, true]);
  const formed = at(clock, 900);
  assert.deepEqual([formed.get("breakaway-0")?.km, formed.get("breakaway-0")?.front, formed.get("breakaway-0")?.size], [10, true, 2]);
  assert.deepEqual([formed.get("peloton-0")?.km, formed.get("peloton-0")?.gapS], [10, 0]);
});

/** p3 styrter i feltet på km 30. Loggen navngiver først hans egen gruppe på km 40. */
const CRASH: V6ClockEvent[] = [
  ...BEHIND.slice(0, 2),
  { km: 40, type: "incident", params: { rider_id: "p3", kind: "crash", outcome: "time_loss", time_loss_seconds: 80, exact_km: 30 } },
  ...BEHIND.slice(2, 4),
  { km: 40, type: "gap_update", params: { group_id: "solo-m10-3-0", gap_seconds: 200, exact_km: 40, exact_time: 3800 } },
  { km: 60, type: "gap_update", params: { group_id: "solo-m10-3-0", gap_seconds: 200, exact_km: 60, exact_time: 5600 } },
  ...BEHIND.slice(5),
];

test("en styrtet rytter forlader sin gruppe, når gruppen er på stedet, og er aldrig foran den", () => {
  const { clock } = clockOf(CRASH);
  // Feltets efterslæb vokser fra 0 på km 10 til 120 sekunder på km 40: 80 sekunder på km 30.
  assert.ok(!at(clock, 2700).has("solo-m10-3-0"), "fronten er på km 30, feltet er ikke");
  assert.ok(!at(clock, 2779).has("solo-m10-3-0"));
  for (const time of [2781, 2900, 3300, 3799]) {
    const groups = at(clock, time);
    assert.equal(groups.get("solo-m10-3-0")?.size, 1, `kl. ${time}`);
    assert.ok((groups.get("solo-m10-3-0")?.km ?? 99) <= (groups.get("peloton-0")?.km ?? 0), "han er ikke foran feltet");
  }
});
