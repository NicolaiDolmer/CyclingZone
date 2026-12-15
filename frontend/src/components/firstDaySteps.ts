// #8939 (ejervalg A 15/12, Refs #8084): trinene i dashboardkortet "Your first day".
//
// Ren logik uden React og uden netvaerk, saa trin-reglerne kan testes med node --test.
// useFirstDayProgress (OnboardingProgressCard.jsx) henter kilderne og kalder
// buildFirstDaySteps; DashboardPage afgoer kortets synlighed med firstDayVisibility
// ud fra samme trin. Intet trin opfinder data, og et ukendt svar er aldrig "faerdig".
//
// Kilderne er alle eksisterende backend-svar (ingen backend-aendring):
//   1. youth_signed         GET /api/youth-squads: antal ryttere paa Junior team.
//   2. training_plan_chosen GET /api/training/me: holdets egne planer. De skrives kun
//                           af managerens egne handlinger (fokus pr. rytter, hele
//                           truppen, program, gruppe, ugerytme). Assistentens aftenkoersel
//                           skriver ingen plan, og trinnet laeser bevidst IKKE serverens
//                           first_training_run (en koert traeningsdag er ikke et valg af plan).
//   3. first_squad_selected GET /api/me/onboarding-progress: manuel udtagelse til et loeb.
//   4. board_plan_set       GET /api/me/onboarding-progress: managerens egen plan med
//                           bestyrelsen (auto_set = bestyrelsen satte den efter fristen).

export const FIRST_DAY_STEP_KEYS = [
  "youth_signed",
  "training_plan_chosen",
  "first_squad_selected",
  "board_plan_set",
] as const;

export type FirstDayStepKey = (typeof FIRST_DAY_STEP_KEYS)[number];

/**
 * Ryttere et Junior team skal have for at kunne stille op i et ungdomsloeb.
 * Samme startregel som serverens MIN_RACE_ENTRIES (backend/lib/raceAutopick.js),
 * og tallet staar i kortets tekst, saa det er en offentlig spilregel.
 */
export const YOUTH_RIDERS_TARGET = 6;

export interface FirstDayStep {
  key: FirstDayStepKey;
  done: boolean;
  /** Kun board_plan_set: bestyrelsen har sat planen uden managerens underskrift. */
  autoSet?: boolean;
}

export interface FirstDayState {
  steps: FirstDayStep[];
  completed: number;
  total: number;
  /** Foerste trin der ikke er klaret, ellers null. */
  nextKey: FirstDayStepKey | null;
}

interface ServerStep {
  key?: unknown;
  done?: unknown;
  auto_set?: unknown;
}

interface TrainingSnapshot {
  loading?: boolean;
  plans?: Record<string, unknown> | null;
  weekPlan?: unknown;
  riderWeekPlans?: Record<string, unknown> | null;
}

function hasEntries(value: Record<string, unknown> | null | undefined): boolean {
  return Boolean(value) && typeof value === "object" && Object.keys(value as object).length > 0;
}

/**
 * Har manageren selv valgt en traeningsplan? null = ved det ikke endnu (indlaeser).
 * En plan for mindst een rytter, en ugerytme for holdet eller en rytters egen uge
 * taeller; alle tre skrives kun af managerens egne handlinger.
 */
export function hasChosenTrainingPlan(training: TrainingSnapshot | null | undefined): boolean | null {
  if (!training || training.loading) return null;
  return hasEntries(training.plans) || training.weekPlan != null || hasEntries(training.riderWeekPlans);
}

/** Antal ryttere paa Junior team i svaret fra GET /api/youth-squads, eller null ved et uventet svar. */
export function juniorCountFromPayload(payload: unknown): number | null {
  const ids = (payload as { squads?: { junior?: { riderIds?: unknown } } } | null)?.squads?.junior?.riderIds;
  return Array.isArray(ids) ? ids.filter((id) => typeof id === "string" && id.length > 0).length : null;
}

/** Hvor mange ungdomsryttere mangler der? Ukendt antal = hele maalet. */
export function youthRidersMissing(juniorCount: number | null | undefined): number {
  const count = Number.isFinite(juniorCount) ? Math.max(0, Number(juniorCount)) : 0;
  return Math.max(0, YOUTH_RIDERS_TARGET - count);
}

function serverStep(steps: readonly ServerStep[] | null | undefined, key: string): ServerStep | null {
  return (steps ?? []).find((step) => step?.key === key) ?? null;
}

/**
 * De fire trin i fast raekkefoelge (ejer 15/12). `juniorCount` og
 * `trainingPlanChosen` er null, mens svaret mangler; saa staar trinnet aabent.
 */
export function buildFirstDaySteps({
  serverSteps,
  juniorCount,
  trainingPlanChosen,
}: {
  serverSteps: readonly ServerStep[] | null | undefined;
  juniorCount: number | null | undefined;
  trainingPlanChosen: boolean | null | undefined;
}): FirstDayState {
  const board = serverStep(serverSteps, "board_plan_set");
  const boardDone = board?.done === true;
  const steps: FirstDayStep[] = [
    { key: "youth_signed", done: Number.isFinite(juniorCount) && Number(juniorCount) >= YOUTH_RIDERS_TARGET },
    { key: "training_plan_chosen", done: trainingPlanChosen === true },
    { key: "first_squad_selected", done: serverStep(serverSteps, "first_squad_selected")?.done === true },
    { key: "board_plan_set", done: boardDone, autoSet: !boardDone && board?.auto_set === true },
  ];
  const completed = steps.filter((step) => step.done).length;
  return {
    steps,
    completed,
    total: steps.length,
    nextKey: steps.find((step) => !step.done)?.key ?? null,
  };
}

interface ServerProgress {
  total_count?: unknown;
}

export interface FirstDayVisibility {
  /** Kortet er relevant for holdet: serveren har svaret med trin, og det er ikke lukket. */
  candidate: boolean;
  /** "Your first day" staar paa dashboardet (og faar skaermen for sig selv). */
  showCard: boolean;
  /** Alle fire trin er klaret: faerdig-kortet staar i stedet. */
  showCompletion: boolean;
}

/**
 * Er kortet relevant for holdet? Serveren har svaret med trin, kortet er ikke lukket
 * (lokalt eller paa serveren), og holdet er ikke etableret (indgaar i `dismissed`).
 * Kun da hentes kortets kilder.
 */
export function isFirstDayCandidate(progress: ServerProgress | null | undefined, dismissed: boolean): boolean {
  return !dismissed && Boolean(progress) && Number(progress?.total_count) > 0;
}

/**
 * Hvornaar staar kortet paa dashboardet? Samme fire trin som kortet selv viser
 * (buildFirstDaySteps), aldrig serverens gamle trin-taelling, saa et hold med et
 * aabent ungdomstrin ser kortet, og kortet aldrig staar paa 4/4.
 *
 * - `dismissed`: lukket lokalt eller paa serveren, eller holdet er etableret.
 * - Et serversvar uden trin (`total_count` mangler eller er 0) giver intet kort.
 * - `state` null = kilderne er ikke hentet endnu. Saa staar kortet med aabne trin,
 *   og faerdig-kortet vises aldrig paa et ukendt svar.
 */
export function firstDayVisibility({
  progress,
  dismissed,
  state,
}: {
  progress: ServerProgress | null | undefined;
  dismissed: boolean;
  state: FirstDayState | null;
}): FirstDayVisibility {
  const candidate = isFirstDayCandidate(progress, dismissed);
  const complete = state !== null && state.total > 0 && state.completed === state.total;
  return {
    candidate,
    showCard: candidate && !complete,
    showCompletion: candidate && complete,
  };
}
