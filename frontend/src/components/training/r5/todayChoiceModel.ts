// #9173 og #8026 · Et tryk på I dag for en rytter med eget program (ejer 16/12: "gælder kun i dag").
// Ren model: ingen React, ingen i18n, ingen I/O, så node --test kan køre den.
//
// "Med program" er en rytter med sin egen række i ugeplanen: ugeprogram, gruppe, ugeblokke, rotation
// eller den gamle ugerytme. Hans tryk gemmes som dagens valg (samme rækker som "Kun denne dag", #8592)
// og aldrig som hans faste valg, for det taber til programmet. Serveren holder rede på det, et tryk ikke
// nævner. Situationerne: docs/audits/9173-i-dag-vinder-i-dag-dommer-scenarier.md.
import {
  effortOf, effortOfIntensity, effortOfLevel, INJURED, isRestSession, levelOfEffort, PENDING, PROGRAM_CHOICE, RECOVERY_CHOICE, showsInjuryRisk, SLOTS, STAGE,
  writeForEffort, writeForLevel, type Effort, type EffortLevel, type Field,
} from "./todayR5Model.ts";
import { rotationFieldSession, type RotationFields } from "./dayPickerModel.ts";
import { outcomeLineKey, type TodayOverride } from "./dayOverrideModel.ts";
import { programSessionToday, type ProgramWeekDays } from "../../../lib/trainingPrograms.ts";
import { DAY_TYPES_WITHOUT_SESSION, dayTypeForProgram, RECOVERY_FOCUS, sessionForProgram } from "../../../lib/trainingDayTypes.js";

/** Dagens valg: passet (null = programmets egne pas) og niveauet (uden = passets eget). */
export type TodayChoice = { session: string | null; effort?: EffortLevel; trainingBeforeRest?: string; beatsRule?: boolean };
export type TodayChoices = ReadonlyMap<string, TodayChoice>;
/** En række i serverens svar (`overrides`). */
export type ChoiceRow = TodayChoice & { riderId: string; date: string };
/** Hvad ét tryk sender. Det, trykket ikke nævner, står. */
export type TodayWrite = { session: string; effort?: EffortLevel | null } | { levelOnly: true; effort: EffortLevel };
/**
 * Hvad der skete med valget (prognosen). `limited`: grænsen tog også noget, oven i det nævnte;
 * `limitSlots` er grænsens egne pas i de felter, den tog.
 */
export type Taken = Omit<TodayOverride, "session" | "effort">;
export type ForecastChoice = TodayOverride;

type Focus = { storedFocus: string | null | undefined; assistantFocus: string | null | undefined };
/**
 * Rytterens dag, som et niveau sættes på: dagens valg og programmets egne pas i dag. `rotationWaits`: hans rotation
 * venter på dagens valg, så serveren sender ikke dens pas, men de er der, og et niveau kan sættes på dem.
 */
export type RiderDay = Focus & { choice: TodayChoice | null; programSessions: readonly (string | null)[]; rotationWaits?: boolean };

/** Serveren tager højst så mange ryttere ad gangen (DAY_OVERRIDE_MAX_RIDERS). */
export const MAX_RIDERS_PER_WRITE = 60;

const plainChoice = ({ session, effort, trainingBeforeRest, beatsRule }: TodayChoice): TodayChoice => ({
  session: session ?? null, ...(effort ? { effort } : {}), ...(trainingBeforeRest ? { trainingBeforeRest } : {}), ...(beatsRule ? { beatsRule: true } : {}),
});
const isLocked = (field: Field) => field === STAGE || field === PENDING || field === INJURED;
/** Et pas, et niveau kan sættes på: ikke hvile og ikke et felt, et løb eller en skade har. */
const trainable = (session: string | null | undefined): string | null => (session && !isRestSession(session) && !isLocked(session) ? session : null);

/** Har rytteren sit eget program? Hans egen række i ugeplanen (også som følger af en gruppe) eller en rotation. */
export function onOwnProgram(weekDays: unknown, forecast: { rotationSlots?: unknown; nextRotationIndex?: unknown } | null | undefined): boolean {
  return weekDays != null || forecast?.rotationSlots != null;
}

// --- Dagens valg ----------------------------------------------------------------

/** Serverens rækker som dagens valg pr. rytter; andre datoer hører til dagsvælgeren. */
export function choicesOn(rows: readonly ChoiceRow[] | null | undefined, date: string): Map<string, TodayChoice> {
  return new Map((rows ?? []).filter((row) => row.date === date).map((row) => [row.riderId, plainChoice(row)]));
}

export function withSavedChoices(choices: TodayChoices, rows: readonly ChoiceRow[], date: string): Map<string, TodayChoice> {
  return new Map([...choices, ...choicesOn(rows, date)]);
}

export function withoutChoices(choices: TodayChoices, riderIds: readonly string[]): Map<string, TodayChoice> {
  const gone = new Set(riderIds);
  return new Map([...choices].filter(([id]) => !gone.has(id)));
}

/** Rytterens valg for i dag. De hentede valg er nyere end prognosen; er de ikke hentet, bruges prognosens. */
export function choiceToday(choices: TodayChoices | null | undefined, riderId: string, forecast: ForecastChoice | null | undefined): TodayChoice | null {
  if (choices) return choices.get(riderId) ?? null;
  return forecast ? plainChoice(forecast) : null;
}

/** Det, der skete med netop dette valg. null, når prognosen er regnet på et andet valg end det, der gælder nu. */
export function takenToday(choice: TodayChoice | null, forecast: ForecastChoice | null | undefined): Taken | null {
  if (!choice || !forecast?.outcome) return null;
  const same = (forecast.session ?? null) === choice.session && (forecast.effort ?? null) === (choice.effort ?? null)
    && !!forecast.beatsRule === !!choice.beatsRule;
  if (!same) return null;
  return {
    outcome: forecast.outcome, some: forecast.some === true,
    ...(forecast.limited ? { limited: true } : {}), ...(forecast.beatsRule ? { beatsRule: true } : {}),
    ...(forecast.limitSlots ? { limitSlots: forecast.limitSlots } : {}),
  };
}

/** Linjerne om det, der tog valget (løb, skade, grænsen), eller at det går forud for grænsen. */
export function lineKeysOf(taken: Taken | null): string[] {
  const line = outcomeLineKey(taken);
  if (!line) return [];
  return taken?.limited ? [line, `dayOverride.outcome.fatigue_rule${taken.some ? "Some" : ""}`] : [line];
}

/** "Gemt" vises kun, når valget gælder mindst ét af dagens pas (F4). */
export function showsAsSaved(taken: Taken | null): boolean {
  return !taken?.outcome || taken.outcome === "trained" || taken.some === true;
}

// --- Sådan ser dagen ud ------------------------------------------------------------

/** Træningsvælgerens værdi: dagens træning, eller "program" når passene er programmets egne. */
export function pickerChoiceOf(choice: TodayChoice | null): string {
  if (!choice?.session) return PROGRAM_CHOICE;
  return choice.session === "rest" ? choice.trainingBeforeRest ?? "rest" : choice.session;
}

/** Den trykkede indsats: dagens niveau, ellers passets eget. null = intet valgt i dag. */
export function effortOfChoice(choice: TodayChoice | null): Effort | null {
  if (!choice) return null;
  if (isRestSession(choice.session)) return "rest";
  return effortOfLevel(choice.effort) ?? effortOf(choice.session);
}

type RiskNow = { risk?: number | null; risk_hard?: number | null };
type LimitSlots = TodayOverride["limitSlots"];
/** Prognosen for i dag: valget og det, der skete med det, eller (uden et valg) grænsens egne pas i de felter, den tager. */
type ForecastToday = { dateOverride?: ForecastChoice | null; limitSlots?: LimitSlots } | null | undefined;

/** Grænsens egne pas i de felter, den tager i dag, af dagens valg eller af planen. null = ingen, eller prognosen er regnet på et andet valg. */
export function limitToday(choice: TodayChoice | null, forecast: ForecastToday): LimitSlots | null {
  return (choice ? takenToday(choice, forecast?.dateOverride)?.limitSlots : forecast?.limitSlots) ?? null;
}

/** Hvor mange af dagens felter der trænes hårdt. Et felt, grænsen tager, gør ikke. */
export function hardFields(efforts: readonly (Effort | null)[], limitSlots: LimitSlots | null = null): number {
  return efforts.filter((effort, slot) => showsInjuryRisk(effort) && !limitSlots?.[slot]).length;
}

/** Dagens skaderisiko: kun hård træning har en, og den er gennemsnittet af de fem felter (motorens regel). null = ingen. */
export function riskToday(cond: RiskNow, hard: number): number | null {
  const risk = cond.risk_hard ?? cond.risk;
  return hard > 0 && typeof risk === "number" ? risk * (hard / SLOTS) : null;
}

/** Det, assistenten ser på: dagens risiko som i rytterens række. Uden et valg i dag og uden grænsen er den det faste valgs. */
export function conditionToday<T extends RiskNow>(cond: T, choice: TodayChoice | null, forecast: ForecastToday): T {
  const limited = limitToday(choice, forecast);
  if (!choice && !limited) return cond;
  const free = SLOTS - Object.keys(limited ?? {}).length;
  if (!choice) return { ...cond, risk: riskToday({ risk: cond.risk }, free) };
  return { ...cond, risk: riskToday(cond, showsInjuryRisk(effortOfChoice(choice)) ? free : 0) };
}

/** Dagens fem pas med valget: et løb, et ventende løb og en skade står altid, og et pas, grænsen tog, viser grænsens. */
export function chosenFields(choice: TodayChoice, fields: readonly Field[], taken: Taken | null = null): Field[] {
  return fields.map((field, slot) => (isLocked(field) ? field : taken?.limitSlots?.[slot]?.session ?? choice.session ?? field));
}

/** Indsatsen i et pas, grænsen tog; null = den tog det ikke. */
export function limitedEffort(taken: Taken | null, slot: number): Effort | null {
  return effortOfIntensity(taken?.limitSlots?.[slot]?.intensity);
}

/** Niveauet, de valgte pas kører på; null = passets eget. */
export function chosenLevel(choice: TodayChoice): Effort | null {
  return effortOfLevel(choice.effort);
}

/** Passet, når alle dagens frie pas er ens; ellers null (så siger vælgeren kun "Program"). */
export function sameSession(fields: readonly Field[]): string | null {
  const free = new Set(fields.filter((field) => field !== null && !isLocked(field)));
  return free.size === 1 ? [...free][0] : null;
}

/**
 * Den gamle ugerytme har kun en indsats pr. ugedag. Passet er rytterens seneste træning, ellers
 * assistentens, på dagens niveau (samme stige som motoren, ID-13). null = dagen har sit eget pas.
 */
export function rhythmDay(entry: { session?: unknown; intensity?: unknown } | null | undefined, focus: Focus): { session: string | null; effort: Effort } | null {
  const effort = !entry || entry.session ? null : effortOfIntensity(entry.intensity);
  if (!effort) return null;
  if (effort === "rest") return { session: entry?.intensity as string, effort };
  return { session: trainable(focus.storedFocus) ?? trainable(focus.assistantFocus), effort };
}

/** Passet i en gemt eller trænet dag: hvile og aktiv restitution er deres dagtype, for den gemte træning er kun husket. */
export function sessionOfPlan(plan: { focus?: unknown; intensity?: unknown } | null | undefined): string | null {
  const day: string = dayTypeForProgram(plan);
  return (DAY_TYPES_WITHOUT_SESSION as readonly string[]).includes(day) ? day : sessionForProgram(plan);
}

/** Dagen som { focus, intensity } (rytterkortets ord, kvitteringen og valgpanelets forvalg). `programSession` er programmets pas i dag. */
export function planOfChoice(choice: TodayChoice | null, programSession: string | null): { focus: string | null; intensity: string } | null {
  const session = choice?.session ?? programSession;
  if (!session) return null;
  if (isRestSession(session)) return { focus: choice?.trainingBeforeRest ?? RECOVERY_FOCUS, intensity: session === "rest" ? "rest" : "recovery" };
  const own = levelOfEffort(effortOf(session));
  const intensity = choice?.effort ?? own;
  return intensity ? { focus: session, intensity } : null;
}

/**
 * Samme dag for en rytter med eget program: dagens valg, ellers programmets pas, når alle dagens pas er ens. null = de er forskellige.
 * `planSession` er det faste valgs pas. Det gives kun for en rytter uden program, for med program trænes det aldrig.
 */
export function programPlanToday({ choice, forecast, weekDays, weekdays, weekday, planSession = null, ...focus }: Focus & {
  choice: TodayChoice | null; forecast: RotationFields | null | undefined;
  weekDays: ProgramWeekDays | null | undefined; weekdays: readonly string[]; weekday: string; planSession?: string | null;
}): { focus: string | null; intensity: string } | null {
  const rhythm = rhythmDay(weekDays?.[weekday], focus);
  const sessions = Array.from({ length: SLOTS }, (_, slot) =>
    rotationFieldSession(forecast, slot) ?? programSessionToday(weekDays, weekdays, weekday, slot + 1) ?? rhythm?.session ?? planSession);
  const level = rhythm && !choice ? levelOfEffort(rhythm.effort) : null;
  return planOfChoice(level ? { session: null, effort: level } : choice, sameSession(sessions));
}

// --- Hvad et tryk sender ------------------------------------------------------------

/** Et valg i træningslisten. Indsatsen nævnes ikke, så den, der er valgt i dag, står. null = tilbage til programmet. */
export function writeForTrainingToday(choice: string): TodayWrite | null {
  return choice === PROGRAM_CHOICE ? null : { session: choice };
}

/**
 * Et tryk på Hvile, Let, Mellem eller Hård. Har rytteren en træning i dag (valgt, husket hen over Hvile eller
 * programmets), skifter kun niveauet, og hvert pas beholder sin træning. Har programmet kun hvile i dag,
 * bruges den seneste træning eller assistentens. Kendes ingen, skal der vælges: der gættes aldrig (U-7).
 */
export function writeForEffortToday(
  effort: Effort, { choice, programSessions, rotationWaits, storedFocus, assistantFocus, levelsOn }: RiderDay & { levelsOn: boolean },
): TodayWrite | "pick" {
  if (effort === "rest") return { session: "rest" };
  const kept = trainable(choice?.session) ?? choice?.trainingBeforeRest ?? programSessions.map(trainable).find((session) => session !== null) ?? null;
  const level = levelsOn ? levelOfEffort(effort) : null;
  if (level && (kept || rotationWaits)) return { levelOnly: true, effort: level };
  const known = kept ?? trainable(storedFocus) ?? trainable(assistantFocus);
  if (!known) return "pick";
  const w = level ? writeForLevel(effort, { storedFocus, assistantFocus }) : writeForEffort(effort, { storedFocus: known, assistantFocus });
  if (w.kind !== "write" || !w.session) return "pick";
  return level ? { session: w.session, effort: level } : { session: w.session };
}

/** Valgpanelet og de andre knapper, der gemmer en dag: samme dag som dagens valg. null = intet pas at gemme. */
export function writeForPlanToday(dayType: string, session: string | null | undefined, effort: EffortLevel | null | undefined): TodayWrite | null {
  if (dayType === "rest" || dayType === "recovery") return { session: dayType };
  return session ? { session, effort: effort ?? null } : null;
}

/** Et massevalg ("rest", "recovery" eller et pas) som dagens valg. */
export function writeForBulkToday(choice: string, effort: EffortLevel | null | undefined): TodayWrite | null {
  return choice === "rest" || choice === RECOVERY_CHOICE ? { session: choice } : writeForPlanToday("training", choice, effort);
}

export type TodayCall<W extends TodayWrite | null = TodayWrite> = { write: W; ids: string[] };

/**
 * Holdlinjen og "Sæt for gruppe" for ryttere med program: ens valg samles i ét kald. Holdlinjens træning gælder
 * alle; uden en beholder hver rytter sin egen. Den, der ingen kendt træning har, springes over.
 */
export function bulkToday(
  effort: Effort, ids: readonly string[], dayOf: (id: string) => RiderDay,
  { training, levelsOn }: { training: string; levelsOn: boolean },
): { calls: TodayCall[]; skipped: string[] } {
  const team = training === PROGRAM_CHOICE || training === RECOVERY_CHOICE ? null : training;
  const writeFor = (id: string): TodayWrite | "pick" => {
    if (effort !== "rest" && team && levelsOn) return { session: team, effort: levelOfEffort(effort) };
    if (effort !== "rest" && team && effortOf(team) === effort) return { session: team };
    return writeForEffortToday(effort, { ...dayOf(id), levelsOn });
  };
  const byWrite = new Map<string, TodayCall>();
  const skipped: string[] = [];
  for (const id of ids) {
    const write = writeFor(id);
    if (write === "pick") { skipped.push(id); continue; }
    const key = JSON.stringify(write);
    byWrite.set(key, { write, ids: [...(byWrite.get(key)?.ids ?? []), id] });
  }
  return { calls: [...byWrite.values()].flatMap(inChunks), skipped };
}

/** Ét kald pr. 60 ryttere (serverens grænse). */
export function inChunks<W extends TodayWrite | null>({ write, ids }: TodayCall<W>): TodayCall<W>[] {
  return Array.from({ length: Math.ceil(ids.length / MAX_RIDERS_PER_WRITE) }, (_, i) => ({
    write, ids: ids.slice(i * MAX_RIDERS_PER_WRITE, (i + 1) * MAX_RIDERS_PER_WRITE),
  }));
}

// --- Boksen over listen ----------------------------------------------------------------

export type TodayNote = { riderIds: string[]; choice: TodayChoice; lines: string[] };

/**
 * "Kun i dag" over listen: kun de valg, noget andet tog (eller som går forud for grænsen), og ens valg med
 * samme udfald på én linje. Et valg, der trænes som valgt, står i rytterens egen række.
 */
export function todayNotes(entries: readonly { riderId: string; override: ForecastChoice | null | undefined }[]): TodayNote[] {
  const notes = new Map<string, TodayNote>();
  for (const { riderId, override } of entries) {
    const lines = override ? lineKeysOf(override) : [];
    if (!override || lines.length === 0) continue;
    const choice: TodayChoice = { session: override.session ?? null, ...(override.effort ? { effort: override.effort } : {}) };
    const key = JSON.stringify([choice, lines]);
    const note = notes.get(key);
    if (note) note.riderIds.push(riderId);
    else notes.set(key, { riderIds: [riderId], choice, lines });
  }
  return [...notes.values()];
}
