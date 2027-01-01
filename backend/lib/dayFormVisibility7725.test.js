import { test } from "node:test";
import assert from "node:assert/strict";
import { ownDayFormEvents } from "./dayFormVisibility7725.js";
import { withOwnDayFormOnly } from "./ownEventVisibility7725.js";
import { buildRaceStory } from "./raceStory.js";
import { withEventPlaces } from "./raceTimeline.js";
import * as stagePlanEngine from "./stagePlanEngine.ts";

const ev = (km, type, params = {}) => ({ km, type, params });

const EVENTS = Object.freeze([
  ev(0, "stage_start", { distance_km: 180 }),
  ev(90, "incident", { rider_id: "rival", kind: "crash", outcome: "time_loss" }),
  ev(180, "bad_day", { rider_id: "rival", reason: "illness" }),
  ev(180, "bad_day", { rider_id: "mine-a", reason: "form" }),
  ev(180, "day_word", { rider_id: "rival", word: "great" }),
  ev(180, "day_word", { rider_id: "mine-a", word: "bad", reason: "form" }),
  ev(180, "day_word", { rider_id: "mine-dnf", word: "good" }),
  ev(180, "day_word", { word: "good" }),
  ev(180, "finish", { top: [{ rider_id: "rival" }] }),
]);

/** Mindste supabase-kaede: hver tabel svarer med sine raekker, filtre noteres. */
function fakeSupabase(tables) {
  const calls = [];
  return {
    calls,
    from(table) {
      const call = { table, filters: {} };
      calls.push(call);
      const chain = {
        select: () => chain,
        eq: (column, value) => { call.filters[column] = value; return chain; },
        limit: () => chain,
        then: (resolve) => resolve(tables[table] ?? { data: [], error: null }),
      };
      return chain;
    },
  };
}

const OWNED = { race_entries: { data: [{ rider_id: "mine-a" }, { rider_id: "mine-dnf" }], error: null }, race_results: { data: [{ rider_id: "mine-a" }, { rider_id: null }], error: null } };
const INPUT = { events: EVENTS, raceId: "race-1", stageNumber: 3, teamId: "team-me" };
const dayForm = (events) => events.filter((e) => e.type === "day_word" || e.type === "bad_day");

test("#7725: andres ryttere findes ikke i svaret, dine egne er med, ogsaa en der ikke kom i maal", async () => {
  const out = await ownDayFormEvents(fakeSupabase(OWNED), INPUT);
  assert.deepEqual(dayForm(out).map((e) => [e.type, e.params.rider_id]), [["bad_day", "mine-a"], ["day_word", "mine-a"], ["day_word", "mine-dnf"]]);
  assert.ok(!JSON.stringify(dayForm(out)).includes("rival"), "vinderen paa et andet hold er ikke med");
});

test("#7725: alt andet i tidslinjen er uroert, og den gemte liste muteres ikke", async () => {
  const before = JSON.stringify(EVENTS);
  const out = await ownDayFormEvents(fakeSupabase(OWNED), INPUT);
  assert.deepEqual(out.filter((e) => e.type !== "day_word" && e.type !== "bad_day"), EVENTS.filter((e) => e.type !== "day_word" && e.type !== "bad_day"));
  assert.equal(JSON.stringify(EVENTS), before);
});

test("#5574: linjen om en hjaelpers eget loeb ses kun af hans egen manager", async () => {
  const events = [ev(60, "helper_own_race", { rider_id: "rival", phase: "on" }), ev(60, "helper_own_race", { rider_id: "mine-a", phase: "on" }), ev(180, "finish", {})];
  const ids = (out) => out.filter((e) => e.type === "helper_own_race").map((e) => e.params.rider_id);
  assert.deepEqual(ids(await ownDayFormEvents(fakeSupabase(OWNED), { ...INPUT, events })), ["mine-a"]);
  assert.deepEqual(ids(await ownDayFormEvents(fakeSupabase(OWNED), { ...INPUT, events, teamId: null })), []);
});

test("#7725: opslaget er afgraenset til dette loeb, denne etape og seerens hold", async () => {
  const supabase = fakeSupabase(OWNED);
  await ownDayFormEvents(supabase, INPUT);
  assert.deepEqual(supabase.calls.map((c) => [c.table, c.filters]), [
    ["race_entries", { race_id: "race-1", team_id: "team-me" }],
    ["race_results", { race_id: "race-1", team_id: "team-me", stage_number: 3, result_type: "stage" }],
  ]);
});

test("#7725: uden hold faar seeren ingen dagsform og der slaas intet op", async () => {
  for (const teamId of [null, undefined]) {
    const supabase = fakeSupabase(OWNED);
    const out = await ownDayFormEvents(supabase, { ...INPUT, teamId });
    assert.deepEqual(dayForm(out), []);
    assert.equal(supabase.calls.length, 0);
  }
});

test("#7725: en etape uden dagsform koster intet opslag og kommer uaendret tilbage", async () => {
  const supabase = fakeSupabase(OWNED);
  const plain = [ev(0, "stage_start"), ev(180, "finish")];
  assert.equal(await ownDayFormEvents(supabase, { ...INPUT, events: plain }), plain);
  assert.equal(supabase.calls.length, 0);
});

test("#7725: fejler opslaget, sendes ingen dagsform, men resten af tidslinjen gaar igennem", async () => {
  const out = await ownDayFormEvents(fakeSupabase({ ...OWNED, race_results: { data: null, error: { message: "boom" } } }), INPUT);
  assert.deepEqual(dayForm(out), []);
  assert.equal(out.length, EVENTS.length - dayForm(EVENTS).length);
});

test("#7725: en haendelse uden rytter og ikke-liste-input slipper ikke igennem som dagsform", () => {
  assert.deepEqual(withOwnDayFormOnly([ev(1, "day_word", { word: "good" })], new Set(["a"])), []);
  assert.equal(withOwnDayFormOnly(null, new Set()), null);
});

test("#7725: historien bygget af det filtrerede svar naevner ikke andres daarlige dag (film og referat)", async () => {
  const events = await ownDayFormEvents(fakeSupabase(OWNED), INPUT);
  const story = buildRaceStory({ events, timelineVersion: 2 });
  const badDays = story.moments.filter((m) => m.type === "bad_day");
  assert.ok(badDays.length > 0, "din egen daarlige dag er stadig i historien");
  assert.ok(!JSON.stringify(badDays).includes("rival"));
});

test("#7916: Hvorfor? paa en enkeltstart laeser samme haendelser, saa den faar kun dine egne ord", async () => {
  const timeTrial = [
    ev(0, "stage_start", { distance_km: 30 }),
    ev(30, "day_word", { rider_id: "rival", word: "bad", reason: "fatigue" }),
    ev(30, "day_word", { rider_id: "mine-a", word: "great" }),
    ev(30, "finish", {}),
  ];
  const out = await ownDayFormEvents(fakeSupabase(OWNED), { ...INPUT, events: timeTrial });
  const wordFor = (id) => out.find((e) => e.type === "day_word" && e.params.rider_id === id)?.params.word;
  assert.equal(wordFor("mine-a"), "great");
  assert.equal(wordFor("rival"), undefined, "andres rytter har intet ord at forklare med");
});

// Etapeplanen er managerens egen taktik: hvert skift (`stage_plan_leg`) og grunden til, at et
// hold ikke koerte (`own_riders_ahead.reason`), sendes kun til holdet selv.
const TACTICS = Object.freeze([
  ev(0, "stage_start", { distance_km: 180 }),
  ev(40, "stage_plan_leg", { rider_id: "rival", leg: 2, task: "ride_in", reason: "missed_break" }),
  ev(40, "stage_plan_leg", { rider_id: "mine-a", leg: 2, task: "attack", reason: "planned" }),
  ev(60, "own_riders_ahead", { team_id: "team-rival", group_id: "g1", rider_ids: ["rival"], reason: "chase_order", protected_rider_id: "rival-gc" }),
  ev(60, "own_riders_ahead", { team_id: "team-me", group_id: "g1", rider_ids: ["mine-a"], reason: "on_wheel" }),
  ev(61, "own_riders_ahead", { group_id: "g1", rider_ids: ["rival"], reason: "chase_order" }),
  ev(180, "finish", { top: [{ rider_id: "rival" }] }),
]);
const legs = (events) => events.filter((e) => e.type === "stage_plan_leg").map((e) => e.params.rider_id);
const reasons = (events) => events.filter((e) => e.type === "own_riders_ahead").map((e) => e.params.reason);

test("etapeplanens skift sendes kun for egne ryttere", async () => {
  const out = await ownDayFormEvents(fakeSupabase(OWNED), { ...INPUT, events: TACTICS });
  assert.deepEqual(legs(out), ["mine-a"]);
  assert.deepEqual(out.find((e) => e.type === "stage_plan_leg"), TACTICS[2], "den egne er uaendret");
});

test("grunden bag egne ryttere foran sendes kun til holdet selv, resten af linjen er uaendret", async () => {
  const before = JSON.stringify(TACTICS);
  const out = await ownDayFormEvents(fakeSupabase(OWNED), { ...INPUT, events: TACTICS });
  assert.deepEqual(reasons(out), [undefined, "on_wheel", undefined]);
  const { reason: _hidden, ...rest } = TACTICS[3].params;
  assert.deepEqual(out[2], { ...TACTICS[3], params: rest });
  assert.equal(JSON.stringify(TACTICS), before, "den gemte liste muteres ikke");
  assert.deepEqual([out[0], out.at(-1)], [TACTICS[0], TACTICS.at(-1)]);
});

test("uden hold sendes hverken skift eller grund", async () => {
  for (const teamId of [null, undefined]) {
    const supabase = fakeSupabase(OWNED);
    const out = await ownDayFormEvents(supabase, { ...INPUT, events: TACTICS, teamId });
    assert.deepEqual([legs(out), reasons(out)], [[], [undefined, undefined, undefined]]);
    assert.equal(out.length, TACTICS.length - 2);
    assert.equal(supabase.calls.length, 0);
  }
});

test("fejler opslaget, sendes ingen skift, og kun holdets egen grund", async () => {
  const out = await ownDayFormEvents(fakeSupabase({ ...OWNED, race_entries: { data: null, error: { message: "boom" } } }), { ...INPUT, events: TACTICS });
  assert.deepEqual([legs(out), reasons(out)], [[], [undefined, "on_wheel", undefined]]);
});

test("grunden skjules ogsaa paa en etape uden andre private haendelser, og uden opslag", async () => {
  const supabase = fakeSupabase(OWNED);
  const out = await ownDayFormEvents(supabase, { ...INPUT, events: [TACTICS[3], TACTICS[4]] });
  assert.deepEqual(reasons(out), [undefined, "on_wheel"]);
  assert.equal(supabase.calls.length, 0);
});

test("historien og de placerede haendelser bygges af det filtrerede svar", async () => {
  const events = withEventPlaces(await ownDayFormEvents(fakeSupabase(OWNED), { ...INPUT, events: TACTICS.map((e) => ({ ...e, params: { ...e.params, exact_km: e.km } })) }));
  const sent = JSON.stringify({ events, story: buildRaceStory({ events, timelineVersion: 2 }) });
  for (const secret of ["missed_break", "chase_order"]) assert.ok(!sent.includes(secret), secret);
  assert.ok(sent.includes("on_wheel"), "holdets egen grund er der stadig");
});

test("alle haendelser, etapeplanen selv skriver, sendes kun for egne ryttere", async () => {
  const types = Object.entries(stagePlanEngine).filter(([name]) => name.endsWith("_EVENT")).map(([, type]) => type);
  assert.ok(types.length >= 3, types.join());
  const events = types.flatMap((type) => [ev(1, type, { rider_id: "rival" }), ev(1, type, { rider_id: "mine-a" })]);
  const out = await ownDayFormEvents(fakeSupabase(OWNED), { ...INPUT, events });
  assert.deepEqual(out.map((e) => [e.type, e.params.rider_id]), types.map((type) => [type, "mine-a"]));
});

test("klassementsholdets valg bag en reaktion sendes kun til holdet selv; det, filmen viser, bliver", async () => {
  const reaction = (team_id, status, reason, mode) => ev(80, "gc_reaction", { team_id, status, reason, mode, protected_rider_id: "gc", rider_ids: ["x"] });
  const events = [
    reaction("team-rival", "started", "threat", "preventive"), reaction("team-rival", "stopped", "let_go_one_day", "preventive"),
    reaction("team-rival", "stopped", "contained", "neutral"), reaction("team-me", "stopped", "let_go_not_serious", "preventive"),
  ];
  const supabase = fakeSupabase(OWNED);
  const out = await ownDayFormEvents(supabase, { ...INPUT, events });
  assert.deepEqual(out.slice(0, 3).map((e) => e.params), ["started", "stopped", "stopped"].map((status, i) => (
    { team_id: "team-rival", status, ...(i === 2 ? { reason: "contained" } : {}), protected_rider_id: "gc", rider_ids: ["x"] })));
  assert.deepEqual(out[3], events[3], "holdets egen er uaendret");
  assert.equal(supabase.calls.length, 0);
});

test("#6912: hvem i holdet der koerer forrest, og hvor langt, sendes kun til holdet selv; holdet og afstanden bliver", async () => {
  const front = (team_id, rider) => [
    ev(30, "front_chase_6912", { phase: "start", group_id: "g1", team_id, rider_ids: [rider], from_km: 30, gap_before_seconds: 200 }),
    ev(90, "front_chase_6912", { phase: "end", group_id: "g1", team_id, from_km: 30, to_km: 90, gap_before_seconds: 200, gap_after_seconds: 60, front_km: { [rider]: 40 } }),
    ev(95, "breakaway_hold_6912", { phase: "end", group_id: "g1", team_id, reason: "gc_protection", from_km: 60, to_km: 95, front_km: { [rider]: 12 } }),
  ];
  const mine = front("team-me", "mine-a"), theirs = front("team-rival", "rival");
  const out = await ownDayFormEvents(fakeSupabase(OWNED), { ...INPUT, events: [...theirs, ...mine] });
  assert.deepEqual(out.slice(3), mine);
  assert.deepEqual(out.slice(0, 3).map((e) => [e.km, e.type, e.params.team_id]), theirs.map((e) => [e.km, e.type, "team-rival"]));
  assert.equal(out[1].params.gap_after_seconds, 60);
  assert.ok(!JSON.stringify(out.slice(0, 3)).includes('"rival"'));
});
