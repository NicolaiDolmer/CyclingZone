// #7855: troejejagten i etapeplanens flade (valg, opsummering) og i loebsfilmen.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  huntEndsWhenCaught7855,
  orderWithoutJerseyHunt,
  setLegTask,
  taskChoiceKey,
  taskChoiceOptions,
  setRiderPlan,
  stagePlanOutcomes,
  stagePlanRecap,
  stagePlanRouteFromRaw,
  taskOptions,
  validateStagePlanLegs,
  withJerseyHunt7855,
  type StagePlanLeg,
} from "./StagePlanModel.ts";
import { collectRiderIds, describeEvent } from "../../lib/stageTimelineFilm.js";

const RAW = {
  distance_km: 170,
  profile_type: "mountain",
  climbs: [{ name: "Col B", crest_km: 60, category: "1" }, { name: "Col C", crest_km: 110, category: "1" }],
  sprints: [{ name: "Spurt", km: 85, kind: "intermediate" }],
};
const OFF = stagePlanRouteFromRaw(RAW);
const ON = withJerseyHunt7855(OFF, true);

test("#7855 reviewfund: en gemt plan med jagt bliver til planen uden jagt, naar jagten ikke gaelder", () => {
  const order = { riders: [{ rider_id: "a", plan: [{ task: "hunt_points" }, { task: "ride_in", from: { at: "dropped" } }] as StagePlanLeg[] }, { rider_id: "b", plan: [{ task: "tempo" }] as StagePlanLeg[] }] };
  const out = orderWithoutJerseyHunt(order);
  assert.deepEqual(out.riders[0].plan, [{ task: "stay_sheltered" }, { task: "ride_in", from: { at: "dropped" } }]);
  assert.equal((out.riders[0] as { hunt_off?: boolean }).hunt_off, true, "boardet skal kunne sige det");
  assert.equal(out.riders[1], order.riders[1], "andre ryttere er uroerte");
  assert.equal(orderWithoutJerseyHunt({ riders: [order.riders[1]] }).riders[0], order.riders[1]);
  const noJagt = { riders: [order.riders[1]] };
  assert.equal(orderWithoutJerseyHunt(noJagt), noJagt, "uden jagt: samme objekt");
  // Saetter spilleren selv en ny plan, er maerket vaek.
  const edited = setRiderPlan(out, "a", [{ task: "tempo" }]);
  assert.equal("hunt_off" in edited.riders[0], false);
});

test("#7855 reviewfund: motorens tilbagefalds-event staar ikke i loebsfilmen", () => {
  assert.equal(describeEvent({ km: 0, type: "stage_plan_hunt_fallback", params: { rider_id: "a" } }, { riderNameById: new Map() }), null);
});

test("#7855 reviewfund: alle fem sprog har spillertekst for jagtens fejl og noten", () => {
  for (const lang of ["en", "da", "es", "fr", "nl"]) {
    const races = JSON.parse(readFileSync(new URL(`../../../public/locales/${lang}/races.json`, import.meta.url), "utf8"));
    assert.ok(races.stagePlan.huntOffNote, `${lang} huntOffNote`);
    for (const code of ["stage_plan_unknown_task", "stage_plan_hunt_no_sprint", "stage_plan_hunt_no_climb", "stage_plan_hunt_after_dropped"]) {
      assert.ok(races.intention.errors[code], `${lang} ${code}`);
    }
  }
});

test("#7855 valg: slukket findes opgaverne ikke; taendt kun hvor straekningen har passagen", () => {
  const off = taskOptions([{ task: "stay_sheltered" }], 0, "helper", OFF);
  assert.ok(!off.includes("hunt_points") && !off.includes("hunt_kom"));
  const on = taskOptions([{ task: "stay_sheltered" }], 0, "helper", ON);
  // #7855 valg 1 (ejer 13/11, "Kun sammen med udbrud"): "Hent bjergpoint" tilbydes ikke som eget led.
  assert.ok(on.includes("hunt_points") && !on.includes("hunt_kom"));
  // Efter Col C er spurten passeret og der er ingen stigning tilbage.
  const late = taskOptions([{ task: "stay_sheltered" }, { task: "tempo", from: { at: "kom", kom_index: 1 } }], 1, "helper", ON);
  assert.ok(!late.includes("hunt_points") && !late.includes("hunt_kom"));
  // Kaptajnen koerer for klassementet.
  assert.ok(!taskOptions([{ task: "stay_sheltered" }], 0, "captain", ON).some((t) => t === "hunt_points" || t === "hunt_kom"));
});

test("#7855 Codex-review: skiftes udbrudsleddet med jagt til en anden opgave, foelger jagten ikke med", () => {
  const saved: StagePlanLeg[] = [{ task: "breakaway", hunt: "hunt_points" }];
  assert.equal(validateStagePlanLegs(saved, "helper", ON), null);
  const offered = taskOptions(saved, 0, "helper", ON);
  assert.ok(offered.includes("tempo"));
  const next = setLegTask(saved, 0, "tempo", "helper", ON);
  assert.deepEqual(next, [{ task: "tempo" }]);
  assert.equal(validateStagePlanLegs(next, "helper", ON), null);
  // Tilbage til udbrud: jagten er vaek (spilleren vaelger den selv igen).
  assert.deepEqual(setLegTask(next, 0, "breakaway", "helper", ON), [{ task: "breakaway" }]);
});

test("#7855 egne linjer (ejer 16/11): 'Gaa i udbrud + Hent point/bjergpoint' staar i opgavelisten paa foerste led", () => {
  const keys = (legs: StagePlanLeg[], i: number, role: Parameters<typeof taskChoiceOptions>[2], route = ON) => taskChoiceOptions(legs, i, role, route).map(taskChoiceKey);
  const helper = keys([{ task: "stay_sheltered" }], 0, "helper");
  // Lige efter "Gaa i udbrud", som egne linjer.
  const at = helper.indexOf("breakaway");
  assert.deepEqual(helper.slice(at, at + 3), ["breakaway", "breakaway+hunt_points", "breakaway+hunt_kom"]);
  // Valgene er praecis opgaverne plus de to linjer.
  assert.deepEqual(helper.filter((k) => !k.includes("+")), taskOptions([{ task: "stay_sheltered" }], 0, "helper", ON));
  // Slukket: ingen jagt-linjer, listen er som foer.
  assert.deepEqual(keys([{ task: "stay_sheltered" }], 0, "helper", OFF), taskOptions([{ task: "stay_sheltered" }], 0, "helper", OFF));
  // Kaptajnen koerer for klassementet; sprinterkaptajnen maa hente point, ikke bjergpoint.
  assert.ok(!keys([{ task: "stay_sheltered" }], 0, "captain").some((k) => k.includes("+")));
  const sc = keys([{ task: "stay_sheltered" }], 0, "sprint_captain");
  assert.ok(sc.includes("breakaway+hunt_points") && !sc.includes("breakaway+hunt_kom"));
  // Kun foerste led: senere led kan ikke vaere udbrud.
  assert.ok(!keys([{ task: "stay_sheltered" }, { task: "tempo", from: { at: "kom", kom_index: 0 } }], 1, "helper").some((k) => k.includes("+")));
  // En rute uden spurt har ingen "+ Hent point"-linje.
  const noSprint = withJerseyHunt7855(stagePlanRouteFromRaw({ ...RAW, sprints: [] }), true);
  const ns = keys([{ task: "stay_sheltered" }], 0, "helper", noSprint);
  assert.ok(!ns.includes("breakaway+hunt_points") && ns.includes("breakaway+hunt_kom"));
});

test("#7855 egne linjer: valget gemmes som udbrudsleddet med jagt (serverens form), og kan skiftes begge veje", () => {
  const start: StagePlanLeg[] = [{ task: "stay_sheltered" }];
  const kom = setLegTask(start, 0, "breakaway", "helper", ON, "hunt_kom");
  assert.deepEqual(kom, [{ task: "breakaway", hunt: "hunt_kom" }]);
  assert.equal(validateStagePlanLegs(kom, "helper", ON), null);
  assert.equal(taskChoiceKey(kom[0]), "breakaway+hunt_kom", "listen viser leddets eget valg");
  const pts = setLegTask(kom, 0, "breakaway", "helper", ON, "hunt_points");
  assert.deepEqual(pts, [{ task: "breakaway", hunt: "hunt_points" }]);
  // "Gaa i udbrud" alene fjerner jagten; en anden opgave tager den heller ikke med.
  assert.deepEqual(setLegTask(pts, 0, "breakaway", "helper", ON), [{ task: "breakaway" }]);
  assert.deepEqual(setLegTask(pts, 0, "tempo", "helper", ON, "hunt_points"), [{ task: "tempo" }]);
  // Resten af planen staar, naar jagten saettes paa.
  const withDropped: StagePlanLeg[] = [{ task: "breakaway" }, { task: "ride_in", from: { at: "dropped" } }];
  assert.deepEqual(setLegTask(withDropped, 0, "breakaway", "helper", ON, "hunt_kom"), [{ task: "breakaway", hunt: "hunt_kom" }, { task: "ride_in", from: { at: "dropped" } }]);
});

test("#7855 Codex-review (PR #8218): en jagt-linje tilbydes kun, naar den ikke sletter resten af planen", () => {
  // Udbrud til Col B, saa tempo, saa ind naar han er sat. Spurten ligger efter Col B, altsaa ikke paa udbrudsleddet.
  const plan: StagePlanLeg[] = [{ task: "breakaway" }, { task: "tempo", from: { at: "kom", kom_index: 0 } }, { task: "ride_in", from: { at: "dropped" } }];
  assert.equal(validateStagePlanLegs(plan, "helper", ON), null);
  const keys = taskChoiceOptions(plan, 0, "helper", ON).map(taskChoiceKey);
  assert.ok(!keys.includes("breakaway+hunt_points"), "ingen spurt paa leddets straekning: linjen tilbydes ikke");
  for (const key of keys.filter((k) => k.startsWith("breakaway+"))) {
    const hunt = key.split("+")[1] as "hunt_points" | "hunt_kom";
    assert.equal(setLegTask(plan, 0, "breakaway", "helper", ON, hunt).length, plan.length, `${key}: resten af planen staar`);
  }
});

test("#7855 egne linjer: tekster for linjerne, prisen, noterne og fejlkoden paa alle fem sprog", () => {
  for (const lang of ["en", "da", "es", "fr", "nl"]) {
    const j = JSON.parse(readFileSync(new URL(`../../../public/locales/${lang}/races.json`, import.meta.url), "utf8"));
    for (const v of [j.stagePlan.huntChoice.hunt_points, j.stagePlan.huntChoice.hunt_kom, j.stagePlan.huntNoteKom, j.intention.errors.stage_plan_hunt_needs_breakaway]) {
      assert.equal(typeof v, "string", lang);
      assert.ok(v.length > 0, lang);
    }
    for (const v of [j.stagePlan.huntPrice.sprint, j.stagePlan.huntPrice.kom]) assert.ok(v.includes("{price}"), `${lang}: prisordet bygger paa udbruddets ord`);
    // Noten lover kun det, der virker (#7855 Fable-dom 16/11): pointnoten naevner ikke stigninger.
    assert.ok(j.stagePlan.huntNote !== j.stagePlan.huntNoteKom, lang);
  }
  const en = JSON.parse(readFileSync(new URL("../../../public/locales/en/races.json", import.meta.url), "utf8"));
  assert.ok(!/climb/i.test(en.stagePlan.huntNote), "pointnoten lover ikke stigninger");
});

test("#7855 hul 1 + ejer 19/11: noten om leddet 'naar han er hentet' vises kun med jagt paa udbrudsleddet og et saadant led", () => {
  const caught = { task: "ride_in", from: { at: "dropped" } } as StagePlanLeg;
  assert.equal(huntEndsWhenCaught7855([{ task: "breakaway", hunt: "hunt_points" }, caught]), true);
  assert.equal(huntEndsWhenCaught7855([{ task: "breakaway", hunt: "hunt_kom" }, caught]), true);
  assert.equal(huntEndsWhenCaught7855([{ task: "breakaway", hunt: "hunt_points" }]), false, "uden led efter: han bliver paa udbrudsleddet");
  assert.equal(huntEndsWhenCaught7855([{ task: "breakaway" }, caught]), false, "uden jagt: ingen note");
  for (const lang of ["en", "da", "es", "fr", "nl"]) {
    const j = JSON.parse(readFileSync(new URL(`../../../public/locales/${lang}/races.json`, import.meta.url), "utf8"));
    assert.ok(typeof j.stagePlan.huntNoteEnds === "string" && j.stagePlan.huntNoteEnds.includes(j.stagePlan.from.caught), `${lang}: noten bruger leddets eget ord`);
  }
});

const legs: StagePlanLeg[] = [{ task: "hunt_kom" }, { task: "ride_in", from: { at: "kom", kom_index: 1 } }];
const film = (hunters: string[], top: Array<{ rider_id: string; points: number }>) => [
  { km: 60, type: "kom_passage", params: { name: "Col B", category: "1", top, hunters } },
  { km: 110, type: "stage_plan_leg", params: { rider_id: "h1", leg: 1, task: "ride_in", reason: "kom" } },
  { km: 110, type: "kom_passage", params: { name: "Col C", category: "1", top: [{ rider_id: "h1", points: 10 }], hunters: [] } },
];

test("#7855 opsummering: pointene paa hans straekning, eller at han jagede uden point", () => {
  const withPoints = film(["h1"], [{ rider_id: "x", points: 10 }, { rider_id: "h1", points: 8 }]);
  const items = stagePlanRecap(legs, withPoints, "h1");
  const outcome = stagePlanOutcomes(items, withPoints, "h1")[0];
  assert.equal(outcome.mark, "done");
  assert.deepEqual(outcome.word, { key: "stagePlan.recap.outcome.komPoints", params: { points: 8 } }, "Col C ligger paa naeste led og taeller ikke");
  const none = film(["h1"], [{ rider_id: "x", points: 10 }]);
  assert.deepEqual(stagePlanOutcomes(stagePlanRecap(legs, none, "h1"), none, "h1")[0].word, { key: "stagePlan.recap.outcome.noPoints" });
  // Filmen navngiver ham ikke som jaeger: intet bevis, ingen tekst.
  const silent = film([], [{ rider_id: "h1", points: 10 }]);
  assert.equal(stagePlanOutcomes(stagePlanRecap(legs, silent, "h1"), silent, "h1")[0].word, null);
});

test("#7855 opsummering: 'Gaa i udbrud + Hent ...' viser pointene, ogsaa fra et senere udbrud efter skiftet (ejer 19/11)", () => {
  const plan: StagePlanLeg[] = [{ task: "breakaway", hunt: "hunt_kom" }, { task: "ride_in", from: { at: "dropped" } }];
  const top = (points: number) => [{ rider_id: "x", points: 10 }, { rider_id: "h1", points }];
  const missedThenLater = [
    { km: 20, type: "breakaway_attempt", params: { rider_ids: ["h1"] } },
    { km: 40, type: "stage_plan_leg", params: { rider_id: "h1", leg: 1, task: "ride_in", reason: "missed_break" } },
    { km: 60, type: "kom_passage", params: { name: "Col B", category: "1", top: top(0).slice(0, 1), hunters: [] } },
    { km: 110, type: "kom_passage", params: { name: "Col C", category: "1", top: top(8), hunters: ["h1"] } },
  ];
  const items = stagePlanRecap(plan, missedThenLater, "h1");
  assert.equal(items[0].hunt, "hunt_kom");
  assert.equal(items[1].hunt, undefined);
  const out = stagePlanOutcomes(items, missedThenLater, "h1");
  assert.deepEqual(out[0].word, { key: "stagePlan.recap.outcome.komPoints", params: { points: 8 } }, "pointene fra det senere udbrud staar paa udbrudslinjen");
  // Jagede han, men fik intet: det staar der.
  const noPoints = missedThenLater.map((e) => (e.km === 110 ? { ...e, params: { ...e.params, top: top(0).slice(0, 1) } } : e));
  assert.deepEqual(stagePlanOutcomes(stagePlanRecap(plan, noPoints, "h1"), noPoints, "h1")[0].word, { key: "stagePlan.recap.outcome.noPoints" });
  // Koerte han aldrig om en passage, er linjen som et rent udbrud.
  const never = missedThenLater.filter((e) => e.km !== 110);
  assert.deepEqual(stagePlanOutcomes(stagePlanRecap(plan, never, "h1"), never, "h1")[0], stagePlanOutcomes(stagePlanRecap([{ task: "breakaway" }, plan[1]], never, "h1"), never, "h1")[0]);
  // Pointjagt i udbruddet, uden sat-led: spurtpointene paa linjen.
  const sprint: StagePlanLeg[] = [{ task: "breakaway", hunt: "hunt_points" }];
  const inBreak = [
    { km: 10, type: "breakaway_formed", params: { rider_ids: ["h1"] } },
    { km: 85, type: "intermediate_sprint", params: { name: "Spurt", top: [{ rider_id: "h1", points: 20 }], hunters: ["h1"] } },
  ];
  assert.deepEqual(stagePlanOutcomes(stagePlanRecap(sprint, inBreak, "h1"), inBreak, "h1")[0].word, { key: "stagePlan.recap.outcome.sprintPoints", params: { points: 20 } });
});

test("#7855 EN og FR siger det samme som DA: et udbrud foran tager pointene foerst, og prisen i traethed", () => {
  const races = (lang: string) => JSON.parse(readFileSync(new URL(`../../../public/locales/${lang}/races.json`, import.meta.url), "utf8"));
  assert.match(races("en").stagePlan.huntNote, /break up the road/i);
  assert.match(races("en").stagePlan.huntNote, /fatigue/i);
  assert.match(races("fr").stagePlan.huntNote, /échappée devant/i);
  assert.match(races("fr").stagePlan.huntNote, /fatigue/i);
  for (const lang of ["en", "fr"]) assert.ok(races(lang).intention.errors.stage_plan_hunt_needs_breakaway.includes(races(lang).stagePlan.huntChoice.hunt_points.split(" + ")[0]), `${lang}: fejlteksten peger paa linjen`);
});

test("#7855 filmen: passagen siger hvem der koerte efter pointene, og navnene hentes med", () => {
  const event = { km: 85, type: "intermediate_sprint", params: { name: "Spurt", top: [{ rider_id: "a", points: 20 }], hunters: ["h1"] } };
  const names = new Map([["a", "Rytter A"], ["h1", "Rytter H"]]);
  assert.deepEqual(describeEvent(event, { riderNameById: names }), { key: "intermediate_sprint_hunted", params: { name: "Spurt", rider: "Rytter A", hunters: "Rytter H", count: 1 } });
  const plain = { ...event, params: { name: "Spurt", top: [{ rider_id: "a", points: 20 }] } };
  assert.equal(describeEvent(plain, { riderNameById: names })?.key, "intermediate_sprint", "uden jaegere er linjen som foer");
  assert.ok(collectRiderIds([event]).includes("h1"));
});

test("#9723 i18n: spurtens navn findes kun paa engelsk i data og naevnes ikke; stigningens navn goer", () => {
  for (const lang of ["en", "da", "es", "fr", "nl"]) {
    const film = JSON.parse(readFileSync(new URL(`../../../public/locales/${lang}/races.json`, import.meta.url), "utf8")).detail.film.event;
    for (const key of ["intermediate_sprint", "intermediate_sprint_hunted"]) assert.ok(film[key].startsWith("{rider} "), `${lang}: ${key}`);
    assert.ok(film.kom_passage_hunted.includes("{name}"), lang);
  }
});

test("#7855 i18n: alle nye noegler findes paa de fem sprog", () => {
  for (const lang of ["en", "da", "es", "fr", "nl"]) {
    const j = JSON.parse(readFileSync(new URL(`../../../public/locales/${lang}/races.json`, import.meta.url), "utf8"));
    for (const v of [j.stagePlan.task.hunt_points, j.stagePlan.task.hunt_kom, j.stagePlan.huntOption, j.stagePlan.price.hard, j.stagePlan.huntNote,
      j.stagePlan.recap.outcome.sprintPoints, j.stagePlan.recap.outcome.komPoints, j.stagePlan.recap.outcome.noPoints,
      j.detail.film.event.kom_passage_hunted, j.detail.film.event.intermediate_sprint_hunted]) {
      assert.equal(typeof v, "string", lang);
      assert.ok(v.length > 0, lang);
    }
  }
});
