// #8045: angrebets forløb læst af den gemte løbslog. Fixturen er tre afviklede etaper
// (anonymiseret: rytter-id'er er aliaser, stigningerne er omdøbt, hold er fjernet).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { attackStory8045, attackStoryLines8045, climbAttackFacts8045, climbAttackOutcomes8045, climbAttackStarts8045, descentGains8045, earlyAttackLines8045, failedClimbAttacks8045, gapParts8045, lastClimb8045, provenClimbGains8045 } from "./raceAttackStory8045.js";
import { eventsForViewer } from "./ownEventVisibility7725.js";

const FIXTURE = JSON.parse(readFileSync(new URL("./raceAttackStory8045.fixture.json", import.meta.url), "utf8"));

function story(stage) {
  return attackStory8045(stage.events, { timelineVersion: stage.timeline_version, climbs: stage.climbs, distanceKm: stage.distance_km });
}

function byRider(entries) {
  const m = new Map();
  for (const e of entries) {
    if (!m.has(e.rider_id)) m.set(e.rider_id, []);
    m.get(e.rider_id).push(e);
  }
  return m;
}

const OUTCOMES = new Set(["caught", "dropped", "held", "level"]);

function assertHonest(entries, stage) {
  const top = lastClimb8045(stage.climbs, stage.distance_km);
  for (const [rider, list] of byRider(entries)) {
    assert.equal(list[0].phase, "started", `${rider}: forløbet begynder med angrebet`);
    assert.ok(list[0].km >= top.foot - 1e-9, `${rider}: angrebet ligger på den sidste stigning`);
    let lastKm = -Infinity;
    let lastTime = -Infinity;
    let outcomes = 0;
    for (const e of list) {
      assert.ok(Number.isFinite(e.km), `${rider}: hver hændelse har et punkt`);
      assert.ok(e.km >= lastKm - 1e-9, `${rider}: kronologisk på vejen`);
      lastKm = e.km;
      if (e.time != null) {
        assert.ok(e.time >= lastTime - 1e-9, `${rider}: kronologisk i tid`);
        lastTime = e.time;
      }
      if (OUTCOMES.has(e.phase)) outcomes += 1;
      if (e.phase === "held" || e.phase === "checkpoint") assert.ok(e.gap_seconds > 0, `${rider}: et forspring er altid foran`);
    }
    assert.ok(outcomes <= 2, `${rider}: højst ét udfald (plus en indhentning efter toppen)`);
  }
}

test("#8846 #8812: hverken foden, opgaveskiftet eller et slutresultat er et startstempel", () => {
  const stage = FIXTURE["summit-shattered-field"];
  assert.ok(stage.events.some((e) => e.type === "stage_plan_leg" && e.params.task === "attack"));
  assert.ok(stage.events.some((e) => e.type === "all_out_cracked"));
  assert.ok(stage.events.some((e) => e.type === "all_out_gain"));
  const crack = stage.events.find((e) => e.type === "all_out_cracked");
  assert.deepEqual(story(stage).map((e) => [e.phase, e.cause, e.rider_id, e.km, e.time]), [
    ["dropped", "out_of_strength", crack.params.rider_id, crack.params.exact_km, crack.params.exact_time],
  ]);
  assert.deepEqual(story(FIXTURE["summit-front-group-dissolves"]), []);
});

test("#8846 #8812: de dokumenterede ryk frem i den anden prøve bevares med egne punkter", () => {
  const stage = FIXTURE["summit-front-group-splinters"];
  const entries = story(stage);
  assertHonest(entries, stage);
  const splits = stage.events.filter((e) => e.type === "peloton_splits" && e.params.gap_seconds < 0);
  assert.ok(splits.length > 0);
  assert.deepEqual(entries.filter((e) => e.phase === "started").map((e) => [e.rider_id, e.km, e.time]),
    splits.flatMap(({ params: p }) => p.rider_ids.map((id) => [id, p.exact_km, p.exact_time])));
  assert.ok(!entries.some((e) => e.phase === "away"), "samme split fortælles kun én gang");
  const held = entries.filter((e) => e.phase === "held");
  const finish = stage.events.find((e) => e.type === "finish");
  assert.equal(held.length, splits.length);
  for (const h of held) {
    const source = splits.find((e) => e.params.rider_ids.includes(h.rider_id)).params.source_group_id;
    const ref = stage.events.find((e) => e.type === "gap_update" && e.params.group_id === source && e.km === h.km);
    // Samme hele tal som resultatlisten: gruppens afstand til vinderen minus rytterens.
    assert.equal(h.gap_seconds, Math.round(ref.params.gap_seconds) - Math.round(h.time - finish.params.exact_time));
  }
});

const options = { timelineVersion: 2, climbs: [{ name: "Col", crest_km: 100, length_km: 20 }], distanceKm: 100 };
const attempt = (km, rider, time = null) => ({
  km, type: "finale_attack", params: { rider_id: rider, exact_km: km, exact_time: time },
});

test("#8846: straks fulgt, ingen afstand, ingen lånt tid eller udfald fra en afbrudt log", () => {
  const plan = [leg(80, "a", "attack"), gap(80, "peloton-0", null, 0)];
  assert.deepEqual(attackStory8045(plan, options), []);
  const events = [...plan, gap(85, "peloton-0", 350, 0), attempt(85, "a"), attempt(85, "b", 352)];
  const starts = attackStory8045(events, options);
  assert.deepEqual(starts.map((e) => [e.phase, e.km, e.time]), [["started", 85, null], ["started", 85, 352]]);
  assert.equal(attackStoryLines8045(starts).length, 2);
  assert.deepEqual(attackStory8045([...events, gap(100, "peloton-0", null, 0)], options), starts);
  assert.deepEqual(attackStory8045([...events, gap(100, "peloton-0", 720, 0)], options), starts);
  const own = { type: "all_out_gain", km: 100, params: { rider_id: "a", exact_time: null } };
  assert.deepEqual(attackStory8045([...events, own, gap(100, "peloton-0", 720, 0)], options), starts);
});

test("#8846: kun faktiske forsøg, aldrig placering, nedkørsel, ugyldigt sted eller passivt split", () => {
  for (const extra of [{ kind: "stage_decided" }, { kind: "placement_gap" }, { kind: "gap_survived" },
    { kind: "carried_gap_held" }, { direction: "descent" }, { rider_id: "" }]) {
    const e = attempt(85, "a");
    Object.assign(e.params, extra);
    assert.deepEqual(attackStory8045([e], options), []);
  }
  assert.deepEqual(attackStory8045([attempt(null, "a"), attempt(79, "a"), attempt(101, "a"),
    { km: 86, type: "peloton_splits", params: { rider_ids: ["a"], group_id: "g", source_group_id: "peloton-0", gap_seconds: 10 } }], options), []);
});

test("#8846: præcise steder i samme segment, ingen fremtidig årsag eller tid fra et andet punkt", () => {
  const launch = { km: 100, type: "finale_attack", params: { rider_id: "a", exact_km: 82, exact_time: 333 } };
  const lost = { km: 100, type: "peloton_splits", params: { source_group_id: "peloton-0", group_id: "g", rider_ids: ["a"], gap_seconds: 5, exact_km: 83, exact_time: null } };
  const later = { km: 100, type: "all_out_cracked", params: { rider_id: "a", exact_km: 97, exact_time: 520 } };
  const prefix = attackStory8045([launch, lost], options);
  assert.deepEqual(prefix.map((e) => [e.phase, e.km, e.time, e.cause]), [["started", 82, 333, undefined], ["dropped", 83, null, "outpaced"]]);
  assert.deepEqual(attackStory8045([lost, later, launch], options), prefix);
  assert.deepEqual(attackStory8045([launch, later, lost, gap(100, "g", 550, 0)], options), prefix);
});

test("#8846: ingen udledning af afstand ved manglende gruppeur, heller ikke ved mål", () => {
  const split = { km: 85, type: "peloton_splits", params: { cause: "attack", source_group_id: "peloton-0", group_id: "g", rider_ids: ["a"], gap_seconds: -5, exact_km: 81.5, exact_time: 332 } };
  const events = [split, gap(85, "g", null, 0), gap(85, "peloton-0", 400, 10), gap(100, "g", 500, 0), gap(100, "peloton-0", null, 25)];
  assert.deepEqual(attackStory8045(events, options).map((e) => e.phase), ["started"]);
});

test("#8846: en anden referencegruppe giver ikke automatisk angriberen feltets ur", () => {
  const start = { type: "attack_story", km: 82, params: { phase: "started", rider_id: "a",
    reference_group_id: "chasers", exact_time: 400 } };
  const read = (events) => attackStory8045(events, options).map((e) => [e.phase, e.km, e.gap_seconds]);
  const clocks = [gap(87, "peloton-0", 460, 0), gap(87, "chasers", 465, 5),
    gap(100, "peloton-0", 620, 0), gap(100, "chasers", 630, 10)];
  assert.deepEqual(read([start, ...clocks]), [["started", 82, undefined]]);
  const split = { type: "peloton_splits", km: 88, params: { source_group_id: "chasers",
    group_id: "peloton-0", rider_ids: ["a"], gap_seconds: -3, exact_time: 470 } };
  assert.deepEqual(read([start, ...clocks, split]), [
    ["started", 82, undefined], ["away", 88, undefined], ["held", 100, 10],
  ]);
});

// ── Syntetiske etaper for faserne, der ikke findes i fixturen ──────────────

function leg(km, rider, task) {
  return { km, type: "stage_plan_leg", params: { rider_id: rider, task, exact_km: km } };
}
function gap(km, group, time, seconds) {
  return { km, type: "gap_update", params: { group_id: group, exact_km: km, exact_time: time, gap_seconds: seconds } };
}

test("#8846: straks fulgt split og afbrydelse giver hverken forspring eller indhentning", () => {
  const split = { type: "peloton_splits", km: 90, params: { exact_km: 81, exact_time: 321, cause: "attack", source_group_id: "peloton-0", group_id: "g", rider_ids: ["a"], gap_seconds: 0 } };
  const contact = { type: "group_merged", km: 90, params: { exact_km: 81, exact_time: 321, group_id: "g", into_group_id: "peloton-0", rider_ids: ["a"] } };
  const events = [split, contact, gap(100, "peloton-0", 510, 0)];
  assert.deepEqual(attackStory8045(events, options).map((e) => [e.phase, e.km, e.time]), [["started", 81, 321]]);
  const stop = { km: 87, type: "incident", params: { rider_id: "a", outcome: "abandoned" } };
  const resumed = JSON.parse(JSON.stringify([split, stop, gap(100, "g", 500, 0), gap(100, "peloton-0", 530, 30)]));
  assert.deepEqual(attackStory8045(resumed, options), attackStory8045([split], options));
  const limit = { type: "outside_time_limit", km: 88, params: { rider_ids: ["a"] } };
  for (const end of [limit, stop]) {
    assert.deepEqual(attackStory8045([split, end, attempt(95, "a")], options), attackStory8045([split], options));
  }
});

test("#8846: et knæk kan kun forklare en dokumenteret angribers tab af kontakt på eller efter punktet", () => {
  const start = { type: "attack_story", km: 90, params: { phase: "started", rider_id: "a", exact_km: 84, exact_time: 321, reference_group_id: "peloton-0" } };
  const crack = { type: "all_out_cracked", km: 90, params: { rider_id: "a", exact_km: 85, exact_time: 327 } };
  const lost = { type: "peloton_splits", km: 90, params: { source_group_id: "peloton-0", group_id: "g", rider_ids: ["a"], gap_seconds: 4, exact_km: 85, exact_time: 327 } };
  assert.deepEqual(attackStory8045([lost, crack, start], options).map((e) => [e.phase, e.cause]), [["started", undefined], ["dropped", "cracked"]]);
  assert.deepEqual(attackStory8045([crack], options), []);
});

test("#8045 forspring ved hver ægte grænse, vokser og skrumper, og hentet ved kontaktpunktet", () => {
  const events = [
    { km: 0, type: "stage_start", params: { distance_km: 100, field_count: 10, exact_km: 0, exact_time: 0 } },
    gap(80, "peloton-0", 8000, 0),
    attempt(80, "r1"),
    attempt(80, "r2"),
    { km: 85, type: "peloton_splits", params: { group_id: "solo-1", source_group_id: "peloton-0", rider_ids: ["r1"], gap_seconds: -40, exact_km: 81.2, exact_time: 8120 } },
    gap(85, "solo-1", 8500, 0),
    gap(85, "peloton-0", 8515, 15),
    gap(90, "solo-1", 9000, 0),
    gap(90, "peloton-0", 9045, 45),
    gap(95, "solo-1", 9500, 0),
    gap(95, "peloton-0", 9520, 20),
    { km: 100, type: "group_merged", params: { group_id: "solo-1", into_group_id: "peloton-0", rider_ids: ["r1"], exact_km: 98.4, exact_time: 9840 } },
    gap(100, "peloton-0", 10000, 0),
    { type: "finish", km: 100, params: { exact_time: 10000, top: [{ rider_id: "r2", rank: 1 }] } },
  ];
  const climbs = [{ name: "Climb", crest_km: 100, length_km: 20 }];
  const entries = attackStory8045(events, { timelineVersion: 2, climbs, distanceKm: 100 });
  const r1 = entries.filter((e) => e.rider_id === "r1");
  assert.deepEqual(r1.map((e) => e.phase), ["started", "away", "checkpoint", "checkpoint", "checkpoint", "caught"]);
  assert.deepEqual(r1.filter((e) => e.phase === "checkpoint").map((e) => [e.km, e.gap_seconds, e.trend]), [[85, 15, null], [90, 45, "growing"], [95, 20, "shrinking"]]);
  const caught = r1.at(-1);
  assert.equal(caught.km, 98.4);
  assert.equal(caught.time, 9840);
  assert.equal(caught.group, "peloton");
  // Den anden angriber kom aldrig væk: han når målet med feltet, uden tidsgevinst.
  assert.deepEqual(entries.filter((e) => e.rider_id === "r2").map((e) => e.phase), ["started", "level"]);
  assertHonest(entries, { climbs, distance_km: 100 });
});

test("#8045 stigningen topper før mål: holder til toppen, hentes senere på nedkørslen", () => {
  const events = [
    { km: 0, type: "stage_start", params: { distance_km: 100, field_count: 10 } },
    gap(50, "peloton-0", 5000, 0),
    attempt(50, "r1"),
    { km: 60, type: "peloton_splits", params: { group_id: "solo-1", source_group_id: "peloton-0", rider_ids: ["r1"], gap_seconds: -30, exact_km: 52.5, exact_time: 5250 } },
    gap(60, "solo-1", 6000, 0),
    gap(60, "peloton-0", 6030, 30),
    { km: 80, type: "group_merged", params: { group_id: "solo-1", into_group_id: "peloton-0", rider_ids: ["r1"], exact_km: 74.1, exact_time: 7410 } },
    gap(100, "peloton-0", 10000, 0),
  ];
  const entries = attackStory8045(events, { timelineVersion: 2, climbs: [{ name: "Col", crest_km: 60, length_km: 10 }], distanceKm: 100 });
  assert.deepEqual(entries.map((e) => [e.phase, e.km]), [["started", 50], ["away", 52.5], ["held", 60], ["caught", 74.1]]);
  assert.equal(entries[2].at, "top");
  assert.equal(entries[2].gap_seconds, 30);
});

test("#8045 angriberen i flertallet, der falder bagud, er sat af dem foran", () => {
  const events = [
    { km: 0, type: "stage_start", params: { distance_km: 100, field_count: 10 } },
    gap(90, "peloton-0", 9000, 0),
    attempt(90, "r1"),
    { km: 95, type: "peloton_splits", params: { group_id: "peloton-1", source_group_id: "peloton-0", rider_ids: ["r1", "r2", "r3", "r4", "r5", "r6"], gap_seconds: 20, exact_km: 93, exact_time: 9300 } },
    gap(100, "peloton-0", 10000, 0),
    gap(100, "peloton-1", 10020, 20),
  ];
  const entries = attackStory8045(events, { timelineVersion: 2, climbs: [{ name: "Col", crest_km: 100, length_km: 15 }], distanceKm: 100 });
  assert.deepEqual(entries.map((e) => [e.phase, e.km]), [["started", 90], ["dropped", 93]]);
});

test("#8045 Codex P2: toppens egen tid bruges før nedkørsel til mål", () => {
  const events = [
    { km: 0, type: "stage_start", params: { distance_km: 100, field_count: 10 } },
    gap(50, "peloton-0", 5000, 0),
    attempt(50, "r1"),
    { km: 55, type: "peloton_splits", params: { group_id: "solo-1", source_group_id: "peloton-0", rider_ids: ["r1"], gap_seconds: -30, exact_km: 52.5, exact_time: 5250 } },
    { km: 60, type: "all_out_gain", params: { rider_id: "r1", exact_km: 60, exact_time: 6000 } },
    gap(60, "peloton-0", 6030, 30),
    gap(100, "solo-1", 10000, 0),
    gap(100, "peloton-0", 10040, 40),
  ];
  const entries = attackStory8045(events, { timelineVersion: 2, climbs: [{ name: "Col", crest_km: 60, length_km: 10 }], distanceKm: 100 });
  const held = entries.find((e) => e.phase === "held");
  assert.ok(held, "udfaldet ved toppen er ikke tabt");
  assert.equal(held.at, "top");
  assert.equal(held.km, 60);
  assert.equal(held.gap_seconds, 30);
});

test("#8045 kører op til udbruddet foran", () => {
  const events = [
    { km: 0, type: "stage_start", params: { distance_km: 100, field_count: 10 } },
    { km: 10, type: "breakaway_formed", params: { group_id: "breakaway-0", rider_ids: ["b1", "b2"] } },
    gap(80, "breakaway-0", 7900, 0),
    gap(80, "peloton-0", 8000, 100),
    attempt(80, "r1"),
    { km: 90, type: "peloton_splits", params: { group_id: "solo-1", source_group_id: "peloton-0", rider_ids: ["r1"], gap_seconds: -60, exact_km: 81, exact_time: 8100 } },
    { km: 90, type: "group_merged", params: { group_id: "solo-1", into_group_id: "breakaway-0", rider_ids: ["r1"], exact_km: 88, exact_time: 8800 } },
    gap(100, "breakaway-0", 10000, 0),
    gap(100, "peloton-0", 10050, 50),
  ];
  const entries = attackStory8045(events, { timelineVersion: 2, climbs: [{ name: "Col", crest_km: 100, length_km: 20 }], distanceKm: 100 });
  assert.deepEqual(entries.map((e) => e.phase), ["started", "away", "bridged", "held"]);
  assert.equal(entries[2].group, "breakaway");
  assert.equal(entries[3].gap_seconds, 50);
});

test("#8045 intet at fortælle: gammel log, ingen stigning, intet angreb", () => {
  const fx = FIXTURE["summit-shattered-field"];
  assert.deepEqual(attackStory8045(fx.events, { timelineVersion: 1, climbs: fx.climbs, distanceKm: fx.distance_km }), []);
  assert.deepEqual(attackStory8045(fx.events, { timelineVersion: 2, climbs: [], distanceKm: fx.distance_km }), []);
  assert.deepEqual(attackStory8045([{ km: 0, type: "stage_start", params: { distance_km: 100 } }], { timelineVersion: 2, climbs: [{ crest_km: 100, length_km: 5 }] }), []);
  assert.deepEqual(attackStory8045(null), []);
});

test("#8045 filmens linjer: samme sted, tid og udfald bliver én linje med flere navne", () => {
  const starts = ["a", "b", "c"].map((id) => attempt(80, id, 100));
  const lines = attackStoryLines8045(attackStory8045([...starts, starts[0], attempt(80, "d", 102)], options));
  assert.deepEqual(lines.map((l) => l.rider_ids), [["a", "b", "c"], ["d"]]);
  for (const l of lines) assert.equal(l.kind, "attackStory");
  for (let i = 1; i < lines.length; i += 1) assert.ok(lines[i].km >= lines[i - 1].km);
});

test("#8045 afstand i minutter og sekunder", () => {
  assert.deepEqual(gapParts8045(48), { minutes: 0, seconds: 48, total: 48 });
  assert.deepEqual(gapParts8045(723.51), { minutes: 12, seconds: 4, total: 724 });
  assert.deepEqual(gapParts8045(-3), { minutes: 0, seconds: 0, total: 0 });
});

test("#8846: et forsøg uden gruppe og en gammel grænse uden ur låner ikke senere data", () => {
  const tried = { type: "peloton_splits", km: 90, params: { cause: "attack", rider_ids: ["a"], exact_km: null, exact_time: null } };
  const later = { type: "all_out_gain", km: 100, params: { rider_id: "a", exact_time: 510 } };
  const read = (events) => attackStory8045(events, options).map((e) => [e.phase, e.km, e.time]);
  assert.deepEqual(read([tried, later, gap(90, "peloton-0", 450, 0)]), [["started", 90, null]]);
  assert.deepEqual(read([{ ...tried, km: null }, later]), []);
  assert.deepEqual(read([{ ...tried, km: " " }, later]), []);
});

test("#8846: en navngiven sen handling og dens indhentning har hver sit stempel", () => {
  const first = { type: "finale_attack", km: 90, params: { kind: "late_attack", rider_id: "a", source_group_id: "peloton-0", group_id: "g", exact_km: 81, exact_time: 400, gained_seconds: 4 } };
  const merge = { type: "group_merged", km: 90, params: { group_id: "g", into_group_id: "peloton-0", rider_ids: ["a"], exact_km: 86, exact_time: null } };
  const second = { ...attempt(92, "a", 490) };
  const entries = attackStory8045([merge, first, second], options);
  assert.deepEqual(entries.map((e) => [e.phase, e.km, e.time]), [["started", 81, 400], ["caught", 86, null], ["started", 92, 490]]);
  assert.notEqual(entries[0].attack_id, entries[2].attack_id);
});

test("#8846 #8828: et afsæt, en senere måling og kontakt er stabile ved tilbagespoling", () => {
  const start = { type: "attack_story", km: 90, params: { phase: "started", source: "long_attack_7884",
    rider_id: "a", attack_id: "try-a", reference_group_id: "peloton-0", group_id: "g", exact_km: 82, exact_time: 400 } };
  const measured = [gap(87, "g", 460, 0), gap(87, "peloton-0", 465, 5)];
  const contact = { type: "group_merged", km: 90, params: { group_id: "g", into_group_id: "peloton-0",
    rider_ids: ["a"], exact_km: 89, exact_time: 490 } };
  const read = (events) => attackStory8045(events, options);
  const full = read([start, ...measured, contact]);
  assert.deepEqual(full.map((e) => [e.phase, e.km, e.time, e.gap_seconds]), [
    ["started", 82, 400, undefined], ["checkpoint", 87, 460, 5], ["caught", 89, 490, undefined],
  ]);
  assert.ok(full.every((e) => e.attack_id === "try-a"));
  assert.deepEqual(read([start]), full.filter((e) => e.km <= 82));
  assert.deepEqual(read([start, ...measured]), full.filter((e) => e.km <= 87));
  const unknown = { ...start, params: { ...start.params, group_id: null } };
  assert.deepEqual(read([unknown, ...measured, contact]), read([start]));
  assert.deepEqual(read([start, contact]), read([start]));
});

const launch = { type: "attack_story", km: 90, params: { phase: "started", rider_id: "a",
  reference_group_id: "peloton-0", group_id: "solo-1", exact_km: 81, exact_time: 400, gap_seconds: 0 } };
const late = { type: "finale_attack", km: 90, params: { kind: "late_attack", rider_id: "a",
  source_group_id: "peloton-0", group_id: "solo-1", exact_km: 81, exact_time: 400, gained_seconds: 4 } };
const split = { type: "peloton_splits", km: 90, params: { cause: "attack", rider_ids: ["a"],
  source_group_id: "peloton-0", group_id: "solo-1", exact_km: 81, exact_time: 400, gap_seconds: -4 } };
const reunion = (km, time) => ({ type: "group_merged", km, params: { group_id: "solo-1",
  into_group_id: "peloton-0", rider_ids: ["a"], exact_km: km, exact_time: time } });
const read = (events) => attackStory8045(events, options);

test("#8846: et angrebssplit uden ur og afsættets eget ur giver én start, også i omvendt rækkefølge", () => {
  for (const attack_id of [undefined, "first"]) {
    const change = { ...split, params: { ...split.params, attack_id, exact_time: null } };
    const start = { ...launch, params: { ...launch.params, attack_id } };
    const next = { ...launch, params: { ...launch.params, attack_id: "second", exact_time: 430 } };
    const log = [change, start, reunion(81, 420), next];
    assert.deepEqual(read([change]).map((e) => e.time), [null]);
    assert.deepEqual(read(log).map((e) => [e.phase, e.time]), [["started", 400], ["caught", 420], ["started", 430]]);
    assert.deepEqual(read([...log].reverse()), read(log));
    if (attack_id) {
      assert.deepEqual(read([change, next]).map((e) => e.attack_id), ["first", "second"]);
    }
  }
});

const route = { ...options, climbs: [
  { name: "Hill C", crest_km: 70, length_km: 10 },
  { name: "Hill A", crest_km: 20, length_km: 10 },
  { name: "Hill B", crest_km: 45, length_km: 10 },
  { name: "Hill D", crest_km: 90, length_km: 10 },
] };
const fromGroup = (km, rider = "a") => ({ type: "attack_story", km: km + 2, params: {
  phase: "started", rider_id: rider, group_id: "solo-1", reference_group_id: "chase",
  exact_km: km, exact_time: km * 10,
} });
const pair = (km, group = "solo-1", ref = "chase") => [
  gap(km, group, km * 10, 0), gap(km, ref, km * 10 + 4, 4),
];
const join = (km, into = "chase", time = km * 10) => ({ type: "group_merged", km, params: {
  group_id: "solo-1", into_group_id: into, exact_km: km, exact_time: time,
} });

test("#8846: et nyt angrebssplit efter samling har sit eget forløb før sidste stigning og på flad vej", () => {
  const next = { type: "peloton_splits", km: 26, params: { exact_km: 26, exact_time: 260,
    cause: "attack", source_group_id: "chase", group_id: "solo-2", rider_ids: ["a"], gap_seconds: -3 } };
  const events = [fromGroup(10), ...pair(20), join(21), next, ...pair(28, "solo-2")];
  for (const climbs of [route.climbs, []]) {
    const phases = log => attackStory8045(log, { ...route, climbs }).map(e => [e.phase, e.km]);
    assert.deepEqual(phases(events).slice(-2), [["started", 26], ["checkpoint", 28]]);
    assert.deepEqual(phases([next]), [["started", 26]]);
    assert.deepEqual(phases([{ ...next, params: { ...next.params, cause: "climb_deficit" } }]), []);
  }
});

test("#8846: målgruppe uden tidspunkt kan ikke levere en passage før rytteren var med", () => {
  const end = { type: "group_merged", km: 100, params: {
    group_id: "solo-1", into_group_id: "finale-a", rider_ids: ["a"],
  } };
  const log = [fromGroup(10), end, ...pair(100, "finale-a")];
  const finish = { type: "finish", km: 100, params: { exact_time: 1001, top: [{ rank: 1, rider_id: "a" }] } };
  assert.deepEqual(read(log).map(e => e.phase), ["started"]);
  const personal = read([...log, finish]).at(-1);
  assert.deepEqual([personal.phase, personal.time, personal.gap_seconds], ["held", 1001, 3]);
});

test("#8846: en rytter målt bag sin reference er ikke den, der bliver hentet", () => {
  const dropped = { type: "breakaway_dropped", km: 24, params: { exact_time: 230, rider_ids: ["a"], group_id: "dropped" } };
  const back = { type: "group_merged", km: 26, params: { exact_time: 260,
    group_id: "dropped", into_group_id: "chase", rider_ids: ["a"] } };
  const phases = (timing) => attackStory8045([fromGroup(10), ...pair(20), dropped, ...timing, back], route).map(e => e.phase);
  assert.deepEqual(phases([gap(25, "chase", 250, 2), gap(25, "dropped", 253, 5)]), ["started", "held"]);
  assert.deepEqual(phases(pair(25, "dropped")), ["started", "held", "checkpoint", "caught"]);
});

test("#8846: et andet gruppeskift kan ikke levere en manglende reference", () => {
  const start = { ...launch, params: { ...launch.params, reference_group_id: null, attack_id: "first" } };
  const passive = { ...split, params: { ...split.params, exact_km: 85, exact_time: 850, cause: "other",
    source_group_id: "chase", group_id: "other", gap_seconds: 0 } };
  const contact = { ...join(89), params: { ...join(89).params, group_id: "other" } };
  assert.deepEqual(read([start, passive, ...pair(87, "other"), contact]), read([start]));
  const move = { ...passive, params: { ...passive.params, cause: "attack", gap_seconds: -3, attack_id: "first" } };
  assert.deepEqual(read([start, move, ...pair(87, "other"), contact]).map((e) => e.phase),
    ["started", "away", "checkpoint", "caught"]);
});

test("#8846: sat af udbruddet følger rytteren sin nye gruppe helt til mål", () => {
  const start = (rider) => ({ ...launch, params: { ...launch.params, rider_id: rider, group_id: "breakaway-0" } });
  const move = { type: "breakaway_dropped", km: 92, params: { from_group_id: "breakaway-0",
    group_id: "back", rider_ids: ["a"], exact_time: 920 } };
  const contact = { ...reunion(94, 940), params: { ...reunion(94, 940).params, group_id: "breakaway-0", rider_ids: ["b"] } };
  const log = [start("a"), start("b"), ...pair(90, "breakaway-0", "peloton-0"), move, contact,
    ...pair(100, "back", "peloton-0")];
  const result = byRider(attackStory8045(log, route));
  assert.deepEqual(result.get("a").map((e) => [e.phase, e.at]), [["started", undefined], ["held", "top"], ["held", "finish"]]);
  assert.deepEqual(result.get("b").map((e) => e.phase), ["started", "held", "caught"]);
  const untimed = { ...move, params: { ...move.params, exact_time: null } };
  assert.deepEqual(read([start("a"), untimed, ...pair(92, "back", "peloton-0")]), read([start("a")]));
});

test("#8846: vinderens eget målur mellem gruppeurene har forrang", () => {
  const winner = { type: "finish", km: 100, params: { exact_time: 605, top: [{ rider_id: "a", rank: 1 }] } };
  const log = [launch, gap(100, "solo-1", 600, 0), winner, gap(100, "peloton-0", 610, 10)];
  assert.deepEqual(read(log.slice(0, 3)), read([launch]));
  const held = read(log).at(-1);
  assert.deepEqual([held.phase, held.time, held.known_time, held.gap_seconds], ["held", 605, 610, 5]);
  assert.deepEqual(read([...log].reverse()), read(log));
});

test("#8846: samtidige afsæt beholder den navngivne reference uanset rækkefølge og senere split", () => {
  const field = { type: "stage_start", km: 0, params: { field_count: 6 } };
  const other = { ...launch, params: { ...launch.params, rider_id: "b" } };
  const move = { ...split, params: { ...split.params, cause: "other", group_id: "back",
    rider_ids: ["c", "d", "e"], gap_seconds: 3, exact_km: 85, exact_time: 430 } };
  for (const starts of [[launch, other], [other, launch]]) {
    const result = read([field, ...starts, move, ...pair(87, "solo-1", "peloton-0"), gap(87, "back", 880, 10)]);
    assert.deepEqual(result.filter((e) => e.phase === "checkpoint").map((e) => e.gap_seconds), [4, 4]);
  }
});

test("#8846: samlet over toppen afslutter forsøget, et senere knæk står for sig", () => {
  const top = { type: "all_out_gain", km: 90, params: { rider_id: "a", exact_time: 900 } };
  const loss = { ...split, params: { ...split.params, cause: "other", gap_seconds: 3, exact_km: 92, exact_time: 920 } };
  const together = [attempt(81, "a", 810), top, gap(90, "peloton-0", 900, 0), loss];
  assert.deepEqual(attackStory8045(together, route).map((e) => e.phase), ["started", "level"]);
  const crack = { type: "all_out_cracked", km: 92, params: { rider_id: "a", exact_time: 920 } };
  const caught = [launch, ...pair(85, "solo-1", "peloton-0"), reunion(88, 880)];
  // Kun navnene i gruppen kan være forskellige: uden forløbet før kender loggen ingen af dem.
  const told = (log) => read(log).slice(-1).map(({ group_rider_ids: _names, group_size: _size, ...line }) => line);
  assert.deepEqual(told([...caught, loss, crack]), told([loss, crack]));
  assert.equal(read([...caught, loss, crack]).at(-1).cause, "out_of_strength");
});

test("#8846: eget afsæt og egen reference på alle stigninger, også når gruppen samles efter toppen", () => {
  for (const [km, name] of [[10, "Hill A"], [36, "Hill B"], [60, "Hill C"], [81, "Hill D"]]) {
    const top = route.climbs.find((c) => c.name === name).crest_km;
    const log = [fromGroup(km), ...pair(km + 2), gap(km + 2, "peloton-0", km * 10 + 40, 20),
      ...pair(top), join(top + 2)];
    const full = attackStory8045(log, route);
    assert.deepEqual(full.map((e) => [e.phase, e.km, e.gap_seconds, e.at]), [
      ["started", km, undefined, undefined], ["checkpoint", km + 2, 4, undefined],
      ["held", top, 4, "top"], ["caught", top + 2, undefined, undefined],
    ]);
    assert.equal(full[0].climb_name, name);
    assert.deepEqual(attackStory8045([...log].reverse(), route), full);
    for (const n of [1, 2, 3, 5, 6, 7, 6, 4, 2, 1]) {
      const time = log[n - 1].params.exact_time;
      assert.deepEqual(attackStory8045(log.slice(0, n), route), full.filter((e) => (e.known_time ?? e.time) <= time));
    }
  }
});

test("#8846: en flad finale og en navnløs stigning får aldrig en anden stignings navn", () => {
  for (const climbs of [[], route.climbs, [{ crest_km: 100, length_km: 8, name: " " }]]) {
    const log = [fromGroup(93), ...pair(95), ...pair(100)];
    const entries = attackStory8045(log, { ...options, climbs });
    assert.deepEqual(entries.map((e) => [e.phase, e.climb_name, e.at]), [
      ["started", null, undefined], ["checkpoint", null, undefined], ["held", null, "finish"],
    ]);
  }
  const first = [fromGroup(10), ...pair(20), join(22)];
  const next = [fromGroup(94), ...pair(96), join(98)];
  const entries = attackStory8045([...first, ...next], route);
  assert.deepEqual(entries.map((e) => e.phase), ["started", "held", "caught", "started", "checkpoint", "caught"]);
  assert.notEqual(entries[0].attack_id, entries[3].attack_id);
});

test("#8846: uden eget sted, reference, senere ur eller handling er der ingen ny måling", () => {
  const start = fromGroup(81);
  const clocks = pair(85);
  for (const missing of ["reference_group_id", "group_id"]) {
    const partial = { ...start, params: { ...start.params, [missing]: null } };
    assert.deepEqual(read([partial, ...clocks, gap(85, "peloton-0", 855, 5), join(87)]), read([start]));
  }
  for (const i of [0, 1]) {
    const bad = clocks.map((e, j) => i === j ? gap(85, e.params.group_id, 800, 0) : e);
    assert.deepEqual(read([start, ...bad, join(87)]), read([start]));
    assert.deepEqual(read([start, ...bad, ...clocks]), read([start, ...clocks]));
  }
  assert.deepEqual(read([{ ...start, km: null, params: { ...start.params, exact_km: null } },
    { ...start, params: { ...start.params, phase: "follow" } }, leg(81, "a", "attack"), ...clocks]), []);
});

test("#8846: samling uden ur må ikke låne den nye gruppes passage på samme kilometer", () => {
  const log = [fromGroup(81), ...pair(83), join(85, "breakaway-0", null)];
  const clocks = pair(85, "breakaway-0");
  assert.deepEqual(read([...log, ...clocks].reverse()), read(log));
  assert.deepEqual(read([...log, ...clocks, ...pair(87, "breakaway-0")]).map((e) => [e.phase, e.km]),
    [["started", 81], ["checkpoint", 83], ["bridged", 85], ["checkpoint", 87]]);
  const ref = { ...join(85, "next", null), params: { ...join(85, "next", null).params, group_id: "chase" } };
  assert.deepEqual(read([fromGroup(81), ref, ...pair(85, "solo-1", "next")]), read([fromGroup(81)]));
});

test("#8846: nyt late_attack uden ny gruppe arver hverken måling eller indhentning", () => {
  const next = { ...late, params: { ...late.params, exact_km: 85, exact_time: 850, group_id: null, source_group_id: "chase" } };
  const log = [fromGroup(81), ...pair(83), next];
  assert.deepEqual(read([...log, ...pair(87), join(89)]).map((e) => e.phase), ["started", "checkpoint", "started"]);
});

test("#8846: nyt angreb fra den første angrebsgruppe måles mod netop den gruppe", () => {
  const next = { ...split, params: { ...split.params, source_group_id: "solo-1", group_id: "solo-2", exact_km: 85, exact_time: 850 } };
  const contact = { ...join(89), params: { ...join(89).params, group_id: "solo-2", into_group_id: "solo-1" } };
  const log = [fromGroup(81), ...pair(83), next, ...pair(87, "solo-2", "solo-1"), gap(87, "chase", 880, 10), contact];
  const entries = read(log);
  assert.deepEqual(entries.map((e) => [e.phase, e.km, e.gap_seconds]), [
    ["started", 81, undefined], ["checkpoint", 83, 4], ["started", 85, undefined],
    ["checkpoint", 87, 4], ["caught", 89, undefined],
  ]);
  assert.notEqual(entries[0].attack_id, entries[2].attack_id);
  assert.ok(entries.slice(2).every((e) => e.attack_id === entries[2].attack_id));
  assert.deepEqual(read([...log].reverse()), entries);
});

test("#8846: kun den rytter der stadig er i gruppen efter toppen, bliver hentet med den", () => {
  const move = { ...split, params: { ...split.params, cause: "other", source_group_id: "solo-1",
    group_id: "solo-2", exact_km: 92, exact_time: 920 } };
  const log = [fromGroup(81), fromGroup(81, "b"), ...pair(90), move, join(94), ...pair(96, "solo-2")];
  const lines = attackStoryLines8045(attackStory8045(log, route));
  assert.deepEqual(lines.map((l) => [l.phase, l.rider_ids]), [
    ["started", ["a", "b"]], ["held", ["a", "b"]], ["caught", ["b"]], ["checkpoint", ["a"]],
  ]);
});

test("#8846: en senere samling bevarer målingen, også på samme km og i omvendt logorden", () => {
  for (const start of [launch, late, split]) {
    for (const [first, second, km, contact] of [[500, 504, 95, 540], [500, 504, 90, 520], [900, 910, 90, 920]]) {
      const log = [start, gap(90, "solo-1", first, 0), gap(90, "peloton-0", second, second - first), reunion(km, contact)];
      const full = read(log);
      assert.deepEqual(full.map((e) => [e.phase, e.km, e.time, e.gap_seconds]), [
        ["started", 81, 400, undefined], ["checkpoint", 90, first, second - first], ["caught", km, contact, undefined],
      ]);
      assert.equal(full[1].known_time, second);
      assert.deepEqual(read([...log].reverse()), full);
      for (const length of [1, 2, 3, 4, 3, 2, 1]) {
        const time = log[length - 1].params.exact_time;
        assert.deepEqual(read(log.slice(0, length)), full.filter((e) => (e.known_time ?? e.time) <= time));
      }
    }
  }
});

test("#8846: samling før eller mellem urene giver ingen måling efter kontakt", () => {
  for (const time of [490, 502]) {
    const clocks = [gap(90, "solo-1", 500, 0), gap(90, "peloton-0", 504, 4)];
    for (const start of [launch, late]) {
      const before = read([start, reunion(90, time)]);
      assert.deepEqual(before.map((e) => e.phase), start === late ? ["started", "caught"] : ["started"]);
      assert.deepEqual(read([start, ...clocks, reunion(90, time)]), before);
    }
  }
});

test("#8846: en senere kontakt på afsættets km kræver to forskellige tidspunkter", () => {
  for (const start of [late, split]) {
    assert.deepEqual(read([start, reunion(81, 420)]).map((e) => [e.phase, e.time]), [["started", 400], ["caught", 420]]);
    for (const time of [400, null]) assert.deepEqual(read([start, reunion(81, time)]), read([start]));
  }
  assert.deepEqual(read([launch, reunion(81, 420)]), read([launch]));
});

test("#8846: indhentning efter en umålt top er reel, men målgangen afslutter forsøget", () => {
  const clocks = [gap(90, "solo-1", 500, 0), gap(90, "peloton-0", 504, 4)];
  const summit = { ...options, climbs: [{ crest_km: 95, length_km: 15 }] };
  const entries = attackStory8045([launch, ...clocks, gap(95, "peloton-0", 530, 4), reunion(98, 550)], summit);
  assert.deepEqual(entries.map((e) => [e.phase, e.km]), [["started", 81], ["checkpoint", 90], ["caught", 98]]);
  const finish = [launch, gap(100, "solo-1", 620, 0), gap(100, "peloton-0", 630, 10)];
  assert.deepEqual(read(finish).map((e) => e.phase), ["started", "held"]);
  assert.deepEqual(read([...finish, reunion(100, 650)]), read(finish));
});

test("#8846: et nyt forsøg låner ikke den tidligere gruppes ur efter tidstab", () => {
  const stop = { type: "incident", km: 83, params: { rider_id: "a", outcome: "time_loss" } };
  const next = { ...launch, params: { ...launch.params, exact_km: 84, exact_time: 420, group_id: null } };
  const clocks = [gap(90, "solo-1", 500, 0), gap(90, "peloton-0", 504, 4)];
  const again = { ...split, params: { ...split.params, exact_km: 85, exact_time: 440 } };
  for (const log of [[launch, stop, next], [launch, next]]) {
    assert.deepEqual(read([...log, ...clocks]).map((e) => e.phase), ["started", "started"]);
    assert.deepEqual(read([...log, again, ...clocks]).map((e) => e.phase), ["started", "started", "away", "checkpoint"]);
  }
});

test("#8846: ingen lånt passage fra før et gruppeskift, heller ikke ved samtidige splits", () => {
  const unknown = { ...launch, params: { ...launch.params, group_id: null } };
  const clocks = [gap(90, "solo-1", 500, 0), gap(90, "peloton-0", 504, 4)];
  const later = { ...split, params: { ...split.params, exact_km: 90, exact_time: 502 } };
  const other = { ...later, params: { ...later.params, rider_ids: ["b"], group_id: "solo-2" } };
  const phases = (events) => read(events).filter((e) => e.rider_id === "a").map((e) => e.phase);
  assert.deepEqual(phases([unknown, ...clocks, other]), ["started"]);
  assert.deepEqual(phases([unknown, ...clocks, other, later]), ["started", "away"]);
  const together = { ...later, params: { ...later.params, exact_time: 500 } };
  assert.deepEqual(phases([unknown, ...clocks, together]), ["started", "away", "checkpoint"]);
  for (const id of ["solo-1", "peloton-0"]) {
    const missing = clocks.map((e) => e.params.group_id === id ? gap(90, id, null, 0) : e);
    assert.deepEqual(phases([launch, ...missing, reunion(90, 520)]), ["started"]);
  }
});

test("#8846: et split uden ur dokumenterer først medlemskabet ved næste vejpunkt", () => {
  const start = { ...launch, params: { ...launch.params, group_id: null } };
  const change = { ...split, params: { ...split.params, exact_km: 90, exact_time: null } };
  const clocks = [gap(90, "solo-1", 500, 0), gap(90, "peloton-0", 504, 4)];
  const prefix = read([start, change]);
  assert.deepEqual(prefix.map((e) => [e.phase, e.time]), [["started", 400], ["away", null]]);
  for (const log of [[start, ...clocks, change], [start, change, ...clocks]]) {
    assert.deepEqual(read(log), prefix);
    const later = [...log, gap(92, "solo-1", 510, 0), gap(92, "peloton-0", 515, 5), reunion(95, 540)];
    assert.deepEqual(read(later).slice(2).map((e) => [e.phase, e.km, e.time]), [
      ["checkpoint", 92, 510], ["caught", 95, 540],
    ]);
  }
  const other = { ...change, params: { ...change.params, rider_ids: ["b"], group_id: "solo-2" } };
  assert.deepEqual(read([launch, other, ...clocks]).filter((e) => e.rider_id === "a"), read([launch, ...clocks]));
});

test("#8846: et split uden ur udelukker gruppeuret, men bevarer rytterens eget målur", () => {
  const start = { ...launch, params: { ...launch.params, group_id: null } };
  const change = { ...split, km: 100, params: { ...split.params, exact_km: 100, exact_time: null } };
  const log = [start, change, gap(100, "solo-1", 610, 0), gap(100, "peloton-0", 630, 20)];
  const finish = (id) => ({ type: "finish", km: 100, params: { exact_time: 620, top: [{ rank: 1, rider_id: id }] } });
  assert.deepEqual(read([...log, finish("b")]), read([start, change]));
  const held = read([...log, finish("a")]).at(-1);
  assert.deepEqual([held.phase, held.time, held.known_time, held.gap_seconds], ["held", 620, 630, 10]);
});

test("#8846: afsættets egne ure spærrer ikke for nye passager på samme kilometer", () => {
  const start = { ...launch, params: { ...launch.params, exact_km: 90, exact_time: 490 } };
  const later = [gap(90, "solo-1", 500, 0), gap(90, "peloton-0", 504, 4), reunion(90, 520)];
  const expected = read([start, ...later]);
  assert.deepEqual(expected.map((e) => [e.phase, e.time, e.known_time]), [
    ["started", 490, undefined], ["checkpoint", 500, 504], ["caught", 520, undefined],
  ]);
  for (const id of ["peloton-0", "solo-1"]) {
    const log = [start, gap(90, id, 490, 0), ...later];
    assert.deepEqual(read([...log].reverse()), expected);
    for (const length of [2, 3, 4, 5, 4, 3, 2]) {
      const time = log[length - 1].params.exact_time;
      assert.deepEqual(read(log.slice(0, length)), expected.filter((e) => (e.known_time ?? e.time) <= time));
    }
  }
});

test("#8846: et sent angreb uden kildegruppe låner hverken feltets ur eller en indhentning", () => {
  const clocks = [gap(90, "solo-1", 500, 0), gap(90, "peloton-0", 504, 4)];
  const contact = reunion(95, 540);
  for (const source of [undefined, null, " "]) {
    const start = { ...late, params: { ...late.params, source_group_id: source } };
    assert.deepEqual(read([start, ...clocks, contact]), read([start]));
    assert.deepEqual(read([start, contact]), read([start]));
    const change = { ...split, params: { ...split.params, exact_km: 85, exact_time: 450 } };
    assert.deepEqual(read([start, change, ...clocks, contact]).map((e) => e.phase),
      ["started", "away", "checkpoint", "caught"]);
  }
});

// ── Motoren skriver et stykkes sammenkørsler før det sene angreb, men stempler dem med et senere sted (dommen 23/12) ──
const logged = (type, km, time, params = {}, segmentKm = km) => ({ type, km: segmentKm, params: { exact_km: km, exact_time: time, ...params } });
const merged = (km, time, from, into, riders, segmentKm = km) => logged("group_merged", km, time, { group_id: from, into_group_id: into, rider_ids: riders }, segmentKm);
const lateAttack = (km, time, from, group, rider, segmentKm = km) => logged("finale_attack", km, time, { kind: "late_attack", source_group_id: from, group_id: group, rider_ids: [rider], gained_seconds: 14 }, segmentKm);
const clock = (km, front, gaps) => Object.entries(gaps).map(([group, gap]) => logged("gap_update", km, front + gap, { group_id: group, gap_seconds: gap }));
const entries = (events) => attackStory8045([logged("stage_start", 0, 0, { distance_km: 100, field_count: 40 }), ...events], { timelineVersion: 2, distanceKm: 100 });
const told = (events) => entries(events)
  .map((e) => [e.rider_id, e.phase, e.km, e.time, e.gap_seconds ?? null]);
const group = ["a", "b", "c"];
const apart = [logged("peloton_splits", 60, 5400, { source_group_id: "peloton-0", group_id: "g-1", rider_ids: group, cause: "cobbles_sector", gap_seconds: 9 }), ...clock(65, 5800, { "peloton-0": 0, "g-1": 9 })];

test("#8045: en sammenkørsel, der er skrevet før angrebet, henter ikke angriberen, selv om den er stemplet længere fremme", () => {
  assert.deepEqual(told([...apart,
    merged(80, 7215, "g-1", "peloton-0", group),
    lateAttack(72, 6500, "peloton-0", "solo-1", "a", 80), ...clock(80, 7201, { "solo-1": 0, "peloton-0": 14 }),
    merged(84, 7560, "solo-1", "peloton-0", ["a"]),
  ]), [["a", "started", 72, 6500, null], ["a", "checkpoint", 80, 7201, 14], ["a", "caught", 84, 7560, null]]);
});

test("#8045: på samme sted og tid gælder loggens rækkefølge: først kører grupperne sammen, så angriber rytteren", () => {
  assert.deepEqual(told([...apart,
    merged(80, 7200, "g-1", "peloton-0", group), merged(80, 7200, "peloton-0", "g-2", [...group, "d", "e"]),
    lateAttack(80, 7200, "g-2", "solo-1", "a"), ...clock(90, 8100, { "solo-1": 0, "g-2": 35 }),
  ]), [["a", "started", 80, 7200, null], ["a", "checkpoint", 90, 8100, 35]]);
});

test("#8045: et split, der er skrevet før angrebet, sætter ikke angriberen tilbage i den gruppe, han lige er kørt fra", () => {
  assert.deepEqual(told([
    logged("peloton_splits", 72, 6500, { source_group_id: "peloton-0", group_id: "g-1", rider_ids: group, cause: "cobbles_sector", gap_seconds: 20 }, 80),
    lateAttack(72, 6500, "g-1", "solo-1", "a", 80), ...clock(80, 7201, { "solo-1": 0, "g-1": 14, "peloton-0": 34 }),
  ]), [["a", "started", 72, 6500, null], ["a", "checkpoint", 80, 7201, 14]]);
});

test("#8045: skiftede gruppen, han angreb fra, navn, før han blev hentet, er han hentet dér, hvor loggen siger det", () => {
  assert.deepEqual(told([...apart,
    lateAttack(70, 6300, "peloton-0", "solo-1", "d"), ...clock(75, 6750, { "solo-1": 0, "peloton-0": 14, "g-1": 25 }),
    merged(95, 8600, "peloton-0", "g-1", ["e", "f"]), merged(82, 7400, "solo-1", "g-1", ["d"], 95), ...clock(95, 8600, { "g-1": 0 }),
  ]), [["d", "started", 70, 6300, null], ["d", "checkpoint", 75, 6750, 14], ["d", "caught", 82, 7400, null]]);
});

test("#8045: rytteren beholder sin egen måltid, når gruppen, han angreb fra, først får sit navn bagefter", () => {
  assert.deepEqual(told([
    lateAttack(90, 8100, "peloton-0", "solo-1", "a"),
    merged(100, 9073, "peloton-0", "g-2", ["b", "c"]), merged(100, 9000, "solo-1", "finale-winner-0", ["a"]),
    logged("gap_update", 100, 9073, { group_id: "g-2", gap_seconds: 73 }),
    logged("finish", 100, 9000, { top: [{ rider_id: "a", rank: 1 }] }),
  ]), [["a", "started", 90, 8100, null], ["a", "held", 100, 9000, 73]]);
});

test("#8045: står to samlinger omvendt i loggen, er han hentet, når hans egen gruppe samles", () => {
  // Motoren samlede hans gruppe med forfølgerne og så forfølgerne med feltet, men stemplede den sidste først.
  const events = [lateAttack(80, 7200, "peloton-0", "solo-1", "a"),
    merged(90, 8100, "chase-1", "peloton-0", ["b", "a"]), merged(90.3, 8124, "solo-1", "chase-1", ["a"])];
  assert.deepEqual(told(events), [["a", "started", 80, 7200, null], ["a", "caught", 90.3, 8124, null]]);
  const caught = entries(events).find((e) => e.phase === "caught");
  assert.deepEqual([caught.group, caught.from_group_id, caught.into_group_id], ["peloton", "solo-1", "chase-1"], "linjen peger på loggens egen hændelse");
  // Også når forfølgerne først kom op i en anden gruppe på vejen.
  const chain = [events[0], merged(90, 8100, "chase-1", "chase-2", ["b", "c", "a"]), merged(90.1, 8108, "chase-2", "peloton-0", ["b", "c", "a"]), events[2]];
  assert.deepEqual(told(chain), told(events));
  // Får en ny gruppe det navn, der var væk, er det den nye, han når.
  const reused = [...events.slice(0, 2),
    logged("peloton_splits", 90.1, 8110, { source_group_id: "peloton-0", group_id: "chase-1", rider_ids: ["d"], cause: "attack", gap_seconds: -5 }),
    events[2], ...clock(100, 9000, { "chase-1": 0, "peloton-0": 20 }), logged("finish", 100, 9000, { top: [{ rider_id: "d", rank: 1 }] })];
  assert.equal(told(reused).some(([rider, phase]) => rider === "a" && phase === "caught"), false);
});

test("#8045: bytter to grupper navn frem og tilbage, går læsningen ikke i ring", () => {
  assert.deepEqual(told([lateAttack(80, 7200, "peloton-0", "solo-1", "a"),
    merged(85, 7650, "peloton-0", "g-1", []), merged(86, 7740, "g-1", "peloton-0", []), merged(90, 8100, "solo-1", "g-1", ["a"]),
  ]), [["a", "started", 80, 7200, null], ["a", "caught", 90, 8100, null]]);
});

test("#8045: når han en gruppe foran, er han først hentet, når gruppen, han angreb fra, når den", () => {
  const front = logged("peloton_splits", 70, 6300, { source_group_id: "peloton-0", group_id: "front-1", rider_ids: ["d", "e"], cause: "attack", gap_seconds: -30 });
  const events = [front, lateAttack(80, 7200, "peloton-0", "solo-1", "a"), merged(88, 7920, "solo-1", "front-1", ["a"]), merged(96, 8640, "peloton-0", "front-1", ["b", "c"])];
  assert.deepEqual(told(events).filter(([rider]) => rider === "a"), [["a", "started", 80, 7200, null], ["a", "caught", 96, 8640, null]]);
});

// ── Loggen kan nævne en angriber i en samling uden at have vist, at han skiftede gruppe (dommen 24/12) ──
const trio = logged("peloton_splits", 80, 7200, { source_group_id: "peloton-0", group_id: "chase-1", rider_ids: group, cause: "attack", gap_seconds: -10 });
const trioTops = [...clock(85, 7650, { "chase-1": 0, "peloton-0": 20 }), ...clock(100, 9000, { "chase-1": 0, "peloton-0": 30 }), logged("finish", 100, 9000, { top: [{ rider_id: "b", rank: 1 }] })];
const phasesOf = (events, rider = "a") => told(events).filter(([id]) => id === rider).map(([, phase, km]) => [phase, km]);

test("#8045: nævner samlingen en angriber, hvis gruppeskift mangler i loggen, er han hentet dér", () => {
  const contact = merged(90, 8120, "solo-4004", "peloton-0", ["a"]);
  const dropped = logged("breakaway_dropped", 87, 7830, { group_id: "solo-4004", rider_ids: ["a"] });
  const silent = [trio, contact, ...trioTops];
  assert.deepEqual(phasesOf(silent), [["started", 80], ["checkpoint", 85], ["caught", 90]]);
  assert.deepEqual(phasesOf(silent), phasesOf([trio, dropped, contact, ...trioTops]), "samme svar, som når skiftet er skrevet");
  for (const rider of ["b", "c"]) assert.deepEqual(phasesOf(silent, rider), [["started", 80], ["checkpoint", 85], ["held", 100]]);
  // En senere samling af den gamle gruppe uden ham forklarer ikke, at han blev nævnt i en anden.
  assert.deepEqual(phasesOf([trio, contact, merged(95, 8570, "chase-1", "peloton-0", ["b", "c"])]).at(-1), ["caught", 90]);
  // Det gør en samling heller ikke, når han i mellemtiden er flyttet eller nævnt i en tredje gruppe.
  for (const between of [
    logged("peloton_splits", 92, 8290, { source_group_id: "peloton-0", group_id: "chase-1", rider_ids: ["a"], cause: "climb_deficit", gap_seconds: 5 }),
    merged(92, 8290, "g-5", "g-6", ["a"]),
  ]) assert.deepEqual(phasesOf([trio, contact, between, merged(95, 8570, "chase-1", "solo-4004", ["a"])]).at(-1), ["caught", 90]);
});

test("#8045: en soloangriber, der er samlet med feltet uden et skift i loggen, holder ikke til mål, selv om han vinder", () => {
  const start = [lateAttack(80, 7200, "peloton-0", "solo-1", "a"), ...clock(85, 7650, { "solo-1": 0, "peloton-0": 14 })];
  const win = logged("finish", 100, 9000, { top: [{ rider_id: "a", rank: 1 }] });
  const behind = clock(100, 9000, { "peloton-0": 4 });
  const before = [["started", 80], ["checkpoint", 85]];
  assert.deepEqual(phasesOf([...start, merged(92, 8280, "solo-7", "peloton-0", ["a"]), win, ...behind]), [...before, ["caught", 92]]);
  // Kom gruppen, han angreb fra, op til en anden med ham i, er stedet for hans egen kontakt ukendt.
  assert.deepEqual(phasesOf([...start, merged(92, 8280, "peloton-0", "g-2", ["a", "d", "e"]), win, ...clock(100, 9000, { "g-2": 4 })]), before);
  // Målets fordeling nævner ham i feltet, eller hans egen gruppe er der ikke mere.
  assert.deepEqual(phasesOf([...start, merged(100, 9000, "peloton-0", "finale-winner-0", ["a"]), win, ...behind]), before);
  assert.deepEqual(phasesOf([...start, win, ...behind]), before);
  // Er hans gruppe der, holder han stadig hjem.
  assert.deepEqual(phasesOf([...start, win, ...clock(100, 9000, { "solo-1": 0, "peloton-0": 4 })]), [...before, ["held", 100]]);
  assert.deepEqual(phasesOf([...start, merged(100, 9000, "solo-1", "finale-winner-0", ["a"]), win, ...behind]), [...before, ["held", 100]]);
});

test("#8045: er skiftet kun bevist af samlingen, siger filmen ikke, at han kørte op til udbruddet", () => {
  // Han kan være faldet tilbage til sin egen gruppe eller til udbruddet bag sig. Loggen siger ikke, hvor han kom fra.
  const away6 = { ...trio, params: { ...trio.params, group_id: "breakaway-6" } };
  const own = [away6, ...clock(85, 7650, { "breakaway-6": 0, "peloton-0": 20 }), merged(90, 8120, "solo-9", "breakaway-6", ["a"]), ...clock(95, 8570, { "breakaway-6": 0, "peloton-0": 25 })];
  assert.deepEqual(phasesOf(own), [["started", 80], ["checkpoint", 85], ["checkpoint", 95]]);
  const early = logged("breakaway_formed", 20, 1800, { group_id: "breakaway-0", rider_ids: ["x", "y"] });
  const past = [early, trio, ...clock(85, 7650, { "chase-1": 0, "breakaway-0": 8, "peloton-0": 20 }), merged(90, 8120, "solo-9", "breakaway-0", ["a"])];
  assert.deepEqual(phasesOf(past), [["started", 80], ["checkpoint", 85]]);
  // Er skiftet skrevet i loggen, siger filmen det stadig.
  const written = logged("breakaway_dropped", 87, 7830, { group_id: "solo-9", rider_ids: ["a"] });
  assert.deepEqual(phasesOf([...past.slice(0, -1), written, past.at(-1)]).at(-1), ["bridged", 90]);
});

test("#8045: står hans egen samling lige efter i loggen, er det dén, der henter ham", () => {
  const start = lateAttack(80, 7200, "peloton-0", "solo-1", "a");
  // To led i omvendt rækkefølge: solo-1 nåede chase-1, som nåede chase-2, som nåede feltet.
  assert.deepEqual(phasesOf([start, merged(90, 8100, "chase-2", "peloton-0", ["d", "b", "a"]), merged(90.2, 8118, "chase-1", "chase-2", ["b", "a"]), merged(90.4, 8136, "solo-1", "chase-1", ["a"])]),
    [["started", 80], ["caught", 90.4]]);
});

// De tre rigtige etaper fra dommen, uden navne: filmen sagde "hentet" ved det forkerte sted.
for (const [name, expected] of [
  ["late-attack-merge-logged-first", [["started", 172.43], ["caught", 184.37]]],
  ["late-attack-hilly-merge-logged-first", [["started", 179.65], ["checkpoint", 190, 12], ["caught", 193.8]]],
  ["attack-from-a-renamed-group", [["started", 158.2], ["held", 161, 16], ["checkpoint", 163.5, 13], ["caught", 164.51]]],
]) {
  test(`#8045: ${name}: angriberen er hentet dér, hvor loggen siger det`, () => {
    const stage = FIXTURE[name];
    const mine = story(stage).filter((e) => e.rider_id === stage.attacker);
    assert.deepEqual(mine.map((e) => [e.phase, e.km, ...(e.gap_seconds == null ? [] : [e.gap_seconds])]), expected);
  });
}

// #8045 · Dommen 5/12 pegede på to rigtige etaper fra sæson 6, hvor filmen fortalte forkert. Her ligger de uden
// navne. `official` er tiderne fra resultatlisten: et facit, der ikke kommer fra loggen eller læseren.
const officialSeconds = (gap) => {
  const [minutes, seconds] = gap.slice(1).split(":").map(Number);
  return minutes * 60 + seconds;
};

for (const [name, groupRider, expected, orderOnly] of [
  // 8 ordrer om angreb: tre holder hjem, to hentes på stregen, tre bliver straks sat af feltet.
  ["summit-eight-orders", "r8", { r129: "held", r131: "held", r128: "held", r132: "caught", r135: "caught" }, ["r130", "r133", "r134"]],
  // 6 ordrer om angreb: fire kommer væk og holder hjem.
  ["summit-four-away", "r101", { r163: "held", r142: "held", r6: "held", r150: "held" }, ["r139", "r145"]],
]) {
  test(`#8045: ${name}: udfald og afstande passer med resultatlisten, og en ordre alene er ikke et angreb`, () => {
    const stage = FIXTURE[name];
    const behindWinner = (id) => officialSeconds(stage.official[id]);
    const entries = story(stage);
    const outcomes = entries.filter((e) => OUTCOMES.has(e.phase));
    assert.deepEqual(Object.fromEntries(outcomes.map((e) => [e.rider_id, e.phase])), expected);
    assert.equal(outcomes.length, Object.keys(expected).length, "ét udfald pr. angriber");
    for (const e of outcomes) {
      assert.equal(e.gap_seconds ?? 0, behindWinner(groupRider) - behindWinner(e.rider_id), `${e.rider_id}: afstanden i resultatlisten`);
    }
    const ordered = [...new Set(stage.events.filter((e) => e.type === "stage_plan_leg").map((e) => e.params.rider_id))];
    const told = new Set(entries.map((e) => e.rider_id));
    assert.deepEqual(ordered.filter((id) => !told.has(id)).sort(), orderOnly);
    for (const id of orderOnly) assert.ok(behindWinner(id) >= behindWinner(groupRider), `${id} kom aldrig foran gruppen`);
  });
}

test("#8045: linjer, der bliver kendt samtidig i mål, står efter rytternes egne tider", () => {
  const stage = FIXTURE["summit-eight-orders"];
  const lines = attackStoryLines8045(story(stage)).filter((l) => l.km === stage.distance_km);
  assert.deepEqual(lines.map((l) => l.phase), ["held", "held", "caught", "caught"]);
  assert.equal(new Set(lines.map((l) => l.known_time)).size, 1, "alle fire kendes, når gruppen er i mål");
  const times = lines.map((l) => l.time);
  assert.deepEqual(times, [...times].sort((a, b) => a - b));
});

// Motoren skriver all_out_gain, når ordren gjorde tabet mindre end ellers. Det siger ikke, at rytteren vandt tid på nogen.
// Stigningen går fra km 90 til mål i km 100; feltet er r1-r12.
const GAIN_CLIMBS = [{ name: "Col Test", crest_km: 100, length_km: 10 }];
const gainEvent = (id) => ({ km: 100, type: "all_out_gain", params: { rider_id: id, exact_km: 100, exact_time: 9000 } });
const splitEvent = (km, riders, over = {}) => ({ km: 100, type: "peloton_splits", params: {
  source_group_id: "peloton-0", group_id: `g-${riders[0]}`, rider_ids: riders, cause: "climb_deficit", gap_seconds: 30, exact_km: km, exact_time: 8000 + km, ...over } });
const provenGains = (events, opts = {}) => provenClimbGains8045(
  [{ km: 0, type: "stage_start", params: { distance_km: 100, field_count: 12 } }, ...events], { timelineVersion: 2, climbs: GAIN_CLIMBS, ...opts }).map((g) => g.rider_id);

test("#8045: rytteren vandt tid, når andre blev sat af hans gruppe, og ingen kørte fra den", () => {
  assert.deepEqual(provenGains([splitEvent(93, ["r5", "r6"]), gainEvent("r1")]), ["r1"]);
});

test("#8045: rytteren vandt ikke tid, når han selv blev sat, selv om andre blev sat hårdere", () => {
  assert.deepEqual(provenGains([splitEvent(92, ["r5", "r6"]), splitEvent(94, ["r1", "r2"], { gap_seconds: 5 }), gainEvent("r1")]), []);
});

test("#8045: rytteren vandt ikke tid, når en anden kørte fra hans gruppe", () => {
  const dropped = splitEvent(92, ["r5"]);
  assert.deepEqual(provenGains([dropped, splitEvent(94, ["r2"], { gap_seconds: -12 }), gainEvent("r1")]), []);
  const late = { km: 95, type: "finale_attack", params: { kind: "late_attack", rider_id: "r2", source_group_id: "peloton-0", group_id: "solo-1", gained_seconds: 14 } };
  assert.deepEqual(provenGains([dropped, late, gainEvent("r1")]), []);
});

test("#8045: uden et split fra hans egen gruppe på stigningen viser loggen ingen gevinst", () => {
  assert.deepEqual(provenGains([gainEvent("r1")]), [], "gruppen var samlet");
  assert.deepEqual(provenGains([splitEvent(60, ["r5"]), gainEvent("r1")]), [], "splittet kom før stigningen");
  assert.deepEqual(provenGains([splitEvent(93, ["r5"], { source_group_id: "breakaway-0" }), gainEvent("r1")]), [], "splittet skete i en anden gruppe");
  assert.deepEqual(provenGains([splitEvent(93, ["r5"], { gap_seconds: undefined }), gainEvent("r1")]), [], "retningen er ukendt");
});

test("#8045: gruppen følger loggen, også når den er kørt op i en anden", () => {
  const away = splitEvent(40, ["r1", "r2"], { group_id: "chase-1" });
  const joined = { km: 70, type: "group_merged", params: { group_id: "chase-1", into_group_id: "peloton-0", rider_ids: ["r1", "r2"] } };
  assert.deepEqual(provenGains([away, joined, splitEvent(93, ["r5"]), gainEvent("r1")]), ["r1"]);
  assert.deepEqual(provenGains([away, splitEvent(93, ["r5"]), gainEvent("r1")]), []);
  assert.deepEqual(provenGains([away, splitEvent(93, ["r2"], { source_group_id: "chase-1", group_id: "g-2" }), gainEvent("r1")]), ["r1"]);
});

test("#8045: ingen gevinst uden en kendt stigning eller i en ældre log", () => {
  const events = [splitEvent(93, ["r5"]), gainEvent("r1")];
  assert.deepEqual(provenGains(events, { climbs: [] }), []);
  assert.deepEqual(provenGains(events, { timelineVersion: 1 }), []);
  assert.deepEqual(provenClimbGains8045(null), []);
  assert.deepEqual(Object.keys(provenClimbGains8045([{ km: 0, type: "stage_start", params: { distance_km: 100, field_count: 12 } }, splitEvent(93, ["r5"]), gainEvent("r1")], { timelineVersion: 2, climbs: GAIN_CLIMBS })[0]), ["rider_id", "foot_km", "top_km", "crest_km"], "gevinsten hører til én stigning");
});

const mergeEvent = (km, from, into, riders) => ({ km: 100, type: "group_merged", params: { group_id: from, into_group_id: into, rider_ids: riders, exact_km: km } });

test("#8045: rytteren vandt ikke tid, når de satte var tilbage senest på toppen", () => {
  const split = splitEvent(92, ["r5", "r6"]);
  assert.deepEqual(provenGains([split, gainEvent("r1"), mergeEvent(100, "g-r5", "peloton-0", ["r5", "r6"])]), []);
  assert.deepEqual(provenGains([split, splitEvent(93, ["r7"]), gainEvent("r1"), mergeEvent(97, "g-r5", "peloton-0", ["r5", "r6"])]), ["r1"], "r7 er stadig bagved");
});

test("#8045: et split før han kørte op til gruppen er ikke hans gevinst", () => {
  // Motoren skriver samlingen ved km 97 før splittet ved km 92, der skete først.
  const start = splitEvent(40, ["r5", "r6", "r7"], { group_id: "grup-1", gap_seconds: 90 });
  const joined = mergeEvent(97, "peloton-0", "grup-1", ["r1", "r2"]);
  const split = splitEvent(92, ["r5"], { source_group_id: "grup-1", group_id: "g-5" });
  assert.deepEqual(provenGains([start, joined, split, gainEvent("r1")]), []);
  assert.deepEqual(provenGains([start, { ...joined, params: { ...joined.params, exact_km: 91 } }, split, gainEvent("r1")]), ["r1"]);
});

test("#8045: de andre skal også have siddet i gruppen, da den blev delt", () => {
  const chasers = splitEvent(40, ["r5", "r6"], { group_id: "chase-1" });
  const joined = mergeEvent(97, "chase-1", "peloton-0", ["r5", "r6"]);
  assert.deepEqual(provenGains([chasers, joined, splitEvent(92, ["r5"]), gainEvent("r1")]), []);
  // Hele feltet kører op uden, at loggen nævner hver rytter.
  const front = splitEvent(40, ["r5", "r6", "r7"], { group_id: "grup-1", gap_seconds: 90 });
  assert.deepEqual(provenGains([front, mergeEvent(97, "peloton-0", "grup-1", ["r2"]),
    splitEvent(92, ["r5"], { source_group_id: "grup-1", group_id: "g-5" }), gainEvent("r1")]), []);
});

test("#8045: det, der sker efter toppen, ændrer ikke gevinsten på stigningen", () => {
  const climbs = [{ name: "Col Test", crest_km: 95, length_km: 10 }];
  const top = { ...gainEvent("r1"), km: 95, params: { rider_id: "r1", exact_km: 95, exact_time: 8500 } };
  const events = [splitEvent(92, ["r5"]), top, mergeEvent(98, "g-r5", "peloton-0", ["r5"]), splitEvent(99, ["r1"])];
  assert.deepEqual(provenGains(events, { climbs }), ["r1"]);
});

test("#8045: målets trin afgør, om nogen fra gruppen kom foran", () => {
  const split = splitEvent(92, ["r5"]);
  const tier = (into, riders) => mergeEvent(100, "peloton-0", into, riders);
  assert.deepEqual(provenGains([split, gainEvent("r1"), tier("finale-winner-0", ["r2"]), tier("finale-tier-1", ["r1"])]), [], "r2 kørte fra ham");
  assert.deepEqual(provenGains([split, gainEvent("r1"), tier("finale-winner-0", ["r1", "r2"])]), ["r1"], "samme tid som vinderen");
  assert.deepEqual(provenGains([gainEvent("r1"), tier("finale-winner-0", ["r1"]), tier("finale-tier-1", ["r2"])]), ["r1"], "r1 kørte fra r2");
  assert.deepEqual(provenGains([split, gainEvent("r1"), tier("finale-winner-0", ["r1"]), mergeEvent(100, "g-r5", "finale-winner-0", ["r5"])]), [], "r5 fik samme tid");
  assert.deepEqual(provenGains([split, gainEvent("r1"), tier("finale-tier-1", ["r2"])]), [], "r2 kom i mål foran resten af gruppen");
});

/** Et angreb på stigningen (80-90), som en gruppe henter på `km`. `ahead` kører væk sammen, resten af feltet er bagved. */
function catchLog({ ahead = ["a"], km = 100, attackKm = 85, fieldCount = 100, others = [] } = {}) {
  return [
    { km: 0, type: "stage_start", params: { field_count: fieldCount, distance_km: 120, exact_km: 0, exact_time: 0 } },
    ...others,
    { km: attackKm, type: "peloton_splits", params: { group_id: "solo-1", source_group_id: "peloton-0", rider_ids: ahead, cause: "attack", gap_seconds: -9, exact_km: attackKm, exact_time: 8000 } },
    { km, type: "group_merged", params: { group_id: "solo-1", into_group_id: "peloton-0", rider_ids: ahead, exact_km: km, exact_time: 9000 } },
  ];
}
const catchLines = (opts, climbs = [{ name: "Top", crest_km: 90, length_km: 10 }]) =>
  attackStoryLines8045(attackStory8045(catchLog(opts), { timelineVersion: 2, climbs, distanceKm: 120 })).filter((l) => l.phase === "caught");

test("#8045: hentet af en langt større gruppe uden for en stigning, så siger linjen, hvor få de var", () => {
  assert.deepEqual(catchLines().map((l) => l.outnumbered), [1]);
  assert.deepEqual(catchLines({ ahead: ["a", "b", "c"] }).map((l) => [l.rider_ids, l.outnumbered]), [[["a", "b", "c"], 3]]);
  // Også når det sker på nedkørslen eller lige før mål. På selve målstregen kan kræfterne have afgjort det.
  assert.deepEqual(catchLines({ km: 91 }).map((l) => l.outnumbered), [1]);
  assert.deepEqual(catchLines({ km: 120 }).map((l) => [l.outnumbered, l.at]), [[null, "finish"]]);
  assert.deepEqual(catchLines({ km: 119.9 }).map((l) => [l.outnumbered, l.at]), [[1, null]]);
  // Og når han angreb efter toppen, på brosten eller på en bakke uden navn.
  assert.deepEqual(catchLines({ attackKm: 92 }).map((l) => l.outnumbered), [1]);
  assert.deepEqual(catchLines({}, []).map((l) => l.outnumbered), [1]);
});

test("#8045: nævner samlingen en, hvis vej til gruppen mangler i loggen, er antallet ikke sikkert", () => {
  const others = [{ km: 70, type: "breakaway_formed", params: { group_id: "breakaway-0", rider_ids: ["x"], exact_km: 70, exact_time: 7000 } }];
  const log = catchLog({ others });
  const lines = (named, extra = []) => {
    const contact = log.at(-1);
    const events = [...log.slice(0, -1), { ...contact, params: { ...contact.params, rider_ids: named } }, ...extra];
    return attackStoryLines8045(attackStory8045(events, { timelineVersion: 2, climbs: [], distanceKm: 120 })).filter((l) => l.phase === "caught").map((l) => l.outnumbered);
  };
  assert.deepEqual(lines(["a"]), [1]);
  assert.deepEqual(lines(["a", "x"]), [null], "x kan have siddet hos ham");
  const own = { km: 101, type: "group_merged", params: { group_id: "breakaway-0", into_group_id: "solo-1", rider_ids: ["x"], exact_km: 101, exact_time: 9080 } };
  assert.deepEqual(lines(["a", "x"], [own]), [1], "x blev først samlet bagefter");
});

test("#8045: uden bevis for grunden siger linjen ingen grund", () => {
  // På en stigning afgør kræfterne det, ikke antallet: samme stigning, en senere stigning og et mål på toppen.
  assert.deepEqual(catchLines({ km: 88 }).map((l) => l.outnumbered), [null]);
  assert.deepEqual(catchLines({ km: 90 }).map((l) => l.outnumbered), [null]);
  assert.deepEqual(catchLines({ km: 105 }, [{ name: "Top", crest_km: 90, length_km: 10 }, { name: "Næste", crest_km: 110, length_km: 8 }]).map((l) => l.outnumbered), [null]);
  // De var mange nok selv, eller gruppen bag var lille.
  assert.deepEqual(catchLines({ ahead: ["a", "b", "c", "d"] }).map((l) => l.outnumbered), [null]);
  assert.deepEqual(catchLines({ fieldCount: 10 }).map((l) => l.outnumbered), [null]);
  assert.deepEqual(catchLines({ fieldCount: 11 }).map((l) => l.outnumbered), [1]);
  assert.deepEqual(catchLines({ ahead: ["a", "b", "c"], fieldCount: 17 }).map((l) => l.outnumbered), [null]);
});

test("#8045: på målstregen er han kun hentet, hvis han fik samme tid som gruppen", () => {
  const field = Array.from({ length: 9 }, (_, i) => `f${i}`);
  const tier = (into, ids, time) => ({ km: 120, type: "group_merged", params: { group_id: "peloton-0", into_group_id: into, rider_ids: ids, exact_km: 120, exact_time: time } });
  const lines = (...tiers) => attackStoryLines8045(attackStory8045([...catchLog({ km: 120 }), ...tiers], { timelineVersion: 2, distanceKm: 120 })).filter((l) => l.phase === "caught").length;
  assert.equal(lines(tier("finale-winner-0", ["a", ...field], 9000)), 1, "samme tid som gruppen");
  assert.equal(lines(tier("finale-winner-0", ["a"], 9000), tier("finale-tier-1", field, 9011)), 0, "han vandt med tid ned til gruppen");
  assert.equal(lines(tier("finale-winner-0", ["x"], 9000), tier("finale-tier-1", ["a"], 9004), tier("finale-tail-2", field, 9030)), 0, "kun en foran ham");
  assert.equal(lines(tier("finale-winner-0", field, 9000), tier("finale-tier-1", ["a"], 9004)), 0, "gruppen kom foerst, og loggen viser ikke, at den hentede ham inden");
  assert.equal(lines(tier("finale-winner-0", ["f0"], 9000), tier("finale-tier-1", ["a"], 9038)), 0, "kun én fra gruppen har en tid, og han var langt foran");
});

test("#8045: kender loggen ikke gruppen for en, der bliver hentet sammen med ham, siger linjen intet antal", () => {
  const flat = { km: 95, type: "incident", params: { rider_id: "b", outcome: "time_loss", exact_km: 95, exact_time: 8800 } };
  const log = catchLog({ ahead: ["a", "b"] });
  const read = (events) => attackStoryLines8045(attackStory8045(events, { timelineVersion: 2, distanceKm: 120 })).filter((l) => l.phase === "caught").map((l) => l.outnumbered);
  assert.deepEqual(read(log), [2]);
  assert.deepEqual(read([...log.slice(0, 2), flat, log[2]]), [null], "b er naevnt i samlingen, men sad måske bag den");
});

test("#8045: udgåede ryttere og ryttere i andre grupper tæller ikke med i gruppen bag", () => {
  const gone = (n) => Array.from({ length: n }, (_, i) => ({ km: 20, type: "incident", params: { rider_id: `ude-${i}`, outcome: "abandoned", exact_km: 20, exact_time: 1000 } }));
  assert.deepEqual(catchLines({ fieldCount: 20, others: gone(10) }).map((l) => l.outnumbered), [null]);
  assert.deepEqual(catchLines({ fieldCount: 20, others: gone(9) }).map((l) => l.outnumbered), [1]);
  const early = { km: 10, type: "breakaway_formed", params: { group_id: "breakaway-0", rider_ids: Array.from({ length: 10 }, (_, i) => `u${i}`), exact_km: 10, exact_time: 500 } };
  assert.deepEqual(catchLines({ fieldCount: 20, others: [early] }).map((l) => l.outnumbered), [null]);
});

// ── De tidlige angreb: afstanden undervejs (ejer 24/12) ──
const early = (events, climbs = []) => attackStory8045([
  { type: "stage_start", km: 0, params: { distance_km: 100, field_count: 20 } }, ...events,
], { timelineVersion: 2, distanceKm: 100, climbs, early: true });
const descentAttack = (km, time, riders, group = "attack-1") => ({ type: "finale_attack", km, params: {
  direction: "descent", rider_ids: riders, group_id: group, gained_seconds: 8, exact_km: km, exact_time: time } });
const measured = (km, time, gaps) => Object.entries(gaps).map(([group_id, gap]) => (
  { type: "gap_update", km, params: { group_id, gap_seconds: gap, exact_km: km, exact_time: time + gap } }));
const joined = (km, time, from, into, riders) => ({ type: "group_merged", km, params: {
  group_id: from, into_group_id: into, rider_ids: riders, exact_km: km, exact_time: time } });
const joinedCrack = (km, time, rider) => ({ type: "all_out_cracked", km, params: { rider_id: rider, exact_km: km, exact_time: time } });
const earlyTold = (entries) => entries.map((e) => [e.phase, e.km, e.gap_seconds ?? null, e.trend ?? null]);

test("#8045: et tidligt angreb måles mod gruppen, han kørte fra, til han er hentet", () => {
  const events = [descentAttack(30, 3000, ["a"]),
    ...measured(40, 4000, { "attack-1": 0, "peloton-0": 20 }),
    ...measured(50, 5000, { "attack-1": 0, "peloton-0": 45 }),
    ...measured(60, 6000, { "attack-1": 0, "peloton-0": 12 }),
    joined(65, 6500, "attack-1", "peloton-0", ["a"])];
  assert.deepEqual(earlyTold(early(events)), [
    ["checkpoint", 40, 20, null], ["checkpoint", 50, 45, "growing"], ["checkpoint", 60, 12, "shrinking"], ["caught", 65, null, null]]);
  assert.ok(early(events).every((e) => e.start_km === 30 && e.start_time === 3000), "linjen peger på sit eget afsæt");
  assert.deepEqual(attackStory8045([{ type: "stage_start", km: 0, params: { distance_km: 100, field_count: 20 } }, ...events],
    { timelineVersion: 2, distanceKm: 100, climbs: [] }), [], "de sene angrebs forløb er uændret");
});

test("#8045: feltet henter angriberne fra udbruddet, før det henter resten af udbruddet", () => {
  const log = [{ type: "breakaway_formed", km: 5, params: { group_id: "breakaway-0", rider_ids: ["a", "b", "c", "d"], exact_km: 5, exact_time: 500 } },
    descentAttack(30, 3000, ["a", "b"]),
    joined(48, 4800, "attack-1", "peloton-0", ["a", "b"]), joined(60, 6000, "breakaway-0", "peloton-0", ["c", "d"])];
  const lines = earlyAttackLines8045(early(log));
  assert.deepEqual(lines.map((l) => [l.phase, l.km, l.time, l.rider_ids, l.group]), [["caught", 48, 4800, ["a", "b"], "peloton"]]);
  // Loggen skriver samlingerne ved stykkets slutning, også når udbruddets står først.
  const [, , own, rest] = log.map((e) => ({ ...e, km: e.km > 40 ? 60 : e.km }));
  assert.deepEqual(earlyAttackLines8045(early([log[0], log[1], rest, own])).map((l) => [l.phase, l.km, l.rider_ids]), [["caught", 48, ["a", "b"]]]);
});

test("#8045: kører rytteren fra en gruppe bag feltet op til feltet, er han ikke hentet", () => {
  const behind = { type: "peloton_splits", km: 10, params: { group_id: "gruppetto-1", source_group_id: "peloton-0", rider_ids: ["a", "b", "c"], gap_seconds: 40, exact_km: 10, exact_time: 1000 } };
  assert.deepEqual(earlyTold(early([behind, descentAttack(30, 3000, ["a"]), joined(48, 4800, "attack-1", "peloton-0", ["a"])])), []);
});

test("#8045: henter en anden gruppe end feltet angriberen, slutter forsøget dér, hvis loggen selv siger hentet", () => {
  const split = { type: "peloton_splits", km: 25, params: { group_id: "chase-1", source_group_id: "peloton-0", rider_ids: ["m", "n"], gap_seconds: 40, exact_km: 25, exact_time: 2500 } };
  const caught = (riders, km = 48) => ({ type: "breakaway_caught", km, params: { group_id: "attack-1", rider_ids: riders, exact_km: km, exact_time: km * 100 } });
  const told = (...log) => earlyAttackLines8045(early([split, descentAttack(30, 3000, ["a"]), ...log, joined(48, 4800, "attack-1", "chase-1", ["a"]),
    joined(60, 6000, "chase-1", "peloton-0", ["m", "n", "a"])])).map((l) => [l.phase, l.km, l.group]);
  assert.deepEqual(told(caught(["a"])), [["caught", 48, "group"]]);
  // To grupper foran feltet, der samles, er ingen indhentning: så er han først hentet, når feltet er med.
  for (const log of [[], [caught(["m"])], [caught(["a"], 47)]]) assert.deepEqual(told(...log), [["caught", 60, "peloton"]]);
});

test("#8045: uden måling af begge grupper står der ingen afstand", () => {
  assert.deepEqual(earlyTold(early([descentAttack(30, 3000, ["a"]), ...measured(40, 4000, { "peloton-0": 20 }),
    joined(65, 6500, "attack-1", "peloton-0", ["a"])])), [["caught", 65, null, null]]);
});

test("#8045: kom angriberne fra flere grupper, siger loggen ikke, hvem de måles mod", () => {
  assert.deepEqual(early([
    { type: "breakaway_formed", km: 5, params: { group_id: "breakaway-1", rider_ids: ["b"], exact_km: 5, exact_time: 500 } },
    descentAttack(30, 3000, ["a", "b"]), ...measured(40, 4000, { "attack-1": 0, "peloton-0": 20, "breakaway-1": 5 })]), []);
});

test("#8045: afstanden står også, når loggen kun beviser den ved vejpunktet lige efter angrebet", () => {
  const attack = (riders) => ({ ...descentAttack(30, 3000, riders), km: 40 });
  const told = (...events) => early(events).map((e) => [e.phase, e.km, e.gap_seconds ?? null, e.time, e.known_time ?? null, e.group ?? null]);
  const lead = ["checkpoint", 40, 8, 4000, 4008, "peloton"];
  // Angriberne fører, og deres gruppe har ingen egen måling. Gruppen bag er præcis så langt efter, som angrebet gav.
  assert.deepEqual(told(attack(["a"]), ...measured(40, 4000, { "peloton-0": 8, "chase-1": 60 })), [lead]);
  // De kom fra flere grupper. Kun én af dem er præcis så langt efter dem, som angrebet gav.
  const before = { type: "breakaway_formed", km: 5, params: { group_id: "breakaway-1", rider_ids: ["b", "c"], exact_km: 5, exact_time: 500 } };
  assert.deepEqual(told(before, attack(["a", "b"]), ...measured(40, 4000, { "breakaway-1": 0, "attack-1": 20, "peloton-0": 28 })),
    [["checkpoint", 40, 8, 4020, 4028, "peloton"], ["checkpoint", 40, 8, 4020, 4028, "peloton"]]);
  // Passer tallet ikke, passer det på flere, eller fører en anden gruppe, står der ingen afstand.
  assert.deepEqual(told(attack(["a"]), ...measured(40, 4000, { "peloton-0": 9 })), []);
  assert.deepEqual(told(attack(["a"]), ...measured(40, 4000, { "peloton-0": 8, "chase-1": 8 })), []);
  assert.deepEqual(told(attack(["a"]), ...measured(40, 4000, { "breakaway-1": 0, "peloton-0": 8 })), []);
  // Er de hentet inden vejpunktet, er der intet forspring.
  assert.deepEqual(told(attack(["a"]), joined(35, 3500, "attack-1", "peloton-0", ["a"]), ...measured(40, 4000, { "peloton-0": 8 })).map(([phase]) => phase), ["caught"]);
  // Motoren samler grupperne, før de angriber, men stempler samlingen ved vejpunktet. Alle, der kørte, sidder stadig sammen,
  // og feltet er den største gruppe bagved, som loggen har samlet den.
  const field = Array.from({ length: 11 }, (_, i) => `f${i}`);
  const parts = [["chase-1", ["a", "b"], 20], ["chase-2", ["c", ...field], 21]].map(([group_id, rider_ids, km]) => (
    { type: "peloton_splits", km: 25, params: { group_id, source_group_id: "peloton-0", rider_ids, cause: "mixed", gap_seconds: 30, exact_km: km, exact_time: km * 100 } }));
  const lines = attackStoryLines8045(early([...parts, joined(40, 4028, "chase-1", "chase-2", ["a", "b"]), attack(["a", "b", "c"]),
    ...measured(40, 4000, { "peloton-0": 0, "attack-1": 20, "chase-2": 28 })]));
  assert.deepEqual(lines.map((l) => [l.phase, l.gap_seconds, l.group, l.rider_ids]), [["checkpoint", 8, "peloton", ["a", "b", "c"]]]);
  // Motoren kan skrive et styrt før angrebet, selv om det skete efter afsættet. Den, der faldt fra, har intet forspring.
  const fall = (km, outcome) => ({ type: "incident", km: 40, params: { rider_id: "b", outcome, exact_km: km, exact_time: km * 100 } });
  const named = (...before) => attackStoryLines8045(early([...before, attack(["a", "b"]), ...measured(40, 4000, { "peloton-0": 8 })])).map((l) => l.rider_ids);
  assert.deepEqual(named(fall(35, "time_loss")), [["a"]]);
  assert.deepEqual(named(fall(35, "abandoned")), [["a"]]);
  assert.deepEqual(named(fall(28, "time_loss")), [["a", "b"]], "han var med igen, da de angreb");
  // Et styrt, som angrebet selv udløste, hører til afsættet, også når de to har samme sted.
  const start = descentAttack(30, 3000, ["a", "b"]).params.exact_km;
  const own = fall(start, "time_loss");
  own.params.cause = "descent_attack";
  assert.deepEqual(named(own), [["a"]]);
  // Har angrebet allerede sit udfald i mål, står samme måling ikke en gang til.
  const home = early([before, { ...descentAttack(90, 9000, ["a", "b"]), km: 100 }, descentAttack(80, 8000, ["c"], "attack-2"),
    ...measured(100, 10000, { "breakaway-1": 0, "attack-1": 20, "peloton-0": 28, "attack-2": 5 })]).filter((e) => e.rider_id !== "c");
  assert.equal(new Set(home.map((e) => e.phase)).size, 1);
  // Kan afstanden måles som ellers, står den kun én gang.
  assert.equal(told(attack(["a"]), ...measured(40, 4000, { "attack-1": 0, "peloton-0": 8 })).length, 1);
});

test("#8045: et nyt angreb fra samme rytter afslutter det gamle forløb", () => {
  const entries = early([descentAttack(30, 3000, ["a"]), ...measured(40, 4000, { "attack-1": 0, "peloton-0": 20 }),
    descentAttack(45, 4500, ["a"], "attack-2"), ...measured(50, 5000, { "attack-2": 0, "attack-1": 9, "peloton-0": 40 })]);
  assert.deepEqual(entries.map((e) => [e.km, e.start_km]), [[40, 30]], "alene i sin gruppe er der ingen at måle mod");
  assert.deepEqual(early([descentAttack(30, 3000, ["a"]),
    { type: "attack_story", km: 45, params: { phase: "started", rider_id: "a", group_id: "late-1", reference_group_id: "attack-1", exact_km: 45, exact_time: 4500 } },
    ...measured(50, 5000, { "late-1": 0, "peloton-0": 40 })]), [], "det sene angreb har sit eget forløb");
});

test("#8045: et tidligt angreb får den første, den største og den seneste afstand og ét udfald", () => {
  const gaps = [20, 30, 60, 50, 40, 10];
  const events = [descentAttack(30, 3000, ["a", "b"]),
    ...gaps.flatMap((gap, i) => measured(40 + i, 4000 + i * 100, { "attack-1": 0, "peloton-0": gap })),
    joined(60, 6000, "attack-1", "peloton-0", ["a", "b"])];
  const lines = earlyAttackLines8045(early(events));
  assert.deepEqual(lines.map((l) => [l.phase, l.km, l.gap_seconds, l.trend, l.rider_ids.length]), [
    ["checkpoint", 40, 20, null, 2], ["checkpoint", 42, 60, "growing", 2], ["checkpoint", 45, 10, "shrinking", 2], ["caught", 60, null, null, 2]]);
  assert.ok(lines.every((l) => l.start_km === 30));
});

test("#8045: deler angriberne sig, følger linjerne dem, der er længst fremme", () => {
  const lines = earlyAttackLines8045(early([descentAttack(30, 3000, ["a", "b"]),
    { type: "peloton_splits", km: 38, params: { source_group_id: "attack-1", group_id: "group-2", rider_ids: ["b"], gap_seconds: 5, exact_km: 38, exact_time: 3800 } },
    ...measured(40, 4000, { "attack-1": 0, "group-2": 10, "peloton-0": 30 }),
    joined(50, 5000, "group-2", "peloton-0", ["b"]), joined(55, 5500, "attack-1", "peloton-0", ["a"])]));
  assert.deepEqual(lines.map((l) => [l.phase, l.km, l.gap_seconds, l.rider_ids.join()]), [
    ["checkpoint", 40, 30, "a"], ["caught", 55, null, "a"]]);
});

test("#8045: udviklingen undervejs siges kun, når den passer med både hans forrige måling og den forrige linje", () => {
  const lines = (gaps) => earlyAttackLines8045(early([descentAttack(30, 3000, ["a"]),
    ...gaps.flatMap((gap, i) => measured(40 + i, 4000 + i * 100, { "attack-1": 0, "peloton-0": gap }))])).map((l) => [l.gap_seconds, l.trend]);
  assert.deepEqual(lines([60, 108, 49, 86]), [[60, null], [108, "growing"], [86, null]], "hullet er lige vokset fra 49, men er mindre end det, filmen sidst viste");
  assert.deepEqual(lines([60, 108, 90, 86]), [[60, null], [108, "growing"], [86, "shrinking"]]);
  const apart = (time) => ({ type: "peloton_splits", km: 38, params: { source_group_id: "attack-1", group_id: "group-2", rider_ids: ["b"], gap_seconds: 5, exact_km: 38, exact_time: time } });
  assert.deepEqual(earlyAttackLines8045(early([descentAttack(30, 3000, ["a", "b"]), apart(3800),
    ...measured(40, 4000, { "attack-1": 0, "group-2": 10, "peloton-0": 30 }),
    { type: "incident", km: 45, params: { rider_id: "a", outcome: "abandoned", exact_km: 45, exact_time: 4500 } },
    ...measured(50, 5000, { "group-2": 0, "peloton-0": 25 })])).map((l) => [l.rider_ids.join(), l.gap_seconds, l.trend]),
  [["a", 30, null], ["b", 25, null]], "b har vundet tid, og a's afstand siger intet om ham");
});

test("#8045: får gruppen bag et nyt navn, siges udviklingen ikke mod den gamle", () => {
  const lines = earlyAttackLines8045(early([
    { type: "breakaway_formed", km: 5, params: { group_id: "breakaway-1", rider_ids: ["a", "b", "c"], exact_km: 5, exact_time: 500 } },
    descentAttack(30, 3000, ["a"]), ...measured(40, 4000, { "attack-1": 0, "breakaway-1": 20, "peloton-0": 50 }),
    joined(45, 4500, "breakaway-1", "peloton-0", ["b", "c"]), ...measured(50, 5000, { "attack-1": 0, "peloton-0": 60 })]));
  assert.deepEqual(lines.map((l) => [l.gap_seconds, l.group, l.trend]), [[20, "breakaway", null], [60, "peloton", null]]);
});

test("#8045: et sent ryk, som loggen kun viser som et split, afslutter også det tidlige forløb", () => {
  const last = [{ name: "Top", crest_km: 100, length_km: 10 }];
  const entries = early([descentAttack(30, 3000, ["a", "b"]), ...measured(40, 4000, { "attack-1": 0, "peloton-0": 30 }),
    { type: "peloton_splits", km: 92, params: { source_group_id: "attack-1", group_id: "solo-1", rider_ids: ["a"], cause: "climb_deficit", gap_seconds: -10, exact_km: 92, exact_time: 9200 } },
    ...measured(95, 9500, { "solo-1": 0, "attack-1": 15, "peloton-0": 50 }), joined(98, 9800, "attack-1", "peloton-0", ["b"]), joined(99, 9900, "solo-1", "peloton-0", ["a"])], last);
  assert.deepEqual(entries.filter((e) => e.km > 92).map((e) => [e.rider_id, e.phase]), [["b", "checkpoint"], ["b", "caught"]], "a har nu et sent angreb, som filmen fortæller for sig");
});

test("#8045: udfaldet gælder dem, der var længst fremme, og et knæk langt senere er ikke prisen for angrebet", () => {
  const apart = { type: "peloton_splits", km: 38, params: { source_group_id: "attack-1", group_id: "group-2", rider_ids: ["b"], gap_seconds: 5, exact_km: 38, exact_time: 3800 } };
  const finale = [{ type: "finish", km: 100, params: { top: [{ rider_id: "a", rank: 1 }], exact_km: 100, exact_time: 10000 } }];
  const lines = earlyAttackLines8045(early([descentAttack(30, 3000, ["a", "b"]), apart,
    ...measured(40, 4000, { "attack-1": 0, "group-2": 10, "peloton-0": 30 }),
    ...measured(100, 10000, { "attack-1": 0, "group-2": 40, "peloton-0": 68 }), ...finale]));
  assert.deepEqual(lines.map((l) => [l.phase, l.rider_ids.join(), l.gap_seconds]), [["checkpoint", "a", 30], ["held", "a", 68]]);

  // Den forreste undervejs hentes, eller en anden kører forbi ham: udfaldet er den, der holdt længst hjem.
  const last = (km, rows) => earlyAttackLines8045(early([descentAttack(30, 3000, ["a", "b"]), apart,
    ...measured(40, 4000, { "attack-1": 0, "group-2": 10, "peloton-0": 30 }),
    ...(km ? [{ type: "group_merged", km, params: { group_id: "attack-1", into_group_id: "peloton-0", rider_ids: ["a"], exact_km: km, exact_time: km * 100 } }] : []),
    ...measured(100, 10000, rows), ...finale])).at(-1);
  assert.deepEqual([60, null].map((km) => last(km, km ? { "group-2": 0, "peloton-0": 40 } : { "group-2": 0, "attack-1": 20, "peloton-0": 40 })).map((l) => [l.phase, l.rider_ids.join(), l.gap_seconds]),
    [["held", "b", 40], ["held", "b", 40]]);

  const cracked = early([descentAttack(30, 3000, ["a"]), ...measured(40, 4000, { "attack-1": 0, "peloton-0": 30 }), joinedCrack(95, 9500, "a"),
    ...measured(100, 10000, { "peloton-0": 0, "attack-1": 20 })], [{ name: "Top", crest_km: 100, length_km: 10 }]);
  assert.deepEqual(cracked.filter((e) => e.phase === "dropped").map((e) => e.cause), ["out_of_strength"]);
});

test("#8045: en gruppe uden eget navn har de ryttere med, som loggen ved sidder i den", () => {
  const split = (km, group_id, source_group_id, rider_ids) => ({ type: "peloton_splits", km, params: {
    group_id, source_group_id, rider_ids, cause: "mixed", gap_seconds: 30, exact_km: km, exact_time: km * 100 } });
  const four = split(20, "chase-1", "peloton-0", ["a", "b", "c", "d"]);
  const attack = descentAttack(30, 3000, ["a"]);
  const gaps = measured(40, 4000, { "attack-1": 0, "chase-1": 20, "peloton-0": 90 });
  const named = (...log) => attackStoryLines8045(early(log)).map((l) => [l.phase, l.group, l.group_rider_ids, l.group_size]);
  const caught = joined(45, 4500, "attack-1", "chase-1", ["a"]);
  assert.deepEqual(named(four, attack, ...gaps, caught), [
    ["checkpoint", "group", ["b", "c", "d"], 3], ["caught", "group", ["b", "c", "d"], 3]]);
  // Hentes han, efter at én er sat af gruppen, nævnes den satte ikke.
  assert.deepEqual(named(four, attack, ...gaps, split(42, "solo-9", "chase-1", ["d"]), caught).at(-1), ["caught", "group", ["b", "c"], 2]);
  // Er sted og loggens rækkefølge uenige om en rytter, nævnes han ikke, men gruppens størrelse er stadig kendt.
  const late = split(42, "solo-9", "chase-1", ["d"]);
  late.params.exact_km = 46;
  assert.deepEqual(named(four, attack, ...gaps, late, caught).at(-1), ["caught", "group", ["b", "c"], 3]);
  // Feltet og udbruddet har et navn i forvejen.
  assert.deepEqual(named(attack, ...measured(40, 4000, { "attack-1": 0, "peloton-0": 20 })), [["checkpoint", "peloton", null, null]]);
  // Følges to ad i samme linje, er gruppen de ryttere, begge linjer kender.
  const base = { attack_id: "x", phase: "checkpoint", km: 40, time: 4000, gap_seconds: 20, group: "group", group_size: 3 };
  const [both] = attackStoryLines8045([{ ...base, rider_id: "a", group_rider_ids: ["b", "c", "d"] }, { ...base, rider_id: "e", group_rider_ids: ["b", "d"] }]);
  assert.deepEqual([both.rider_ids, both.group_rider_ids], [["a", "e"], ["b", "d"]]);
});

// Ejeren 28/12: et angreb på stigningen, der aldrig gav et hul, skal stå i filmen som et mislykket forsøg.
const legEvent = (km, id, task = "attack") => ({ km, type: "stage_plan_leg", params: { rider_id: id, leg: 1, task, exact_km: km } });
const crackEvent = (id, km = 96) => ({ km: 100, type: "all_out_cracked", params: { rider_id: id, exact_km: km, exact_time: 8000 + km } });
const failed = (events, opts = {}) => failedClimbAttacks8045(
  [{ km: 0, type: "stage_start", params: { distance_km: 100, field_count: 12 } }, ...events], { timelineVersion: 2, climbs: GAIN_CLIMBS, ...opts })
  .map((e) => [e.phase, e.rider_id, e.km, e.time, e.climb_name]);

test("#8045: et angreb på stigningen, der ikke gav et hul, er et mislykket forsøg dér, hvor loggen viser det", () => {
  const top = gainEvent("r1").params, line = ["failed", "r1", top.exact_km ?? 100, top.exact_time ?? null, "Col Test"];
  assert.deepEqual(failed([legEvent(50, "r1"), gainEvent("r1")]), [line], "gruppen var stadig samlet på toppen");
  assert.deepEqual(failed([legEvent(50, "r1"), splitEvent(94, ["r1", "r2"]), gainEvent("r1")]), [["failed", "r1", 94, splitEvent(94, []).params.exact_time ?? null, "Col Test"]], "han blev selv sat, og så er det afgjort");
  assert.deepEqual(failed([legEvent(50, "r1"), crackEvent("r1"), splitEvent(96, ["r1"])]).map((l) => l[2]), [96], "han knækkede");
});

test("#8045: filmen siger først, at angrebet mislykkes, når loggen er nået dertil", () => {
  const log = [legEvent(95, "r1"), splitEvent(97, ["r1"]), gainEvent("r1")];
  const [[, , km]] = failed(log);
  assert.equal(km, 97);
  // Skæres loggen af lige før linjens sted, kendes udfaldet ikke. En linje før det ville røbe det.
  assert.deepEqual(failed(log.filter((e) => (e.params.exact_km ?? e.km) < km)), []);
  assert.equal(failed([legEvent(95, "r1"), gainEvent("r1")])[0][2], gainEvent("r1").params.exact_km ?? 100, "ellers på toppen");
});

test("#8045: en opgave, der først gælder i finalen, er ikke et angreb på stigningen", () => {
  const finale = legEvent(95, "r1");
  finale.params.at_finish = true;
  assert.deepEqual(failed([legEvent(50, "r1", "ride_for_result"), finale, gainEvent("r1")]), []);
  assert.equal(failed([legEvent(50, "r1"), { ...finale, params: { ...finale.params, task: "ride_for_result" } }, gainEvent("r1")]).length, 1, "stigningen blev kørt på angrebet");
});

test("#8045: filmen fortæller om et mislykket forsøg ud fra det, seeren selv får i loggen", () => {
  const log = [{ km: 0, type: "stage_start", params: { distance_km: 100, field_count: 12 } }, legEvent(50, "r1"), legEvent(50, "r2"), gainEvent("r1"), gainEvent("r2")];
  const opts = { timelineVersion: 2, climbs: GAIN_CLIMBS };
  const read = (viewer) => {
    const events = eventsForViewer(log, viewer);
    return [failedClimbAttacks8045(events, opts), climbAttackStarts8045(events, opts), climbAttackOutcomes8045(events, opts), climbAttackFacts8045(events, opts).filter((f) => f.start_km != null || f.result !== "unknown")]
      .map((list) => list.map((x) => x.rider_id));
  };
  assert.deepEqual(read({ teamId: "t1", ownRiderIds: ["r1"] }), [["r1"], [], [], ["r1"]]);
  assert.deepEqual(read({ teamId: null, ownRiderIds: [] }), [[], [], [], []]);
});

test("#8045: uden angreb som opgave på stigningen er der intet forsøg at fortælle om", () => {
  assert.deepEqual(failed([crackEvent("r1"), splitEvent(96, ["r1"])]), []);
  assert.deepEqual(failed([legEvent(50, "r1"), legEvent(80, "r1", "ride_for_result"), gainEvent("r1")]), []);
  assert.deepEqual(failed([legEvent(50, "r1"), legEvent(100, "r1", "ride_for_result"), gainEvent("r1")]).length, 1, "skiftet på toppen hører til det næste led");
});

test("#8045: den, der var alene i forvejen, vandt tid eller kom fri, har ikke et mislykket forsøg", () => {
  assert.deepEqual(failed([legEvent(50, "r1"), { ...splitEvent(60, ["r1"], { gap_seconds: -20 }), km: 60 }, crackEvent("r1")]), [], "alene ved foden");
  assert.deepEqual(failed([legEvent(50, "r1"), splitEvent(93, ["r5", "r6"]), gainEvent("r1")]), [], "andre blev sat, og ingen kørte fra ham");
  const away = { km: 95, type: "finale_attack", params: { kind: "late_attack", rider_id: "r1", source_group_id: "peloton-0", group_id: "solo-1", gained_seconds: 14, exact_km: 95, exact_time: 8095 } };
  assert.deepEqual(failed([legEvent(50, "r1"), away, gainEvent("r1")]), []);
});

test("#8045: den, der kørte fra det meste af sin gruppe, kom fri af den, selv om nogen var stærkere", () => {
  const ride = legEvent(50, "r1"), stronger = splitEvent(97, ["r9"], { gap_seconds: -20 });
  assert.deepEqual(failed([ride, splitEvent(93, ["r5", "r6"]), stronger, gainEvent("r1")]), [], "én foran, to bagved");
  assert.equal(failed([ride, splitEvent(93, ["r5"]), stronger, splitEvent(98, ["r8"], { gap_seconds: -15 }), gainEvent("r1")]).length, 1, "flere foran end bagved");
  assert.equal(failed([ride, splitEvent(93, ["r5", "r6"]), splitEvent(97, ["r1"]), gainEvent("r1")]).length, 1, "selv sat til sidst");
});

test("#8045: ryttere, der prøver og mislykkes samme sted, bliver én linje", () => {
  const events = [{ km: 0, type: "stage_start", params: { distance_km: 100, field_count: 12 } },
    ...["r1", "r2", "r3"].flatMap((id) => [legEvent(50, id), gainEvent(id)])];
  const lines = attackStoryLines8045(failedClimbAttacks8045(events, { timelineVersion: 2, climbs: GAIN_CLIMBS }));
  assert.deepEqual(lines.map((l) => [l.phase, l.km, l.time, l.rider_ids]), [["failed", gainEvent("r1").params.exact_km ?? 100, gainEvent("r1").params.exact_time ?? null, ["r1", "r2", "r3"]]]);
  assert.deepEqual(failedClimbAttacks8045(null), []);
  assert.deepEqual(failedClimbAttacks8045(events, { timelineVersion: 1, climbs: GAIN_CLIMBS }), []);
});

// Ejeren 28/12: filmen må ikke fortælle mindre end i dag. Det delvise angreb, knækket og gevinsten på en nedkørsel har hver sin linje.
const outcomes = (events) => climbAttackOutcomes8045(
  [{ km: 0, type: "stage_start", params: { distance_km: 100, field_count: 12 } }, ...events], { timelineVersion: 2, climbs: GAIN_CLIMBS })
  .map((e) => [e.phase, e.rider_id, e.km, e.time, e.cause ?? null]);

test("#8045: kørte han fra de fleste, men ikke fra alle, står det ved toppen", () => {
  const ride = legEvent(50, "r1"), gain = gainEvent("r1");
  const top = [gain.params.exact_km ?? gain.km, gain.params.exact_time ?? null];
  assert.deepEqual(outcomes([ride, splitEvent(93, ["r5", "r6"]), splitEvent(97, ["r9"], { gap_seconds: -20 }), gain]), [["partly", "r1", ...top, null]]);
  assert.deepEqual(outcomes([ride, splitEvent(93, ["r5", "r6"]), gain]), [], "kom ingen fra ham, har filmen linjen om vundet tid");
  assert.deepEqual(outcomes([splitEvent(93, ["r5", "r6"]), splitEvent(97, ["r9"], { gap_seconds: -20 }), gain]), [["partly", "r1", ...top, null]], "det skete på vejen, så det står der også, når opgaven er ukendt");
  assert.deepEqual(outcomes([splitEvent(93, ["r5"]), splitEvent(97, ["r9"], { gap_seconds: -20 }), gain]), [], "lige mange foran og bagved er ikke de fleste");
  assert.deepEqual(failed([ride, splitEvent(93, ["r5", "r6"]), splitEvent(97, ["r9"], { gap_seconds: -20 }), gain]), [], "og det er ikke mislykket");
});

test("#8045: et knæk bliver fortalt, og kun som sat, når loggen siger det", () => {
  assert.deepEqual(outcomes([crackEvent("r1"), splitEvent(98, ["r1"])]), [["cracked", "r1", 96, 8096, "dropped"]], "sat et andet sted end knækket");
  assert.deepEqual(outcomes([{ ...splitEvent(60, ["r1"], { gap_seconds: -20 }), km: 60 }, crackEvent("r1")]), [["cracked", "r1", 96, 8096, null]], "alene i front og aldrig sat");
  // Angrebets forløb siger allerede, at han ikke havde mere at give.
  assert.deepEqual(outcomes([crackEvent("r1"), { ...splitEvent(96, ["r1"]), params: { ...splitEvent(96, ["r1"]).params, exact_time: 8096 } }]), []);
  const lines = attackStoryLines8045(climbAttackOutcomes8045([{ km: 0, type: "stage_start", params: { distance_km: 100, field_count: 12 } }, crackEvent("r1"), crackEvent("r2")], { timelineVersion: 2, climbs: GAIN_CLIMBS }));
  assert.deepEqual(lines.map((l) => [l.phase, l.rider_ids.join()]), [["cracked", "r1,r2"]], "samme sted og samme tid er én linje");
});

// Film, Taktik og Hvorfor? læser samme udfald, så de aldrig siger hver sit.
const facts = (...log) => climbAttackFacts8045([{ km: 0, type: "stage_start", params: { distance_km: 100, field_count: 12 } }, ...log], { timelineVersion: 2, climbs: GAIN_CLIMBS })
  .map((f) => [f.rider_id, f.result, f.start_km, f.tried]);

test("#8045: hvert angreb på en stigning har ét udfald, og starten står, hvor han kørte", () => {
  const ride = legEvent(93, "r1"), gain = gainEvent("r1"), behind = splitEvent(95, ["r5", "r6"]), stronger = splitEvent(97, ["r9"], { gap_seconds: -20 });
  assert.deepEqual(facts(ride, behind, gain), [["r1", "held", 93, false]]);
  assert.deepEqual(facts(ride, behind, stronger, gain), [["r1", "partly", 93, false]]);
  assert.deepEqual(facts(ride, gain), [["r1", "failed", 100, true]], "et mislykket forsøg står dér, hvor det er afgjort");
  assert.deepEqual(facts(behind, gain), [["r1", "held", null, false]], "uden angreb som opgave ved filmen ikke, hvor han kørte");
  assert.deepEqual(facts(behind, stronger, gain), [["r1", "partly", null, false]]);
  assert.deepEqual(facts(gain), [["r1", "unknown", null, false]], "loggen viser hverken et angreb eller en gevinst");
  assert.deepEqual(facts(crackEvent("r1")), [["r1", "cracked", null, false]]);
  assert.deepEqual(facts(crackEvent("r1"), splitEvent(98, ["r1"])), [["r1", "dropped", null, false]]);
  assert.deepEqual(facts(ride, crackEvent("r1"), splitEvent(98, ["r1"])), [["r1", "dropped", 96, true]]);
  assert.deepEqual(climbAttackFacts8045(null), []);
});

test("#8045: bliver han først hentet efter toppen, er det dét, der blev af angrebet", () => {
  const climbs = [{ name: "Mur", crest_km: 90, length_km: 5 }];
  const at = (km, type, params) => ({ km, type, params: { exact_km: km, exact_time: km * 100, ...params } });
  const away = (km, group) => at(km, "peloton_splits", { group_id: group, source_group_id: "peloton-0", rider_ids: ["r1"], cause: "climb_deficit", gap_seconds: -11 });
  const caught = (km, group) => at(km, "group_merged", { group_id: group, into_group_id: "peloton-0", rider_ids: ["r1"] });
  const log = (...more) => climbAttackFacts8045([
    { km: 0, type: "stage_start", params: { distance_km: 120, field_count: 12 } }, away(90, "solo-1"), at(90, "all_out_gain", { rider_id: "r1" }), ...more,
  ], { timelineVersion: 2, climbs }).map((f) => [f.result, f.km, f.start_km]);
  assert.deepEqual(log(), [["unknown", 90, 90]]);
  assert.deepEqual(log(caught(95, "solo-1")), [["caught", 95, 90]]);
  assert.deepEqual(log(at(94, "finale_attack", { kind: "late_attack", rider_ids: ["r1"], source_group_id: "peloton-0", group_id: "solo-2" }), caught(97, "solo-2")), [["unknown", 90, 90]], "et nyt angreb har sit eget udfald");
});

test("#8045: gevinsten på en nedkørsel står ved næste målested med gruppens egen tid", () => {
  const attack = { type: "finale_attack", km: 40, params: { direction: "descent", group_id: "attack-1", rider_ids: ["a", "b"], gained_seconds: 19.6, exact_km: 38, exact_time: 3800 } };
  const gains = (...log) => descentGains8045([{ type: "stage_start", km: 0, params: { distance_km: 100, field_count: 20 } }, attack, ...log], { timelineVersion: 2 })
    .map((l) => [l.phase, l.km, l.time, l.gap_seconds, l.rider_ids.join(), l.start_km]);
  const row = (time) => [["gained", 40, time, 20, "a,b", 38]];
  assert.deepEqual(gains(...measured(40, 4000, { "attack-1": 90, "break-1": 0 })), row(4090), "de er selv målt dér");
  assert.deepEqual(gains(...measured(40, 4000, { "peloton-0": 55 })), row(4000), "alle de målte er bagved, så de fører");
  // Er de samlet igen før målestedet, er det dét, angrebet gav. Kender loggen ikke deres plads, siger filmen ikke hvornår.
  assert.deepEqual(gains(joined(39, 3900, "attack-1", "peloton-0", ["a", "b"]), ...measured(40, 4000, { "peloton-0": 0 })), []);
  assert.deepEqual(gains(...measured(40, 4000, { "break-1": 0, "peloton-0": 30 })), row(null));
  assert.deepEqual(gains(), row(null));
  // Kører et andet udbrud på vejen uden at være målt dér, kan det være foran. Så er det ikke angriberens tid.
  const other = { type: "breakaway_formed", km: 10, params: { group_id: "break-1", rider_ids: ["x", "y"], exact_km: 10, exact_time: 1000 } };
  assert.deepEqual(gains(other, ...measured(40, 4000, { "peloton-0": 55 })), row(null));
  assert.deepEqual(gains(other, joined(20, 2000, "break-1", "peloton-0", ["x", "y"]), ...measured(40, 4000, { "peloton-0": 55 })), row(4000), "det var hentet");
  // Den, der styrter eller bliver sat inden målestedet, vandt ikke tiden.
  const fall = { type: "incident", km: 39, params: { rider_id: "a", outcome: "time_loss", exact_km: 39, exact_time: 3900 } };
  assert.deepEqual(gains(fall, ...measured(40, 4000, { "peloton-0": 55 })).map((l) => l[4]), ["b"]);
  assert.deepEqual(gains({ ...fall, params: { ...fall.params, rider_id: undefined, rider_ids: ["a", "b"] } }, ...measured(40, 4000, { "peloton-0": 55 })), []);
  assert.deepEqual(descentGains8045([{ ...attack, params: { ...attack.params, gained_seconds: 0.4 } }], { timelineVersion: 2 }), []);
  assert.deepEqual(descentGains8045([{ ...attack, params: { ...attack.params, kind: "late_attack", direction: undefined } }], { timelineVersion: 2 }), [], "et sent angreb har sit eget forløb");
  assert.deepEqual(descentGains8045([attack], { timelineVersion: 1 }), []);
  assert.deepEqual(descentGains8045(null), []);
});
