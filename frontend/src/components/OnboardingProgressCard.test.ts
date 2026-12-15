// #8939: trin-logikken i "Your first day"-kortet (ejervalg A 15/12, Refs #8084).
// Ren logik testes direkte (firstDaySteps.ts); kortets opbygning vogtes
// kildekode-strukturelt, fordi repoet koerer node --test uden DOM-renderer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FIRST_DAY_STEP_KEYS,
  YOUTH_RIDERS_TARGET,
  buildFirstDaySteps,
  firstDayVisibility,
  hasChosenTrainingPlan,
  isFirstDayCandidate,
  juniorCountFromPayload,
  youthRidersMissing,
} from "./firstDaySteps.ts";
import { TOUR_PAGE_BY_STEP } from "../lib/onboardingTour.js";

const here = dirname(fileURLToPath(import.meta.url));
const cardSource = readFileSync(join(here, "OnboardingProgressCard.jsx"), "utf8");
const dashboardSource = readFileSync(join(here, "..", "pages", "DashboardPage.jsx"), "utf8");
const locale = (lang: string) =>
  JSON.parse(readFileSync(join(here, "..", "..", "public", "locales", lang, "dashboard.json"), "utf8")).onboardingProgress;

const SERVER_NONE = [
  { key: "first_bid_placed", done: false },
  { key: "first_training_run", done: false },
  { key: "first_squad_selected", done: false },
  { key: "board_plan_set", done: false },
];

function stepDone(state: ReturnType<typeof buildFirstDaySteps>, key: string) {
  return state.steps.find((s) => s.key === key)?.done;
}

test("de fire trin staar i ejerens raekkefoelge: ungdom, traeningsplan, udtagelse, bestyrelse", () => {
  const state = buildFirstDaySteps({ serverSteps: SERVER_NONE, juniorCount: 0, trainingPlanChosen: false });
  assert.deepEqual(state.steps.map((s) => s.key), [
    "youth_signed", "training_plan_chosen", "first_squad_selected", "board_plan_set",
  ]);
  assert.deepEqual(state.steps.map((s) => s.key), [...FIRST_DAY_STEP_KEYS]);
  assert.equal(state.total, 4);
  assert.equal(state.completed, 0);
  assert.equal(state.nextKey, "youth_signed");
});

test("trin 1 er klaret foerst ved 6 juniorer; ukendt antal er aldrig klaret", () => {
  assert.equal(YOUTH_RIDERS_TARGET, 6);
  const at = (juniorCount: number | null) =>
    stepDone(buildFirstDaySteps({ serverSteps: SERVER_NONE, juniorCount, trainingPlanChosen: false }), "youth_signed");
  assert.equal(at(null), false);
  assert.equal(at(0), false);
  assert.equal(at(5), false);
  assert.equal(at(6), true);
  assert.equal(at(9), true);
});

test("trin 2 laeser managerens egne planer, aldrig serverens first_training_run", () => {
  const serverTrainingDone = SERVER_NONE.map((s) => (s.key === "first_training_run" ? { ...s, done: true } : s));
  const state = buildFirstDaySteps({ serverSteps: serverTrainingDone, juniorCount: 0, trainingPlanChosen: false });
  assert.equal(stepDone(state, "training_plan_chosen"), false, "en koert traeningsdag er ikke et valg af plan");
  assert.equal(state.completed, 0);

  assert.equal(hasChosenTrainingPlan({ loading: true, plans: { r1: { focus: "sprint" } } }), null, "indlaeser = ukendt");
  assert.equal(hasChosenTrainingPlan(null), null);
  assert.equal(hasChosenTrainingPlan({ loading: false, plans: {}, weekPlan: null, riderWeekPlans: {} }), false);
  assert.equal(hasChosenTrainingPlan({ loading: false, plans: { r1: { focus: "sprint" } }, weekPlan: null, riderWeekPlans: {} }), true);
  assert.equal(hasChosenTrainingPlan({ loading: false, plans: {}, weekPlan: { mon: { intensity: "normal" } }, riderWeekPlans: {} }), true);
  assert.equal(hasChosenTrainingPlan({ loading: false, plans: {}, weekPlan: null, riderWeekPlans: { r1: {} } }), true);

  for (const chosen of [null, undefined, false]) {
    const s = buildFirstDaySteps({ serverSteps: SERVER_NONE, juniorCount: 0, trainingPlanChosen: chosen });
    assert.equal(stepDone(s, "training_plan_chosen"), false);
  }
  assert.equal(stepDone(buildFirstDaySteps({ serverSteps: SERVER_NONE, juniorCount: 0, trainingPlanChosen: true }), "training_plan_chosen"), true);
});

test("trin 3 og 4 kommer fra serverens eksisterende signaler; auto_set kun mens trinnet er aabent", () => {
  const server = [
    { key: "first_bid_placed", done: true },
    { key: "first_squad_selected", done: true },
    { key: "board_plan_set", done: false, auto_set: true },
  ];
  const state = buildFirstDaySteps({ serverSteps: server, juniorCount: 6, trainingPlanChosen: true });
  assert.equal(stepDone(state, "first_squad_selected"), true);
  const board = state.steps.find((s) => s.key === "board_plan_set");
  assert.deepEqual(board, { key: "board_plan_set", done: false, autoSet: true });
  assert.equal(state.completed, 3, "et bud taeller ikke laengere som dag-1-trin");
  assert.equal(state.nextKey, "board_plan_set");

  const signed = buildFirstDaySteps({
    serverSteps: [{ key: "board_plan_set", done: true, auto_set: true }], juniorCount: 6, trainingPlanChosen: true,
  });
  assert.deepEqual(signed.steps.find((s) => s.key === "board_plan_set"), { key: "board_plan_set", done: true, autoSet: false });
});

test("alle fire klaret giver 4/4 og intet naeste trin; manglende serversvar er aabne trin", () => {
  const all = buildFirstDaySteps({
    serverSteps: [{ key: "first_squad_selected", done: true }, { key: "board_plan_set", done: true }],
    juniorCount: 7,
    trainingPlanChosen: true,
  });
  assert.equal(all.completed, 4);
  assert.equal(all.nextKey, null);

  const empty = buildFirstDaySteps({ serverSteps: undefined, juniorCount: undefined, trainingPlanChosen: undefined });
  assert.equal(empty.completed, 0);
  assert.equal(empty.nextKey, "youth_signed");
});

// Serveren siger 4/4 paa sine gamle trin (bud, koert traening, udtagelse, bestyrelse).
const SERVER_OLD_ALL_DONE = {
  completed_count: 4,
  total_count: 4,
  steps: [
    { key: "first_bid_placed", done: true },
    { key: "first_training_run", done: true },
    { key: "first_squad_selected", done: true },
    { key: "board_plan_set", done: true },
  ],
};

test("synlighed: aabent ungdomstrin viser kortet, selv om serverens gamle trin alle er klaret", () => {
  const state = buildFirstDaySteps({ serverSteps: SERVER_OLD_ALL_DONE.steps, juniorCount: 2, trainingPlanChosen: true });
  assert.equal(state.completed, 3);
  const view = firstDayVisibility({ progress: SERVER_OLD_ALL_DONE, dismissed: false, state });
  assert.deepEqual(view, { candidate: true, showCard: true, showCompletion: false });
});

test("synlighed: alle fire nye trin klaret skjuler kortet og viser faerdig-kortet, uanset serverens taelling", () => {
  const serverOpen = { completed_count: 1, total_count: 4, steps: [
    { key: "first_bid_placed", done: false },
    { key: "first_training_run", done: false },
    { key: "first_squad_selected", done: true },
    { key: "board_plan_set", done: true },
  ] };
  const state = buildFirstDaySteps({ serverSteps: serverOpen.steps, juniorCount: 6, trainingPlanChosen: true });
  assert.equal(state.completed, 4);
  const view = firstDayVisibility({ progress: serverOpen, dismissed: false, state });
  assert.deepEqual(view, { candidate: true, showCard: false, showCompletion: true });
});

test("synlighed: ukendte kilder holder kortet aabent og viser aldrig faerdig-kortet", () => {
  const view = firstDayVisibility({ progress: SERVER_OLD_ALL_DONE, dismissed: false, state: null });
  assert.deepEqual(view, { candidate: true, showCard: true, showCompletion: false });
});

test("synlighed: lukket, etableret eller et svar uden trin giver hverken kort eller faerdig-kort", () => {
  const done = buildFirstDaySteps({ serverSteps: SERVER_OLD_ALL_DONE.steps, juniorCount: 6, trainingPlanChosen: true });
  const open = buildFirstDaySteps({ serverSteps: SERVER_NONE, juniorCount: 0, trainingPlanChosen: false });
  for (const state of [done, open, null]) {
    assert.deepEqual(
      firstDayVisibility({ progress: SERVER_OLD_ALL_DONE, dismissed: true, state }),
      { candidate: false, showCard: false, showCompletion: false },
    );
  }
  // Playwright-standardmocken svarer uden total_count: intet kort, som foer.
  assert.equal(isFirstDayCandidate({ steps: [] } as never, false), false);
  assert.equal(isFirstDayCandidate(null, false), false);
  assert.equal(isFirstDayCandidate({ total_count: 0 }, false), false);
  assert.equal(isFirstDayCandidate({ total_count: 4 }, false), true);
});

test("DashboardPage afgoer kortet og faerdig-kortet med firstDayVisibility, ikke serverens taelling", () => {
  assert.match(dashboardSource, /\{firstDayView\.showCard && \(/);
  assert.match(dashboardSource, /\{firstDayView\.showCompletion && !completionDismissed && \(/);
  assert.match(dashboardSource, /const onboardingIncomplete = firstDayView\.showCard;/);
  assert.match(dashboardSource, /\(!onboardingCandidate \|\| firstDay\.settled\)/, "foerste visning venter paa kortets kilder");
  // Kun analytics-eventet laeser stadig serverens taelling (funnel-tidsserien).
  const countReads = dashboardSource.match(/completed_count/g) ?? [];
  assert.equal(countReads.length, 3, "completed_count laeses kun i onboarding_completed-effekten");
  assert.match(dashboardSource, /logFirstEvent\("onboarding_completed"/);
});

test("Junior team-antallet laeses fra /api/youth-squads; et uventet svar er ukendt", () => {
  assert.equal(juniorCountFromPayload({ squads: { junior: { riderIds: ["a", "b", ""] }, u23: { riderIds: ["c"] } } }), 2);
  assert.equal(juniorCountFromPayload({ squads: { junior: { riderIds: [] } } }), 0);
  assert.equal(juniorCountFromPayload({ error: "youth_squad_pages_disabled" }), null);
  assert.equal(juniorCountFromPayload(null), null);
  assert.equal(youthRidersMissing(null), 6);
  assert.equal(youthRidersMissing(2), 4);
  assert.equal(youthRidersMissing(8), 0);
});

test("kortet har praecis een gold primary, den sidder paa ungdomstrinnet og viger for dashboardets guld", () => {
  const primaries = cardSource.match(/"primary"/g) ?? [];
  assert.equal(primaries.length, 1);
  const youthBranch = cardSource.slice(cardSource.indexOf('step.key === "youth_signed" && !step.done'));
  assert.match(youthBranch.slice(0, 600), /variant:\s*primary \? "primary" : "secondary"/);
  assert.match(cardSource, /function OnboardingProgressCard\(\{ progress, firstDay, onDismiss, primary = true \}\)/);
  assert.match(dashboardSource, /<OnboardingProgressCard[^>]*primary=\{!onboardingGoldTaken\}/);
});

test("ukendt antal juniorer giver intet tal paa knappen", () => {
  const youthBranch = cardSource.slice(cardSource.indexOf('step.key === "youth_signed" && !step.done'));
  assert.match(youthBranch.slice(0, 900), /juniorCount == null\s*\?\s*t\("onboardingProgress\.ctasDone\.youth_signed"\)/);
});

test("en delvist gemt plan taeller som valgt, kun nul gemte er en fejl", () => {
  assert.match(cardSource, /if \(!result\.ok && !\(result\.applied > 0\)\)/);
});

test("STEP_TARGETS daekker netop de fire trin, og tour-tabellen bruger de samme noegler", () => {
  const block = cardSource.match(/const STEP_TARGETS = \{([\s\S]*?)\};/);
  assert.ok(block, "STEP_TARGETS skal staa som objekt-literal (vagten i handheldCopyGuards laeser den)");
  const keys = [...block[1].matchAll(/(\w+):\s*"/g)].map((m) => m[1]);
  assert.deepEqual(keys, [...FIRST_DAY_STEP_KEYS]);
  for (const key of Object.keys(TOUR_PAGE_BY_STEP)) {
    assert.ok((FIRST_DAY_STEP_KEYS as readonly string[]).includes(key), `tour-trin ${key} findes ikke i kortet`);
  }
  assert.equal("youth_signed" in TOUR_PAGE_BY_STEP, false, "Akademiet mounter ingen tour");
  assert.doesNotMatch(cardSource, /first_bid_placed|first_training_run|runToday/, "de gamle dag-1-trin er vaek");
});

test("alle noegler kortet bruger findes paa engelsk og dansk", () => {
  for (const lang of ["en", "da"]) {
    const block = locale(lang);
    for (const key of FIRST_DAY_STEP_KEYS) {
      assert.ok(block.steps[key], `${lang}: steps.${key}`);
      assert.ok(block.ctasDone[key], `${lang}: ctasDone.${key}`);
    }
    for (const key of ["youth_signed", "training_plan_chosen", "first_squad_selected", "board_plan_set_auto"]) {
      assert.ok(block.hints[key], `${lang}: hints.${key}`);
    }
    for (const key of ["youth_signed", "training_plan_chosen", "training_plan_chosen_link", "first_squad_selected", "board_plan_set"]) {
      assert.ok(block.ctas[key], `${lang}: ctas.${key}`);
    }
    for (const key of ["title", "count", "countShort", "doneSr", "planError", "tour", "dismissAria"]) {
      assert.ok(block[key], `${lang}: ${key}`);
    }
    assert.match(block.ctas.youth_signed, /\{count, plural,/, `${lang}: knappen siger hvor mange der mangler`);
    assert.doesNotMatch(JSON.stringify(block), /—/, `${lang}: ingen em-dash`);
  }
});
