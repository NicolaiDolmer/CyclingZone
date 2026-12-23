// #9173/#8026 · Trykket på I dag for en rytter med eget program (ejer 16/12: "gælder kun i dag").
// Situationerne er dommerens: docs/audits/9173-i-dag-vinder-i-dag-dommer-scenarier.md.
import test from "node:test";
import assert from "node:assert/strict";
import { settleTrainingDateConditionV2 } from "../../../../../backend/lib/conditionModelV2.js";
import { injuryRisk } from "../../../../../backend/lib/riderCondition.js";
import { fieldEfforts, STAGE } from "./todayR5Model.ts";
import {
  bulkToday, choicesOn, choiceToday, chosenFields, chosenLevel, effortOfChoice, lineKeysOf, onOwnProgram, pickerChoiceOf, planOfChoice, programPlanToday, rhythmDay,
  conditionToday, hardFields, limitedEffort, limitToday, riskToday, sameSession, sessionOfPlan, showsAsSaved, takenToday, todayNotes, withoutChoices, withSavedChoices, writeForBulkToday, writeForEffortToday,
  writeForPlanToday, writeForTrainingToday, type TodayChoice,
} from "./todayChoiceModel.ts";

const DAY = "2026-12-22";
const SPRINT_ALL_DAY = ["sprint", "sprint", "sprint", "sprint", "sprint"];
const known = { storedFocus: "tempo", assistantFocus: "vo2max" };

test("ID-18: kun dagens valg tælles med; et valg for i morgen hører til i morgen", () => {
  const rows = [
    { riderId: "a", date: DAY, session: "endurance" },
    { riderId: "a", date: "2026-12-23", session: "rest" },
    { riderId: "b", date: DAY, session: null, effort: "easy" as const },
  ];
  assert.deepEqual([...choicesOn(rows, DAY)], [["a", { session: "endurance" }], ["b", { session: null, effort: "easy" }]]);
  assert.equal(choicesOn(null, DAY).size, 0);
});

test("ID-19: et gemt valg afløser rytterens forrige, og Tilbage fjerner kun hans eget", () => {
  const first = choicesOn([{ riderId: "a", date: DAY, session: "sprint", effort: "hard" }, { riderId: "b", date: DAY, session: "rest" }], DAY);
  const saved = withSavedChoices(first, [{ riderId: "a", date: DAY, session: "sprint", effort: "easy" }], DAY);
  assert.deepEqual(saved.get("a"), { session: "sprint", effort: "easy" });
  assert.deepEqual(first.get("a"), { session: "sprint", effort: "hard" }, "den gamle liste er urørt");
  assert.deepEqual([...withoutChoices(saved, ["a"]).keys()], ["b"]);
});

test("ID-9 og ID-44: de hentede valg vinder over prognosens ældre svar; er de ikke hentet, bruges prognosens", () => {
  const forecast = { session: "threshold", effort: "hard" as const, outcome: "trained" as const, some: false };
  assert.deepEqual(choiceToday(new Map([["a", { session: "endurance" }]]), "a", forecast), { session: "endurance" });
  assert.equal(choiceToday(new Map(), "a", forecast), null, "valget er taget tilbage");
  assert.deepEqual(choiceToday(null, "a", forecast), { session: "threshold", effort: "hard" });
  assert.equal(choiceToday(null, "a", null), null);
});

test("ID-31: linjen om grænsen gælder kun det valg, prognosen regnede på", () => {
  const limited = { session: "sprint", effort: "hard" as const, outcome: "fatigue_rule" as const, some: false };
  assert.deepEqual(takenToday({ session: "sprint", effort: "hard" }, limited), { outcome: "fatigue_rule", some: false });
  assert.equal(takenToday({ session: "sprint", effort: "easy" }, limited), null, "niveauet er skiftet");
  assert.equal(takenToday({ session: null, effort: "hard" }, limited), null, "træningen er skiftet");
  assert.equal(takenToday({ session: "sprint", effort: "hard", beatsRule: true }, limited), null, "trykket igen: valget går forud");
  assert.equal(takenToday(null, limited), null);
});

test("ID-29: et løb og grænsen siges begge; ID-30: et valg, der går forud, siges også", () => {
  assert.deepEqual(lineKeysOf({ outcome: "race", some: true, limited: true }), ["dayOverride.outcome.raceSome", "dayOverride.outcome.fatigue_ruleSome"]);
  assert.deepEqual(lineKeysOf({ outcome: "race", some: false, limited: true }), ["dayOverride.outcome.race", "dayOverride.outcome.fatigue_rule"]);
  assert.deepEqual(lineKeysOf({ outcome: "race", some: true }), ["dayOverride.outcome.raceSome"]);
  assert.deepEqual(lineKeysOf({ outcome: "trained", some: false, beatsRule: true }), ["dayOverride.outcome.beatsRule"]);
  assert.deepEqual(lineKeysOf({ outcome: "trained", some: false }), [], "som valgt: rækken viser det allerede");
  assert.deepEqual(lineKeysOf(null), []);
});

test("F4: Gemt vises ikke, når noget andet har taget hele dagens valg", () => {
  assert.equal(showsAsSaved({ outcome: "fatigue_rule", some: false }), false);
  assert.equal(showsAsSaved({ outcome: "race", some: false }), false);
  assert.equal(showsAsSaved({ outcome: "fatigue_rule", some: true }), true, "resten af dagen er valget");
  assert.equal(showsAsSaved({ outcome: "trained", some: false }), true);
  assert.equal(showsAsSaved(null), true, "intet svar endnu: serveren har gemt det");
});

test("ID-1, ID-3, ID-5 og ID-6: vælgeren viser dagens valg, og Program når træningen er programmets", () => {
  assert.equal(pickerChoiceOf(null), "program");
  assert.equal(pickerChoiceOf({ session: "endurance" }), "endurance");
  assert.equal(pickerChoiceOf({ session: null, effort: "easy" }), "program");
  assert.equal(pickerChoiceOf({ session: "recovery" }), "recovery");
  assert.equal(pickerChoiceOf({ session: "rest", trainingBeforeRest: "sprint" }), "sprint", "træningen huskes hen over Hvile");
  assert.equal(pickerChoiceOf({ session: "rest" }), "rest");
});

test("den trykkede indsats er dagens valg, og passets eget niveau, når ingen er valgt (U-6)", () => {
  assert.equal(effortOfChoice(null), null);
  assert.equal(effortOfChoice({ session: "sprint" }), "hard");
  assert.equal(effortOfChoice({ session: "sprint", effort: "easy" }), "easy");
  assert.equal(effortOfChoice({ session: null, effort: "normal" }), "medium");
  assert.equal(effortOfChoice({ session: "rest", trainingBeforeRest: "sprint" }), "rest");
  assert.equal(effortOfChoice({ session: "recovery" }), "rest");
});

test("F3: de fem pas viser valget; kun et niveau lader programmets egne pas stå, og hvile bliver ved at være hvile", () => {
  const program = ["sprint", "rest", "threshold", "stage", "endurance"];
  const shown = (choice: TodayChoice, fields: (string | null)[]) => {
    const chosen = chosenFields(choice, fields);
    return { fields: chosen, efforts: fieldEfforts(chosen, () => chosenLevel(choice)) };
  };
  assert.deepEqual(shown({ session: "tempo", effort: "hard" }, program), {
    fields: ["tempo", "tempo", "tempo", "stage", "tempo"], efforts: ["hard", "hard", "hard", null, "hard"],
  });
  assert.deepEqual(shown({ session: null, effort: "easy" }, program), {
    fields: program, efforts: ["easy", "rest", "easy", null, "easy"],
  });
  assert.deepEqual(shown({ session: "rest", trainingBeforeRest: "tempo" }, program), {
    fields: ["rest", "rest", "rest", "stage", "rest"], efforts: ["rest", "rest", "rest", null, "rest"],
  });
  assert.deepEqual(shown({ session: "tempo" }, ["unknown_pending", "injured", null, "sprint", "sprint"]), {
    fields: ["unknown_pending", "injured", "tempo", "tempo", "tempo"], efforts: [null, null, "medium", "medium", "medium"],
  }, "et ventende løb og et skadet pas står");
});

test("ID-9: vælgeren nævner programmets pas, når dagens frie pas er ens; ellers står der kun Program", () => {
  assert.equal(sameSession(["sprint", "sprint", "stage", "unknown_pending", "injured"]), "sprint");
  assert.equal(sameSession(["sprint", "rest", "sprint", null, "sprint"]), null);
  assert.equal(sameSession(["stage", null]), null);
});

test("ID-13: den gamle ugerytme viser rytterens træning på rytmens niveau, og en hviledag er hvile", () => {
  assert.deepEqual(rhythmDay({ intensity: "easy" }, known), { session: "tempo", effort: "easy" });
  assert.deepEqual(rhythmDay({ intensity: "hard" }, { storedFocus: null, assistantFocus: "vo2max" }), { session: "vo2max", effort: "hard" });
  assert.deepEqual(rhythmDay({ intensity: "rest" }, known), { session: "rest", effort: "rest" });
  assert.deepEqual(rhythmDay({ intensity: "recovery" }, known), { session: "recovery", effort: "rest" });
  assert.equal(rhythmDay({ session: "sprint", intensity: "hard" }, known), null, "et rigtigt program har sit eget pas");
  assert.equal(rhythmDay(null, known), null);
});

test("ID-1, ID-5 og ID-8: et valg i træningslisten skifter kun træningen, og Program er tilbage til programmet", () => {
  assert.deepEqual(writeForTrainingToday("endurance"), { session: "endurance" });
  assert.deepEqual(writeForTrainingToday("recovery"), { session: "recovery" });
  assert.equal(writeForTrainingToday("program"), null);
});

test("ID-3 og ID-6: Let, Mellem og Hård skifter kun niveauet, når der er en træning i dag", () => {
  const on = { levelsOn: true, ...known };
  assert.deepEqual(writeForEffortToday("easy", { ...on, choice: null, programSessions: SPRINT_ALL_DAY }), { levelOnly: true, effort: "easy" });
  assert.deepEqual(writeForEffortToday("medium", { ...on, choice: { session: "sprint" }, programSessions: ["rest"] }), { levelOnly: true, effort: "normal" });
  assert.deepEqual(writeForEffortToday("hard", { ...on, choice: { session: "rest", trainingBeforeRest: "sprint" }, programSessions: [] }), { levelOnly: true, effort: "hard" });
  assert.deepEqual(writeForEffortToday("rest", { ...on, choice: { session: "sprint" }, programSessions: SPRINT_ALL_DAY }), { session: "rest" });
});

test("U-7: har programmet kun hvile i dag, bruges den seneste træning eller assistentens; ellers skal der vælges", () => {
  const rest = { levelsOn: true, choice: null, programSessions: ["rest", "rest", "recovery", null, "stage"] };
  assert.deepEqual(writeForEffortToday("easy", { ...rest, ...known }), { session: "tempo", effort: "easy" });
  assert.deepEqual(writeForEffortToday("easy", { ...rest, storedFocus: null, assistantFocus: "vo2max" }), { session: "vo2max", effort: "easy" });
  assert.equal(writeForEffortToday("easy", { ...rest, storedFocus: null, assistantFocus: null }), "pick", "der gættes aldrig");
});

test("er Let, Mellem og Hård slukket, følger niveauet passet, og Hård uden et hårdt pas skal vælges", () => {
  const off = { levelsOn: false, choice: null };
  assert.deepEqual(writeForEffortToday("hard", { ...off, programSessions: SPRINT_ALL_DAY, ...known }), { session: "sprint" });
  assert.deepEqual(writeForEffortToday("easy", { ...off, programSessions: SPRINT_ALL_DAY, ...known }), { session: "endurance" });
  assert.deepEqual(writeForEffortToday("rest", { ...off, programSessions: SPRINT_ALL_DAY, ...known }), { session: "rest" });
  assert.equal(writeForEffortToday("hard", { ...off, programSessions: ["endurance"], storedFocus: "tempo", assistantFocus: null }), "pick");
});

test("ID-45: valgpanelet, forslagene og Dagens beslutning sender passet på dets eget niveau, eller det niveau de nævner", () => {
  assert.deepEqual(writeForPlanToday("training", "sprint", null), { session: "sprint", effort: null });
  assert.deepEqual(writeForPlanToday("skill", "technique", "hard"), { session: "technique", effort: "hard" });
  assert.deepEqual(writeForPlanToday("rest", null, null), { session: "rest" });
  assert.deepEqual(writeForPlanToday("recovery", null, null), { session: "recovery" });
  assert.equal(writeForPlanToday("training", null, null), null, "uden et pas er der intet at gemme");
  assert.deepEqual(writeForBulkToday("rest", null), { session: "rest" });
  assert.deepEqual(writeForBulkToday("recovery", "hard"), { session: "recovery" });
  assert.deepEqual(writeForBulkToday("threshold", "easy"), { session: "threshold", effort: "easy" });
  assert.deepEqual(writeForBulkToday("threshold", null), { session: "threshold", effort: null });
});

test("ID-20 og ID-21: holdlinjen samler ens valg, beholder hver rytters træning og springer den over, der ingen har", () => {
  const riders: Record<string, { choice: TodayChoice | null; programSessions: (string | null)[]; storedFocus: string | null; assistantFocus: string | null }> = {
    week: { choice: null, programSessions: SPRINT_ALL_DAY, storedFocus: "tempo", assistantFocus: "vo2max" },
    group: { choice: { session: "threshold" }, programSessions: SPRINT_ALL_DAY, storedFocus: null, assistantFocus: null },
    resting: { choice: null, programSessions: ["rest"], storedFocus: "tempo", assistantFocus: "vo2max" },
    unknown: { choice: null, programSessions: ["rest"], storedFocus: null, assistantFocus: null },
  };
  const ids = Object.keys(riders);
  assert.deepEqual(bulkToday("easy", ids, (id) => riders[id], { training: "program", levelsOn: true }), {
    calls: [
      { write: { levelOnly: true, effort: "easy" }, ids: ["week", "group"] },
      { write: { session: "tempo", effort: "easy" }, ids: ["resting"] },
    ],
    skipped: ["unknown"],
  });
  assert.deepEqual(bulkToday("rest", ids, (id) => riders[id], { training: "sprint", levelsOn: true }), {
    calls: [{ write: { session: "rest" }, ids }], skipped: [],
  });
  assert.deepEqual(bulkToday("hard", ids, (id) => riders[id], { training: "endurance", levelsOn: true }), {
    calls: [{ write: { session: "endurance", effort: "hard" }, ids }], skipped: [],
  }, "holdlinjens træning gælder alle");
  assert.deepEqual(bulkToday("easy", [], () => riders.week, { training: "program", levelsOn: true }), { calls: [], skipped: [] });
});

test("holdlinjen sender højst 60 ryttere ad gangen (serverens grænse)", () => {
  const ids = Array.from({ length: 125 }, (_, i) => `r${i}`);
  const { calls } = bulkToday("rest", ids, () => ({ choice: null, programSessions: [], storedFocus: null, assistantFocus: null }), { training: "program", levelsOn: true });
  assert.deepEqual(calls.map((c) => c.ids.length), [60, 60, 5]);
  assert.deepEqual(calls.flatMap((c) => c.ids), ids);
});

test("rytterkortet og valgpanelet: dagens valg som et pas og en indsats", () => {
  assert.deepEqual(planOfChoice({ session: "sprint", effort: "easy" }, "tempo"), { focus: "sprint", intensity: "easy" });
  assert.deepEqual(planOfChoice({ session: "sprint" }, null), { focus: "sprint", intensity: "hard" });
  assert.deepEqual(planOfChoice({ session: null, effort: "hard" }, "tempo"), { focus: "tempo", intensity: "hard" });
  assert.deepEqual(planOfChoice(null, "tempo"), { focus: "tempo", intensity: "normal" });
  assert.deepEqual(planOfChoice({ session: "rest", trainingBeforeRest: "sprint" }, "tempo"), { focus: "sprint", intensity: "rest" });
  assert.deepEqual(planOfChoice({ session: "recovery" }, "tempo"), { focus: "restitution", intensity: "recovery" });
  assert.deepEqual(planOfChoice({ session: "rest" }, null), { focus: "restitution", intensity: "rest" });
  assert.equal(planOfChoice({ session: null, effort: "hard" }, null), null, "programmet har forskellige pas i dag");
});

test("boksen over listen: kun valg, noget andet tog, og ens linjer samles, så ét tryk på holdet ikke fylder den", () => {
  const notes = todayNotes([
    { riderId: "a", override: { session: null, effort: "easy", outcome: "trained", some: false } },
    { riderId: "b", override: { session: "rest", outcome: "race", some: true } },
    { riderId: "c", override: { session: "rest", outcome: "race", some: true } },
    { riderId: "d", override: { session: "sprint", effort: "hard", outcome: "race", some: true, limited: true } },
    { riderId: "e", override: null },
  ]);
  assert.deepEqual(notes, [
    { riderIds: ["b", "c"], choice: { session: "rest" }, lines: ["dayOverride.outcome.raceSome"] },
    { riderIds: ["d"], choice: { session: "sprint", effort: "hard" }, lines: ["dayOverride.outcome.raceSome", "dayOverride.outcome.fatigue_ruleSome"] },
  ]);
});

test("F3 og ID-29: de pas, grænsen tog, viser grænsens pas og dets indsats; løbet og resten står", () => {
  const choice = { session: "threshold", effort: "hard" as const };
  const taken = takenToday(choice, {
    ...choice, outcome: "race", some: true, limited: true,
    limitSlots: { 3: { session: "threshold", intensity: "easy" }, 4: { session: "recovery", intensity: "recovery" } },
  });
  assert.deepEqual(chosenFields(choice, ["sprint", "sprint", STAGE, "sprint", "sprint"], taken), ["threshold", "threshold", STAGE, "threshold", "recovery"]);
  assert.deepEqual([0, 3, 4].map((slot) => limitedEffort(taken, slot)), [null, "easy", "rest"]);
  assert.deepEqual(chosenFields({ session: null, effort: "hard" }, ["sprint", "sprint", STAGE, "sprint", "sprint"], taken), ["sprint", "sprint", STAGE, "threshold", "recovery"],
    "kun indsatsen valgt: grænsens pas vises også her");
  assert.equal(limitedEffort(null, 0), null);
});

test("ID-6 for en rotation: Hvile i dag og så Let giver rotationens egne pas på Let, aldrig assistentens træning", () => {
  const day = { choice: { session: "rest" }, programSessions: [null, null, null, null, null], rotationWaits: true, storedFocus: null, assistantFocus: "vo2max", levelsOn: true };
  assert.deepEqual(writeForEffortToday("easy", day), { levelOnly: true, effort: "easy" });
  assert.deepEqual(writeForEffortToday("easy", { ...day, assistantFocus: null }), { levelOnly: true, effort: "easy" });
  assert.deepEqual(writeForEffortToday("easy", { ...day, rotationWaits: false }), { session: "vo2max", effort: "easy" }, "programmet har kun hvile i dag");
});

test("med eget program: sin egen række i ugeplanen (også en rotations tomme) eller en rotation; holdets fælles plan tæller ikke", () => {
  assert.equal(onOwnProgram({ mon: { session: "tempo" } }, null), true);
  assert.equal(onOwnProgram({}, { nextRotationIndex: 2 }), true, "rotationen venter på dagens valg");
  assert.equal(onOwnProgram(undefined, { rotationSlots: [] }), true);
  assert.equal(onOwnProgram(undefined, {}), false);
  assert.equal(onOwnProgram(null, null), false);
});

test("ID-45: kortet, kvitteringen og valgpanelet viser dagens valg, ellers programmets pas, når alle dagens pas er ens", () => {
  const weekdays = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
  const week = (entry: unknown) => Object.fromEntries(weekdays.map((d) => [d, entry])) as never;
  const base = { choice: null, forecast: null, weekdays, weekday: "tue", ...known };
  const tempo = week({ session: "tempo", intensity: "normal" });
  assert.deepEqual(programPlanToday({ ...base, weekDays: tempo }), { focus: "tempo", intensity: "normal" });
  assert.deepEqual(programPlanToday({ ...base, weekDays: tempo, choice: { session: "sprint", effort: "easy" } }), { focus: "sprint", intensity: "easy" });
  assert.deepEqual(programPlanToday({ ...base, weekDays: tempo, choice: { session: null, effort: "hard" } }), { focus: "tempo", intensity: "hard" });
  const mixed = week({ session: "tempo", intensity: "normal", slots: ["tempo", "sprint", "tempo", "sprint", "tempo"] });
  assert.equal(programPlanToday({ ...base, weekDays: mixed }), null, "forskellige pas: intet enkelt pas at vise");
  assert.deepEqual(programPlanToday({ ...base, weekDays: week({ intensity: "easy" }) }), { focus: "tempo", intensity: "easy" }, "ID-13: ugerytmens niveau");
  const rotationSlots = [{ session: "sprint", intensity: "hard" }, { session: "sprint", intensity: "hard" }];
  assert.deepEqual(programPlanToday({ ...base, weekDays: week(undefined), forecast: { rotationSlots } as never }), { focus: "sprint", intensity: "hard" });
});

test("ID-16: uden program bygger et niveau for i dag på det faste valgs pas, så kortet, valgpanelet og tallet ved fanen kender dagen", () => {
  const base = { forecast: null, weekDays: null, weekdays: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], weekday: "tue", ...known };
  const easy = { session: null, effort: "easy" as const };
  assert.deepEqual(programPlanToday({ ...base, choice: easy, planSession: "sprint" }), { focus: "sprint", intensity: "easy" });
  assert.deepEqual(programPlanToday({ ...base, choice: { session: "rest" }, planSession: "sprint" }), { focus: "restitution", intensity: "rest" }, "et valgt pas vinder");
  assert.equal(programPlanToday({ ...base, choice: easy, planSession: null }), null, "uden et fast valg er der intet pas at vise");
});

test("det faste valgs pas: hvile og aktiv restitution er deres dagtype, ikke den gemte træning", () => {
  assert.equal(sessionOfPlan({ focus: "sprint", intensity: "easy" }), "sprint");
  assert.equal(sessionOfPlan({ focus: "sprint", intensity: "rest" }), "rest");
  assert.equal(sessionOfPlan({ focus: "restitution", intensity: "recovery" }), "recovery");
  assert.equal(sessionOfPlan(null), null);
  assert.equal(sessionOfPlan({ focus: null, intensity: null }), null);
});

test("F3: skaderisikoen er de hårde pas' andel af dagens fem felter, som motoren regner den", () => {
  assert.equal(riskToday({ risk: 0, risk_hard: 0.08 }, 5), 0.08);
  assert.equal(riskToday({ risk: 0, risk_hard: 0.25 }, 2), 0.1);
  assert.equal(riskToday({ risk: 0.08, risk_hard: 0.08 }, 0), null, "uden et hårdt pas er der ingen");
  assert.equal(riskToday({ risk: 0.08 }, 5), 0.08, "en ældre server sender kun risikoen for det faste valg");
  assert.equal(riskToday({ risk: null, risk_hard: null }, 5), null, "ukendt træthed har ingen risiko");
});

const rests = (...slots: number[]) => Object.fromEntries(slots.map((slot) => [slot, { session: "rest", intensity: "rest" }]));

test("F3: kun de felter, der trænes hårdt, tæller, og et felt, træthedsgrænsen tager, gør ikke", () => {
  assert.equal(hardFields(["hard", "hard", null, "easy", "hard"]), 3);
  assert.equal(hardFields(["hard", "hard", null, "easy", "hard"], rests(0, 4)), 1);
  assert.equal(hardFields([null, "rest", "easy", "medium", null]), 0);
});

test("F3: risikoen på I dag er motorens egen, for alle blandinger af hvile, let, mellem, hård og løb", () => {
  const EFFORT = { rest: "rest", easy: "easy", normal: "medium", hard: "hard", race: null } as const;
  const kinds = Object.keys(EFFORT) as (keyof typeof EFFORT)[];
  const wrong: string[] = [];
  for (let n = 0; n < kinds.length ** 5; n += 1) {
    const day = Array.from({ length: 5 }, (_, slot) => kinds[Math.floor(n / kinds.length ** slot) % kinds.length]);
    for (const fatigue of [50, 80, 100]) {
      const engine = settleTrainingDateConditionV2({
        riderId: "a", dateStr: DAY, condition: { fatigue, form: 50 }, intensities: day, raceLoads: day.map((kind) => (kind === "race" ? 10 : 0)),
      });
      const shown = riskToday({ risk_hard: injuryRisk({ intensity: "hard", fatigue }) }, hardFields(day.map((kind) => EFFORT[kind]))) ?? 0;
      if (Math.abs(engine.risk - shown) > 1e-9) wrong.push(`${day.join(" ")} (træthed ${fatigue})`);
    }
  }
  assert.deepEqual(wrong, []);
});

test("F3: grænsens felter i dag er valgets, når prognosen er regnet på det, og ellers planens", () => {
  const hard = { session: "threshold", effort: "hard" } as const;
  const took = { dateOverride: { ...hard, outcome: "fatigue_rule", some: false, limitSlots: rests(0, 1) } } as const;
  assert.deepEqual(limitToday(hard, took), rests(0, 1));
  assert.equal(limitToday({ ...hard, effort: "easy" }, took), null, "prognosen er regnet på et ældre valg");
  assert.deepEqual(limitToday(null, { limitSlots: rests(2) }), rests(2));
  assert.equal(limitToday(null, took), null, "valget er lige fjernet, og prognosen er ikke hentet igen");
  assert.equal(limitToday(null, null), null);
});

test("F3: assistenten ser på det samme som rækken: dagens valg, ellers det faste, og aldrig et pas, grænsen tager", () => {
  const cond = { fatigue: 84, risk: 0.08, risk_hard: 0.08 };
  const hard = { session: "threshold", effort: "hard" } as const;
  assert.equal(conditionToday(cond, null, null), cond);
  assert.deepEqual(conditionToday(cond, { session: "rest" }, null), { ...cond, risk: null });
  assert.deepEqual(conditionToday({ ...cond, risk: 0 }, { session: null, effort: "hard" }, null), cond);
  assert.equal(conditionToday(cond, null, { limitSlots: rests(0, 1, 2, 3, 4) }).risk, null, "grænsen giver ham allerede en rolig dag");
  assert.equal(conditionToday(cond, hard, { dateOverride: { ...hard, outcome: "fatigue_rule", some: false, limitSlots: rests(0, 1, 2, 3, 4) } }).risk, null);
  assert.equal(conditionToday({ ...cond, risk: 0 }, null, { limitSlots: rests(0) }).risk, 0, "et roligt fast valg har stadig ingen");
});
