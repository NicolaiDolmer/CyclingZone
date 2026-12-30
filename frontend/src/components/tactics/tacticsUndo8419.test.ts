import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyQuickEffort } from "./quickEffort8356.ts";
import { canPressAgain, litWithAttack7884, memoryHolds, rememberEffort, stageListText, teamPlanBehindEfforts, withoutEffort, type UndoRider } from "./tacticsUndo8419.ts";
import { planWithAttack7884, stagePlaces7884 } from "./longAttack7884Model.ts";
import type { StagePlanLeg, StagePlanRole, StagePlanRoute } from "../race/StagePlanModel.ts";

const route = { profile_type: "mountain", distance_km: 150, climbs: [{ index: 0, crest_km: 60, foot_km: 50, category: "1" }] } as unknown as StagePlanRoute;
const legs = (...l: unknown[]) => l as StagePlanLeg[];
const own = legs({ task: "shelter_leader" }, { task: "ride_in", from: { at: "final_km" } });
const team = legs({ task: "tempo" });
const rider = (plan: unknown, extra = {}): UndoRider => ({ rider_id: "a", effort: "normal", plan, ...extra });
const press = (memory: ReturnType<typeof rememberEffort>, before: UndoRider, pick: "easy" | "normal" | "hard", shown: "easy" | "normal" | "hard" | null, role: StagePlanRole = "helper", wanted: readonly string[] | null = null) => {
  const after = { ...before, plan: applyQuickEffort((before.plan as StagePlanLeg[] | null) ?? team, role, pick, route).legs };
  return { after, memory: rememberEffort({ memory, before, after, shown, team, role, route, wanted, pick }) };
};
const undo = (memory: ReturnType<typeof rememberEffort>, row: UndoRider, over = {}) =>
  withoutEffort({ memory, row, team, hasTeamPlan: true, role: "helper", route, places: null, roleDefault: { effort: "normal", try_break: false, leadout: false }, ...over });

test("egne ordrer kommer tilbage med steder, også efter flere skift", () => {
  const start = rider(own);
  const one = press(null, start, "hard", null, "helper", ["k1"]);
  assert.notDeepEqual(one.after.plan, own);
  const two = press(one.memory, one.after, "easy", "hard");
  const back = undo(two.memory, two.after);
  assert.equal(back.back, "own");
  assert.deepEqual(back.row, start);
  assert.deepEqual(back.wanted, ["k1"]);
});

test("en rytter på holdets plan er tilbage, som han var; låsen er den nuværende", () => {
  const one = press(null, rider(team), "easy", null);
  const back = undo(one.memory, { ...one.after, locked: true });
  assert.equal(back.back, "team");
  assert.deepEqual(back.row, rider(team, { locked: true }));
});

test("eget løb (#5574) er valgt for sig: tryk igen lader det stå, som det er nu", () => {
  const chosen = { if_captain_dropped: "own_race" };
  for (const plan of [own, team]) {
    const one = press(null, rider(plan), "easy", null);
    assert.deepEqual(undo(one.memory, { ...one.after, ...chosen }).row, rider(plan, chosen), "valgt efter trykket");
    const two = press(null, rider(plan, chosen), "easy", null);
    assert.deepEqual(undo(two.memory, two.after).row, rider(plan, chosen), "valgt før trykket");
    assert.deepEqual(undo(two.memory, { ...two.after, if_captain_dropped: undefined }).row.if_captain_dropped, undefined);
    const { if_captain_dropped: _off, ...without } = two.after as UndoRider;
    assert.deepEqual(undo(two.memory, without as UndoRider).row, rider(plan), "slået fra efter trykket");
    assert.deepEqual(undo(two.memory, { ...without, own_race_off: true } as UndoRider).row, rider(plan, { own_race_off: true }), "reglen er lukket imens");
    assert.equal(undo(two.memory, { ...without, stay_in_bunch_7884: true } as UndoRider).row.stay_in_bunch_7884, true, "Bliv i feltet, valgt efter trykket, bliver");
  }
  const saved = { ...press(null, rider(own), "easy", null).after, ...chosen };
  assert.equal(undo(null, saved, { hasTeamPlan: false }).row.if_captain_dropped, "own_race", "efter Gem");
});

test("efter Gem (ingen hukommelse) følger han holdets plan, uden holdplan sin rolle", () => {
  const saved = press(null, rider(own), "hard", null).after;
  assert.deepEqual(undo(null, saved).row.plan, team);
  const role = undo(null, saved, { hasTeamPlan: false });
  assert.equal(role.back, "role");
  assert.equal(role.row.plan, null);
});

test("havde han allerede et af de tre valg, er der intet at hente", () => {
  assert.equal(press(null, rider(legs({ task: "stay_sheltered" })), "hard", "easy").memory, null);
});

test("egne ordrer, der lyser som Let, er stadig hans egne: slutningen går ikke tabt", () => {
  const calm = legs({ task: "stay_sheltered" }, { task: "ride_in", from: { at: "final_km" } });
  const one = press(null, rider(calm), "hard", "easy");
  const back = undo(one.memory, one.after);
  assert.equal(back.back, "own");
  assert.deepEqual(back.row.plan, calm);
});

test("rolleskift: egne ordrer hentes kun, når den nye rolle må køre dem", () => {
  const one = press(null, rider(own), "easy", null);
  const sheltered = undo(one.memory, one.after, { role: "sprint_captain" });
  assert.equal(sheltered.back, "team");
  const breakaway = legs({ task: "stay_sheltered" }, { task: "ride_in", from: { at: "final_km" } });
  const two = press(null, rider(breakaway), "hard", null);
  assert.deepEqual(undo(two.memory, two.after, { role: "free_role" }).row.plan, breakaway);
});

test("skjulte rollen hans egen plan, kommer den tilbage i kladden", () => {
  // Hold lederen fremme er en hjælpers opgave: i fri rolle vises rollens plan i stedet.
  const shownRow = rider(legs({ task: "stay_sheltered" }));
  const mine = rider(own);
  const after = rider(applyQuickEffort(team, "free_role", "hard", route).legs);
  const memory = rememberEffort({ memory: null, before: shownRow, draft: mine, after, shown: "easy", team, role: "free_role", route, wanted: null, pick: "hard" });
  const back = undo(memory, { ...after, locked: true }, { role: "free_role" });
  assert.deepEqual(back.row, { ...shownRow, locked: true });
  assert.deepEqual(back.draft, { ...mine, locked: true });
  // Er rollen skiftet tilbage før det andet tryk, er det hans egen plan, der vises igen.
  assert.deepEqual(undo(memory, after).row, mine);
  // Er kladden og det viste ens, er der intet skjult.
  assert.equal(rememberEffort({ memory: null, before: mine, draft: mine, after, shown: null, team, role: "helper", route, wanted: null, pick: "hard" })?.draft, null);
});

test("er planen ændret siden trykket, gælder hukommelsen ikke, og nye ordrer huskes ved næste tryk", () => {
  const one = press(null, rider(own), "hard", null);
  const changed = rider(legs({ task: "shelter_leader" }, { task: "tempo", from: { at: "final_km" } }));
  assert.equal(memoryHolds(one.memory, changed), false);
  const two = press(one.memory, changed, "easy", null);
  assert.deepEqual(undo(two.memory, two.after).row.plan, changed.plan);
});

test("angrebssted: følger de egne ordrer, og et sted valgt bagefter bliver stående", () => {
  const places = stagePlaces7884({ 1: { fingerprint: "f", places: [{ key: "finale", kind: "finale", trigger: { at: "finale" }, label: { key: "finale" }, facts: { foot_km: 140, climbs_after: 0, summit_finish: false } }] } }, 1);
  assert.ok(places);
  const base = legs({ task: "stay_sheltered" });
  const withPlace = planWithAttack7884(base, places.places[0], route);
  assert.ok(withPlace);
  const start = rider(withPlace, { long_attack_route_7884: "f" });
  const one = press(null, start, "easy", null, "free_role");
  // Trykket fjernede stedet (det passer ikke altid i den nye plan), så rækken er tilbage, som den var.
  const kept = { ...one.memory!, place: null };
  assert.deepEqual(undo(kept, one.after, { role: "free_role", places }).row, start);
  // Valgt bagefter: uden holdplan står stedet oven i rollens forslag, og ordren er stadig hans.
  const later = { ...one.after, plan: withPlace };
  const role = undo(null, later, { role: "free_role", places, hasTeamPlan: false, team: base });
  assert.deepEqual(role.row, start);
});

test("holdplanen kendes, når de fleste har Let, Normal eller Hård oven i den", () => {
  const plans = { gc: { rows: new Map(["a", "b", "c", "d", "e"].map((id) => [id, own])), roles: Object.fromEntries(["a", "b", "c", "d", "e"].map((id) => [id, "helper" as const])) }, stage: null };
  const row = (id: string, plan: unknown) => ({ id, role: "helper" as const, plan });
  const hard = applyQuickEffort(own, "helper", "hard", route).legs;
  const kinds = ["stage", "gc"] as const;
  const three = [row("a", hard), row("b", hard), row("c", hard), row("d", own), row("e", own)];
  assert.equal(teamPlanBehindEfforts(kinds, plans, three, route), "gc");
  const all = ["a", "b", "c", "d", "e"].map((id) => row(id, hard));
  assert.equal(teamPlanBehindEfforts(kinds, plans, all, route), null); // intet at kende den på
  assert.equal(teamPlanBehindEfforts(kinds, plans, all, route, "gc"), "gc"); // men den var valgt, sidst der blev gemt
  const none = ["a", "b", "c", "d", "e"].map((id) => row(id, null));
  assert.equal(teamPlanBehindEfforts(kinds, plans, [row("a", hard), ...none.slice(1)], route), null);
});

test("felternes rækkefølge er den gemte: ellers står etapen som ikke gemt, selv om alt er som før", () => {
  const saved = { rider_id: "a", locked: true, if_captain_dropped: "own_race", plan: own, long_attack_route_7884: "f" } as UndoRider;
  const one = press(null, saved, "easy", null);
  assert.equal(JSON.stringify(undo(one.memory, one.after).row), JSON.stringify(saved));
});

test("skjult egen plan: et angrebssted valgt efter trykket bliver stående, når rollen er skiftet tilbage", () => {
  const places = stagePlaces7884({ 1: { fingerprint: "f", places: [{ key: "finale", kind: "finale", trigger: { at: "finale" }, label: { key: "finale" }, facts: { foot_km: 140, climbs_after: 0, summit_finish: false } }] } }, 1);
  assert.ok(places);
  const calm = legs({ task: "stay_sheltered" });
  const mine = rider(calm);
  const plain = applyQuickEffort(team, "captain", "easy", route).legs;
  const memory = rememberEffort({ memory: null, before: rider(legs({ task: "follow" })), draft: mine, after: rider(plain), shown: null, team, role: "captain", route, wanted: null, pick: "easy" });
  const withPlace = planWithAttack7884(plain!, places.places[0], route);
  assert.ok(withPlace);
  const back = undo(memory, rider(withPlace, { long_attack_route_7884: "f" }), { role: "free_role", places });
  assert.equal(back.back, "own");
  assert.deepEqual(back.row.plan, planWithAttack7884(calm, places.places[0], route));
  assert.equal(back.row.long_attack_route_7884, "f");
  assert.deepEqual(back.draft, back.row);
  // Uden nyt sted er det hans egen plan uændret.
  assert.deepEqual(undo(memory, rider(plain), { role: "free_role", places }).row, mine);
});

test("etaperne i beskeden", () => {
  assert.equal(stageListText([1], " og "), "1");
  assert.equal(stageListText([1, 3], " og "), "1 og 3");
  assert.equal(stageListText([1, 3, 4], " og "), "1, 3 og 4");
  assert.equal(stageListText([1, 2], " og "), "1 og 2");
  assert.equal(stageListText([1, 2, 3], " og "), "1-3");
  assert.equal(stageListText([1, 2, 3, 4, 7], " og "), "1-4 og 7");
  assert.equal(stageListText([10, 11, 12, 14, 15, 16, 18, 19, 20, 21], " and "), "10-12, 14-16 and 18-21");
  assert.equal(stageListText(Array.from({ length: 21 }, (_, i) => i + 1), " og "), "1-21");
  assert.equal(stageListText([1, 3, 5, 7, 9, 11, 13, 15, 17], " og "), null, "for mange stykker til én linje: så siges antallet");
});

test("ordene for Kassér og Fortryd siger ikke, at etapen er aflyst eller ignoreret", () => {
  const words = (lang: string) => JSON.parse(readFileSync(new URL(`../../../public/locales/${lang}/tactics.json`, import.meta.url), "utf8")).undo;
  const done = (u: Record<string, string>) => [u.discard, u.discardTactics, u.discarded, u.discardedOneDay].join(" ");
  assert.equal(words("fr").undo, "Annuler");
  assert.doesNotMatch(done(words("fr")), /annul|abandon|undefined/i);
  assert.doesNotMatch(done(words("nl")), /neger|undefined/i);
});

test("samme ord betyder det samme på hele planlægningssiden", () => {
  const file = (lang: string, name: string) => JSON.parse(readFileSync(new URL(`../../../public/locales/${lang}/${name}.json`, import.meta.url), "utf8"));
  for (const lang of ["da", "en", "es", "fr", "nl"]) {
    const undo = file(lang, "tactics").undo, plan = file(lang, "planning");
    assert.equal(plan.unsavedBar.discard, undo.discard, lang);
    assert.equal(plan.bulk.draft.undo, undo.undo, lang);
    const word = lang === "nl" ? / wissen$/ : new RegExp(`^${undo.discard} `);
    for (const text of [plan.race.discard, plan.race.discardSquad, undo.discardTactics]) assert.match(text, word, lang);
    assert.doesNotMatch([plan.race.discardSquad, undo.discardTactics].join(" "), /modifs/, lang);
  }
});

test("#7884: et tryk, der gav et angreb og slettede \"Bliv i feltet\", giver valget igen, når det fjernes", () => {
  const before = rider(own, { stay_in_bunch_7884: true });
  const hard = applyQuickEffort(team, "captain", "hard", route).legs!;
  const attack = [{ ...hard[0], task: "attack" }, ...hard.slice(1)];
  const memory = rememberEffort({ memory: null, before, after: rider(attack), shown: null, team, role: "captain", route, wanted: null, pick: "hard" });
  assert.equal(withoutEffort({ memory, row: rider(attack), team, hasTeamPlan: true, role: "captain", route, places: null, roleDefault: null }).row.stay_in_bunch_7884, true);
  // Uden et angreb er valget, som det er nu, ikke som før trykket.
  const calm = rememberEffort({ memory: null, before, after: rider(hard.filter((l) => l.task !== "attack")), shown: null, team, role: "captain", route, wanted: null, pick: "easy" });
  assert.equal("stay_in_bunch_7884" in withoutEffort({ memory: calm, row: rider(hard.filter((l) => l.task !== "attack")), team, hasTeamPlan: true, role: "captain", route, places: null, roleDefault: null }).row, false);
});

test("#7884: holdplanens eget angrebssted gør ikke et af de tre valg til spillerens egne ordrer", () => {
  const places = stagePlaces7884({ 1: { fingerprint: "f", places: [{ key: "finale", kind: "finale", trigger: { at: "finale" }, label: { key: "finale" }, facts: { foot_km: 140, climbs_after: 0, summit_finish: false } }] } }, 1);
  const planned = planWithAttack7884(legs({ task: "stay_sheltered" }), places!.places[0], route) as StagePlanLeg[];
  const easy = applyQuickEffort(legs({ task: "stay_sheltered" }), "captain", "easy", route).legs;
  assert.ok(canPressAgain({ memory: null, row: rider(easy), team: planned, role: "captain", route, level: "easy" }));
  const memory = rememberEffort({ memory: null, before: rider(planned), after: rider(easy), shown: null, team: planned, role: "captain", route, wanted: null, pick: "easy" });
  assert.equal(memory?.own, false);
});

const TWO = stagePlaces7884({ 1: { fingerprint: "f", places: [0, 1].map((i) => ({ key: `climb:${i}`, kind: "climb", trigger: { at: "climb_start", kom_index: i }, label: { key: "climb", name: `C${i}`, summit_finish: false }, facts: { foot_km: 50 + i * 40, climbs_after: 1 - i, summit_finish: false } })) } }, 1)!;
const at = (base: StagePlanLeg[], i: number) => planWithAttack7884(base, TWO.places[i], route) as StagePlanLeg[];

test("#7884: med et valgt angreb lyser knappen først, når spilleren har trykket på den, og et nyt tryk giver planen igen", () => {
  const base = legs({ task: "stay_sheltered" }), before = rider(at(base, 0), { long_attack_route_7884: "f" });
  const over = { team: at(base, 0), role: "free_role" as const, places: TWO };
  assert.equal(litWithAttack7884(null, before), null);
  const normal = { ...before, plan: at(legs({ task: "ride_for_result" }), 0) };
  const memory = rememberEffort({ memory: null, before, after: normal, shown: null, team: over.team, role: "free_role", route, wanted: null, pick: "normal" });
  assert.equal(litWithAttack7884(memory, normal), "normal");
  assert.deepEqual(undo(memory, normal, over).row, before);
  // Også når planen var det samme i forvejen: trykket skal kunne ses.
  assert.equal(litWithAttack7884(rememberEffort({ memory: null, before, after: before, shown: null, team: over.team, role: "free_role", route, wanted: null, pick: "easy" }), before), "easy");
  // Er stedet valgt efter trykket, eller skiftet siden, lyser intet.
  const plain = rider(legs({ task: "stay_sheltered" }));
  const early = rememberEffort({ memory: null, before: rider(own), after: plain, shown: null, team, role: "free_role", route, wanted: null, pick: "easy" });
  assert.equal(litWithAttack7884(early, plain), null, "uden et angreb gælder den almindelige regel");
  assert.equal(litWithAttack7884(early, { ...plain, plan: at(base, 0) }), null);
  assert.equal(litWithAttack7884(memory, { ...normal, plan: at(legs({ task: "ride_for_result" }), 1) }), null);
});

test("#7884: fortryd giver aldrig to angreb, når et gammelt angreb er afløst af et nyt sted", () => {
  const attacks = (row: UndoRider) => (row.plan as StagePlanLeg[]).filter((leg) => leg.task === "attack").length;
  const role = "free_role" as const, base = legs({ task: "stay_sheltered" });
  // Fra toppen (vist ved foden) og på de sidste 10 km.
  const top = rider(legs({ task: "stay_sheltered" }, { task: "attack", from: { at: "kom", kom_index: 0 } }));
  const shownRow = rider(at(base, 0), { long_attack_route_7884: "f" });
  const after = rider(at(legs({ task: "ride_for_result" }), 0), { long_attack_route_7884: "f" });
  const memory = rememberEffort({ memory: null, before: shownRow, draft: top, after, shown: null, team, role, route, wanted: null, pick: "normal" });
  const moved = undo(memory, { ...after, plan: at(legs({ task: "ride_for_result" }), 1) }, { role, places: TWO }).row;
  assert.deepEqual(moved.plan, at(base, 1));
  const { long_attack_route_7884: _route, ...bareRow } = after;
  assert.equal(attacks(undo(memory, { ...bareRow, plan: legs({ task: "ride_for_result" }) } as UndoRider, { role, places: TWO }).row), 0, "fjernet efter trykket");
  const last = rider(legs({ task: "stay_sheltered" }, { task: "attack", from: { at: "final_km" } }));
  const one = rider(legs({ task: "ride_for_result" }));
  const held = rememberEffort({ memory: null, before: last, after: one, shown: null, team, role, route, wanted: null, pick: "normal" });
  assert.deepEqual(undo(held, { ...one, plan: at(legs({ task: "ride_for_result" }), 1) }, { role, places: TWO }).row.plan, at(base, 1));
});

test("#7884: lyste et af de tre valg allerede, kommer Bliv i feltet stadig igen", () => {
  const before = rider(legs({ task: "ride_for_result" }), { stay_in_bunch_7884: true });
  const after = rider(legs({ task: "attack" }));
  const memory = rememberEffort({ memory: null, before, after, shown: "normal", team, role: "free_role", route, wanted: null, pick: "hard" });
  assert.deepEqual(undo(memory, after, { role: "free_role" }).row, before);
});

test("#7884: har spilleren fjernet holdplanens angreb, henter et fortrudt tryk det ikke igen", () => {
  const calm = legs({ task: "stay_sheltered" }), role = "free_role" as const, over = { team: at(calm, 0), role, places: TWO };
  const before = rider(calm, { stay_in_bunch_7884: true }), after = { ...before, plan: legs({ task: "ride_for_result" }) };
  const memory = rememberEffort({ memory: null, before, after, shown: "easy", team: over.team, role, route, wanted: null, pick: "normal" });
  const back = undo(memory, after, over);
  assert.deepEqual(back.row, before);
  assert.equal(back.back, "own", "det er hans egen ordre, ikke holdets");
  // "Let" lyser, fordi han kører i læ. Et tryk på den må heller ikke hente angrebet.
  assert.equal(canPressAgain({ memory: null, row: before, team: over.team, role, route, level: "easy" }), false);
});
