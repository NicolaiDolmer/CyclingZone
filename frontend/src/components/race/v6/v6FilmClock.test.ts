// #6350 · Filmens ur og grupperne på samme tid.
import test from "node:test";
import assert from "node:assert/strict";
import { buildRaceStory } from "../../../../../backend/lib/raceStory.js";
import { FILM_7861_TIMELINE } from "../../../preview/raceFilm7861PreviewMock.ts";
import { asStory, type Cast, type RaceStory } from "../stagePageV2/raceStoryModel.ts";
import { v6FilmClock, type V6ClockEvent } from "./v6FilmClock.ts";

const HALVORSEN = "rider-702";
const cast = (mine: string[] = []): Cast => ({ nameOf: (id) => id, mine: new Set(mine), rankOf: () => null, finishers: [] });

function clockOf(events: V6ClockEvent[], results: Array<{ rider_id: string; rank: number; gap_s: number }> | null = null) {
  const story = asStory(buildRaceStory({ events: events as never, timelineVersion: 2, results })) as RaceStory;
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

test("en afstand, loggen ikke har målt, er ikke en måling: den er jævnt fordelt mellem dem, der er", () => {
  const front = (km: number): V6ClockEvent => ({ km, type: "gap_update", params: { group_id: "breakaway-0", gap_seconds: 0, exact_km: km, exact_time: km * 90 } });
  // Ved km 70 og 80 måler loggen kun fronten. Historien bærer så feltets afstand videre og sætter den nye gruppes til nul.
  const events: V6ClockEvent[] = [
    ...BEHIND.slice(0, 7), front(70),
    { km: 80, type: "peloton_splits", params: { group_id: "gruppetto-2000", source_group_id: "peloton-0", rider_ids: ["p8", "p9"], cause: "wprime_depleted", gap_seconds: 30, exact_km: 75, exact_time: 6840 } },
    front(80), front(90),
    { km: 90, type: "gap_update", params: { group_id: "peloton-0", gap_seconds: 60, exact_km: 90, exact_time: 8160 } },
    { km: 90, type: "gap_update", params: { group_id: "gruppetto-2000", gap_seconds: 240, exact_km: 90, exact_time: 8340 } },
    BEHIND[BEHIND.length - 1],
  ];
  const { story, clock } = clockOf(events);
  assert.deepEqual(story.snapshots.find((s) => s.km === 80)?.groups.map((g) => [g.group_id, g.gap_s, g.gap_source]).filter(([id]) => id !== "gruppetto-1000"),
    [["breakaway-0", 0, "reported"], ["gruppetto-2000", 0, "front"], ["peloton-0", 120, "carried"]], "sådan står det i historien");
  assert.equal(clock.timeAt(75), 6750, "loggens egen tid passer med feltets afstand (120 ved km 60, 60 ved km 90, så 90 her)");
  // Gruppen er 90 sekunder efter ved km 75 (loggens egen tid) og 240 ved km 90, så 140 ved km 80.
  assert.ok(Math.abs((at(clock, 7200 + 140).get("gruppetto-2000")?.km ?? 0) - 80) < 0.02);
  assert.ok((at(clock, 7200).get("gruppetto-2000")?.gapS ?? 0) > 100, "den er ikke pludselig ved siden af fronten");
  assert.equal(at(clock, 7200).get("breakaway-0")?.front, true);
  // En gruppe, der aldrig bliver målt, beholder afstanden fra den tid, hvor den blev sat (4622, altså 122 sekunder).
  assert.ok(Math.abs((at(clock, 8000).get("gruppetto-1000")?.gapS ?? 0) - 122) < 3);
});

test("loggens måling i mål gælder, også når historien kun har båret afstanden dertil", () => {
  // Ved km 80 er kun fronten målt. I mål måler loggen feltet fem minutter efter.
  const events: V6ClockEvent[] = [
    ...BEHIND.slice(0, 4), { km: 80, type: "gap_update", params: { group_id: "breakaway-0", gap_seconds: 0, exact_km: 80, exact_time: 7200 } },
    { km: 100, type: "gap_update", params: { group_id: "peloton-0", gap_seconds: 300, exact_km: 100, exact_time: 9300 } }, BEHIND[BEHIND.length - 1],
  ];
  const { story, clock } = clockOf(events, ["b1", "b2", "p1", "p2"].map((rider_id, i) => ({ rider_id, rank: i + 1, gap_s: i < 2 ? 0 : 300 })));
  assert.deepEqual(story.snapshots.slice(-2).map((s) => [s.km, s.groups.find((g) => g.group_id === "peloton-0")?.gap_source]), [[99.99, "carried"], [100, "result"]], "sådan står det i historien");
  const field = at(clock, 8999).get("peloton-0");
  assert.ok(field && Math.abs((field.gapS ?? 0) - (120 + (180 * ((field.km ?? 0) - 40)) / 60)) < 1, `jævnt fra 120 ved km 40 til 300 i mål, ikke ${field?.gapS}`);
});

test("den sene halvdel af et split taber tid undervejs, ikke i ét hop, når den når sin gruppe", () => {
  // p5 og p6 bliver sat ved km 65, p8 ved km 70. Loggen måler dem samlet ved km 80, fem minutter efter fronten.
  const split = (rider_ids: string[], exact_km: number, more = {}): V6ClockEvent => ({ km: 80, type: "peloton_splits", params: { group_id: "gruppetto-2000", source_group_id: "peloton-0", rider_ids, cause: "climb_deficit", gap_seconds: 180, exact_km, ...more } });
  const gap = (km: number, group_id: string, gap_seconds: number): V6ClockEvent => ({ km, type: "gap_update", params: { group_id, gap_seconds, exact_km: km, exact_time: km * 90 + gap_seconds } });
  const { story, clock } = clockOf([...BEHIND.slice(0, 7), split(["p5", "p6"], 65), split(["p8"], 70, { joined_late: true, own_line: true }),
    gap(80, "breakaway-0", 0), gap(80, "peloton-0", 120), gap(80, "gruppetto-2000", 300), BEHIND[BEHIND.length - 1]]);
  assert.deepEqual(story.group_spans?.filter((s) => s.group_id === "gruppetto-2000-late").map((s) => [s.from_km, s.to_km, s.into_group_id]), [[70, 80, "gruppetto-2000"]]);
  const late = (time: number) => at(clock, time).get("gruppetto-2000-late");
  assert.ok(Math.abs((late(6420)?.gapS ?? 0) - 120) < 3, "han kører fra feltet ved km 70");
  // Kl. 6960 er han ved km 75: 6750 plus 210, midt mellem 120 og 300.
  assert.deepEqual([Math.round((late(6960)?.km ?? 0) * 10) / 10, Math.round(late(6960)?.gapS ?? 0)], [75, 210]);
  assert.ok(Math.abs((late(7490)?.gapS ?? 0) - 297) < 4, "og når sin gruppe uden et hop");
  assert.equal(at(clock, 7500).get("gruppetto-2000")?.size, 3);
});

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
  // Uden feltets egen måling på km 40 er der kun fronten at holde tiden op mod.
  const events = BEHIND.filter((e) => !(e.km === 40 && e.params?.group_id === "peloton-0"))
    .map((e) => (e.type === "peloton_splits" ? { ...e, params: { ...e.params, exact_time: 3500 } } : e));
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

test("en gruppe bagved retter kun uret, når dens afstand er målt både lige før og lige efter stedet", () => {
  // Fronten er ved km 40 (3600) og km 60 (5400). Feltet bliver delt ved km 50 kl. 4900, altså efter flad vej og en stigning.
  const front = (km: number): V6ClockEvent => ({ km, type: "gap_update", params: { group_id: "breakaway-0", gap_seconds: 0, exact_km: km, exact_time: km * 90 } });
  const field = (km: number, gap: number): V6ClockEvent => ({ km, type: "gap_update", params: { group_id: "peloton-0", gap_seconds: gap, exact_km: km, exact_time: km * 90 + gap } });
  const split: V6ClockEvent = { km: 60, type: "peloton_splits", params: { group_id: "gruppetto-1000", source_group_id: "peloton-0", rider_ids: ["p1", "p2"], cause: "climb_deficit", gap_seconds: 40, exact_km: 50, exact_time: 4900 } };
  const clock = (measured: V6ClockEvent[], after: V6ClockEvent[]) => clockOf([...BEHIND.slice(0, 2), front(20), ...measured, front(40), split, front(60), ...after, BEHIND[BEHIND.length - 1]]).clock;
  assert.equal(clock([field(40, 120)], [field(60, 120)]).timeAt(50), 4780, "to minutter efter ved begge målinger, så fronten var der to minutter før");
  // Målt sidste gang ved km 20 og først igen ved km 80: hvor langt feltet er efter ved km 50, er et gæt over tres kilometer.
  const guess = clock([field(20, 60)], [front(80), field(80, 600)]);
  assert.equal(guess.timeAt(50), 4500);
  assert.equal(Math.round(at(guess, 4900).get("gruppetto-1000")?.km ?? 0), 50, "gruppen selv følger stadig loggens tid");
});

test("en angriber, hans gamle udbrud har passeret, fører ikke, når feltet henter ham", () => {
  // b1 kører fra udbruddet ved km 41 og fører ved km 42. Ved km 52 henter feltet ham, og ved km 60 fører udbruddet igen.
  const gap = (km: number, group_id: string, gap_seconds: number): V6ClockEvent => ({ km, type: "gap_update", params: { group_id, gap_seconds, exact_km: km, exact_time: km * 90 + gap_seconds } });
  const caught = { group_id: "solo-4000", rider_ids: ["b1"], exact_km: 52, exact_time: 52 * 90 + 110 };
  const events = (into: string): V6ClockEvent[] => [
    ...BEHIND.slice(0, 4),
    { km: 42, type: "finale_attack", params: { group_id: "solo-4000", kind: "late_attack", rider_ids: ["b1"], gained_seconds: 16, exact_km: 41, exact_time: 41 * 90 } },
    gap(42, "breakaway-0", 16), gap(42, "peloton-0", 136),
    { km: 52, type: "breakaway_caught", params: { ...caught, chase_group_id: into } },
    { km: 52, type: "group_merged", params: { ...caught, into_group_id: into } },
    gap(60, "peloton-0", 106), BEHIND[BEHIND.length - 1],
  ];
  const { clock } = clockOf(events("peloton-0"));
  assert.equal(at(clock, 42 * 90).get("solo-4000")?.front, true);
  assert.equal(clock.timeAt(52), 52 * 90, "feltets tid er ikke frontens");
  const now = at(clock, caught.exact_time);
  assert.deepEqual([...now.keys()], ["breakaway-0", "peloton-0"]);
  assert.equal(now.get("breakaway-0")?.front, true);
  // Udbruddet er på vej tilbage fra 16 sekunder ved km 42 til 0 ved km 60, så feltets 110 er 104 til det.
  assert.deepEqual([Math.round((now.get("peloton-0")?.km ?? 0) * 100) / 100, Math.round(now.get("peloton-0")?.gapS ?? 0)], [52, 104]);
  // Henter hans eget udbrud ham, er det forrest, og så er tiden også frontens.
  assert.equal(clockOf(events("breakaway-0")).clock.timeAt(52), caught.exact_time);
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

/** Feltet, en gruppe bag det og et udbrud. På km 60 samler loggen dem alle i en kæde: gruppen op i feltet, feltet op i udbruddet. */
const CHAIN: V6ClockEvent[] = [
  { km: 0, type: "stage_start", params: { field_count: 12, distance_km: 100, profile_type: "flat", exact_km: 0, exact_time: 0 } },
  { km: 10, type: "breakaway_formed", params: { group_id: "breakaway-0", rider_ids: ["b1", "b2"], exact_km: 10, exact_time: 900 } },
  { km: 40, type: "peloton_splits", params: { group_id: "gruppetto-1000", source_group_id: "peloton-0", rider_ids: ["p1", "p2"], cause: "wprime_depleted", gap_seconds: 60, exact_km: 30, exact_time: 2790 } },
  { km: 40, type: "gap_update", params: { group_id: "breakaway-0", gap_seconds: 0, exact_km: 40, exact_time: 3600 } },
  { km: 40, type: "gap_update", params: { group_id: "peloton-0", gap_seconds: 90, exact_km: 40, exact_time: 3690 } },
  { km: 40, type: "gap_update", params: { group_id: "gruppetto-1000", gap_seconds: 150, exact_km: 40, exact_time: 3750 } },
  { km: 60, type: "group_merged", params: { group_id: "gruppetto-1000", into_group_id: "peloton-0", rider_ids: ["p1", "p2"], exact_km: 60, exact_time: 5410 } },
  { km: 60, type: "group_merged", params: { group_id: "peloton-0", into_group_id: "breakaway-0", rider_ids: [], exact_km: 60, exact_time: 5400 } },
  { km: 100, type: "gap_update", params: { group_id: "breakaway-0", gap_seconds: 0, exact_km: 100, exact_time: 9000 } },
  { km: 100, type: "finish", params: { exact_km: 100, exact_time: 9000 } },
];

test("samler loggen flere grupper i en kæde på samme sted, kører alle videre i den gruppe, der lever", () => {
  const { clock } = clockOf(CHAIN);
  assert.deepEqual([...at(clock, 5390, ["p1", "p2"]).keys()].sort(), ["breakaway-0", "gruppetto-1000", "peloton-0"], "hver for sig før samlingen");
  for (const time of [5411, 5700, 7200, 8900]) {
    const groups = at(clock, time, ["p1", "p2"]);
    assert.deepEqual([...groups.keys()], ["breakaway-0"], `kl. ${time}`);
    assert.deepEqual([groups.get("breakaway-0")?.size, groups.get("breakaway-0")?.gapS, groups.get("breakaway-0")?.mine], [12, 0, ["p1", "p2"]]);
  }
});

test("en gruppe, der ikke findes mere, vågner ikke op, når loggen lader en rytter køre op til den", () => {
  // Feltet er gået op i udbruddet på km 60. På km 70 siger loggen, at en rytter bagfra når op til feltet.
  const events = CHAIN.flatMap((e): V6ClockEvent[] => (e.type === "peloton_splits"
    ? [e, { km: 40, type: "peloton_splits", params: { group_id: "solo-1001", source_group_id: "gruppetto-1000", rider_ids: ["p3"], cause: "wprime_depleted", gap_seconds: 100, exact_km: 35, exact_time: 3400 } }]
    : e.type === "gap_update" && e.params?.group_id === "gruppetto-1000" ? [e, { km: 40, type: "gap_update", params: { group_id: "solo-1001", gap_seconds: 300, exact_km: 40, exact_time: 3900 } }]
      : e.km === 60 && e.params?.group_id === "peloton-0" ? [e, { km: 70, type: "group_merged", params: { group_id: "solo-1001", into_group_id: "peloton-0", rider_ids: ["p3"], exact_km: 70, exact_time: 6500 } }] : [e]));
  const { clock } = clockOf(events);
  assert.deepEqual([...at(clock, 6000, ["p3"]).keys()].sort(), ["breakaway-0", "solo-1001"]);
  for (const time of [6501, 7000, 8900]) {
    const groups = at(clock, time, ["p3"]);
    assert.deepEqual([...groups.keys()], ["breakaway-0"], `kl. ${time}`);
    assert.deepEqual([groups.get("breakaway-0")?.size, groups.get("breakaway-0")?.mine], [12, ["p3"]]);
  }
});

test("er loggens tid for et split før gruppens egen passage af et tidligere sted, er den ukendt", () => {
  // Feltet bliver målt på km 40 kl. 3720. Rytterne kan ikke være sat af på km 50 kl. 3600.
  const impossible = BEHIND.map((e) => (e.type === "peloton_splits" ? { ...e, params: { ...e.params, exact_time: 3600 } } : e));
  const { clock } = clockOf(impossible);
  assert.equal(clock.isPossible(50, 3600), false);
  assert.equal(clockOf(BEHIND).clock.isPossible(50, 4622), true);
  for (const time of [3601, 3800, 4200, 4600]) assert.ok(!at(clock, time).has("gruppetto-1000"), `ikke sat af endnu kl. ${time}`);
  // Feltet er på km 50 to minutter efter fronten, og derfra er gruppen bag feltet, aldrig foran.
  for (const time of [4640, 4900, 5300, 5700]) {
    const groups = at(clock, time);
    assert.equal(groups.get("gruppetto-1000")?.size, 2, `sat af kl. ${time}`);
    assert.ok((groups.get("gruppetto-1000")?.gapS as number) >= (groups.get("peloton-0")?.gapS as number) - 0.01, `bag feltet kl. ${time}`);
  }
  const field = (clock: Parameters<typeof at>[0], time: number) => at(clock, time).get("peloton-0")?.gapS;
  assert.ok(Math.abs((field(clock, 4300) as number) - 120) < 0.5, "feltets egen afstand bliver ikke ændret af en umulig tid");
});

test("er loggens tid for en samling efter gruppens egen passage af et senere sted, er den ukendt", () => {
  // Gruppen bliver hentet på km 45, men feltet er selv målt på km 60 kl. 5520. Kl. 6000 er for sent.
  const events = BEHIND.flatMap((e): V6ClockEvent[] => (e.km === 60 && e.params?.group_id === "gruppetto-1000" && e.type === "gap_update"
    ? [] : e.type === "peloton_splits" ? [{ ...e, km: 44, params: { ...e.params, exact_km: 42, exact_time: 3900 } },
      { km: 45, type: "group_merged", params: { group_id: "gruppetto-1000", into_group_id: "peloton-0", rider_ids: ["p1", "p2"], exact_km: 45, exact_time: 6000 } }] : [e]));
  const { clock } = clockOf(events);
  assert.equal(clock.isPossible(45, 6000), false);
  assert.equal(clock.isPossible(42, 3900), true);
  assert.ok(!at(clock, 4400).has("gruppetto-1000"), "samlet, da feltet kom til km 45");
  assert.equal(at(clock, 4400).get("peloton-0")?.size, 18);
});

test("en rest uden navn bliver ikke tilbage i en gruppe, loggen har samlet med en anden", () => {
  // Loggen nævner syv af feltets otte ryttere i samlingen. Historien lader derfor feltet leve videre med én.
  const partial = CHAIN.map((e) => (e.type === "group_merged" && e.params?.group_id === "peloton-0"
    ? { ...e, params: { ...e.params, rider_ids: ["p3", "p4", "p5", "p6", "p7", "p8", "p9"] } } : e));
  const { story, clock } = clockOf(partial);
  assert.equal(story.group_spans?.find((s) => s.group_id === "peloton-0")?.to_km, null, "historien slutter ikke feltet");
  for (const time of [5411, 7200, 8900]) {
    const groups = at(clock, time);
    assert.deepEqual([...groups.keys()], ["breakaway-0"], `kl. ${time}`);
    assert.equal(groups.get("breakaway-0")?.size, 12);
  }
  // Måler loggen feltet igen, findes det stadig.
  const measuredAgain = partial.flatMap((e): V6ClockEvent[] => (e.km === 100 && e.type === "gap_update"
    ? [{ km: 80, type: "gap_update", params: { group_id: "breakaway-0", gap_seconds: 0, exact_km: 80, exact_time: 7200 } },
      { km: 80, type: "gap_update", params: { group_id: "peloton-0", gap_seconds: 30, exact_km: 80, exact_time: 7230 } }, e] : [e]));
  assert.ok(at(clockOf(measuredAgain).clock, 7100).has("peloton-0"));
});

test("et udbrud kører fra den gruppe, rytterne sad i, og flytter ikke feltet", () => {
  // Gruppen fem minutter bag feltet sender p1 af sted på km 50. Loggen nævner ingen kilde, og historien gætter på feltet.
  const events = BEHIND.flatMap((e): V6ClockEvent[] => (e.type === "peloton_splits" ? [
    { km: 40, type: "peloton_splits", params: { group_id: "gruppetto-1000", source_group_id: "peloton-0", rider_ids: ["p1", "p2"], cause: "wprime_depleted", gap_seconds: 300, exact_km: 30, exact_time: 2790 } },
    { km: 40, type: "gap_update", params: { group_id: "gruppetto-1000", gap_seconds: 420, exact_km: 40, exact_time: 4020 } },
    { km: 50, type: "breakaway_formed", params: { group_id: "breakaway-5000", rider_ids: ["p1"], exact_km: 50, exact_time: 4930 } },
  ] : e.km === 60 && e.params?.group_id === "gruppetto-1000" ? [{ ...e, params: { ...e.params, gap_seconds: 440, exact_time: 5840 } }] : [e]));
  const { story, clock } = clockOf(events);
  assert.equal(story.group_spans?.find((s) => s.group_id === "breakaway-5000")?.source_group_id, "peloton-0", "historiens gæt");
  assert.equal(clock.timeAt(50), 4500, "fronten er på stedet, da målingerne siger det");
  for (const time of [4400, 4620, 4800, 5100, 5300]) {
    assert.ok(Math.abs((at(clock, time).get("peloton-0")?.gapS as number) - 120) < 0.5, `feltet er to minutter efter kl. ${time}`);
  }
});

test("uden en brugbar tid begynder gruppen, når den gruppe, loggen siger den blev sat fra, er på stedet", () => {
  // Historien har p1 i udbruddet, men loggen siger, at han blev sat af feltet. Tiden er umulig (feltet var på km 40 kl. 3720).
  const events = BEHIND.map((e) => (e.type === "breakaway_formed" ? { ...e, params: { ...e.params, rider_ids: ["b1", "b2", "p1"] } }
    : e.type === "peloton_splits" ? { ...e, params: { ...e.params, exact_time: 3600 } } : e));
  const { clock } = clockOf(events);
  assert.ok(!at(clock, 4560).has("gruppetto-1000"), "feltet er først på km 50 kl. 4620");
  const groups = at(clock, 4640);
  assert.equal(groups.get("gruppetto-1000")?.size, 2);
  assert.ok((groups.get("gruppetto-1000")?.gapS as number) >= (groups.get("peloton-0")?.gapS as number) - 0.01);
});

test("modsiger to af gruppens egne tider hinanden, gælder den første på ruten", () => {
  // Feltet deles på km 50 kl. 4622. Så kan det ikke deles på km 52 kl. 4560.
  const events = BEHIND.flatMap((e): V6ClockEvent[] => (e.type === "peloton_splits"
    ? [{ ...e, params: { ...e.params, group_id: "gruppetto-1001", rider_ids: ["p3"], exact_km: 52, exact_time: 4560 } }, e] : [e]));
  const { clock } = clockOf(events);
  assert.equal(clock.isPossible(50, 4622), true);
  assert.equal(clock.isPossible(52, 4560), false);
  assert.ok(!at(clock, 4700).has("gruppetto-1001"), "feltet er først på km 52 omkring kl. 4800");
  assert.equal(at(clock, 4820).get("gruppetto-1001")?.size, 1);
  // Ti meter er et par sekunder på en stejl vej: det er afrunding, ikke en modsigelse.
  const close = clockOf(events.map((e) => (e.params?.group_id === "gruppetto-1001" ? { ...e, params: { ...e.params, exact_km: 50.01, exact_time: 4620 } } : e))).clock;
  assert.equal(close.isPossible(50.01, 4620), true);
});

test("en gruppe, der er sat, må gerne nå stedet, efter at gruppen foran er målt længere fremme", () => {
  // Delingen er stemplet ved målingen: tiden er gruppens egen ankomst til km 60, og feltet er da nået til km 61.
  const events = BEHIND.flatMap((e): V6ClockEvent[] => (e.type === "peloton_splits"
    ? [{ ...e, params: { ...e.params, exact_km: 60, exact_time: 5700 } }]
    : e.params?.group_id === "gruppetto-1000" ? [{ ...e, params: { ...e.params, gap_seconds: 300, exact_time: 5700 } }]
      : e.km === 100 && e.params?.group_id === "peloton-0" ? [{ km: 61, type: "gap_update", params: { group_id: "peloton-0", gap_seconds: 120, exact_km: 61, exact_time: 5610 } }, e] : [e]));
  const { clock } = clockOf(events);
  assert.equal(clock.isPossible(60, 5700), true);
});

test("kan gruppen ikke nå stedet til loggens tid, er tiden ukendt, og fronten flytter sig ikke", () => {
  // Feltet er på km 40 kl. 3720. Fem kilometer på firs sekunder er over 200 km/t.
  const events = BEHIND.map((e) => (e.type === "peloton_splits" ? { ...e, params: { ...e.params, exact_km: 45, exact_time: 3800 } } : e));
  const { clock } = clockOf(events);
  assert.equal(clock.isPossible(45, 3800), false);
  assert.equal(clock.timeAt(45), 4050);
  assert.ok(!at(clock, 4100).has("gruppetto-1000"));
  // Ned ad bakke går det hurtigt, men ikke umuligt: fem kilometer på fire minutter er 75 km/t.
  const fast = clockOf(events.map((e) => (e.type === "peloton_splits" ? { ...e, params: { ...e.params, exact_time: 3960 } } : e))).clock;
  assert.equal(fast.isPossible(45, 3960), true);
});

test("tiden på målstregen er facit: en samling lige før kan ikke være senere", () => {
  // Feltet er i mål kl. 9090. Så har det ikke hentet gruppen på km 99 kl. 9300.
  const events = BEHIND.flatMap((e): V6ClockEvent[] => (e.km === 100 && e.type === "gap_update" ? [
    { km: 99, type: "group_merged", params: { group_id: "gruppetto-1000", into_group_id: "peloton-0", rider_ids: ["p1", "p2"], exact_km: 99, exact_time: 9300 } },
    { km: 100, type: "group_merged", params: { group_id: "peloton-0", into_group_id: "finale-tier-1", rider_ids: ["p1", "p2", "p3"], exact_km: 100, exact_time: 9090 } },
  ] : [e]));
  const { clock } = clockOf(events);
  assert.equal(clock.isPossible(99, 9300), false);
  assert.equal(clock.isPossible(100, 9090), true);
  assert.equal(clockOf(events.map((e) => (e.km === 99 ? { ...e, params: { ...e.params, exact_time: 9010 } } : e))).clock.isPossible(99, 9010), true);
});

/** Fronten kører en kilometer på 90 sekunder. */
const gap = (km: number, group_id: string, gap_seconds: number): V6ClockEvent => ({ km, type: "gap_update", params: { group_id, gap_seconds, exact_km: km, exact_time: km * 90 + gap_seconds } });
const FINISH = BEHIND[BEHIND.length - 1];

/** Feltet henter udbruddet ved km 70, og rytter p9 kører væk fra feltet ved km 90. */
const caughtAt70 = (exact_time: number, ...between: V6ClockEvent[]): V6ClockEvent[] => {
  const caught = { group_id: "breakaway-0", rider_ids: ["b1", "b2"], exact_km: 70, exact_time };
  return [
    ...BEHIND.slice(0, 8), { km: 70, type: "breakaway_caught", params: { ...caught, chase_group_id: "peloton-0" } },
    { km: 70, type: "group_merged", params: { ...caught, into_group_id: "peloton-0" } }, ...between,
    { km: 95, type: "finale_attack", params: { kind: "late_attack", group_id: "solo-1", source_group_id: "peloton-0", rider_ids: ["p9"], exact_km: 90, exact_time: 8130 } }, FINISH,
  ];
};

test("har feltet hentet udbruddet, er det feltet, der fører, og den næste, der kører væk, kører fra fronten", () => {
  const { clock } = clockOf(caughtAt70(6300));
  assert.equal(clock.timeAt(90), 8130, "angrebet sker forrest, så dets tid er frontens");
});

test("en samling i front er selve fronten, også når loggens tid er få sekunder fra urets", () => {
  // Fire sekunder retter ikke uret. Afstandene er stadig til fronten og ikke til et sted fire sekunder bag den.
  const { clock } = clockOf(caughtAt70(6304, gap(75, "peloton-0", 0), gap(75, "gruppetto-1000", 160)));
  assert.equal(clock.timeAt(70), 6300);
  assert.ok(Math.abs((at(clock, 6305).get("gruppetto-1000")?.gapS ?? 0) - 160) < 0.5);
});

test("den, der kører væk forrest, fører med det samme", () => {
  // Loggens tid er fire sekunder efter urets, og ingen af de to grupper bliver målt igen.
  const { clock } = clockOf([
    BEHIND[0], gap(40, "peloton-0", 0),
    { km: 95, type: "finale_attack", params: { kind: "late_attack", group_id: "solo-1", source_group_id: "peloton-0", rider_ids: ["p9"], exact_km: 90, exact_time: 8104 } },
    FINISH,
  ]);
  const [first, second] = clock.groupsAt(8105, cast());
  assert.deepEqual([first.groupId, first.front, first.gapS, second.groupId, second.front], ["solo-1", true, 0, "peloton-0", false]);
});

test("deles den forreste gruppe, fører den del, der er foran om lidt, også i det øjeblik, de skilles", () => {
  const dropped = Array.from({ length: 15 }, (_, i) => `p${i + 1}`);
  const { clock } = clockOf([
    BEHIND[0], gap(40, "peloton-0", 0),
    { km: 60, type: "peloton_splits", params: { group_id: "gruppetto-1000", source_group_id: "peloton-0", rider_ids: dropped, cause: "climb_deficit", gap_seconds: 40, exact_km: 50, exact_time: 4500 } },
    gap(60, "peloton-0", 0), gap(60, "gruppetto-1000", 40), FINISH,
  ]);
  assert.deepEqual(clock.groupsAt(4500, cast()).map((g) => [g.groupId, g.size, g.front]), [["peloton-0", 5, true], ["gruppetto-1000", 15, false]]);
});

test("er gruppen målt på stedet, gælder målingen, og ikke tiden for et split samme sted", () => {
  const { clock } = clockOf([
    ...BEHIND.slice(0, 4), gap(50, "breakaway-0", 0), gap(60, "breakaway-0", 0), gap(60, "peloton-0", 120),
    { km: 70, type: "peloton_splits", params: { group_id: "gruppetto-1000", source_group_id: "peloton-0", rider_ids: ["p1"], cause: "climb_deficit", gap_seconds: 40, exact_km: 60, exact_time: 5500 } }, FINISH,
  ]);
  assert.equal(Math.round(at(clock, 4560).get("peloton-0")?.gapS ?? 0), 120);
});

test("en gruppe kører hverken baglæns eller springer frem, når loggens målinger modsiger hinanden", () => {
  // Ti minutter efter ved km 40, men kun halvandet ved km 41: så skulle feltet være ved km 41, før det var ved km 40.
  const { clock } = clockOf([...BEHIND.slice(0, 2), gap(40, "breakaway-0", 0), gap(40, "peloton-0", 600), gap(41, "breakaway-0", 0), gap(41, "peloton-0", 90), FINISH]);
  const kmOf = (time: number) => at(clock, time).get("peloton-0")?.km ?? 0;
  for (let time = 3000; time < 5000; time += 5) {
    const ridden = kmOf(time) - kmOf(time - 5);
    assert.ok(ridden >= 0 && ridden < 1.1, `kl. ${time}: ${ridden} km på fem sekunder`);
  }
});
