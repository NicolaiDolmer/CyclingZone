// #6350: hver rytter kører i netop én gruppe i løbsfilmen. Motoren regner et stykke vej ad gangen, og loggens
// navnelister er fra stykkets begyndelse: styrter en rytter, eller kører et nyt udbrud midt på stykket, står rytteren
// stadig på den gamle gruppes liste. Samles flere grupper samme sted, står de i loggen i en rækkefølge, man ikke kan
// spille af én ad gangen. Etaperne er fiktive.
import test from "node:test";
import assert from "node:assert/strict";
import { frozenField, frozenStageOutput, frozenStages } from "./engine/v4/testUtils/oldRevisionDigests6199.ts";
import { deriveParticipationHistory, nonEscapeeAheadByRider, settleBreakawayOutcome } from "./raceParticipationHistory.ts";
import { buildRaceStory, replayFrames } from "./raceStory.js";

const FIELD = 20;
const at = (km, exactKm, type, params = {}) => ({ km, type, params: { exact_km: exactKm, exact_time: exactKm * 90, ...params } });
const gap = (km, group_id, gap_seconds) => at(km, km, "gap_update", { group_id, gap_seconds, exact_time: km * 90 + gap_seconds });
/** Et udbrud (b1, b2) og to grupper bag feltet er målt ved km 40. Det nye sker på stykket frem til km 50. */
const stage = (...onTheStretch) => buildRaceStory({ timelineVersion: 2, events: [
  at(0, 0, "stage_start", { field_count: FIELD, distance_km: 100, profile_type: "hilly" }),
  at(10, 10, "breakaway_formed", { group_id: "breakaway-0", rider_ids: ["b1", "b2"] }),
  at(30, 25, "peloton_splits", { group_id: "chase-1", source_group_id: "peloton-0", rider_ids: ["p1", "p2", "p3"], cause: "mixed", gap_seconds: 30 }),
  at(30, 28, "peloton_splits", { group_id: "gruppetto-9", source_group_id: "chase-1", rider_ids: ["p3"], cause: "mixed", gap_seconds: 30 }),
  gap(40, "breakaway-0", 0), gap(40, "peloton-0", 60), gap(40, "chase-1", 90), gap(40, "gruppetto-9", 120),
  ...onTheStretch,
  at(100, 100, "finish", {}),
] });
const groupsAt = (story, km) => story.snapshots.find((s) => s.km === km).groups;
const ridersOf = (story, km, id) => groupsAt(story, km).find((g) => g.group_id === id)?.rider_ids ?? null;
const total = (groups) => groups.reduce((n, g) => n + (g.size ?? 0), 0);

test("den, der styrter, bliver ude af gruppen, også når gruppen på samme stykke samles med feltet og stadig nævner ham", () => {
  const story = stage(at(45, 45, "incident", { rider_id: "b1", kind: "crash", outcome: "time_loss" }),
    at(50, 48, "group_merged", { group_id: "breakaway-0", into_group_id: "peloton-0", rider_ids: ["b1", "b2"] }),
    gap(50, "peloton-0", 0), gap(50, "solo-m10-2-0", 40));
  assert.deepEqual(ridersOf(story, 50, "solo-m10-2-0"), ["b1"]);
  assert.ok(!ridersOf(story, 50, "peloton-0").includes("b1"));
});

test("næste gang loggen måler, gælder dens navnelister igen: han kan køre med en gruppe efter styrtet", () => {
  const story = stage(at(45, 45, "incident", { rider_id: "b1", kind: "crash", outcome: "time_loss" }),
    gap(50, "breakaway-0", 0), gap(50, "solo-m10-2-0", 40),
    at(60, 55, "group_merged", { group_id: "solo-m10-2-0", into_group_id: "peloton-0", rider_ids: ["b1"] }), gap(60, "breakaway-0", 0), gap(60, "peloton-0", 60));
  assert.ok(ridersOf(story, 60, "peloton-0").includes("b1"));
});

test("kører et nyt udbrud væk, bliver rytterne dér, selv om deres gamle gruppe samles på samme stykke", () => {
  const story = stage(at(50, 44, "breakaway_formed", { group_id: "breakaway-1", rider_ids: ["b1", "p1"], reformation: true }),
    at(50, 48, "group_merged", { group_id: "breakaway-0", into_group_id: "peloton-0", rider_ids: ["b1", "b2"] }),
    gap(50, "breakaway-1", 0), gap(50, "peloton-0", 30));
  assert.deepEqual(ridersOf(story, 50, "breakaway-1"), ["b1", "p1"]);
  assert.ok(ridersOf(story, 50, "peloton-0").includes("b2"));
});

test("er gruppen selv gået op i en anden, følger de, der kommer op til den, med derhen", () => {
  const story = stage(at(50, 46, "group_merged", { group_id: "chase-1", into_group_id: "peloton-0", rider_ids: ["p1", "p2"] }),
    at(50, 47, "group_merged", { group_id: "gruppetto-9", into_group_id: "chase-1", rider_ids: ["p3"] }),
    gap(50, "breakaway-0", 0), gap(50, "peloton-0", 60));
  assert.equal(ridersOf(story, 50, "chase-1"), null, "gruppen findes ikke længere");
  assert.deepEqual(ridersOf(story, 50, "peloton-0"), ["p1", "p2", "p3"]);
});

test("nævner loggen en ny enlig gruppe uden navn, er det den ene rytter, der venter på sin gruppe", () => {
  const fall = (rider_id) => at(45, 45, "incident", { rider_id, kind: "crash", cause: "descent", outcome: "time_loss" });
  const one = groupsAt(stage(fall("p5"), gap(50, "breakaway-0", 0), gap(50, "solo-77", 200)), 50).find((g) => g.group_id === "solo-77");
  assert.deepEqual([one.rider_ids, one.size, one.members_inferred], [["p5"], 1, true]);
  // Venter to, og siger loggen aldrig, hvem der er i gruppen, gættes der ikke.
  const two = stage(fall("p5"), fall("p6"), gap(50, "breakaway-0", 0), gap(50, "solo-77", 200));
  assert.equal(ridersOf(two, 50, "solo-77"), null);
  assert.deepEqual(two.snapshots.find((x) => x.km === 50).pending_rider_ids, ["p5", "p6"]);
});

test("styrter to på samme stykke, siger loggens senere samling, hvem der kørte i hvilken gruppe", () => {
  const fall = (rider_id, km) => at(km, km, "incident", { rider_id, kind: "crash", cause: "descent", outcome: "time_loss" });
  const story = stage(fall("p5", 44), fall("p6", 45), gap(50, "breakaway-0", 0), gap(50, "peloton-0", 60), gap(50, "solo-77", 90), gap(50, "solo-78", 200),
    at(60, 58, "group_merged", { group_id: "solo-77", into_group_id: "peloton-0", rider_ids: ["p6"] }), gap(60, "peloton-0", 60));
  assert.deepEqual(ridersOf(story, 50, "solo-77"), ["p6"]);
  assert.deepEqual(ridersOf(story, 50, "solo-78"), ["p5"], "så er den anden den, der er tilbage");
  assert.deepEqual(story.group_spans.filter((x) => /^solo-7/.test(x.group_id)).map((x) => [x.group_id, x.from_km]).sort(), [["solo-77", 45], ["solo-78", 44]], "de har kørt alene siden styrtet");
  for (const frame of replayFrames(story, { finaleKm: 60, stepKm: 0.5 }).filter((f) => f.km >= 40 && f.km < 100)) assert.equal(total(frame.groups), FIELD, `km ${frame.km}`);
});

// Loggen skriver angrebet ved km 44 først ved stykkets slutning, km 50. Imens er b1 styrtet ved km 47.
const attackThenCrash = (...rest) => stage(at(47, 47, "incident", { rider_id: "b1", kind: "crash", outcome: "time_loss" }),
  at(50, 44, "finale_attack", { group_id: "solo-1000", source_group_id: "breakaway-0", rider_ids: ["b1"], gained_seconds: 10 }),
  gap(50, "breakaway-0", 10), gap(50, "peloton-0", 70), gap(50, "solo-m10-2-0", 40), ...rest);

test("angriber en rytter og styrter bagefter på samme stykke, er begge dele fortalt, og filmen har ham det rette sted imens", () => {
  const story = attackThenCrash();
  const attack = story.moments.find((m) => m.type === "finale_attack");
  assert.deepEqual([attack?.km, attack?.data.rider_ids], [44, ["b1"]]);
  assert.deepEqual(ridersOf(story, 50, "solo-m10-2-0"), ["b1"]);
  assert.equal(ridersOf(story, 50, "solo-1000"), null, "angrebet sluttede ved styrtet");
  const span = story.group_spans.find((s) => s.group_id === "solo-1000");
  assert.deepEqual([span.from_km, span.to_km, span.into_group_id, span.rider_ids], [44, 47, "solo-m10-2-0", ["b1"]]);
  const frames = replayFrames(story, { finaleKm: 60, stepKm: 0.5 });
  const ids = (km) => frames.find((f) => f.km === km).groups.map((g) => g.group_id);
  assert.ok(ids(45.5).includes("solo-1000") && !ids(45.5).includes("solo-m10-2-0"), ids(45.5).join());
  assert.ok(!ids(48).includes("solo-1000") && ids(48).includes("solo-m10-2-0"), ids(48).join());
  for (const f of frames.filter((x) => x.km > 40 && x.km < 60)) assert.equal(total(f.groups), FIELD, `km ${f.km}`);
});

test("ved en top mellem angrebet og styrtet kører rytteren alene foran", () => {
  const story = buildRaceStory({ timelineVersion: 2, events: [
    at(0, 0, "stage_start", { field_count: FIELD, distance_km: 100, profile_type: "hilly" }),
    at(10, 10, "breakaway_formed", { group_id: "breakaway-0", rider_ids: ["b1", "b2"] }), gap(40, "breakaway-0", 0), gap(40, "peloton-0", 60),
    at(46, 46, "kom_passage", { name: "Col Test", category: "2", top: [{ rider_id: "b1", points: 5 }] }),
    at(47, 47, "incident", { rider_id: "b1", kind: "crash", outcome: "time_loss" }),
    at(50, 44, "finale_attack", { group_id: "solo-1000", source_group_id: "breakaway-0", rider_ids: ["b1"], gained_seconds: 10 }),
    gap(50, "breakaway-0", 0), gap(50, "peloton-0", 60), gap(50, "solo-m10-2-0", 40), at(100, 100, "finish", {}),
  ] });
  const top = story.checkpoints.find((c) => c.km === 46);
  assert.deepEqual(top.groups.find((g) => g.rider_ids.includes("b1"))?.group_id, "solo-1000");
});

test("er rytteren styrtet, før hans gamle gruppe samles med feltet, står der ingen linje om en samling uden ryttere", () => {
  const story = stage(at(30, 29, "finale_attack", { group_id: "solo-1000", source_group_id: "breakaway-0", rider_ids: ["b1"], gained_seconds: 10 }),
    at(45, 45, "incident", { rider_id: "b1", kind: "crash", outcome: "time_loss" }),
    at(48, 48, "group_merged", { group_id: "solo-1000", into_group_id: "peloton-0", rider_ids: ["b1"] }),
    gap(50, "breakaway-0", 0), gap(50, "solo-m10-2-0", 40));
  assert.equal(story.moments.some((m) => m.type === "group_merged"), false);
  assert.deepEqual(ridersOf(story, 50, "solo-m10-2-0"), ["b1"]);
});

const crash = (rider_id, km, more = {}) => at(km, km, "incident", { rider_id, kind: "crash", outcome: "time_loss", ...more });
const merge = (km, group_id, into_group_id, rider_ids) => at(50, km, "group_merged", { group_id, into_group_id, rider_ids });
const field = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `p${from + i}`);
/** Hele feltet er med på vejen frem til `km`, og ingen gruppe lever videre uden ryttere. */
const complete = (story, km) => {
  const seen = replayFrames(story, { finaleKm: 60, stepKm: 0.5 }).filter((f) => f.km > 40 && f.km < km);
  assert.ok(seen.length > 10);
  for (const frame of seen) assert.equal(total(frame.groups), FIELD, `km ${frame.km}`);
};

test("er han kommet tilbage efter styrtet, følger han med, når gruppen på samme stykke kører op til en anden", () => {
  const story = stage(crash("p5", 43), merge(47, "solo-m10-2-0", "peloton-0", ["p5"]), merge(49, "peloton-0", "chase-1", field(4, 18)),
    gap(50, "breakaway-0", 0), gap(50, "chase-1", 90), gap(50, "gruppetto-9", 120));
  assert.equal(ridersOf(story, 50, "peloton-0"), null, "feltet lever ikke videre med ham alene");
  assert.ok(ridersOf(story, 50, "chase-1").includes("p5"));
  assert.equal(total(groupsAt(story, 50)), FIELD);
  complete(story, 50);
});

test("er han kommet op til feltet, følger han ikke den gruppe, han sad i før styrtet", () => {
  const story = stage(crash("p1", 43), merge(47, "solo-m10-2-0", "peloton-0", ["p1"]), merge(48, "chase-1", "gruppetto-9", ["p1", "p2"]),
    gap(50, "breakaway-0", 0), gap(50, "peloton-0", 60), gap(50, "gruppetto-9", 120));
  assert.ok(ridersOf(story, 50, "peloton-0").includes("p1"));
  assert.deepEqual(ridersOf(story, 50, "gruppetto-9"), ["p2", "p3"]);
});

test("bliver et nyt udbrud hentet på samme stykke, følger rytterne med feltet videre", () => {
  const story = stage(at(50, 43, "breakaway_formed", { group_id: "breakaway-1", rider_ids: ["p5", "p6"], reformation: true }),
    merge(47, "breakaway-1", "peloton-0", ["p5", "p6"]), merge(49, "peloton-0", "chase-1", field(4, 18)), gap(50, "breakaway-0", 0), gap(50, "chase-1", 90), gap(50, "gruppetto-9", 120));
  assert.equal(ridersOf(story, 50, "peloton-0"), null);
  assert.equal(total(groupsAt(story, 50)), FIELD);
});

test("angriber en rytter fra det nye udbrud på samme stykke, kører rytteren alene, og angrebet er fortalt", () => {
  const story = stage(at(50, 43, "breakaway_formed", { group_id: "breakaway-1", rider_ids: ["b1", "p5"], reformation: true }),
    at(50, 47, "finale_attack", { group_id: "solo-1000", source_group_id: "breakaway-1", rider_ids: ["p5"], gained_seconds: 10 }),
    gap(50, "solo-1000", 0), gap(50, "breakaway-1", 10), gap(50, "peloton-0", 60));
  assert.deepEqual(ridersOf(story, 50, "solo-1000"), ["p5"]);
  assert.deepEqual(ridersOf(story, 50, "breakaway-1"), ["b1"]);
  assert.equal(story.moments.filter((m) => m.type === "finale_attack").length, 1);
});

test("bliver den styrtede hentet, før loggen har målt den enlige gruppe, er rytteren i den nye gruppe", () => {
  const story = stage(crash("p5", 43, { cause: "descent" }), merge(48, "solo-77", "chase-1", ["p5"]), gap(50, "breakaway-0", 0), gap(50, "peloton-0", 60), gap(50, "chase-1", 90));
  assert.ok(ridersOf(story, 50, "chase-1").includes("p5"));
  assert.deepEqual(story.snapshots.find((x) => x.km === 50).pending_rider_ids, []);
  assert.equal(story.moments.filter((m) => m.type === "group_merged").length, 1);
});

test("skriver loggen indhentningen lige før samlingen, er den styrtede stadig med i den nye gruppe", () => {
  const story = stage(crash("b1", 43, { cause: "descent" }), at(50, 47, "breakaway_caught", { group_id: "solo-77", rider_ids: ["b1"], chase_group_id: "peloton-0" }), merge(47, "solo-77", "peloton-0", ["b1"]),
    gap(50, "breakaway-0", 0), gap(50, "peloton-0", 60), gap(50, "chase-1", 90));
  assert.ok(ridersOf(story, 50, "peloton-0").includes("b1"));
  assert.deepEqual(story.snapshots.find((x) => x.km === 50).pending_rider_ids, []);
});

test("et angreb, motoren skrev før det nye udbrud på samme stykke, tager ikke udbryderne med tilbage", () => {
  // Motoren regner nedkørselsangrebet først, men giver det stykkets slutning som sted. Udbruddet står derfor før det i loggen.
  const story = stage(at(50, 47, "breakaway_formed", { group_id: "breakaway-1", rider_ids: ["p5", "p6"], reformation: true }),
    at(50, 50, "finale_attack", { group_id: "gruppetto-5000", rider_ids: field(4, 14), gained_seconds: 10 }), gap(50, "breakaway-1", 0), gap(50, "gruppetto-5000", 30), gap(50, "peloton-0", 60));
  assert.deepEqual(ridersOf(story, 50, "breakaway-1"), ["p5", "p6"]);
  const attack = ridersOf(story, 50, "gruppetto-5000");
  assert.ok(attack.includes("p4") && !attack.includes("p5") && !attack.includes("p6"));
  assert.equal(total(groupsAt(story, 50)), FIELD);
});

test("angriber en rytter, der er styrtet og kommet tilbage, er angrebet med, men en gammel gruppe er ikke et nyt angreb", () => {
  const back = [crash("p1", 43), merge(46, "solo-m10-2-0", "peloton-0", ["p1"])];
  const attack = (group_id, rider_ids) => at(50, 48, "finale_attack", { group_id, rider_ids, gained_seconds: 10 });
  const own = stage(...back, attack("solo-1000", ["p1"]), gap(50, "solo-1000", 0), gap(50, "peloton-0", 60));
  assert.deepEqual(ridersOf(own, 50, "solo-1000"), ["p1"]);
  const old = stage(...back, attack("chase-1", ["p1", "p2", "p3"]), gap(50, "peloton-0", 60), gap(50, "chase-1", 90));
  assert.deepEqual(ridersOf(old, 50, "chase-1"), ["p2", "p3"]);
  assert.ok(ridersOf(old, 50, "peloton-0").includes("p1"));
});

test("slipper en rytter det nye udbrud på samme stykke, kører rytteren i sin egen gruppe", () => {
  const story = stage(at(50, 43, "breakaway_formed", { group_id: "breakaway-1", rider_ids: ["b1", "p5"], reformation: true }),
    at(50, 47, "breakaway_dropped", { group_id: "solo-1000", from_group_id: "breakaway-1", rider_ids: ["p5"], gap_seconds: 20 }), gap(50, "breakaway-1", 0), gap(50, "solo-1000", 20), gap(50, "peloton-0", 60));
  assert.deepEqual([ridersOf(story, 50, "solo-1000"), ridersOf(story, 50, "breakaway-1")], [["p5"], ["b1"]]);
});

test("er udbruddet samlet med feltet uden en navneliste, følger rytterne stadig med feltet videre", () => {
  const story = stage(at(50, 43, "breakaway_formed", { group_id: "breakaway-1", rider_ids: ["p5", "p6"], reformation: true }),
    merge(47, "breakaway-1", "peloton-0", undefined), merge(49, "peloton-0", "chase-1", field(4, 18)), gap(50, "breakaway-0", 0), gap(50, "chase-1", 90), gap(50, "gruppetto-9", 120));
  assert.equal(ridersOf(story, 50, "peloton-0"), null);
  assert.equal(total(groupsAt(story, 50)), FIELD);
});

test("en gammel udgåelse, loggen aldrig gav en gruppe, giver ikke den næste styrtede en andens gruppe", () => {
  // p2 udgår før målingen ved km 40. Derefter styrter p5 og p6 på samme stykke: solo-m10-2-0 er p5, solo-m10-2-1 er p6.
  const story = buildRaceStory({ timelineVersion: 2, events: [
    at(0, 0, "stage_start", { field_count: FIELD, distance_km: 100, profile_type: "hilly" }),
    at(10, 10, "breakaway_formed", { group_id: "breakaway-0", rider_ids: ["b1", "b2"] }),
    crash("p2", 25, { outcome: "abandoned" }), gap(40, "breakaway-0", 0), gap(40, "peloton-0", 60),
    crash("p6", 44), crash("p5", 45), gap(50, "breakaway-0", 0), gap(50, "peloton-0", 60), gap(50, "solo-m10-2-0", 90), gap(50, "solo-m10-2-1", 200), at(100, 100, "finish", {}),
  ] });
  assert.deepEqual([ridersOf(story, 50, "solo-m10-2-0"), ridersOf(story, 50, "solo-m10-2-1")], [["p5"], ["p6"]]);
});

test("kører gruppen igen efter en samling, går de næste op i den selv", () => {
  const story = stage(merge(43, "chase-1", "peloton-0", ["p1", "p2"]), at(50, 45, "peloton_splits", { group_id: "chase-1", source_group_id: "peloton-0", rider_ids: ["p1", "p2"], cause: "mixed", gap_seconds: 20 }),
    merge(48, "gruppetto-9", "chase-1", ["p3"]), gap(50, "breakaway-0", 0), gap(50, "peloton-0", 60), gap(50, "chase-1", 90));
  assert.deepEqual(ridersOf(story, 50, "chase-1"), ["p1", "p2", "p3"]);
});

test("en enlig gruppe uden navn får aldrig en rytter, som venter på et andet uhelds gruppe", () => {
  // p5 styrter uden en årsag i loggen og venter på solo-m10-2-0. solo-77 er en andens.
  const story = stage(crash("p5", 44), gap(50, "breakaway-0", 0), gap(50, "solo-77", 200));
  assert.equal(ridersOf(story, 50, "solo-77"), null);
  assert.deepEqual(story.snapshots.find((x) => x.km === 50).pending_rider_ids, ["p5"]);
});

test("nævner loggen den ene ventende i en anden gruppe senere, er det ikke ham, der kører i den første", () => {
  const story = stage(crash("p5", 44, { cause: "descent" }), gap(50, "breakaway-0", 0), gap(50, "solo-77", 90), gap(50, "solo-78", 200),
    at(60, 58, "group_merged", { group_id: "solo-78", into_group_id: "peloton-0", rider_ids: ["p5"] }), gap(60, "peloton-0", 60));
  assert.deepEqual([ridersOf(story, 50, "solo-77"), ridersOf(story, 50, "solo-78")], [null, ["p5"]]);
});

test("udbruddets historie læses af loggen, som den er skrevet: mærker og træthed bygger på den samme", () => {
  // b1 er sat af udbruddet, styrter, og den gamle gruppe hentes af en fra feltet. b1 kommer først i mål.
  const events = [
    at(0, 0, "stage_start", { field_count: FIELD, distance_km: 100, profile_type: "hilly" }),
    at(10, 10, "breakaway_formed", { group_id: "breakaway-0", rider_ids: ["b1", "b2"] }),
    at(40, 35, "peloton_splits", { group_id: "chase-9", source_group_id: "breakaway-0", rider_ids: ["b1"], cause: "mixed", gap_seconds: 20 }),
    at(40, 36, "peloton_splits", { group_id: "chase-1", source_group_id: "peloton-0", rider_ids: ["p1"], cause: "mixed", gap_seconds: 20 }),
    gap(40, "breakaway-0", 0), gap(40, "chase-9", 20), gap(40, "chase-1", 40), gap(40, "peloton-0", 60),
    crash("b1", 45), merge(48, "chase-9", "chase-1", ["b1"]), gap(50, "breakaway-0", 0), gap(50, "peloton-0", 60), at(100, 100, "finish", {}),
  ];
  const results = ["b1", "b2", ...field(1, 18)].map((rider_id, n) => ({ rider_id, rank: n + 1, finish_time: n * 10 }));
  const outcome = (log) => { const history = deriveParticipationHistory(log, []); return settleBreakawayOutcome(history.riders.get("b1"), nonEscapeeAheadByRider(history, results).get("b1") ?? null); };
  const settled = events.map((e) => (e.type === "group_merged" ? { ...e, params: { ...e.params, rider_ids: [] } } : e));
  assert.notEqual(outcome(events), outcome(settled), "prøven har en rytter, hvor de to læsninger er forskellige");
  assert.equal(buildRaceStory({ timelineVersion: 2, events, results }).breakaway.outcomes.b1, outcome(events));
});

test("samles tre grupper på samme sted, forsvinder ingen: alle er med hele vejen frem til næste måling", () => {
  // Loggen har dem i den rigtige orden: først de bageste op til den midterste, så alle op til feltet.
  const story = stage(at(50, 46, "group_merged", { group_id: "gruppetto-9", into_group_id: "chase-1", rider_ids: ["p3"] }),
    at(50, 46, "group_merged", { group_id: "chase-1", into_group_id: "peloton-0", rider_ids: ["p1", "p2", "p3"] }),
    gap(50, "breakaway-0", 0), gap(50, "peloton-0", 60));
  const frames = replayFrames(story, { finaleKm: 60, stepKm: 0.5 }).filter((f) => f.km > 40 && f.km < 50);
  assert.ok(frames.length > 10);
  for (const frame of frames) assert.equal(total(frame.groups), FIELD, `km ${frame.km}`);
});

test("på motorens egne etaper er hele feltet med ved hver måling, og ingen er i to grupper", () => {
  const field = frozenField().length;
  let snapshots = 0;
  for (const row of frozenStages()) for (const seed of ["en-gruppe-a", "en-gruppe-b"]) {
    const { events } = frozenStageOutput(row, seed, "s5_profiles_v3").timeline;
    const story = buildRaceStory({ events, timelineVersion: 2 });
    for (const snapshot of story.snapshots) {
      const where = `${row.profile_type}#${row.stage_number} ${seed}, km ${snapshot.km}`;
      const named = snapshot.groups.flatMap((g) => g.rider_ids);
      assert.equal(new Set(named).size, named.length, where);
      assert.equal(total(snapshot.groups) + snapshot.out_rider_ids.length + snapshot.pending_rider_ids.length, field, where);
      snapshots++;
    }
  }
  assert.ok(snapshots > 100);
});
