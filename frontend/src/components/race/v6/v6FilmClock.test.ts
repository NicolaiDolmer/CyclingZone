// #6350 · Filmens ur og grupperne på samme tid.
import test from "node:test";
import assert from "node:assert/strict";
import { buildRaceStory } from "../../../../../backend/lib/raceStory.js";
import { FILM_7861_TIMELINE } from "../../../preview/raceFilm7861PreviewMock.ts";
import { asStory, type Cast, type RaceStory } from "../stagePageV2/raceStoryModel.ts";
import { groupAhead, v6FilmClock, type V6ClockEvent } from "./v6FilmClock.ts";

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

/** Hvor langt efter fronten gruppen var, da den selv kom til stedet. */
const behindAt = (clock: NonNullable<ReturnType<typeof v6FilmClock>>, id: string, km: number): number | null => {
  const front = clock.timeAt(km);
  for (let time = front; time < front + 3000; time += 0.5) if ((at(clock, time).get(id)?.km ?? 0) >= km - 1e-6) return Math.floor(time - front);
  return null;
};
/** Fronten kører en kilometer på 90 sekunder. */
const gap = (km: number, group_id: string, gap_seconds: number): V6ClockEvent => ({ km, type: "gap_update", params: { group_id, gap_seconds, exact_km: km, exact_time: km * 90 + gap_seconds } });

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
const FINISH = BEHIND[BEHIND.length - 1];

test("skriver loggen ikke gruppens afstand ved et målested, er den, som den blev skrevet sidst", () => {
  // Ved km 70 og 80 skriver loggen kun fronten: så har de andres afstand ikke ændret sig.
  const { clock } = clockOf([...BEHIND.slice(0, 8), gap(70, "breakaway-0", 0), gap(80, "breakaway-0", 0),
    gap(90, "breakaway-0", 0), gap(90, "peloton-0", 60), gap(90, "gruppetto-1000", 240), FINISH]);
  assert.deepEqual([60, 70, 80, 85, 90].map((km) => behindAt(clock, "peloton-0", km)), [120, 120, 120, 90, 60]);
  assert.deepEqual([60, 70, 80, 85, 90].map((km) => behindAt(clock, "gruppetto-1000", km)), [160, 160, 160, 200, 240]);
});

/** En gruppes ryttere i mål, så mange sekunder efter vinderen. */
const home = (group_id: string, into_group_id: string, rider_ids: string[], after: number): V6ClockEvent => ({ km: 100, type: "group_merged", params: { group_id, into_group_id, rider_ids, exact_km: 100, exact_time: 9000 + after } });
/** Feltet er 120 sekunder efter ved km 60. Ved km 80 når det op til en forfølger, der er 10 sekunder efter. Loggen nævner ikke alle i feltet. */
const REACHED: V6ClockEvent[] = [...BEHIND.slice(0, 4),
  { km: 60, type: "peloton_splits", params: { group_id: "chase-1500", source_group_id: "peloton-0", rider_ids: ["p9"], gap_seconds: -20, exact_km: 55, exact_time: 5070 } },
  gap(60, "breakaway-0", 0), gap(60, "chase-1500", 100), gap(60, "peloton-0", 120),
  { km: 80, type: "group_merged", params: { group_id: "peloton-0", into_group_id: "chase-1500", rider_ids: ["p1", "p2", "p3"], exact_km: 80, exact_time: 7210 } },
  gap(80, "breakaway-0", 0), gap(80, "chase-1500", 10)];

test("går en gruppe op i en anden ved et målested, er de lige langt efter fronten dér", () => {
  const { clock } = clockOf([...REACHED, FINISH]);
  assert.deepEqual([60, 70, 79].map((km) => behindAt(clock, "peloton-0", km)), [120, 65, 15]);
});

test("måler loggen en gruppe, der er gået op i en anden, er det igen dens egen afstand", () => {
  // Resten af feltet kommer i mål fire minutter efter. Fra km 80 taber den tid hele vejen, for loggen har ikke målt den imens.
  const finish = [home("chase-1500", "finale-tier-1", ["p1", "p2", "p3", "p9"], 10), home("peloton-0", "finale-tier-2", ["p4", "p5"], 240), FINISH];
  assert.deepEqual([80, 90].map((km) => behindAt(clockOf([...REACHED, ...finish]).clock, "peloton-0", km)), [10, 125]);
  // Målt ved km 85: så er den 50 sekunder efter, også ved km 90, hvor loggen kun skriver de andre.
  const { clock } = clockOf([...REACHED, gap(85, "breakaway-0", 0), gap(85, "peloton-0", 50), gap(90, "breakaway-0", 0), gap(90, "chase-1500", 5), ...finish]);
  assert.deepEqual([85, 90, 95].map((km) => behindAt(clock, "peloton-0", km)), [50, 50, 145]);
});

test("den første af gruppens ryttere i mål er gruppens ankomst", () => {
  // Feltet kommer i mål i to klumper: ét minut og fire minutter efter vinderen. Undervejs er det ét felt.
  const { clock } = clockOf([...BEHIND.slice(0, 8), home("peloton-0", "finale-tier-1", ["p3"], 60), home("peloton-0", "finale-tier-2", ["p4", "p5"], 240), FINISH]);
  assert.deepEqual([60, 80].map((km) => behindAt(clock, "peloton-0", km)), [120, 90]);
});

test("et målested er også en måling, når loggen slet ingen afstand skriver der", () => {
  const top: V6ClockEvent = { km: 50, type: "kom_passage", params: { name: "Col", category: "3", top: [{ rider_id: "b1", points: 2 }], exact_km: 50 } };
  const { clock } = clockOf([...BEHIND.slice(0, 4), top, gap(60, "breakaway-0", 0), gap(60, "peloton-0", 240), FINISH]);
  assert.deepEqual([40, 50, 55, 60].map((km) => behindAt(clock, "peloton-0", km)), [120, 120, 180, 240]);
});

test("en top midt i en brostensvej er ikke et målested: den, der lige er sat, står ikke på nul", () => {
  // Motoren regner vejen fra km 40 til 60 under ét og skriver derfor først splittet ved km 60. Toppen er ved km 50.
  const top: V6ClockEvent = { km: 50, type: "kom_passage", params: { name: "Col", category: "3", top: [{ rider_id: "b1", points: 2 }], exact_km: 50 } };
  const lost: V6ClockEvent = { km: 60, type: "peloton_splits", params: { group_id: "gruppetto-1000", source_group_id: "peloton-0", rider_ids: ["p1", "p2"], cause: "cobbles_sector", gap_seconds: 105, exact_km: 45, exact_time: 45 * 90 + 135 } };
  const { clock } = clockOf([...BEHIND.slice(0, 4), top, lost, gap(60, "breakaway-0", 0), gap(60, "peloton-0", 180), gap(60, "gruppetto-1000", 285), FINISH]);
  assert.deepEqual([45, 50, 55, 60].map((km) => behindAt(clock, "gruppetto-1000", km)), [135, 185, 235, 285]);
  assert.deepEqual([40, 50, 55, 60].map((km) => behindAt(clock, "peloton-0", km)), [120, 150, 165, 180]);
});

test("får et nyt udbrud samme forspring som det forrige, står feltet ikke pludselig på nul", () => {
  // Feltet henter udbruddet ved km 48 og fører ved km 50. Ved km 60 er det igen 120 sekunder efter: det samme som sidst, så loggen tier.
  const caught = { group_id: "breakaway-0", rider_ids: ["b1", "b2"], exact_km: 48, exact_time: 48 * 90 };
  const { story, clock } = clockOf([...BEHIND.slice(0, 4),
    { km: 50, type: "breakaway_caught", params: { ...caught, chase_group_id: "peloton-0" } }, { km: 50, type: "group_merged", params: { ...caught, into_group_id: "peloton-0" } },
    { km: 50, type: "gap_update", params: { group_id: "breakaway-0", chase_group_id: "peloton-0", gap_seconds: 0, separation_seconds: 0, exact_km: 50 } },
    { km: 55, type: "breakaway_formed", params: { group_id: "breakaway-1", rider_ids: ["b3", "b4"], exact_km: 55, exact_time: 4950 } },
    gap(60, "breakaway-1", 0), gap(80, "breakaway-1", 0), gap(80, "peloton-0", 200), FINISH]);
  assert.equal(story.snapshots.find((s) => s.km === 60)?.groups.find((g) => g.group_id === "peloton-0")?.gap_s, 0, "historien gætter på nul");
  assert.equal(at(clock, 4500).get("peloton-0")?.front, true, "feltet fører, da det henter udbruddet");
  assert.deepEqual([55, 60, 70, 80].map((km) => behindAt(clock, "peloton-0", km)), [0, 120, 160, 200]);
  assert.equal(at(clock, 5400).get("breakaway-1")?.front, true);
});

test("den gruppe, der førte, fører stadig, når loggen tier, også når en anden er skrevet tættere på", () => {
  // Feltet blev sidst skrevet 120 sekunder efter. Ved km 50 henter det udbruddet og fører; fronten skriver loggen aldrig.
  const caught = { group_id: "breakaway-0", rider_ids: ["b1", "b2"], exact_km: 50, exact_time: 4500 };
  const split = (km: number, group_id: string, source_group_id: string, rider_ids: string[], exact_km: number, behind: number): V6ClockEvent => ({
    km, type: "peloton_splits", params: { group_id, source_group_id, rider_ids, cause: "climb_deficit", gap_seconds: 40, exact_km, exact_time: exact_km * 90 + behind } });
  const { clock } = clockOf([...BEHIND.slice(0, 2), split(40, "gruppetto-1000", "peloton-0", ["p1", "p2"], 30, 80), gap(40, "breakaway-0", 0), gap(40, "peloton-0", 120), gap(40, "gruppetto-1000", 160),
    { km: 50, type: "breakaway_caught", params: { ...caught, chase_group_id: "peloton-0" } }, { km: 50, type: "group_merged", params: { ...caught, into_group_id: "peloton-0" } },
    gap(60, "gruppetto-1000", 40), split(70, "solo-3000", "gruppetto-1000", ["p2"], 65, 40), gap(70, "solo-3000", 300), gap(90, "gruppetto-1000", 100), FINISH]);
  for (const km of [50, 60, 70, 80, 90]) assert.equal(at(clock, clock.timeAt(km)).get("peloton-0")?.front, true, `feltet fører ved km ${km}`);
  assert.deepEqual([60, 70, 80, 90].map((km) => behindAt(clock, "gruppetto-1000", km)), [40, 40, 70, 100]);
});

test("en samling ti meter efter et målested ændrer ikke gruppens afstand på målestedet", () => {
  const lost = { group_id: "gruppetto-1000", rider_ids: ["p1", "p2"] };
  const { clock } = clockOf([...BEHIND.slice(0, 2),
    { km: 40, type: "peloton_splits", params: { ...lost, source_group_id: "peloton-0", cause: "climb_deficit", gap_seconds: 40, exact_km: 30, exact_time: 30 * 90 + 80 } },
    gap(40, "breakaway-0", 0), gap(40, "peloton-0", 120), gap(40, "gruppetto-1000", 160), gap(60, "peloton-0", 160),
    { km: 60.01, type: "group_merged", params: { ...lost, into_group_id: "peloton-0", exact_km: 60.01, exact_time: 60.01 * 90 + 160 } }, FINISH]);
  assert.deepEqual([40, 50, 59].map((km) => behindAt(clock, "gruppetto-1000", km)), [160, 160, 160]);
});

test("loggens måling i mål gælder, både som afstand og som grupper efter ankomst", () => {
  // Ved km 80 er feltet stadig to minutter efter. I mål er det fem.
  const results = ["b1", "b2", "p1", "p2"].map((rider_id, i) => ({ rider_id, rank: i + 1, gap_s: i < 2 ? 0 : 300 }));
  const behind = (events: V6ClockEvent[]) => {
    const { story, clock } = clockOf([...BEHIND.slice(0, 4), gap(80, "breakaway-0", 0), ...events, FINISH], results);
    assert.deepEqual(story.snapshots.filter((s) => s.km === 99.99).map((s) => s.groups.find((g) => g.group_id === "peloton-0")?.gap_source), ["carried"], "historien har kun båret afstanden dertil");
    return [60, 80, 90].map((km) => behindAt(clock, "peloton-0", km));
  };
  assert.deepEqual(behind([gap(100, "peloton-0", 300)]), [120, 120, 210]);
  // Motoren deler grupperne efter ankomst på stregen. Den første af feltets ryttere er feltets ankomst.
  const tier = (id: string, rider: string, time: number): V6ClockEvent => ({ km: 100, type: "group_merged", params: { group_id: "peloton-0", into_group_id: id, rider_ids: [rider], exact_km: 100, exact_time: time } });
  assert.deepEqual(behind([tier("finale-tier-2", "p2", 9420), tier("finale-tier-1", "p1", 9300)]), [120, 120, 210]);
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

test("den sene halvdel af et split er lige så langt efter i mål som resten af gruppen", () => {
  // p5 og p6 bliver sat ved km 85, p8 ved km 90. I mål skriver loggen kun gruppens eget navn, fem minutter efter vinderen.
  const split = (rider_ids: string[], exact_km: number, more = {}): V6ClockEvent => ({ km: 100, type: "peloton_splits", params: { group_id: "gruppetto-2000", source_group_id: "peloton-0", rider_ids, cause: "climb_deficit", gap_seconds: 180, exact_km, ...more } });
  const results = [["b1", 0], ["b2", 0], ["p1", 120], ["p2", 120], ["p5", 300], ["p6", 300], ["p8", 300]].map(([rider_id, gap_s], i) => ({ rider_id: String(rider_id), rank: i + 1, gap_s: Number(gap_s) }));
  const { clock } = clockOf([...BEHIND.slice(0, 7), gap(80, "breakaway-0", 0), gap(80, "peloton-0", 120), split(["p5", "p6"], 85), split(["p8"], 90, { joined_late: true, own_line: true }),
    gap(100, "peloton-0", 120), gap(100, "gruppetto-2000", 300), FINISH], results);
  assert.deepEqual([90, 95, 98].map((km) => behindAt(clock, "gruppetto-2000-late", km)), [120, 210, 264]);
  assert.equal(at(clock, clock.timeAt(98)).get("gruppetto-2000-late")?.unmeasured, false);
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
  // Loggens tid er to sekunder efter urets. Så lidt retter det ikke, og gruppen er 20 meter længere fremme.
  assert.ok(Math.abs((groups.get("gruppetto-1000")?.km ?? 0) - 50) < 0.03);
  assert.deepEqual([groups.get("gruppetto-1000")?.size, groups.get("gruppetto-1000")?.mine], [2, ["p1"]]);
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
  // Udbruddet kørte fra feltet på km 10, og på km 60 er feltet 120 sekunder efter. Jævnt imellem er det 96 på km 50.
  assert.deepEqual([4400, 4501, 4595, 4597].map((time) => at(clock, time).get("gruppetto-1000")?.size), [undefined, undefined, undefined, 2]);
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

test("en gruppe bagved retter uret og ikke sin egen afstand, når den er kendt på begge sider af stedet", () => {
  // Fronten er ved km 40 (3600) og km 60 (5400). Feltet bliver delt ved km 50 kl. 4900, altså efter flad vej og en stigning.
  const split = (source_group_id: string, exact_km: number, exact_time: number): V6ClockEvent => ({ km: 60, type: "peloton_splits", params: { group_id: "gruppetto-2000", source_group_id, rider_ids: ["p5", "p6"], cause: "climb_deficit", gap_seconds: 40, exact_km, exact_time } });
  const clock = (...events: V6ClockEvent[]) => clockOf([...BEHIND.slice(0, 2), gap(20, "breakaway-0", 0), ...events, FINISH]).clock;
  const measured = clock(gap(40, "breakaway-0", 0), gap(40, "peloton-0", 120), split("peloton-0", 50, 4900), gap(60, "breakaway-0", 0), gap(60, "peloton-0", 140), gap(60, "gruppetto-2000", 160));
  assert.equal(measured.timeAt(50), 4770, "120 sekunder efter ved km 40 og 140 ved km 60, så fronten var der 130 sekunder før");
  assert.equal(behindAt(measured, "peloton-0", 50), 130);
  // Målt ved km 20, og ved km 40 og 60 har afstanden ikke ændret sig.
  const silent = clock(gap(20, "peloton-0", 60), gap(40, "breakaway-0", 0), split("peloton-0", 50, 4900), gap(60, "breakaway-0", 0), gap(60, "gruppetto-2000", 100));
  assert.equal(silent.timeAt(50), 4840);
  // Gruppen bliver sat ved km 45 og hentet ved km 55, før den bliver målt igen. Hvor langt efter den var ved km 50, ved ingen.
  const lost = { group_id: "gruppetto-1000", rider_ids: ["p1", "p2", "p5", "p6"] };
  const guess = clock(gap(40, "breakaway-0", 0), gap(40, "peloton-0", 120),
    { km: 60, type: "peloton_splits", params: { ...lost, source_group_id: "peloton-0", cause: "climb_deficit", gap_seconds: 40, exact_km: 45, exact_time: 45 * 90 + 120 } },
    split("gruppetto-1000", 50, 4900), { km: 60, type: "group_merged", params: { ...lost, rider_ids: ["p1", "p2"], into_group_id: "peloton-0", exact_km: 55, exact_time: 55 * 90 + 120 } },
    gap(60, "breakaway-0", 0), gap(60, "gruppetto-2000", 500));
  assert.equal(guess.timeAt(50), 4500);
  assert.equal(Math.round(at(guess, 4900).get("gruppetto-2000")?.km ?? 0), 50, "gruppen selv følger stadig loggens tid");
});

test("passer loggens tid med uret, bliver stedet ved med at passe, når en senere hændelse retter uret", () => {
  // Udbruddet kører væk ved km 10 kl. 900, som uret siger. Ved km 30 bliver b2 sat 100 sekunder senere, end uret siger.
  const { clock } = clockOf([...BEHIND.slice(0, 2),
    { km: 40, type: "peloton_splits", params: { group_id: "solo-1000", source_group_id: "breakaway-0", rider_ids: ["b2"], cause: "climb_deficit", gap_seconds: 60, exact_km: 30, exact_time: 2800 } },
    gap(40, "breakaway-0", 0), gap(40, "peloton-0", 120), gap(40, "solo-1000", 60), FINISH]);
  assert.equal(clock.timeAt(30), 2800);
  assert.equal(clock.timeAt(10), 900);
  assert.equal(at(clock, 900).get("breakaway-0")?.front, true);
});

test("skilles to grupper og samles igen mellem to målesteder, har den bagerste ingen afstand", () => {
  // Tre af udbruddets fire bliver sat ved km 45 og er tilbage ved km 55. Loggen måler ved km 40 og 60.
  const lost = { group_id: "chase-1", rider_ids: ["b2", "b3", "b4"] };
  const formed = { ...BEHIND[1], params: { ...BEHIND[1].params, rider_ids: ["b1", "b2", "b3", "b4"] } };
  const split = (km: number): V6ClockEvent => ({ km, type: "peloton_splits", params: { ...lost, source_group_id: "breakaway-0", cause: "climb_deficit", gap_seconds: 40, exact_km: 45, exact_time: 45 * 90 } });
  const back = { km: 55, type: "group_merged", params: { ...lost, into_group_id: "breakaway-0", exact_km: 55, exact_time: 55 * 90 } };
  const { clock } = clockOf([BEHIND[0], formed, gap(40, "breakaway-0", 0), gap(40, "peloton-0", 120), split(60), back, gap(60, "breakaway-0", 0), gap(60, "peloton-0", 140), FINISH]);
  const rows = (clock: Parameters<typeof at>[0], km: number) => clock.groupsAt(clock.timeAt(km), cast()).map((g) => [g.groupId, g.front, Boolean(g.unmeasured)]);
  for (const km of [45, 50, 54.9]) assert.deepEqual(rows(clock, km), [["breakaway-0", true, false], ["chase-1", false, true], ["peloton-0", false, false]], `km ${km}`);
  assert.deepEqual(rows(clock, 56), [["breakaway-0", true, false], ["peloton-0", false, false]]);
  // Måler loggen gruppen undervejs, står tallet der.
  const timed = clockOf([BEHIND[0], formed, gap(40, "breakaway-0", 0), gap(40, "peloton-0", 120), split(50), gap(50, "chase-1", 30), back, gap(60, "breakaway-0", 0), gap(60, "peloton-0", 140), FINISH]).clock;
  assert.deepEqual(rows(timed, 48)[1], ["chase-1", false, false]);
  assert.equal(behindAt(timed, "chase-1", 50), 30);
});

test("hentes et udbrud, før loggen har målt det, er feltets afstand ukendt så længe", () => {
  const caught = { group_id: "breakaway-0", rider_ids: ["b1", "b2"], exact_km: 18, exact_time: 1620 };
  const { clock } = clockOf([...BEHIND.slice(0, 2), { km: 20, type: "breakaway_caught", params: { ...caught, chase_group_id: "peloton-0" } },
    { km: 20, type: "group_merged", params: { ...caught, into_group_id: "peloton-0" } }, gap(20, "breakaway-0", 0),
    { km: 30, type: "breakaway_formed", params: { group_id: "breakaway-1", rider_ids: ["b3", "b4"], exact_km: 30, exact_time: 2700 } }, gap(40, "peloton-0", 60), FINISH]);
  const field = (km: number) => { const g = at(clock, clock.timeAt(km)).get("peloton-0"); return [g?.front, Boolean(g?.unmeasured)]; };
  assert.deepEqual([9, 11, 15, 19, 35].map(field), [[true, false], [false, true], [false, true], [true, false], [false, false]]);
});

/** Rytteren angriber alene ved km 50 og styrter ved km 55. Motoren giver ham et nyt gruppenavn, som loggen ikke forklarer. */
const attackAndCrash = (rider: string, behind: number, measured: number): V6ClockEvent[] => [
  { km: measured, type: "finale_attack", params: { group_id: "solo-1000", rider_ids: [rider], exact_km: 50, exact_time: 4500 + behind } },
  { km: 55, type: "incident", params: { rider_id: rider, kind: "crash", outcome: "time_loss", time_loss_seconds: 40, exact_km: 55 } },
];

test("styrter en angriber, følger filmen ham over i den nye gruppe, når loggen måler den. Er det uvist, hvem det er, gættes der ikke", () => {
  // p1 angriber fra feltet, godt to minutter efter fronten, og styrter på nedkørslen. Ved km 60 skriver loggen en ny gruppe, solo-1001, uden navn.
  const attack = attackAndCrash("p1", 135, 60).map((e) => (e.type === "incident" ? { ...e, params: { ...e.params, cause: "descent" } } : e));
  const other: V6ClockEvent = { km: 57, type: "incident", params: { rider_id: "p9", kind: "crash", outcome: "time_loss", cause: "descent", exact_km: 57 } };
  const race = (...more: V6ClockEvent[]) => clockOf([...BEHIND.slice(0, 4), ...attack, ...more,
    gap(60, "breakaway-0", 0), gap(60, "peloton-0", 150), gap(60, "solo-1001", 200), gap(80, "breakaway-0", 0), gap(80, "peloton-0", 200), FINISH]).clock;
  const alone = race(), unsure = race(other);
  for (const clock of [alone, unsure]) {
    const before = at(clock, 52 * 90 + 140).get("solo-1000");
    assert.deepEqual([before?.front, before?.unmeasured, Math.round(before?.gapS ?? 0)], [false, false, 135], "før styrtet kører han foran feltet");
    for (const time of [60, 70, 90].map((km) => clock.timeAt(km) + 140)) {
      const groups = at(clock, time);
      assert.equal(groups.get("breakaway-0")?.front, true);
      assert.equal(groups.has("solo-1000"), false, "angrebet sluttede ved styrtet");
    }
  }
  const after = at(alone, alone.timeAt(70) + 140).get("solo-1001");
  assert.deepEqual([after?.front, after?.unmeasured, Math.round(after?.gapS ?? 0)], [false, false, 200]);
  assert.equal(at(unsure, unsure.timeAt(70) + 140).has("solo-1001"), false);
});

test("et uheld giver kun et nyt gruppenavn, når det koster tid, og rytteren kører alene", () => {
  // Feltet har hentet b1, så han er den eneste rytter dér, loggen har nævnt. p1 kører alene foran.
  const alone: V6ClockEvent = { ...BEHIND[1], params: { ...BEHIND[1].params, rider_ids: ["b1"] } };
  const race = (rider_id: string, outcome: string) => clockOf([BEHIND[0], alone, ...BEHIND.slice(2, 4), gap(45, "breakaway-0", 0), gap(45, "peloton-0", 100),
    { km: 48, type: "group_merged", params: { group_id: "breakaway-0", into_group_id: "peloton-0", rider_ids: ["b1"], exact_km: 48, exact_time: 48 * 90 + 100 } },
    { km: 60, type: "finale_attack", params: { group_id: "solo-1000", source_group_id: "peloton-0", rider_ids: ["p1"], exact_km: 50, exact_time: 4500 } },
    gap(60, "peloton-0", 30), { km: 65, type: "incident", params: { rider_id, kind: "crash", outcome, time_loss_seconds: 40, exact_km: 65 } }, gap(80, "peloton-0", 60), FINISH]).clock;
  const row = (clock: ReturnType<typeof race>, id: string) => { const g = at(clock, clock.timeAt(70)).get(id); return [g?.front, g?.unmeasured, Math.round(g?.gapS ?? 0)]; };
  assert.deepEqual([row(race("p1", "none"), "solo-1000"), row(race("p1", "none"), "peloton-0")], [[true, false, 0], [false, false, 44]], "uden tidstab fører han stadig");
  assert.deepEqual(row(race("p1", "time_loss"), "solo-1000"), [false, true, 0], "han havde en afstand før styrtet, men ikke efter");
  assert.deepEqual([row(race("b1", "time_loss"), "solo-1000"), row(race("b1", "time_loss"), "peloton-0")], [[true, false, 0], [false, false, 44]], "resten af feltet kører videre");
});

test("en gruppe, der blev sat og aldrig er målt, fører ikke og får intet tal", () => {
  // Feltet sætter p1 og p2 ved km 50. Loggen måler kun feltet ved km 60, og fronten skriver den ikke.
  const { clock } = clockOf([...BEHIND.slice(0, 5), gap(60, "peloton-0", 120), gap(80, "peloton-0", 200), FINISH]);
  for (const km of [60, 70, 85]) {
    const groups = at(clock, clock.timeAt(km)), dropped = groups.get("gruppetto-1000");
    assert.equal(groups.get("breakaway-0")?.front, true, `km ${km}`);
    assert.deepEqual([dropped?.front, dropped?.unmeasured], [false, true], `km ${km}`);
  }
});

test("er alle grupper, loggen kender, bag fronten, fører ingen af dem", () => {
  // b1 angriber fra udbruddet, styrter og fører stadig. Fronten skriver loggen aldrig, så hans nye navn står der ikke.
  const { story, clock } = clockOf([...BEHIND.slice(0, 4), ...attackAndCrash("b1", 0, 52), gap(52, "breakaway-0", 10), gap(52, "peloton-0", 130),
    gap(60, "breakaway-0", 40), gap(60, "peloton-0", 160), gap(80, "breakaway-0", 60), gap(80, "peloton-0", 180), FINISH]);
  assert.deepEqual(story.snapshots.find((s) => s.km === 60)?.groups.map((g) => [g.group_id, g.gap_s]), [["breakaway-0", 40], ["peloton-0", 160]]);
  for (const [km, break0, peloton] of [[60, 40, 160], [70, 50, 170], [80, 60, 180]]) {
    const groups = clock.groupsAt(clock.timeAt(km), cast());
    assert.deepEqual(groups.filter((g) => g.front), [], `ingen fører ved km ${km}`);
    assert.deepEqual([behindAt(clock, "breakaway-0", km), behindAt(clock, "peloton-0", km)], [break0, peloton]);
    assert.ok(Math.abs((groups.find((g) => g.groupId === "breakaway-0")?.gapS ?? 0) - break0) < 6, `udbruddets afstand ved km ${km}`);
  }
  assert.equal(at(clock, clock.timeAt(51)).get("solo-1000")?.front, true, "b1 fører, da han kører væk");
  const crashed = at(clock, clock.timeAt(57)).get("solo-1000");
  assert.deepEqual([crashed?.front, crashed?.unmeasured], [false, true], "efter styrtet er han ikke længere målt");
});

test("fører en gruppe ved et målested, var den der: en senere tid for dens afsæt er umulig", () => {
  // Loggen siger, at b2 kørte væk ved km 50 kl. 5300. Men han fører ved km 60, og dér var fronten kl. 5400.
  const { clock } = clockOf([...BEHIND.slice(0, 4),
    { km: 60, type: "peloton_splits", params: { group_id: "solo-1000", source_group_id: "breakaway-0", rider_ids: ["b2"], cause: "climb_deficit", gap_seconds: -300, exact_km: 50, exact_time: 5300 } },
    gap(60, "breakaway-0", 300), gap(60, "peloton-0", 420), FINISH]);
  assert.equal(clock.isPossible(50, 5300), false);
  assert.deepEqual([49, 51, 55, 60].map((km) => clock.groupsAt(clock.timeAt(km), cast()).find((g) => g.front)?.groupId), ["breakaway-0", "solo-1000", "solo-1000", "solo-1000"]);
});

test("mangler tiden for et afsæt, er stedet, gruppen han kom fra, og retningen stadig kendt", () => {
  // b2 kører fra udbruddet ved km 50. Loggen har ingen tid for det, men måler udbruddet 300 sekunder bag ham ved km 60.
  const { clock } = clockOf([...BEHIND.slice(0, 4),
    { km: 60, type: "finale_attack", params: { group_id: "solo-1000", source_group_id: "breakaway-0", rider_ids: ["b2"], exact_km: 50 } },
    gap(60, "breakaway-0", 300), gap(60, "peloton-0", 420), FINISH]);
  assert.deepEqual([49, 51, 60].map((km) => clock.groupsAt(clock.timeAt(km), cast()).find((g) => g.front)?.groupId), ["breakaway-0", "solo-1000", "solo-1000"]);
  assert.ok(Math.abs((behindAt(clock, "breakaway-0", 51) ?? 0) - 30) < 2, "udbruddet taber de 300 sekunder jævnt fra km 50");
});

test("når feltet en gruppe på stregen, er de lige hurtige, også når loggen kun nævner gruppen dér", () => {
  // Fra km 95 kalder loggen udbruddet ved målgruppens navn. Det bliver aldrig målt under det navn, kun nået.
  const results = [["b1", 0], ["b2", 0], ["p1", 0], ["p2", 0]].map(([rider_id, gap_s], i) => ({ rider_id: String(rider_id), rank: i + 1, gap_s: Number(gap_s) }));
  const { clock } = clockOf([...BEHIND.slice(0, 7), gap(90, "breakaway-0", 0), gap(90, "peloton-0", 40),
    { km: 100, type: "group_merged", params: { group_id: "breakaway-0", into_group_id: "finale-bunch-0", rider_ids: ["b1", "b2"], exact_km: 95, exact_time: 8550 } },
    home("peloton-0", "finale-bunch-0", ["p1", "p2"], 0), FINISH], results);
  const groups = at(clock, clock.timeAt(98));
  assert.deepEqual(["finale-bunch-0", "peloton-0"].map((id) => [groups.get(id)?.front, groups.get(id)?.unmeasured]), [[true, false], [false, false]]);
});

test("vinder feltet, fører det på de sidste meter, også når historien allerede har delt det på stregen", () => {
  // Feltet er siden km 50 slået sammen med p4 og hedder som ham. p1 fører alene ved km 90, feltet når ham på
  // stregen, p2 vinder, og resten kommer tre sekunder efter. p20 kører under et navn, historien ikke kender.
  const field = Array.from({ length: 18 }, (_, i) => `p${i + 3}`);
  const over = (group_id: string, into_group_id: string, rider_ids: string[], late: number): V6ClockEvent => ({
    km: 100, type: "group_merged", params: { group_id, into_group_id, rider_ids, exact_km: 100, exact_time: 9000 + late },
  });
  const events: V6ClockEvent[] = [BEHIND[0],
    { km: 40, type: "peloton_splits", params: { group_id: "solo-5", source_group_id: "peloton-0", rider_ids: ["p4"], cause: "climb_deficit", gap_seconds: 20, exact_km: 30, exact_time: 2700 } }, gap(40, "solo-5", 20),
    { km: 50, type: "group_merged", params: { group_id: "peloton-0", into_group_id: "solo-5", rider_ids: ["p1", "p2", ...field.filter((id) => id !== "p4")], exact_km: 50, exact_time: 4500 } },
    { km: 90, type: "finale_attack", params: { group_id: "solo-1000", source_group_id: "solo-5", rider_ids: ["p1"], exact_km: 80, exact_time: 7200 } }, gap(90, "solo-5", 16), gap(90, "solo-m10-8-0", 25),
    over("solo-5", "finale-winner-0", ["p2"], 0), over("solo-5", "finale-tier-1", field.filter((id) => id !== "p20"), 3), over("solo-1000", "finale-tier-1", ["p1"], 3), over("solo-m10-8-0", "finale-tier-1", ["p20"], 3), FINISH];
  const results = ["p2", "p1", ...field].map((rider_id, i) => ({ rider_id, rank: i + 1, gap_s: i ? 3 : 0 }));
  const { story, clock } = clockOf(events, results);
  assert.deepEqual(story.snapshots.find((s) => s.km === 99.99)?.groups.map((g) => g.group_id), ["solo-1000"], "historien har delt feltet");
  assert.equal(clock.groupsAt(clock.timeAt(90), cast()).find((g) => g.front)?.groupId, "solo-1000");
  assert.equal(clock.groupsAt(clock.timeAt(99.9), cast()).find((g) => g.front)?.groupId, "solo-5");
});

test("en angriber, hans gamle udbrud har passeret, fører ikke, når feltet henter ham", () => {
  // b1 kører fra udbruddet ved km 41 og fører ved km 42. Ved km 54 henter feltet ham, og ved km 60 fører udbruddet igen.
  const caught = { group_id: "solo-4000", rider_ids: ["b1"], exact_km: 54, exact_time: 54 * 90 + 116 };
  const events = (into: string): V6ClockEvent[] => [
    ...BEHIND.slice(0, 4),
    { km: 42, type: "finale_attack", params: { group_id: "solo-4000", kind: "late_attack", rider_ids: ["b1"], gained_seconds: 16, exact_km: 41, exact_time: 41 * 90 } },
    gap(42, "breakaway-0", 16), gap(42, "peloton-0", 136),
    { km: 60, type: "breakaway_caught", params: { ...caught, chase_group_id: into } },
    { km: 60, type: "group_merged", params: { ...caught, into_group_id: into } },
    gap(60, "peloton-0", 106), FINISH,
  ];
  const { clock } = clockOf(events("peloton-0"));
  assert.equal(at(clock, 42 * 90).get("solo-4000")?.front, true);
  assert.equal(clock.timeAt(54), 54 * 90, "feltets tid er ikke frontens");
  const now = at(clock, caught.exact_time);
  assert.deepEqual([...now.keys()], ["breakaway-0", "peloton-0"]);
  assert.equal(now.get("breakaway-0")?.front, true);
  // Udbruddet er på vej tilbage fra 16 sekunder ved km 42 til 0 ved km 60. Ved km 54 var det 5,3 efter, så feltets 116 er 111 til det.
  assert.deepEqual([Math.round((now.get("peloton-0")?.km ?? 0) * 100) / 100, Math.round(now.get("peloton-0")?.gapS ?? 0)], [54, 111]);
  // Henter hans eget udbrud ham, er det forrest, og så er tiden også frontens.
  assert.equal(clockOf(events("breakaway-0")).clock.timeAt(54), caught.exact_time);
});

test("feltet henter en angriber og går selv op i en anden gruppe ved næste målested: udbruddet fører stadig", () => {
  // b1 kører fra udbruddet ved km 47 og fører ved km 50. Feltet, fire minutter efter, henter ham ved km 68 og bliver ved km 70 hentet af resten.
  const field = Array.from({ length: 16 }, (_, i) => `p${i + 3}`);
  const merged = (group_id: string, into_group_id: string, rider_ids: string[], km: number, behind: number): V6ClockEvent => ({ km, type: "group_merged", params: { group_id, into_group_id, rider_ids, exact_km: km, exact_time: km * 90 + behind } });
  const { clock } = clockOf([...BEHIND.slice(0, 4),
    { km: 50, type: "peloton_splits", params: { group_id: "gruppetto-3000", source_group_id: "peloton-0", rider_ids: ["p1", "p2"], cause: "climb_deficit", gap_seconds: 40, exact_km: 45, exact_time: 4200 } },
    { km: 50, type: "finale_attack", params: { group_id: "solo-4000", rider_ids: ["b1"], exact_km: 47, exact_time: 4230 } },
    gap(50, "breakaway-0", 15), gap(50, "peloton-0", 270), gap(50, "gruppetto-3000", 320),
    merged("solo-4000", "peloton-0", ["b1"], 68, 260), merged("peloton-0", "gruppetto-3000", ["b1", ...field], 70, 256),
    gap(70, "breakaway-0", 0), gap(70, "gruppetto-3000", 256), FINISH]);
  for (const km of [66, 67.9, 68.5]) {
    const groups = at(clock, clock.timeAt(km));
    assert.equal(groups.get("breakaway-0")?.front, true, `udbruddet fører ved km ${km}`);
    assert.ok((groups.get("peloton-0")?.gapS ?? 0) > 240, `feltet er fire minutter efter ved km ${km}: ${groups.get("peloton-0")?.gapS}`);
  }
});

test("har loggen skrevet gruppens afstand, dér hvor den blev til, står afstanden der", () => {
  // Udbruddet fører hele vejen. p1 og p2 kører fra feltet lige ved målestedet og er hentet, før loggen måler igen.
  const away: V6ClockEvent = { km: 60, type: "finale_attack", params: { group_id: "chase-1000", source_group_id: "peloton-0", rider_ids: ["p1", "p2"], exact_km: 60, exact_time: 5450 } };
  const back: V6ClockEvent = { km: 70, type: "group_merged", params: { group_id: "chase-1000", into_group_id: "peloton-0", rider_ids: ["p1", "p2"], exact_km: 70, exact_time: 6420 } };
  const race = (written: V6ClockEvent[]) => clockOf([...BEHIND.slice(0, 4), away, gap(60, "breakaway-0", 0), ...written, gap(60, "peloton-0", 120), back, gap(70, "breakaway-0", 0), FINISH]).clock;
  const seen = (written: V6ClockEvent[]) => { const clock = race(written); return at(clock, clock.timeAt(65)).get("chase-1000")?.unmeasured; };
  assert.deepEqual([seen([gap(60, "chase-1000", 50)]), seen([])], [false, true]);
});

test("måler loggen en gruppe, lige hvor dens ryttere kommer op til en anden, står afstanden der", () => {
  const late: V6ClockEvent = { km: 50, type: "peloton_splits", params: { group_id: "gruppetto-1000", source_group_id: "peloton-0", rider_ids: ["r1", "r2", "p1"], cause: "mixed", gap_seconds: 180, joined_late: true, exact_km: 50, exact_time: 4680 } };
  const seen = (written: V6ClockEvent[]) => {
    const { clock } = clockOf([BEHIND[0], { km: 45, type: "breakaway_formed", params: { group_id: "breakaway-1500", rider_ids: ["r1", "r2"], drops_reported: true, exact_km: 45, exact_time: 4190 } }, late, gap(50, "peloton-0", 0), ...written]);
    return at(clock, clock.timeAt(48)).get("breakaway-1500")?.unmeasured;
  };
  assert.deepEqual([seen([gap(50, "breakaway-1500", 150)]), seen([])], [false, true]);
});

test("er de to grupper målt, mens de kørte hver for sig, har begge en afstand, også når loggen ikke skriver den, der fører", () => {
  // b1 kører fra udbruddet ved km 50, fører ved km 60 og er hentet igen ved km 70.
  const { clock } = clockOf([...BEHIND.slice(0, 4), { km: 60, type: "finale_attack", params: { group_id: "solo-1000", source_group_id: "breakaway-0", rider_ids: ["b1"], exact_km: 50, exact_time: 4500 } },
    gap(60, "breakaway-0", 40), gap(60, "peloton-0", 160), { km: 70, type: "group_merged", params: { group_id: "solo-1000", into_group_id: "breakaway-0", rider_ids: ["b1"], exact_km: 70, exact_time: 6300 } }, gap(70, "breakaway-0", 0), FINISH]);
  const groups = at(clock, clock.timeAt(60));
  assert.deepEqual(["solo-1000", "breakaway-0"].map((id) => [groups.get(id)?.front, groups.get(id)?.unmeasured]), [[true, false], [false, false]]);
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
  assert.deepEqual([clock.isPossible(50, 3600), clock.happens(50, 3600)], [false, 4620], "i filmen sker det, når feltet selv er på stedet");
  const { clock: fits } = clockOf(BEHIND);
  assert.deepEqual([fits.isPossible(50, 4622), fits.happens(50, 4622)], [true, 4622]);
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

test("er loggens tid før fronten, er den ukendt, og gruppen begynder, når den gruppe, den kom fra, er på stedet", () => {
  // Fronten er målt lige før og lige efter km 50, så uret kan ikke være hundrede sekunder forkert dér. Feltet er der kl. 4620.
  const events = [...BEHIND.slice(0, 4), gap(49.9, "breakaway-0", 0), gap(50.1, "breakaway-0", 0),
    { ...BEHIND[4], params: { ...BEHIND[4].params, exact_time: 4400 } }, ...BEHIND.slice(5)];
  const { clock } = clockOf(events);
  assert.deepEqual([clock.timeAt(50), clock.isPossible(50, 4400), clock.happens(50, 4400)], [4500, false, 4620]);
  assert.deepEqual([4401, 4501, 4619, 4621].map((time) => at(clock, time).has("gruppetto-1000")), [false, false, false, true]);
  // Tre sekunder før er afrunding. Ingen er sat, før fronten er der.
  const near = clockOf(events.map((e) => (e.type === "peloton_splits" ? { ...e, params: { ...e.params, source_group_id: "breakaway-0", rider_ids: ["b2"], exact_time: 4497 } } : e))).clock;
  assert.deepEqual([near.isPossible(50, 4497), at(near, 4498).has("gruppetto-1000"), at(near, 4501).has("gruppetto-1000")], [true, false, true]);
});

test("er loggens tid for en samling efter gruppens egen passage af et senere sted, er den ukendt", () => {
  // Gruppen bliver hentet på km 45, men feltet er selv målt på km 60 kl. 5520. Kl. 6000 er for sent.
  const events = BEHIND.flatMap((e): V6ClockEvent[] => (e.km === 60 && e.params?.group_id === "gruppetto-1000" && e.type === "gap_update"
    ? [] : e.type === "peloton_splits" ? [{ ...e, km: 44, params: { ...e.params, exact_km: 42, exact_time: 3900 } }, gap(44, "gruppetto-1000", 130),
      { km: 45, type: "group_merged", params: { group_id: "gruppetto-1000", into_group_id: "peloton-0", rider_ids: ["p1", "p2"], exact_km: 45, exact_time: 6000 } }] : [e]));
  const { clock } = clockOf(events);
  assert.deepEqual([clock.isPossible(45, 6000), clock.happens(45, 6000)], [false, 4170]);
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
  ] : e.km === 60 && e.params?.group_id === "gruppetto-1000" ? [{ ...e, params: { ...e.params, gap_seconds: 440, exact_time: 5840 } }, gap(60, "breakaway-5000", 410)] : [e]));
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
    ? [{ ...e, params: { ...e.params, group_id: "gruppetto-1001", rider_ids: ["p3"], exact_km: 52, exact_time: 4560 } }, e, gap(60, "gruppetto-1001", 170)] : [e]));
  const { clock } = clockOf(events);
  assert.equal(clock.isPossible(50, 4622), true);
  assert.equal(clock.isPossible(52, 4560), false);
  assert.ok(!at(clock, 4700).has("gruppetto-1001"), "feltet er først på km 52 omkring kl. 4800");
  assert.equal(at(clock, 4820).get("gruppetto-1001")?.size, 1);
  // Kl. 4685 er fronten forbi, men feltet kører ikke to kilometer på 63 sekunder.
  const late = clockOf(events.map((e) => (e.params?.group_id === "gruppetto-1001" && e.type === "peloton_splits" ? { ...e, params: { ...e.params, exact_time: 4685 } } : e))).clock;
  assert.equal(late.isPossible(52, 4685), false);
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
  assert.ok(Math.abs((at(clock, 6470).get("gruppetto-1000")?.gapS ?? 0) - 160) < 0.5);
  // Lige efter samlingen er gruppen endnu ikke ved km 70. Hvor den er, kom feltet, der nu fører, forbi efter udbruddet.
  const { km, gapS } = at(clock, 6305).get("gruppetto-1000") as { km: number; gapS: number };
  assert.ok(km < 70 && Math.abs(gapS - (160 - 120 * (70 - km) / 10)) < 1, `km ${km}: ${gapS}`);
});

test("samles en gruppe først med en anden på målstregen, nærmer dens afstand sig den, den kommer i mål med", () => {
  // De to satte er 160 sekunder efter ved km 60 og kommer i mål fire minutter efter, samtidig med en anden gruppe.
  const { clock } = clockOf([...BEHIND.slice(0, 8),
    { km: 100, type: "peloton_splits", params: { group_id: "solo-1500", source_group_id: "peloton-0", rider_ids: ["p7"], gap_seconds: 60, exact_km: 80, exact_time: 7310 } },
    home("gruppetto-1000", "solo-1500", ["p1", "p2"], 240), gap(100, "solo-1500", 240), gap(100, "peloton-0", 90), FINISH]);
  assert.deepEqual([60, 80, 99.9].map((km) => behindAt(clock, "gruppetto-1000", km)), [160, 200, 240]);
});

test("når vinderen er i mål, kører de andre videre med deres egen afstand til ham", () => {
  // Vinderen er i mål kl. 9000 og feltet kl. 9090. Rytterne bag feltet er 160 sekunder efter.
  const { clock } = clockOf(BEHIND);
  for (const [time, place] of [[9050, 98.8], [9100, 99.3]]) {
    const now = at(clock, time);
    assert.equal(now.get("breakaway-0")?.front, true);
    assert.equal(now.get("breakaway-0")?.gapS, 0);
    assert.equal(Math.round(now.get("gruppetto-1000")!.gapS), 160);
    assert.ok(Math.abs(now.get("gruppetto-1000")!.km! - place) < 0.1);
  }
  assert.deepEqual([at(clock, 9100).get("peloton-0")?.km, Math.round(at(clock, 9100).get("peloton-0")!.gapS)], [100, 90], "feltet er i mål, og uret går ikke videre for det");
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

test("kører to væk efter hinanden før næste målested, er det frontens egen tid begge gange", () => {
  // b1 og b2 kører fra b3 ved km 50, og b1 fra b2 ved km 52, et minut senere end den jævne linje. Begge er hentet, før loggen måler igen.
  const away = (group_id: string, source_group_id: string, rider_ids: string[], exact_km: number, exact_time: number): V6ClockEvent => ({ km: 60, type: "finale_attack", params: { group_id, source_group_id, rider_ids, exact_km, exact_time } });
  const back = (group_id: string, rider_ids: string[]): V6ClockEvent => ({ km: 60, type: "group_merged", params: { group_id, into_group_id: "breakaway-0", rider_ids, exact_km: 55, exact_time: 4980 } });
  const formed: V6ClockEvent = { ...BEHIND[1], params: { ...BEHIND[1].params, rider_ids: ["b1", "b2", "b3"] } };
  const { clock } = clockOf([BEHIND[0], formed, ...BEHIND.slice(2, 4), away("solo-1000", "breakaway-0", ["b1", "b2"], 50, 4500), away("solo-1001", "solo-1000", ["b1"], 52, 4740),
    back("solo-1000", ["b2"]), back("solo-1001", ["b1"]), gap(60, "breakaway-0", 0), gap(60, "peloton-0", 120), FINISH]);
  assert.equal(clock.timeAt(52), 4740);
  assert.equal(clock.groupsAt(4800, cast()).find((g) => g.front)?.groupId, "solo-1001");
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
    { km: 70, type: "peloton_splits", params: { group_id: "gruppetto-1000", source_group_id: "peloton-0", rider_ids: ["p1"], cause: "climb_deficit", gap_seconds: 40, exact_km: 60, exact_time: 5500 } }, gap(70, "gruppetto-1000", 160), FINISH,
  ]);
  assert.equal(Math.round(at(clock, 4560).get("peloton-0")?.gapS ?? 0), 120);
});

test("deles feltet præcis ved et målested, er de satte bagude, så snart deres gamle gruppe er på stedet", () => {
  // Loggen stempler splittet med de sattes egen ankomst (120 sekunder senere), men afstanden er målt på stedet.
  const split: V6ClockEvent = { km: 70, type: "peloton_splits", params: { group_id: "gruppetto-2", source_group_id: "peloton-0", rider_ids: ["p3", "p4"], cause: "climb_deficit", gap_seconds: 120, exact_km: 70, exact_time: 6540 } };
  const { clock } = clockOf([...BEHIND.slice(0, 8), split, gap(70, "breakaway-0", 0), gap(70, "peloton-0", 120), gap(70, "gruppetto-2", 240),
    gap(90, "breakaway-0", 0), gap(90, "peloton-0", 120), gap(90, "gruppetto-2", 300), FINISH]);
  // Feltet er på stedet 6420. Lige før ved loggen intet om et split.
  assert.equal(at(clock, 6418, ["p3"]).get("peloton-0")?.mine.length, 1);
  const then = at(clock, 6421, ["p3"]);
  assert.deepEqual([then.get("peloton-0")?.mine, then.get("gruppetto-2")?.mine, Math.round(then.get("gruppetto-2")?.gapS ?? 0)], [[], ["p3"], 240]);
  assert.equal(behindAt(clock, "gruppetto-2", 70), 240);
  // Når gruppen selv når stedet, kører den bare videre.
  const [before, after] = [6539, 6541].map((time) => at(clock, time).get("gruppetto-2") as { km: number; gapS: number });
  assert.ok(after.km >= before.km && after.km - before.km < 0.1 && Math.abs(after.gapS - before.gapS) < 2);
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

// ── Afstanden til gruppen lige foran (ejerens valg 23) ──
const formed = (km: number, group_id: string, rider_ids: string[]): V6ClockEvent => ({ km, type: "breakaway_formed", params: { group_id, rider_ids, exact_km: km, exact_time: km * 90 } });
const put = (km: number, group_id: string, source_group_id: string, rider_ids: string[], behind: number, at = km): V6ClockEvent => ({ km: at, type: "peloton_splits",
  params: { group_id, source_group_id, rider_ids, cause: "mixed", gap_seconds: behind, exact_km: km, exact_time: km * 90 + behind } });
const START: V6ClockEvent = { km: 0, type: "stage_start", params: { field_count: 20, distance_km: 100, exact_km: 0, exact_time: 0 } };
const END: V6ClockEvent = { km: 100, type: "finish", params: { exact_km: 100, exact_time: 9000, top: [{ rider_id: "a", rank: 1, gap: 0 }] } };
/** Udbruddet foran, feltet falder fra 2 til 5 minutter efter, og en gruppe er hele vejen 10 minutter efter. */
const THREE: V6ClockEvent[] = [START, formed(10, "breakaway-0", ["a", "b"]), put(20, "chase-1", "peloton-0", ["x", "y"], 600, 40),
  gap(40, "breakaway-0", 0), gap(40, "peloton-0", 120), gap(40, "chase-1", 600),
  gap(60, "breakaway-0", 0), gap(60, "peloton-0", 300), gap(60, "chase-1", 600), END];
const aheadOf = (events: V6ClockEvent[], time: number, id: string) => {
  const rows = clockOf(events).clock.groupsAt(time, cast());
  const found = groupAhead(rows.find((g) => g.groupId === id) as (typeof rows)[number], rows);
  return found && [found.group.groupId, Math.round(found.gapS)];
};

test("afstanden til gruppen lige foran er målt på samme sted, ikke forskellen mellem to tal på listen", () => {
  const time = 40 * 90 + 600; // den bageste gruppe er ved km 40, hvor feltet kom forbi 8 minutter før
  const rows = at(clockOf(THREE).clock, time);
  assert.equal(rows.get("chase-1")?.km, 40);
  assert.deepEqual(aheadOf(THREE, time, "chase-1"), ["peloton-0", 480]);
  assert.ok(600 - (rows.get("peloton-0")?.gapS as number) < 470, "på listen er forskellen en anden");
});

test("er gruppen lige foran den, der fører, er tallet det samme som på listen", () => {
  const time = 40 * 90 + 600;
  const rows = clockOf(THREE).clock.groupsAt(time, cast());
  const field = rows.find((g) => g.groupId === "peloton-0") as (typeof rows)[number];
  assert.equal(groupAhead(field, rows)?.gapS, field.gapS);
  assert.equal(groupAhead(rows[0], rows), null, "den, der fører, har ingen foran sig");
});

test("skifter føringen, er tiden målt til den, der fører nu, og ikke til den, der førte, da fronten var på stedet", () => {
  // Feltet henter udbruddet ved km 55 og fører. Den bageste gruppe er ved km 50. Dér kom feltet forbi 100 sekunder efter udbruddet.
  const caught: V6ClockEvent = { km: 55, type: "group_merged", params: { group_id: "breakaway-0", into_group_id: "peloton-0", rider_ids: ["a", "b"], exact_km: 55, exact_time: 55 * 90 } };
  const events = [...THREE.slice(0, 6), gap(50, "breakaway-0", 0), gap(50, "peloton-0", 100), gap(50, "chase-1", 600), caught, gap(60, "peloton-0", 0), gap(60, "chase-1", 500), END];
  const time = 50 * 90 + 600;
  const rows = clockOf(events).clock.groupsAt(time, cast());
  assert.deepEqual(rows.map((g) => [g.groupId, g.front]), [["peloton-0", true], ["chase-1", false]]);
  assert.equal(rows[1].km, 50);
  assert.equal(Math.round(rows[1].gapS), 500);
  assert.deepEqual(aheadOf(events, time, "chase-1"), ["peloton-0", 500]);
});

test("kører et nyt udbrud fra feltet, var dets ryttere forrest helt derhen, også for en gruppe, der endnu ikke er fremme", () => {
  // Feltet fører til km 50, hvor to kører. Dér måler loggen med det samme feltet til 25 sekunder. Den bageste gruppe er ved km 45.
  const events = [START, put(20, "chase-1", "peloton-0", ["x", "y"], 600, 40), gap(40, "peloton-0", 0), gap(40, "chase-1", 600),
    formed(50, "breakaway-9", ["a", "b"]), gap(50, "breakaway-9", 0), gap(50, "peloton-0", 25), gap(50, "chase-1", 600), END];
  const rows = clockOf(events).clock.groupsAt(45 * 90 + 600, cast());
  assert.deepEqual(rows.map((g) => g.groupId), ["breakaway-9", "peloton-0", "chase-1"]);
  assert.equal(rows[2].km, 45);
  assert.equal(Math.round(rows[2].gapS), 600);
});

test("kender loggen ikke en af de to afstande, kommer tallet ikke", () => {
  const time = 40 * 90 + 600;
  const rows = clockOf(THREE).clock.groupsAt(time, cast());
  const [, field, last] = rows;
  assert.equal(groupAhead(last, [rows[0], { ...field, unmeasured: true }, last]), null);
  assert.equal(groupAhead({ ...last, unmeasured: true }, rows), null);
  // Angrebsfilmen kan have flyttet en gruppe eller lagt en ny ind foran. Så passer urets måling ikke til listen.
  assert.equal(groupAhead({ ...last, km: null }, rows), null);
  assert.equal(groupAhead(last, [rows[0], { ...field, km: null }, last]), null);
  assert.equal(groupAhead({ ...last, gapS: 470 }, rows), null, "der er aldrig længere til gruppen lige foran end til fronten");
  assert.equal(groupAhead(last, [rows[0], field, { ...field, groupId: "ny", gapS: last.gapS - 5 }, last]), null);
});

test("er gruppen foran først blevet til længere fremme, er det den gruppe, den kom fra, der kørte forbi stedet", () => {
  // To ryttere bliver sat af feltet ved km 48. Den bageste gruppe er ved km 45, og dér sad de stadig i feltet.
  const events = [...THREE.slice(0, 6), put(48, "gruppetto-2", "peloton-0", ["p", "q"], 192, 60), ...THREE.slice(6, 8), gap(60, "gruppetto-2", 330), ...THREE.slice(8)];
  const time = 45 * 90 + 600;
  const rows = at(clockOf(events).clock, time);
  assert.equal(rows.get("chase-1")?.km, 45);
  assert.ok(rows.has("gruppetto-2"), [...rows.keys()].join());
  assert.ok((rows.get("gruppetto-2")?.km as number) >= 48);
  assert.deepEqual(aheadOf(events, time, "chase-1"), ["gruppetto-2", 600 - 165]);
});

test("for alle grupper på hele ruten er tallet over nul, og højst gruppens egen afstand til fronten", () => {
  for (const events of [THREE, FILM_7861_TIMELINE.events as V6ClockEvent[]]) {
    const { clock } = clockOf(events);
    let seen = 0;
    for (let time = 0; time < clock.timeAt(1000) + 900; time += 30) {
      const rows = clock.groupsAt(time, cast());
      for (const g of rows) {
        const ahead = groupAhead(g, rows);
        if (!ahead) continue;
        seen += 1;
        assert.ok(ahead.gapS >= 0.5 && ahead.gapS <= g.gapS, `${time} ${g.groupId}: ${ahead.gapS} af ${g.gapS}`);
      }
    }
    assert.ok(seen > 20);
  }
});

// ── Loggens måling gælder, også når historiens oversigt mangler gruppen på stedet ──
/** Er gruppen på stedet i det øjeblik, loggen målte den, og med loggens afstand? */
const measuredAt = (events: V6ClockEvent[], km: number, id: string) => {
  const e = events.find((x) => x.type === "gap_update" && x.km === km && x.params?.group_id === id) as V6ClockEvent;
  const g = at(clockOf(events).clock, e.params?.exact_time as number).get(id);
  return g && [Math.round((g.km as number) * 100) / 100, Math.round(g.gapS)];
};

test("nævner loggen gruppens ryttere i et split på målestedet, gælder gruppens egen måling dér stadig", () => {
  // To kører væk ved km 30. Feltet deler sig samme sted, som der måles, og den nye gruppe nævner også de to. De bliver først hentet ved km 60.
  const events: V6ClockEvent[] = [START, formed(10, "breakaway-0", ["a", "b"]), gap(20, "breakaway-0", 0), gap(20, "peloton-0", 60),
    formed(30, "breakaway-3", ["c", "d"]), put(25, "gruppetto-1", "peloton-0", ["c", "d", "e", "f"], 200, 40),
    gap(40, "breakaway-0", 0), gap(40, "peloton-0", 100), gap(40, "breakaway-3", 150), gap(40, "gruppetto-1", 200),
    { km: 60, type: "group_merged", params: { group_id: "breakaway-3", into_group_id: "gruppetto-1", rider_ids: ["c", "d"], exact_km: 60, exact_time: 60 * 90 + 210 } },
    gap(60, "breakaway-0", 0), gap(60, "peloton-0", 110), gap(60, "gruppetto-1", 210), END];
  assert.deepEqual(measuredAt(events, 40, "breakaway-3"), [40, 150]);
  assert.deepEqual(measuredAt(events, 40, "gruppetto-1"), [40, 200]);
});

/** Den ene forfølgergruppe går op i den anden ved km 45. Ved km 50 lader loggen en rytter køre op til den under dens gamle navn. */
const OLD_NAME: V6ClockEvent[] = [START, formed(10, "breakaway-0", ["a", "b"]),
  put(20, "chase-1", "peloton-0", ["c", "d"], 300, 40), put(20, "chase-2", "peloton-0", ["e", "f"], 320, 40), put(20, "solo-3", "peloton-0", ["g"], 400, 40),
  gap(40, "breakaway-0", 0), gap(40, "peloton-0", 100), gap(40, "chase-1", 300), gap(40, "chase-2", 320), gap(40, "solo-3", 400),
  { km: 45, type: "group_merged", params: { group_id: "chase-2", into_group_id: "chase-1", rider_ids: ["c", "d", "e", "f"], exact_km: 45, exact_time: 45 * 90 + 300 } },
  { km: 50, type: "group_merged", params: { group_id: "solo-3", into_group_id: "chase-2", rider_ids: ["c", "d", "e", "f", "g"], exact_km: 50, exact_time: 50 * 90 + 300 } }];

test("står gruppen i historien under et navn, der er gået op i den, gælder gruppens egen måling", () => {
  const events = [...OLD_NAME, gap(60, "breakaway-0", 0), gap(60, "peloton-0", 100), gap(60, "chase-1", 200), gap(80, "breakaway-0", 0), gap(80, "peloton-0", 100), gap(80, "chase-1", 500), END];
  assert.deepEqual(measuredAt(events, 60, "chase-1"), [60, 200]);
});

test("står gruppen under et gammelt navn, og tier loggen om den, er afstanden den, der sidst blev skrevet", () => {
  const events = [...OLD_NAME, gap(60, "breakaway-0", 0), gap(60, "peloton-0", 90), gap(80, "breakaway-0", 0), gap(80, "peloton-0", 100), gap(80, "chase-1", 500), END];
  assert.equal(behindAt(clockOf(events).clock, "chase-1", 60), 300);
});

test("fører en gruppe, hvis ryttere historien har flyttet væk, kalder filmen ikke den næste for den forreste", () => {
  // Samlingen ved km 45 nævner også de to i udbruddet. De kører stadig foran, og loggen måler dem igen ved km 60.
  const events: V6ClockEvent[] = [START, put(20, "chase-1", "peloton-0", ["c", "d"], 300, 40), formed(30, "breakaway-0", ["a", "b"]),
    gap(40, "breakaway-0", 0), gap(40, "peloton-0", 100), gap(40, "chase-1", 300),
    { km: 45, type: "group_merged", params: { group_id: "chase-1", into_group_id: "peloton-0", rider_ids: ["a", "b", "c", "d"], exact_km: 45, exact_time: 45 * 90 + 100 } },
    gap(60, "breakaway-0", 0), gap(60, "peloton-0", 100), gap(80, "breakaway-0", 0), gap(80, "peloton-0", 80), END];
  const rows = clockOf(events).clock.groupsAt(60 * 90 + 100, cast());
  assert.deepEqual(rows.map((g) => [g.groupId, g.front, g.km, Math.round(g.gapS)]), [["peloton-0", false, 60, 100]]);
});

test("går den forreste gruppe op i en, der var bagved, og kører videre under dens navn, fører den hele vejen dertil", () => {
  // Feltet er forrest og når op til x ved km 80. Loggen kalder derefter feltet chase-1 og skriver kun de andres afstand. En i feltet er ikke nævnt.
  const events: V6ClockEvent[] = [START, put(20, "chase-1", "peloton-0", ["x"], 8, 40), put(25, "solo-2", "peloton-0", ["y"], 60, 40),
    gap(40, "chase-1", 8), gap(40, "solo-2", 60),
    { km: 80, type: "group_merged", params: { group_id: "peloton-0", into_group_id: "chase-1", rider_ids: ["p1", "p2", "p3"], exact_km: 80, exact_time: 80 * 90 } },
    gap(80, "solo-2", 4), gap(90, "solo-2", 4), END];
  const { clock } = clockOf(events);
  for (const km of [45, 60, 70, 79]) {
    const front = clock.groupsAt(clock.timeAt(km), cast()).filter((g) => g.front);
    assert.deepEqual(front.map((g) => [g.groupId, g.gapS]), [["peloton-0", 0]], `km ${km}`);
  }
});

test("lige når en angriber kører, fører den gruppe, han kørte fra, til han er væk", () => {
  // Angrebet er ved km 50, men tiden for det er 5 sekunder efter fronten. Så længe er der stadig én, der fører.
  const attack = formed(50, "breakaway-9", ["c", "d"]);
  const events: V6ClockEvent[] = [START, formed(10, "breakaway-0", ["a", "b"]), gap(40, "breakaway-0", 0), gap(40, "peloton-0", 5),
    { ...attack, params: { ...attack.params, exact_time: 50 * 90 + 5 } }, gap(60, "breakaway-9", 0), gap(60, "peloton-0", 40), gap(60, "breakaway-0", 20), END];
  const { clock } = clockOf(events);
  for (let time = 49 * 90; time < 52 * 90; time += 1) assert.equal(clock.groupsAt(time, cast()).filter((g) => g.front).length, 1, `kl. ${time}`);
});

/** Udbrud 3 er bag udbrud 0. Et split nævner alle dets ryttere, men loggen måler det stadig, og fra km 60 fører det. */
const NEXT_HIDDEN = (gone: V6ClockEvent[]): V6ClockEvent[] => [START, formed(10, "breakaway-0", ["a", "b"]), gap(20, "breakaway-0", 0), gap(20, "peloton-0", 60),
  formed(30, "breakaway-3", ["c", "d"]), gap(40, "breakaway-0", 0), gap(40, "breakaway-3", 20), gap(40, "peloton-0", 60),
  put(42, "chase-4", "breakaway-3", ["c", "d"], 30, 45), gap(45, "breakaway-0", 0), gap(45, "breakaway-3", 20), gap(45, "chase-4", 50), gap(45, "peloton-0", 60),
  ...gone, gap(60, "breakaway-3", 0), gap(60, "chase-4", 40), gap(60, "peloton-0", 60), gap(80, "breakaway-3", 0), gap(80, "chase-4", 40), gap(80, "peloton-0", 60), END];

test("fører den næste gruppe skjult, står ingen anden som den forreste på vej dertil", () => {
  const caught = { km: 50, type: "group_merged", params: { group_id: "breakaway-0", into_group_id: "peloton-0", rider_ids: ["a", "b"], exact_km: 50, exact_time: 50 * 90 + 60 } };
  const { clock } = clockOf(NEXT_HIDDEN([caught]));
  for (const km of [52, 55, 58, 65]) {
    const rows = clock.groupsAt(clock.timeAt(km), cast());
    assert.deepEqual(rows.filter((g) => g.front).map((g) => g.groupId), [], `km ${km}`);
    assert.ok(rows.every((g) => g.gapS > 10), `km ${km}: ${rows.map((g) => `${g.groupId} ${g.gapS}`).join(", ")}`);
  }
});

test("lige når en gruppe bliver sat af en skjult fører, er den ikke selv den forreste", () => {
  // Udbruddet fører, men samlingen ved km 45 nævner også dets ryttere. Ved km 50 sætter det c, som loggen måler ved km 60.
  const events: V6ClockEvent[] = [START, formed(10, "breakaway-0", ["a", "b", "c"]), put(20, "chase-1", "peloton-0", ["x", "y"], 300, 40),
    gap(40, "breakaway-0", 0), gap(40, "peloton-0", 100), gap(40, "chase-1", 300),
    { km: 45, type: "group_merged", params: { group_id: "chase-1", into_group_id: "peloton-0", rider_ids: ["a", "b", "c", "x", "y"], exact_km: 45, exact_time: 45 * 90 + 100 } },
    gap(45, "breakaway-0", 0), gap(45, "peloton-0", 100),
    put(50, "solo-5", "breakaway-0", ["c"], 0, 60), gap(60, "breakaway-0", 0), gap(60, "solo-5", 30), gap(60, "peloton-0", 100), END];
  const { clock } = clockOf(events);
  for (const time of [1, 5, 60, 300].map((s) => 50 * 90 + s)) {
    const rows = clock.groupsAt(time, cast());
    assert.ok(rows.some((g) => g.groupId === "solo-5"), `kl. ${time}`);
    assert.deepEqual(rows.filter((g) => g.front).map((g) => g.groupId), [], `kl. ${time}`);
  }
});

test("tier loggen om en skjult fører, overtager gruppen bagved ikke føringen", () => {
  // Som ovenfor: samlingen ved km 45 nævner også de to i udbruddet. Ved km 70 er afstandene de samme, så loggen skriver kun den, der er sat.
  const events: V6ClockEvent[] = [START, put(20, "chase-1", "peloton-0", ["c", "d"], 300, 40), put(20, "solo-2", "peloton-0", ["e"], 400, 40), formed(30, "breakaway-0", ["a", "b"]),
    gap(40, "breakaway-0", 0), gap(40, "peloton-0", 100), gap(40, "chase-1", 300), gap(40, "solo-2", 400),
    { km: 45, type: "group_merged", params: { group_id: "chase-1", into_group_id: "peloton-0", rider_ids: ["a", "b", "c", "d"], exact_km: 45, exact_time: 45 * 90 + 100 } },
    gap(60, "breakaway-0", 0), gap(60, "peloton-0", 50), gap(60, "solo-2", 400), gap(70, "solo-2", 420), gap(80, "breakaway-0", 0), gap(80, "peloton-0", 60), gap(80, "solo-2", 420), END];
  const { clock } = clockOf(events);
  for (const km of [62, 69, 70, 75]) {
    const row = at(clock, clock.timeAt(km) + 50).get("peloton-0");
    assert.deepEqual([row?.front, Math.round((row?.gapS ?? 0) / 10)], [false, 5], `km ${km}`);
  }
});

for (const [what, riders, outcome] of [["styrter", ["a"], "time_loss"], ["udgår", ["a"], "abandoned"], ["udgår begge", ["a", "b"], "abandoned"]] as const) {
  test(`${what} de forreste, fører gruppen bagved`, () => {
    // Motoren opløser den tomme gruppe uden at skrive en samling, og den nye forreste gruppe skriver ingen afstand.
    const events: V6ClockEvent[] = [START, put(20, "solo-2", "peloton-0", ["e"], 400, 40), formed(30, "breakaway-0", [...riders]),
      gap(40, "breakaway-0", 0), gap(40, "peloton-0", 60), gap(40, "solo-2", 400), gap(60, "breakaway-0", 0), gap(60, "peloton-0", 12), gap(60, "solo-2", 400),
      ...riders.map((rider_id) => ({ km: 65, type: "incident", params: { rider_id, kind: "crash", outcome, time_loss_seconds: 40, exact_km: 65 } })),
      ...(outcome === "time_loss" ? [gap(70, "solo-m10-1-0", 28)] : []), gap(70, "solo-2", 380), gap(80, "solo-2", 360), gap(90, "solo-2", 340), END];
    const { clock } = clockOf(events);
    // Udgår de, står de selv forrest til næste måling. Styrter en, der kører alene, fører gruppen bagved med det samme.
    for (const km of [...(outcome === "time_loss" ? [66, 68] : []), 71, 75, 85, 95]) {
      const front = clock.groupsAt(clock.timeAt(km), cast()).filter((g) => g.front);
      assert.deepEqual(front.map((g) => [g.groupId, g.gapS]), [["peloton-0", 0]], `km ${km}`);
    }
  });
}

test("hentes en skjult fører midt på et stykke, fører gruppen bagved først fra det sted", () => {
  // Som i prøven med den tavse log, men udbruddet bliver hentet ved km 80 uden at være målt igen.
  const merged = (km: number, group_id: string, into_group_id: string, rider_ids: string[], behind: number): V6ClockEvent =>
    ({ km, type: "group_merged", params: { group_id, into_group_id, rider_ids, exact_km: km, exact_time: km * 90 + behind } });
  const events: V6ClockEvent[] = [START, put(20, "chase-1", "peloton-0", ["c", "d"], 300, 40), put(20, "solo-2", "peloton-0", ["e"], 400, 40), formed(30, "breakaway-0", ["a", "b"]),
    gap(40, "breakaway-0", 0), gap(40, "peloton-0", 100), gap(40, "chase-1", 300), gap(40, "solo-2", 400), merged(45, "chase-1", "peloton-0", ["a", "b", "c", "d"], 100),
    gap(60, "breakaway-0", 0), gap(60, "peloton-0", 50), gap(60, "solo-2", 400), gap(70, "solo-2", 420), merged(80, "breakaway-0", "peloton-0", ["a", "b"], 0), gap(90, "solo-2", 400), END];
  const { clock } = clockOf(events);
  const row = at(clock, clock.timeAt(75) + 20).get("peloton-0");
  assert.equal(row?.front, false);
  assert.ok((row?.gapS ?? 0) > 10, `${row?.gapS}`);
  assert.equal(at(clock, clock.timeAt(85)).get("peloton-0")?.front, true);
});

test("kommer alle samlet i mål, er gruppen stadig den forreste, når uret er gået videre", () => {
  const events: V6ClockEvent[] = [START, formed(10, "breakaway-0", ["a", "b"]), gap(40, "breakaway-0", 0), gap(40, "peloton-0", 100),
    { km: 60, type: "group_merged", params: { group_id: "breakaway-0", into_group_id: "peloton-0", rider_ids: ["a", "b"], exact_km: 60, exact_time: 60 * 90 } },
    { km: 100, type: "group_merged", params: { group_id: "peloton-0", into_group_id: "finale-bunch-0", rider_ids: ["a", "b"], exact_km: 100, exact_time: 9000 } }, END];
  const { clock } = clockOf(events);
  for (const time of [8990, 9000, 9001, 9100]) assert.equal(clock.groupsAt(time, cast()).filter((g) => g.front).length, 1, `kl. ${time}`);
});
