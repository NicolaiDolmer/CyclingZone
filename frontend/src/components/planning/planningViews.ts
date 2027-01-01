// #8419 · Den samlede planlaegningsside (ejerens beslutninger 26/11): sidens visninger og de smaa regler
// bag dem, som ren logik uden DOM, saa de kan testes med `node --test`.
//   - Sidehovedets ene vaelger: Uge · Saeson · Maaned (punkt 1). Uge er standard.
//   - Loebets faner: Trup · Taktik · Formtop · Startlister (punkt 6).
//   - Match pr. etape i et etapeloeb (punkt 7): "Hele loebet" eller én etape.
//   - "Fordel ryttere" kun paa dage med mere end ét loeb (punkt 4), og dagens nummer i den gamle dags-tavle.
//   - #8811: et skift vaek fra Saeson eller dags-tavlen med en ugemt kladde spoerger foerst.
import { v6StageOpenForTactics } from "../race/v6/racePageV6Model.ts";
import { WORKBENCH_VIEWS, isRacePast, overlappingRaces, type WorkbenchView, type SeasonRace } from "../../lib/planningWorkbench.ts";

export const PLANNING_MODES = ["week", "season", "month"] as const;
export type PlanningMode = (typeof PLANNING_MODES)[number];

export function isPlanningMode(value: unknown): value is PlanningMode {
  return typeof value === "string" && (PLANNING_MODES as readonly string[]).includes(value);
}

/** Visningen i adressen (?mode=); alt ukendt er Uge. */
export function planningModeFrom(value: string | null | undefined): PlanningMode {
  return isPlanningMode(value) ? value : "week";
}

export const PLANNING_VIEWS = [...WORKBENCH_VIEWS, "startlists"] as const;
export type PlanningView = WorkbenchView | "startlists";

export function isPlanningView(value: unknown): value is PlanningView {
  return typeof value === "string" && (PLANNING_VIEWS as readonly string[]).includes(value);
}

// ── Ugemte kladder ved skift af visning (#8811, Codex P1 paa #8790) ─────────

/**
 * Den flade der staar fremme, naar Uge ikke vises, og som kan have sin egen ugemte kladde: Saeson
 * (udtagelsesmatrixen) eller dags-tavlen ("Fordel ryttere"). Maaned har ingen kladde. Uge er altid
 * monteret (skjult), saa et ugemt loeb overlever ethvert skift og aldrig spoerges om her.
 */
export type EmbeddedSurface = "season" | "distribute" | null;

export function embeddedSurface(mode: PlanningMode, distributing: boolean): EmbeddedSurface {
  if (distributing) return "distribute";
  return mode === "season" ? "season" : null;
}

/**
 * Et skift fra Saeson eller dags-tavlen til en anden visning afmonterer fladen, og dens ugemte kladde
 * forsvinder med den. Svaret er noeglen (races-navnerummet) til det spoergsmaal spilleren skal bekraefte
 * foerst, eller null, naar skiftet kan ske straks. Samme spoergsmaal som fladerne selv stiller.
 */
export function leaveConfirmKey(
  from: EmbeddedSurface,
  to: EmbeddedSurface,
  dirty: { season: boolean; board: boolean },
): "matrix.leaveUnsaved" | "racehub.leaveUnsaved" | null {
  if (from === to) return null;
  if (from === "season" && dirty.season) return "matrix.leaveUnsaved";
  if (from === "distribute" && dirty.board) return "racehub.leaveUnsaved";
  return null;
}

/** Det, adressen afgoer paa planlaegningssiden: fladen, dags-tavlens dag og omfang, og loebet i Uge. */
export interface PlanningPlace {
  surface: EmbeddedSurface;
  day: number | null;
  scope: string;
  raceId: string | null;
  /** Vises Uge (og dermed mobil-arket)? Uden feltet: Uge, naar ingen anden flade staar fremme (Maaned har ingen). */
  week?: boolean;
}

/**
 * Et nyt trin paa selve siden (et link, eller browserens tilbage og frem): hvilket spoergsmaal skal spilleren
 * svare paa foerst? Kun naar en kladde gaar tabt, eller spilleren gaar fra Uge til dags-tavlen med noget ugemt.
 * Tilbage fra dags-tavlen til samme loeb spoerger ikke om loebet: det staar stadig i Uge (#9504).
 */
export function moveConfirmKey(
  from: PlanningPlace,
  to: PlanningPlace,
  dirty: { season: boolean; board: boolean; race: boolean; draft: boolean; sheet?: boolean },
): "matrix.leaveUnsaved" | "racehub.leaveUnsaved" | null {
  const key = leaveConfirmKey(from.surface, to.surface, dirty);
  if (key) return key;
  // `sheet`: paa telefonen staar loebet i et ark, der kun findes i Uge. Forlades Uge, lukker arket, og en
  // taktik-kladde forsvinder (en trup-kladde huskes og saettes ind igen), ogsaa med samme loeb (#9504).
  const isWeek = (p: PlanningPlace) => p.week ?? p.surface === null;
  if (dirty.sheet && isWeek(from) && !isWeek(to)) return "racehub.leaveUnsaved";
  const otherBoard = from.surface === "distribute" && to.surface === "distribute" && (from.day !== to.day || from.scope !== to.scope);
  const toBoard = from.surface === null && to.surface === "distribute";
  const lost = (otherBoard && dirty.board) || (toBoard && (dirty.race || dirty.draft)) || (from.raceId !== to.raceId && dirty.race);
  return lost ? "racehub.leaveUnsaved" : null;
}

/** Adressen for en visning: ?mode= (Uge er standard) uden dags-tavlens og den gamle saesonvisnings parametre. */
export function paramsForMode(prev: URLSearchParams, next: PlanningMode): URLSearchParams {
  const p = new URLSearchParams(prev);
  if (next === "week") p.delete("mode");
  else p.set("mode", next);
  for (const key of ["day", "returnView", "scope", "pool", "season", "view", "lens"]) p.delete(key);
  return p;
}

// ── Telefonens ene vaelger (#8419, ejer 23/12): Loeb · Liste · Uge · Saeson · Maaned ──────────

/** De tre visninger, Uge bestaar af paa telefonen: ét loeb paa siden, loebslisten eller ugeoversigten. */
const PHONE_WEEK_VIEWS = ["race", "list", "week"] as const;
export type PhoneWeekView = (typeof PHONE_WEEK_VIEWS)[number];
export const PHONE_VIEWS = [...PHONE_WEEK_VIEWS, "season", "month"] as const;
export type PhoneView = (typeof PHONE_VIEWS)[number];

const isPhoneWeekView = (value: unknown): value is PhoneWeekView => (PHONE_WEEK_VIEWS as readonly unknown[]).includes(value);
/** Den huskede visning paa enheden; alt ukendt er Loeb. */
export function phoneViewOf(value: unknown): PhoneView {
  return (PHONE_VIEWS as readonly unknown[]).includes(value) ? (value as PhoneView) : "race";
}

/**
 * Visningen paa telefonen. Adressen bestemmer (?mode= og ?show=), saa et link og en genindlaesning lander rigtigt.
 * Peger adressen paa et loeb uden ?show=, vises loebet. En adresse uden noget af det aabner den huskede visning.
 */
export function phoneViewFrom(params: URLSearchParams, remembered: PhoneView): PhoneView {
  if (params.has("mode") || params.has("day")) {
    const mode = planningModeFrom(params.get("mode"));
    if (mode !== "week") return mode;
  }
  const show = params.get("show");
  if (isPhoneWeekView(show)) return show;
  return params.has("race") || params.has("day") || params.has("mode") ? "race" : remembered;
}

/**
 * Den visning, adressen faktisk viser. Paa telefonen (`remembered` er sat) kan det vaere en husket Saeson eller Maaned,
 * foer adressen siger det; vagten for ugemt arbejde skal se det samme som spilleren.
 */
export function shownMode(params: URLSearchParams, remembered: PhoneView | null): PlanningMode {
  const view = remembered === null ? null : phoneViewFrom(params, remembered);
  return view === "season" || view === "month" ? view : planningModeFrom(params.get("mode"));
}

/** Er adressen dags-tavlen? ?day=N, eller ?day=auto, hvor serveren vaelger dagen (naar loebsdagenes datoer ikke kendes). */
export function showsDayBoard(params: URLSearchParams): boolean {
  const day = params.get("day");
  return day === "auto" || Number.isFinite(Number.parseInt(day ?? "", 10));
}

/** Det sted, adressen viser. `raceIdOf` finder loebet: det valgte, hvis det findes, ellers sidens eget valg. */
export function planningPlaceFrom(
  params: URLSearchParams,
  remembered: PhoneView | null,
  raceIdOf: (asked: string | null) => string | null,
): PlanningPlace {
  const day = Number.parseInt(params.get("day") ?? "", 10);
  const distributing = showsDayBoard(params);
  const mode = shownMode(params, remembered);
  return {
    surface: embeddedSurface(mode, distributing),
    day: Number.isFinite(day) ? day : null,
    scope: params.get("scope") ?? "mine",
    raceId: raceIdOf(params.get("race")),
    week: mode === "week" && !distributing,
  };
}

/** Adressen for en visning paa telefonen. */
export function paramsForPhoneView(prev: URLSearchParams, next: PhoneView): URLSearchParams {
  if (next === "season" || next === "month") return paramsForMode(prev, next);
  const p = paramsForMode(prev, "week");
  p.set("show", next);
  return p;
}

/** Match-vaelgeren: hele loebet eller en etape (0-baseret indeks i etape-profilerne). */
export type MatchScope = "race" | number;

/**
 * Etapen (0-baseret), Taktik aabner paa: den foerste, der stadig kan faa taktik, som paa loebssiden. Er
 * ingen aaben, den naeste ukoerte, ellers den sidste.
 */
export function tacticsStartIndex({ total, stagesCompleted, raceFinished, schedule = [], nowMs }: {
  total: number;
  stagesCompleted: number;
  raceFinished: boolean;
  schedule?: Parameters<typeof v6StageOpenForTactics>[0]["schedule"];
  nowMs: number;
}): number {
  for (let stage = stagesCompleted + 1; stage <= total; stage += 1) {
    if (v6StageOpenForTactics({ stage, stagesCompleted, totalStages: total, raceFinished, schedule, nowMs })) return stage - 1;
  }
  return Math.max(0, Math.min(stagesCompleted, total - 1));
}

/**
 * Raekkernes Match for det valgte omfang. Hele loebet er serverens tal; en etape er rytterens
 * etape-match fra samme svar (stageSuitability). Mangler etapens tal, staar Match tom (aldrig gaettet).
 */
export function matchForScope(
  raceMatch: number | null,
  stageSuitability: Array<number | null> | null | undefined,
  scope: MatchScope,
): number | null {
  if (scope === "race") return raceMatch;
  const value = stageSuitability?.[scope];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function dayNumber(date: string): number {
  return Math.round(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
}

/**
 * Dagens nummer i den gamle dags-tavle (GET /api/races/distribution?day=N): kalenderdage fra saesonens
 * foerste dag, 1-baseret. Saesonens foerste dag er den tidligste dato i loebsdag-til-dato-tabellen, som
 * daekker alle puljers etaper (samme akse som serverens seasonDayAxis).
 */
export function boardDayFor(date: string, dates: Map<number, string>): number | null {
  const all = [...dates.values()].filter(Boolean).sort();
  if (!all.length || !date) return null;
  const n = dayNumber(date) - dayNumber(all[0]) + 1;
  return Number.isFinite(n) && n >= 1 ? n : null;
}

/** Loeb holdet koerer paa en kalenderdato (afmeldte og afsluttede tael ikke). */
export function racesOnDate(
  date: string,
  races: SeasonRace[],
  dates: Map<number, string>,
  withdrawn: Set<string>,
): SeasonRace[] {
  return races.filter((race) => {
    if (withdrawn.has(race.id) || isRacePast(race)) return false;
    const start = dates.get(race.gameDayStart);
    const end = dates.get(race.gameDayEnd) ?? start;
    return !!start && !!end && start <= date && date <= end;
  });
}

/** "Fordel ryttere" staar kun paa en dag med mere end ét loeb (ejer 26/11, punkt 4). */
export function canDistributeOn(date: string, races: SeasonRace[], dates: Map<number, string>, withdrawn: Set<string>): boolean {
  return racesOnDate(date, races, dates, withdrawn).length > 1;
}

/**
 * "Fordel ryttere" ved det valgte loeb (#8419): den foerste dato fra i dag, hvor loebet deler loebsdag med et andet
 * loeb, holdet koerer. null = intet at fordele: loebet er afsluttet eller meldt fra, dagene er forbi, eller begge
 * trupper er laast (et loeb, der er gaaet i gang, er laast).
 */
export function firstSharedDate(
  race: SeasonRace,
  races: SeasonRace[],
  dates: Map<number, string>,
  withdrawn: Set<string>,
  today: string,
): string | null {
  if (isRacePast(race) || withdrawn.has(race.id)) return null;
  const shared: string[] = [];
  for (const other of overlappingRaces(race, races, withdrawn)) {
    if (race.lineupLocked && other.lineupLocked) continue;
    const end = Math.min(race.gameDayEnd, other.gameDayEnd);
    for (let day = Math.max(race.gameDayStart, other.gameDayStart); day <= end; day += 1) {
      const date = dates.get(day);
      if (date && date >= today) shared.push(date);
    }
  }
  return shared.sort()[0] ?? null;
}

// ── Startlister (punkt 6) ──────────────────────────────────────────────────

export interface StartRider {
  id: string;
  firstname?: string | null;
  lastname?: string | null;
  nationality_code?: string | null;
}
export interface StartTeam {
  team: { id: string; name?: string | null };
  riders: StartRider[];
}
export interface StartColumn {
  id: string;
  visible?: boolean;
  opensInDays?: number | null;
  teamCount?: number;
  teams?: StartTeam[];
}

/** Loebets egen kolonne i dags-tavlens svar (null = loebet staar ikke paa dagen i holdets pulje). */
export function startColumnFor(body: { columns?: StartColumn[] } | null | undefined, raceId: string): StartColumn | null {
  return (body?.columns ?? []).find((c) => String(c.id) === String(raceId)) ?? null;
}

