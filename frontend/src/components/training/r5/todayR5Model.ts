// todayR5Model — den rene model bag I dag-fanen i R5-udgaven (#7947, ejer 20/11).
//
// Skitsen (design/7947-r5-idag, R5.tsx + r5model.ts) er specifikationen; her er
// dens afledte felter bundet til spillets AEGTE data: rytterens effektive dag i
// dag (programmets felt foer den gemte dag, samme regel som den gamle fane),
// tilstanden (condition), programmet/gruppen og truppens maerker.
//
// Ingen React, ingen i18n, ingen I/O: node --test koerer filen direkte. Ordene
// kommer fra i18n i komponenten; modellen returnerer kun noegler og tal.

import { pruneSelection } from "../trainingOverview.ts";

// --- Indsatsen: fire knapper (ejer 17/11 punkt 5) ---------------------------

export type Effort = "rest" | "easy" | "medium" | "hard";
export const EFFORTS: readonly Effort[] = Object.freeze(["rest", "easy", "medium", "hard"]);

// Spillets sessioner pr. niveau (spejl af lib/trainingDayTypes.js, ogsaa katalog v3).
// Faerdighedsdage ligger paa det lette niveau; aktiv restitution bor under Hvile (ejer 16/11).
const EASY_SESSIONS = new Set(["endurance", "technique", "aero", "loebslaere"]);
const MEDIUM_SESSIONS = new Set(["tempo"]);
const HARD_SESSIONS = new Set([
  "vo2max", "vo2max_climb", "vo2max_punch", "threshold", "sprint",
  "cobbled_sectors", "echelon_drills", "attack_repeats",
  "long_climbs", "lead_out", "itt_short", "itt_long", "cobbled_classic",
]);
const REST_SESSIONS = new Set(["rest", "recovery", "restitution"]);

/** Et felts indsats som et af de fire ord. null = ukendt felt (ingen dag, en etape). */
export function effortOf(session: string | null | undefined): Effort | null {
  if (!session) return null;
  if (REST_SESSIONS.has(session)) return "rest";
  if (EASY_SESSIONS.has(session)) return "easy";
  if (MEDIUM_SESSIONS.has(session)) return "medium";
  if (HARD_SESSIONS.has(session)) return "hard";
  return null;
}

const EFFORT_RANK: Readonly<Record<Effort, number>> = Object.freeze({ rest: 0, easy: 1, medium: 2, hard: 3 });

/**
 * Dagens indsats som eet ord: den hoejeste blandt dagens traeningsfelter. null = ingen dag.
 * `efforts` (indsatsvaelgeren, #7947) er den indsats hvert felt koerer paa; uden den
 * er det sessionens eget niveau, som i dag.
 */
export function dayEffort(fields: readonly Field[], efforts?: readonly (Effort | null)[]): Effort | null {
  let best: Effort | null = null;
  fields.forEach((f, i) => {
    if (f === STAGE || f === PENDING || f === INJURED) return;
    const e = efforts ? efforts[i] ?? null : effortOf(f);
    if (e && (best === null || EFFORT_RANK[e] > EFFORT_RANK[best])) best = e;
  });
  return best;
}

/**
 * Hvad et tryk paa en indsats skriver, med spillets eksisterende gemme-kald
 * (dayType + session, samme som dagsvaelgeren). Haard kraever en session for
 * typen: rytterens egen haarde session, ellers assistentens; kendes ingen,
 * aabnes sessionsvaelgeren i stedet for at gaette (samme regel som den gamle fane).
 */
export type QuickWrite =
  | { kind: "write"; dayType: "rest" | "recovery" | "training" | "skill"; session: string | null }
  | { kind: "pick" };

/**
 * chosenFocus er traeningen spilleren har valgt i raekkens/holdlinjens vaelger
 * (#7947, ejer 20/11): den vinder over rytterens gemte og assistentens session,
 * naar den findes paa netop den indsats.
 */
export function writeForEffort(
  effort: Effort,
  { storedFocus, assistantFocus, chosenFocus = null }: {
    storedFocus: string | null | undefined;
    assistantFocus: string | null | undefined;
    chosenFocus?: string | null;
  },
): QuickWrite {
  if (effort === "rest") return { kind: "write", dayType: "rest", session: null };
  const keep = (s: string | null | undefined) => (s && effortOf(s) === effort ? s : null);
  const own = keep(chosenFocus) ?? keep(storedFocus) ?? keep(assistantFocus);
  if (effort === "easy") {
    const session = own ?? "endurance";
    return { kind: "write", dayType: SKILL.has(session) ? "skill" : "training", session };
  }
  if (effort === "medium") return { kind: "write", dayType: "training", session: own ?? "tempo" };
  return own ? { kind: "write", dayType: "training", session: own } : { kind: "pick" };
}
const SKILL = new Set(["technique", "aero", "loebslaere"]);

// --- Indsatsvaelgeren Let/Mellem/Haard (#7947 PR 3, ejer 20/11) ------------------
//
// Bag kontakten training_effort_levels kan hver session koeres
// paa Let, Mellem eller Haard. Niveauerne er spillets egne tre (samme ord som en
// sessions niveau i dag); backend kalder det midterste "normal", R5-fladen "medium".
// Hvile er et eget valg: ingen session, intet niveau. Kontakten off = ingen af
// funktionerne herunder bruges, og fladen er praecis som foer.

/** Spillets niveau-ord i API'et (som backend EFFORT_LEVELS). */
export type EffortLevel = "easy" | "normal" | "hard";

/** De tre niveauer i fladens raekkefoelge (Hvile er ikke et niveau). */
export const LEVEL_EFFORTS: readonly Effort[] = Object.freeze(["easy", "medium", "hard"]);

/** Fladens indsats som API'ets niveau-ord; Hvile (og ukendt) er intet niveau. */
export function levelOfEffort(effort: Effort | null | undefined): EffortLevel | null {
  if (effort === "easy") return "easy";
  if (effort === "medium") return "normal";
  if (effort === "hard") return "hard";
  return null;
}

/** API'ets niveau-ord som fladens indsats; alt andet end easy/normal/hard er intet niveau. */
export function effortOfLevel(level: unknown): Effort | null {
  if (level === "easy") return "easy";
  if (level === "normal") return "medium";
  if (level === "hard") return "hard";
  return null;
}

/** En dags intensitet (rest, recovery eller et niveau) som indsats. */
export function effortOfIntensity(intensity: unknown): Effort | null {
  if (intensity === "rest" || intensity === "recovery") return "rest";
  return effortOfLevel(intensity);
}

/** Er sessionen en hel dag uden fokus (hvile, aktiv restitution)? De kender ikke et niveau. */
export function isRestSession(session: string | null | undefined): boolean {
  return !!session && REST_SESSIONS.has(session);
}

/**
 * Det niveau en programcelle bærer for et felt: feltets eget, ellers dagens, ellers
 * intet (= sessionens eget niveau). Laeser tolerant: en celle uden de to noegler
 * (backend sender dem ikke endnu) giver null og aendrer intet.
 */
export function levelForDayEntry(entry: unknown, slot = 0): Effort | null {
  if (!entry || typeof entry !== "object") return null;
  const e = entry as { effort?: unknown; slotEfforts?: unknown };
  const idx = Number.isInteger(slot) && slot >= 0 ? slot : 0;
  const own = Array.isArray(e.slotEfforts) ? effortOfLevel(e.slotEfforts[idx]) : null;
  return own ?? effortOfLevel(e.effort);
}

/** Rytterens egen dag som indsats: planens intensitet, ellers sessionens eget niveau. null = ingen egen dag. */
export function planEffort(plan: { focus?: string | null; intensity?: string | null } | null | undefined): Effort | null {
  if (!plan?.focus) return null;
  if (plan.focus === "restitution") return "rest";
  return effortOfIntensity(plan.intensity) ?? effortOf(plan.focus);
}

/**
 * Den indsats hvert af dagens felter koerer paa. `levelFor` giver et felts valgte
 * niveau (null = sessionens eget); hvile- og restitutionsfelter ignorerer det, et
 * loebsfelt og et tomt felt har ingen indsats.
 */
export function fieldEfforts(
  fields: readonly Field[],
  levelFor: (slot: number, session: string) => Effort | null,
): (Effort | null)[] {
  return fields.map((f, slot) => {
    if (f === STAGE || f === PENDING || f === INJURED || f === null) return null;
    if (isRestSession(f)) return "rest";
    return levelFor(slot, f) ?? effortOf(f);
  });
}

/** Hvad et tryk i indsatsvaelgeren skriver: sessionen, og det niveau den koerer paa. */
export type LevelWrite =
  | { kind: "write"; dayType: "rest" | "recovery" | "training" | "skill"; session: string | null; effort: EffortLevel | null }
  | { kind: "pick" };

const trainable = (s: string | null | undefined): string | null => (s && !REST_SESSIONS.has(s) ? s : null);

/**
 * Et tryk paa Let, Mellem eller Haard: den valgte traening vinder, ellers rytterens
 * gemte, ellers assistentens, og niveauet er det trykkede (hver session maa koere
 * paa hvert niveau). Kendes ingen session, faar Let og Mellem de sessioner de har i
 * dag; Haard gaetter aldrig og aabner sessionsvaelgeren. Hvile skriver en hviledag
 * uden fokus og uden niveau.
 */
export function writeForLevel(
  effort: Effort,
  { storedFocus, assistantFocus, chosenFocus = null }: {
    storedFocus: string | null | undefined;
    assistantFocus: string | null | undefined;
    chosenFocus?: string | null;
  },
): LevelWrite {
  if (effort === "rest") return { kind: "write", dayType: "rest", session: null, effort: null };
  const session = trainable(chosenFocus) ?? trainable(storedFocus) ?? trainable(assistantFocus)
    ?? (effort === "easy" ? "endurance" : effort === "medium" ? "tempo" : null);
  if (!session) return { kind: "pick" };
  return { kind: "write", dayType: SKILL.has(session) ? "skill" : "training", session, effort: levelOfEffort(effort) };
}

/**
 * Et valg i traeningsvaelgeren naar niveauer er taendt: traeningen gemmes paa det
 * niveau dagen allerede staar paa (et valg aendrer ikke niveauet); staar rytteren paa
 * hvile eller uden egen dag, faar traeningen sit eget niveau.
 */
export function writeForTrainingAtLevel(choice: string, current: Effort | null): LevelWrite | { kind: "clear" } {
  const base = writeForTraining(choice);
  if (base.kind !== "write") return base.kind === "clear" ? base : { kind: "pick" };
  const keep = base.session && current && current !== "rest" ? levelOfEffort(current) : null;
  return { kind: "write", dayType: base.dayType, session: base.session, effort: keep };
}

/**
 * Holdlinjen og "Set for group" med niveauer: een skrivning pr. session (med den
 * valgte traening paa alle, ellers pr. rytters egen session). Haard uden en kendt
 * session springes over, aldrig et gaet.
 */
export function bulkPlanLevels(
  effort: Effort,
  ids: readonly string[],
  focusOf: (id: string) => { storedFocus: string | null | undefined; assistantFocus: string | null | undefined },
  training: string = PROGRAM_CHOICE,
): { calls: Array<{ choice: string; effort: EffortLevel | null; ids: string[] }>; skipped: string[] } {
  if (ids.length === 0) return { calls: [], skipped: [] };
  if (effort === "rest") return { calls: [{ choice: "rest", effort: null, ids: [...ids] }], skipped: [] };
  if (training !== PROGRAM_CHOICE && training !== RECOVERY_CHOICE) {
    return { calls: [{ choice: training, effort: levelOfEffort(effort), ids: [...ids] }], skipped: [] };
  }
  const bySession = new Map<string, string[]>();
  const skipped: string[] = [];
  for (const id of ids) {
    const w = writeForLevel(effort, focusOf(id));
    if (w.kind === "pick" || !w.session) { skipped.push(id); continue; }
    bySession.set(w.session, [...(bySession.get(w.session) ?? []), id]);
  }
  return { calls: [...bySession.entries()].map(([choice, list]) => ({ choice, effort: levelOfEffort(effort), ids: list })), skipped };
}

/** Skaderisikoen vises kun paa Haard (ejer 20/11). */
export function showsInjuryRisk(effort: Effort | null | undefined): boolean {
  return effort === "hard";
}

// --- Traeningsvaelgeren (#7947, ejer 20/11) -------------------------------------
//
// "Training: <fokus>" foer Rest | Easy | Medium | Hard, paa holdlinjen og i hver
// raekke. Foerste valg "Program" er som i dag (rytteren foelger gruppe/eget program
// eller holdets). Kataloget er sidens eget (samme sessioner som den gamle fanes
// "Set day"); i spillet hoerer indsatsen til sessionen, saa et valg skriver altid
// et par der findes (ingen ny backend-logik).

export const PROGRAM_CHOICE = "program" as const;
export const RECOVERY_CHOICE = "recovery" as const;

/** Vaelgerens vaerdi for en rytter: "program" uden egen dag, ellers traeningen dagen bygger paa. */
export function trainingChoiceOf(plan: { focus?: string | null; intensity?: string | null } | null | undefined): string {
  if (!plan?.focus) return PROGRAM_CHOICE;
  if (plan.intensity === "recovery" || plan.focus === "restitution") return RECOVERY_CHOICE;
  return plan.focus;
}

/**
 * Hvad et valg i raekkens vaelger skriver med sidens gemme-kald: "Program" fjerner
 * rytterens egen dag (kun dagen, aldrig hans ugeplan); en traening gemmes straks
 * paa sin egen indsats (eet tryk = eet valg, som den gamle "Set day").
 */
export function writeForTraining(choice: string): QuickWrite | { kind: "clear" } {
  if (choice === PROGRAM_CHOICE) return { kind: "clear" };
  if (choice === RECOVERY_CHOICE) return { kind: "write", dayType: "recovery", session: null };
  return { kind: "write", dayType: SKILL.has(choice) ? "skill" : "training", session: choice };
}

/**
 * Linjen under raekken naar dagen er rytterens egen: hvilken traening og paa hvor
 * mange af dagens ledige sessioner (et loebsfelt eller et skadet felt er aldrig ledigt). null naar
 * dagen ikke er hans egen, eller hans program fylder alle felterne.
 */
export type YourDay = { session: string; count: number; free: number };

export function yourDay(fields: readonly Field[], daySession: string | null | undefined): YourDay | null {
  if (!daySession) return null;
  const free = fields.filter((f) => f !== STAGE && f !== PENDING && f !== INJURED).length;
  const count = fields.filter((f) => f === daySession).length;
  return count > 0 ? { session: daySession, count, free } : null;
}

// --- Dagens fem felter --------------------------------------------------------

export const STAGE = "stage" as const;
export const PENDING = "unknown_pending" as const;
/** #9339 (ejer 8/12, billede A): et pas, skaden daekker. Rytteren hviler, og passet kan ikke aendres. */
export const INJURED = "injured" as const;
export type Field = string | null | typeof STAGE;
export const SLOTS = 5;

/**
 * Dagens fem felter, som det effektivt traenes: et loebsfelt er laast til etapen,
 * ellers programmets felt (slot foer ugedag), ellers den gemte dag, ellers ingen dag.
 */
export function dayFields({
  programSlot,
  planSession,
  raceSlots, pendingSlots = [],
}: {
  programSlot: (slot: number) => string | null;
  planSession: string | null;
  raceSlots: ReadonlySet<number>;
  pendingSlots?: readonly number[];
}): Field[] {
  return Array.from({ length: SLOTS }, (_, slot) => {
    if (raceSlots.has(slot)) return STAGE;
    if (pendingSlots.includes(slot)) return PENDING;
    return programSlot(slot) ?? planSession ?? null;
  });
}

/**
 * #9157 (ejer 4/12): har rytteren mindst eet felt i dag, der ikke er et loeb? Loeb slaar
 * traening pr. loebsdag (realisme-reglen, ejer 18/9), ikke for hele datoen: en rytter med
 * loeb paa een af fem loebsdage traener de fire andre, og dem skal manageren kunne aendre.
 * Et felt med et endnu ukendt loeb (PENDING) er heller ikke ledigt, og et felt der allerede
 * er koert i dag (`ranSlots`, kvittering efter etapen #7982) kan ikke aendres laengere.
 */
export function trainsBesideRace(fields: readonly Field[], ranSlots: ReadonlySet<number> = new Set()): boolean {
  return fields.some((f, slot) => f !== STAGE && f !== PENDING && f !== INJURED && !ranSlots.has(slot));
}

/**
 * Kan manageren saette rytterens traening i dag? Ikke i loeb, eller i loeb paa kun nogle af
 * dagens loebsdage. For en loebsrytter skal prognosen have VIST hans loebsfelter
 * (`raceFieldsKnown`): uden den (indlaesning, fejl, ingen fuld dato) ved skaermen ikke hvilke
 * felter han traener, og saa bevares den gamle laas i stedet for at vise en vaelger der lyver
 * (Opus-review P2-a paa #9157). Viser prognosen intet loebsfelt (STAGE/PENDING) for en rytter
 * der er i loeb, er kilderne uenige, og laasen bevares ogsaa (P3-1).
 * #9339: daekker skaden alle dagens pas, er der heller intet at saette.
 */
export function canSetTrainingToday(row: Pick<R5Row, "racing" | "fields" | "raceFieldsKnown" | "ranSlots">): boolean {
  if (!row.racing) return !wholeDayInjured(row.fields);
  const showsRace = row.fields.some((f) => f === STAGE || f === PENDING);
  return row.raceFieldsKnown === true && showsRace && trainsBesideRace(row.fields, row.ranSlots);
}

/**
 * Faar rytteren holdlinjens og gruppeknappens valg med? Valget gemmes som hans plan og gaelder
 * ogsaa de naeste dage, saa en rytter, skaden holder ude resten af dagen, er med: ellers ville han traene
 * efter den gamle plan, naar han er rask igen (#9339). Hans egne pas i dag er stadig laast.
 * #9173: med eget program gaelder valget kun i dag, saa han er kun med, naar der er et pas at gemme.
 */
export function takesTeamTraining(row: Pick<R5Row, "racing" | "fields" | "raceFieldsKnown" | "ranSlots" | "onProgram" | "todayOff">): boolean {
  if (row.onProgram) return !row.todayOff && canSetTrainingToday(row);
  // Et skadet pas er her et frit pas: styrter han i dagens loeb, er resten af dagen skadet.
  const fields = row.fields.map((f) => (f === INJURED ? null : f));
  return !row.racing || canSetTrainingToday({ ...row, fields });
}

/**
 * En afregnet kvitterings-raekke (dagens todayRun.report.riders, samlet pr. rytter):
 * hvad rytteren FAKTISK koerte, pr. loebsdag i `activities`.
 */
export type SettledActivity = {
  focus?: string | null;
  intensity?: string | null;
  race_day?: boolean | null;
  game_day?: number | null;
  /** Felt rytteren ikke kunne traene, fordi han var skadet (motoren skriver hvile). */
  injured?: boolean | null;
  /** Over 0 kun paa det pas, hvor en NY skade eller sygdom kom (motorens rul ved datoens afslutning). */
  injury_days?: number | null;
  illness_days?: number | null;
};
export type SettledRow = SettledActivity & { activities?: readonly SettledActivity[] | null };

// Kvitteringens aktiviteter i loebsdags-orden (felt 1 er den foerste).
function settledActivities(receipt: SettledRow): SettledActivity[] {
  return (receipt.activities ?? [])
    .map((a, i) => ({ a, i }))
    .sort((x, y) => (x.a.game_day ?? Infinity) - (y.a.game_day ?? Infinity) || x.i - y.i)
    .map((x) => x.a);
}

/**
 * #8533 Codex P2: aktiviteterne paa deres egne felter. Kvitteringen har kun de afregnede
 * felter, saa et senere loebsfelt maa ikke rykke op paa felt 1. Med datoens forventede
 * loebsdage (receipt.expected_game_days) laegges hver aktivitet paa sin loebsdags plads;
 * mangler de, eller mangler en aktivitet sin loebsdag, gaelder den gamle raekkefoelge.
 */
function activitiesBySlot(
  acts: readonly SettledActivity[],
  slots: number,
  gameDays?: readonly number[] | null,
): (SettledActivity | undefined)[] {
  const known = Array.isArray(gameDays) && gameDays.length > 0
    && acts.every((a) => Number.isInteger(a.game_day) && gameDays.includes(a.game_day as number));
  if (!known) return [...acts];
  const out: (SettledActivity | undefined)[] = Array.from({ length: slots }, () => undefined);
  for (const a of acts) {
    const slot = (gameDays as readonly number[]).indexOf(a.game_day as number);
    if (slot >= 0 && slot < slots) out[slot] = a;
  }
  return out;
}

/**
 * Den indsats et afregnet felt faktisk koerte paa (kvitteringens intensitet), pr. felt;
 * null hvor kvitteringen ikke har felten eller ikke siger det (saa gaelder planen).
 */
export function settledFieldEfforts(
  receipt: SettledRow | null | undefined,
  slots = SLOTS,
  gameDays?: readonly number[] | null,
): (Effort | null)[] {
  if (!receipt) return Array.from({ length: slots }, () => null);
  const acts = settledActivities(receipt);
  const bySlot = activitiesBySlot(acts, slots, gameDays);
  return Array.from({ length: slots }, (_, slot) => {
    const a = acts.length === 0 ? receipt : bySlot[slot];
    return a && a.race_day !== true ? effortOfIntensity(a.intensity) : null;
  });
}

/**
 * Dagens fem felter naar dagen (helt eller delvist) er afregnet. Et afregnet felt
 * laeses fra kvitteringen, aldrig fra planen: planen kan redigeres efter dagens
 * koersel og gaelder saa fra i morgen (samme regel som TrainingPage.sessionFor).
 * Et felt kvitteringen endnu ikke har, er stadig planens. En kvittering uden
 * aktiviteter (aeldre form) gaelder for alle felter undtagen et laast loebsfelt.
 */
export function settledDayFields(
  planned: readonly Field[],
  receipt: SettledRow | null | undefined,
  sessionOf: (activity: SettledActivity) => string | null,
  gameDays?: readonly number[] | null,
): Field[] {
  if (!receipt) return [...planned];
  const acts = settledActivities(receipt);
  if (acts.length === 0) {
    const session = sessionOf(receipt);
    return planned.map((f) => (f === STAGE || f === PENDING ? f : session));
  }
  const bySlot = activitiesBySlot(acts, planned.length, gameDays);
  return planned.map((f, slot) => {
    const a = bySlot[slot];
    if (!a) return f;
    if (a.intensity === PENDING) return planned[slot] === STAGE ? STAGE : PENDING;
    return a.race_day === true ? STAGE : sessionOf(a);
  });
}

// --- Day load: ord + pil (ejer 17/11 paa #8354) --------------------------------

// "rest" (#9253, ejer 8/12): kun naar alle fem pas er sessionen Hvile. Aktiv
// restitution og let traening er stadig "easy", saa spilleren ser forskellen.
export type DayLoad = "rest" | "easy" | "light" | "normal" | "hard" | "veryHard";
export const DAY_LOADS: readonly DayLoad[] = Object.freeze(["rest", "easy", "light", "normal", "hard", "veryHard"]);
const REST_SESSION = "rest";
const BAND_LOADS: readonly DayLoad[] = Object.freeze(["easy", "light", "normal", "hard", "veryHard"]);

// Skitsens regel (r5model.ts): felterne laegges sammen efter indsats (en etape
// tæller som haard) og deles i fem baand. Ord, ikke et tal for aftenen.
const LOAD_BANDS: readonly number[] = [2, 5, 8, 11];

/**
 * #9339: alle de felter, skaden goer til hvile i dag, ogsaa dem spilleren selv havde sat til
 * hvile eller ladet staa tomme. Et afregnet felt laeses fra kvitteringen (`injured`). Et
 * ukoert felt er skadet, naar skaden stadig daekker det: en skade i loebsdage daekker de
 * naeste `count` af datoens loebsdage (motorens isInjuredOnRaceDay), ogsaa naar en af dem er et
 * loeb; en skade i kalenderdage daekker hele dagen. Tallet skrives foerst, naar hele datoen er
 * gjort op, saa et felt skaden ALLEREDE har taget i dag, bruger af det samme tal.
 */
export function injuryCoverage(
  injury: { count: number; unit?: string | null },
  fields: readonly Field[],
  receipt?: SettledRow | null,
  gameDays?: readonly number[] | null,
): { covered: Set<number>; settled: Set<number> } {
  const out = new Set<number>();
  const settled = new Set<number>();
  const used = new Set<number>(); // koerte felter, der har brugt af skadens tal
  // Motoren saetter ogsaa `injured`, naar skaden kom EFTER et gennemfoert pas (#9550 kontrol 2); kun et pas,
  // skaden gjorde til hvile, er et skadespas (samme regel som DailyTrainingReceipt).
  // En skade eller sygdom, der foerst kom ved datoens afslutning, har taget ingen af dagens pas.
  const wasInjured = (a: SettledActivity) => a.injured === true && a.race_day !== true && !(Number(a.injury_days) > 0 || Number(a.illness_days) > 0);
  const lostToInjury = (a: SettledActivity) => wasInjured(a) && a.intensity === "rest";
  if (receipt) {
    const acts = settledActivities(receipt);
    if (acts.length === 0) {
      fields.forEach((f, slot) => {
        if (f === STAGE || f === PENDING) return;
        settled.add(slot);
        if (lostToInjury(receipt)) out.add(slot);
      });
    } else {
      activitiesBySlot(acts, fields.length, gameDays).forEach((a, slot) => {
        if (!a) return;
        settled.add(slot);
        if (lostToInjury(a)) out.add(slot);
        if (lostToInjury(a) || (wasInjured(a) && a.intensity === PENDING)) used.add(slot);
      });
    }
  }
  if (injury.count > 0) {
    let left = injury.unit === "race_day" ? injury.count : fields.length;
    fields.forEach((f, slot) => {
      if (left <= 0 || (settled.has(slot) && !used.has(slot))) return;
      left -= 1;
      if (!settled.has(slot) && f !== STAGE && f !== PENDING) out.add(slot);
    });
  }
  return { covered: out, settled };
}

/**
 * #9253 (Codex P1 paa #9550): de skadede felter, der ikke taeller i dagens belastning.
 * Et UKOERT planlagt hvilepas er spillerens eget valg, ogsaa naar skaden kommer (#9550 kontrol 3).
 * Et AFREGNET pas laeses kun fra kvitteringen (#9550 kontrol 4): planen kan aendres efter afregningen,
 * og kvitteringen gemmer ikke det planlagte pas, saa samme regel som DailyTrainingReceipt.
 */
export function injuredSlots(
  injury: { count: number; unit?: string | null },
  fields: readonly Field[],
  receipt?: SettledRow | null,
  gameDays?: readonly number[] | null,
  planned: readonly Field[] = fields,
): Set<number> {
  const { covered, settled } = injuryCoverage(injury, fields, receipt, gameDays);
  return new Set([...covered].filter((slot) => settled.has(slot) || planned[slot] !== REST_SESSION));
}

/** Dagens felter, som spilleren ser dem: et pas, skaden daekker, staar som skadet (#9339). */
export function coverInjured(fields: readonly Field[], covered: ReadonlySet<number>): Field[] {
  return fields.map((f, slot) => (covered.has(slot) && f !== STAGE && f !== PENDING ? INJURED : f));
}

/** Daekker skaden hvert eneste af dagens felter? Saa er der intet at vaelge i dag (#9339). */
export function wholeDayInjured(fields: readonly Field[]): boolean {
  return fields.length > 0 && fields.every((f) => f === INJURED);
}

/**
 * Programmets "Skift i dag" (#9339): skjult, naar skaden (alene eller sammen med et loeb) har taget
 * dagens sidste frie pas. Uden et skadet pas er menuen uaendret.
 */
export function canChangeToday(row: Pick<R5Row, "racing" | "fields" | "raceFieldsKnown" | "ranSlots">): boolean {
  return !row.fields.includes(INJURED) || canSetTrainingToday(row);
}

/**
 * Det felt i ugeplanen, dagens felt henter sit pas fra. For en skadet rytter med Ugeblokke flytter
 * motoren det laaste pas til et rask felt (regel B, #8549), og prognosen sender hvorhen (`fieldSource`).
 */
export function programSlotFor(
  forecast: { fieldSource?: readonly (number | null)[] } | null | undefined,
  slot: number,
  injured: boolean,
): number {
  return (injured ? forecast?.fieldSource?.[slot] : null) ?? slot;
}

/** 0-baserede felter, der opfylder testen (linjen "Skadet paa pas 1 til 2", #9339). */
export function slotsWhere(fields: readonly Field[], test: (f: Field) => boolean): number[] {
  return fields.flatMap((f, slot) => (test(f) ? [slot] : []));
}

/**
 * Dagens belastning, eller null naar rytteren ingen dag har (aldrig et opdigtet ord).
 * Et skadet felt er hvile, uanset planen (#9253): kun skade giver et tomt felt, skade og
 * hvile giver Hviledag. Et INJURED felt uden for `injured` er et hvilepas, spilleren selv
 * havde valgt, foer skaden kom (#9339).
 */
export function dayLoad(
  shown: readonly Field[],
  efforts?: readonly (Effort | null)[],
  injured: ReadonlySet<number> = new Set(),
): DayLoad | null {
  const fields = shown.map((f, slot) => (f === INJURED && !injured.has(slot) ? REST_SESSION : f));
  if (fields.every((f) => f === null || f === PENDING)) return null;
  const isInjured = (f: Field, slot: number) => injured.has(slot) && f !== STAGE && f !== PENDING && f !== null;
  if (fields.every((f, slot) => isInjured(f, slot) || f === null || f === PENDING)) return null;
  if (fields.every((f, slot) => isInjured(f, slot) || f === REST_SESSION)) return "rest";
  let sum = 0;
  fields.forEach((f, i) => {
    if (isInjured(f, i)) return;
    sum += f === STAGE ? EFFORT_RANK.hard : EFFORT_RANK[(efforts ? efforts[i] : null) ?? effortOf(f) ?? "rest"];
  });
  const band = LOAD_BANDS.findIndex((max) => sum <= max);
  return BAND_LOADS[band === -1 ? BAND_LOADS.length - 1 : band];
}

// --- Status i raekken (hul 5 + afvigelse 3) ------------------------------------

export type StatusKey = "injured" | "injuryRisk" | "days70" | "u23" | "junior" | "academy" | "contractExpiring" | "retirementRisk";

export type StatusInput = {
  injuredCount: number;
  injuryRisk: number | null | undefined;
  daysOver70: number | null | undefined;
  squad: string | null | undefined;
  isAcademy: boolean;
  contractExpiring: boolean;
  retirementRisk: boolean;
};

// Skaderisiko taeller som "hoej" fra samme graense som den gamle raekke.
export const HIGH_INJURY_RISK_FROM = 0.05;

/**
 * Status der staar i raekken, i den orden de laeses: det der betyder noget for
 * DAGEN foerst (skade, skaderisiko, dage over graensen), saa truppens maerker.
 * Skaderisiko vises ikke oveni en skade; akademi skjuler kontrakt og pension
 * (samme regel som rytterkortet).
 */
export function statusKeys(input: StatusInput): StatusKey[] {
  const out: StatusKey[] = [];
  const injured = input.injuredCount > 0;
  if (injured) out.push("injured");
  if (!injured && (input.injuryRisk ?? 0) >= HIGH_INJURY_RISK_FROM) out.push("injuryRisk");
  if ((input.daysOver70 ?? 0) > 0) out.push("days70");
  if (input.squad === "u23") out.push("u23");
  if (input.squad === "junior") out.push("junior");
  if (input.isAcademy) out.push("academy");
  if (!input.isAcademy && input.contractExpiring) out.push("contractExpiring");
  if (!input.isAcademy && input.retirementRisk) out.push("retirementRisk");
  return out;
}

// --- Status som ord i sin egen kolonne (#7947, ejer 23/11) ------------------------
//
// "Det her ... er ikke en del af rytterens navn. Skal staa i en anden kolonne." og
// "Jeg oensker ikke forkortelser i spillet": hvert maerke skrives fuldt ud (aldrig
// U23/JR/AKAD/UDLOEB), i sin egen kolonne. Tonen siger hvor alvorligt det er.

export type StatusTone = "danger" | "warning" | "neutral";

export const STATUS_TONE: Readonly<Record<StatusKey, StatusTone>> = Object.freeze({
  injured: "danger",
  injuryRisk: "warning",
  days70: "warning",
  contractExpiring: "warning",
  retirementRisk: "warning",
  u23: "neutral",
  junior: "neutral",
  academy: "neutral",
});

/**
 * trainingR5-noeglen for et maerkes fulde ord. Skaden og dagene over graensen har
 * egne tekster med tal (skadebeskeden og status.days70), saa de staar ikke her.
 */
export function statusWordKey(key: StatusKey): string | null {
  if (key === "injured" || key === "days70") return null;
  return `row.status.${key}`;
}

// --- Assistentens dom pr. rytter (#7947, ejer 23/11) -------------------------------
//
// Tilbage som een kort linje/et ikon i raekken: "Assistenten er enig" eller
// "Assistenten foreslaar X" med eet tryk. Samme regler som den gamle fanes
// Assistent-kolonne: kun foer dagen er
// laast, og kun med dagens beslutning taendt; et forslag om aktiv restitution vinder;
// en rytter uden dag faar assistentens egen traening, eller intet naar den ingen har.

export type AssistantVerdict = { kind: "agrees" } | { kind: "suggests"; choice: string } | null;

export function assistantVerdict({ decided, racing, recoverySuggested, noDay, smartFocus }: {
  /** Dagens beslutning er taendt og dagen er ikke koert endnu. */
  decided: boolean;
  racing: boolean;
  /** Assistenten foreslaar aktiv restitution for rytteren i dag (DailyDecisionModel). */
  recoverySuggested: boolean;
  /** Rytteren har hverken program eller egen dag. */
  noDay: boolean;
  /** Den traening assistenten selv ville give ham (smartDefaultFocus). */
  smartFocus: string | null | undefined;
}): AssistantVerdict {
  if (!decided || racing) return null;
  if (recoverySuggested) return { kind: "suggests", choice: RECOVERY_CHOICE };
  if (noDay) return smartFocus ? { kind: "suggests", choice: smartFocus } : null;
  return { kind: "agrees" };
}

// --- Raekken og listen ------------------------------------------------------------

export type ProgramKind = "program" | "group" | "own" | "none";

export type R5Row = {
  id: string;
  name: string;
  lastname: string;
  primaryType: string | null;
  age: number | null;
  form: number | null;
  fatigue: number | null;
  racing: boolean;
  program: { kind: ProgramKind; name: string | null };
  groupId: string | null;
  fields: Field[];
  /** Indsatsen hvert felt koerer paa (indsatsvaelgeren); uden den gaelder sessionens eget niveau. */
  efforts?: (Effort | null)[];
  /** #9253: felter rytteren ikke kan traene, fordi han er skadet. */
  injuredSlots?: ReadonlySet<number>;
  /** Har rytteren en gemt dag (noget "Back to team program" kan fjerne)? */
  ownDay: boolean;
  /** #9157: har prognosen vist en loebsrytters loebsfelter (ellers kendes hans frie felter ikke)? */
  raceFieldsKnown?: boolean;
  /** #9157: dagens felter, der allerede er koert (kvittering), og som ikke kan aendres. */
  ranSlots?: ReadonlySet<number>;
  /** #9173: har rytteren sit eget program? Saa gaelder et valg paa I dag kun i dag. */
  onProgram?: boolean;
  /** #9173 ID-43: hans valg for i dag kan ikke gemmes (kontakten er slukket), saa der er intet at vaelge. */
  todayOff?: boolean;
};

export type OverviewKey = "training" | "racing" | "tired" | "noProgram";

/** Er rytteren i gang med at traene i dag (ikke i loeb, ikke paa hvile)? */
export function isTraining(row: Pick<R5Row, "racing" | "fields" | "raceFieldsKnown" | "ranSlots">): boolean {
  // #9157: en rytter med loeb paa een loebsdag traener de andre og taeller med (og koerer loeb).
  if (!canSetTrainingToday(row)) return false;
  return row.fields.some((f) => f !== STAGE && f !== null && effortOf(f) !== null && effortOf(f) !== "rest");
}

export function matchesOverview(row: R5Row, key: OverviewKey, tiredFrom: number): boolean {
  if (key === "training") return isTraining(row);
  if (key === "racing") return row.racing;
  if (key === "tired") return (row.fatigue ?? 0) >= tiredFrom;
  return row.program.kind === "none";
}

export function overviewCounts(rows: readonly R5Row[], tiredFrom: number): Record<OverviewKey, number> {
  const keys: OverviewKey[] = ["training", "racing", "tired", "noProgram"];
  return Object.fromEntries(keys.map((k) => [k, rows.filter((r) => matchesOverview(r, k, tiredFrom)).length])) as Record<OverviewKey, number>;
}

// Filtrene i holdlinjen (ejer 19/11): alder, grupper, ryttertype.
export type AgeFilter = "all" | "u23" | "u25" | "25plus";
export const AGE_FILTERS: readonly AgeFilter[] = Object.freeze(["all", "u23", "u25", "25plus"]);
export const NO_GROUP = "__none__";
export type Filters = { age: AgeFilter; group: string; type: string };
export const NO_FILTERS: Filters = Object.freeze({ age: "all", group: "all", type: "all" });

export function matchesFilters(row: R5Row, f: Filters): boolean {
  if (f.age !== "all") {
    if (row.age == null) return false;
    if (f.age === "u23" && row.age >= 23) return false;
    if (f.age === "u25" && row.age >= 25) return false;
    if (f.age === "25plus" && row.age < 25) return false;
  }
  if (f.group !== "all") {
    if (f.group === NO_GROUP ? row.groupId !== null : row.groupId !== f.group) return false;
  }
  if (f.type !== "all" && row.primaryType !== f.type) return false;
  return true;
}

export function filtersActive(f: Filters): boolean {
  return f.age !== "all" || f.group !== "all" || f.type !== "all";
}

// #8563: et tomt resultat skyldes et filter eller et oversigtsvalg; "Nulstil filtre" rydder begge.
export function canResetFilters(f: Filters, overview: OverviewKey | null): boolean {
  return filtersActive(f) || overview !== null;
}

export function resetFilterState(): { filters: Filters; overview: null } {
  return { filters: NO_FILTERS, overview: null };
}

// Sortering (TASTE 7a): hver kolonne kan sorteres; tal faar de stoerste foerst.
export type SortKey = "rider" | "type" | "age" | "program" | "form" | "fatigue" | "load";
export type Sort = { key: SortKey; dir: 1 | -1 } | null;
const DESC_FIRST: ReadonlySet<SortKey> = new Set(["age", "form", "fatigue", "load"]);

export function nextSort(current: Sort, key: SortKey): Sort {
  if (current?.key === key) return { key, dir: (current.dir * -1) as 1 | -1 };
  return { key, dir: DESC_FIRST.has(key) ? -1 : 1 };
}

function sortValue(row: R5Row, key: SortKey): string | number | null {
  switch (key) {
    case "rider": return `${row.lastname} ${row.name}`.toLowerCase();
    case "type": return row.primaryType ?? null;
    case "age": return row.age;
    case "program": return row.program.name?.toLowerCase() ?? null;
    case "form": return row.form;
    case "fatigue": return row.fatigue;
    case "load": { const l = dayLoad(row.fields, row.efforts, row.injuredSlots); return l ? DAY_LOADS.indexOf(l) : null; }
  }
}

/** Sorterer stabilt; manglende vaerdier staar altid sidst, uanset retning. */
export function sortR5Rows<T extends R5Row>(rows: readonly T[], sort: Sort): T[] {
  if (!sort) return [...rows];
  return rows
    .map((row, i) => ({ row, i, v: sortValue(row, sort.key) }))
    .sort((a, b) => {
      if (a.v == null && b.v == null) return a.i - b.i;
      if (a.v == null) return 1;
      if (b.v == null) return -1;
      const c = a.v > b.v ? 1 : a.v < b.v ? -1 : 0;
      return c === 0 ? a.i - b.i : c * sort.dir;
    })
    .map((x) => x.row);
}

// --- Markering og holdlinjen (hul 3 + 4, afvigelse 4) ------------------------

/**
 * Holdlinjen ER massehandlingen: intet markeret = hele holdet i visningen
 * ("Whole team today"), ellers kun de markerede ("N selected today"). Ryttere
 * i loeb paa alle dagens loebsdage kan ikke faa en traeningsdag og er aldrig med.
 */
export function teamLine(
  selected: ReadonlySet<string>,
  shown: readonly Pick<R5Row, "id" | "racing" | "fields" | "raceFieldsKnown" | "ranSlots" | "onProgram" | "todayOff">[],
): { kind: "selected" | "team"; ids: string[] } {
  // #9157: en rytter med loeb paa een loebsdag traener de andre og er med.
  const selectable = shown.filter(takesTeamTraining).map((r) => r.id);
  const picked = [...pruneSelection(selected, new Set(selectable))];
  if (picked.length > 0) return { kind: "selected", ids: picked };
  // En markering af kun loebende ryttere er stadig en markering: den bliver
  // aldrig til hele holdet (ingen skrivning paa ryttere spilleren ikke valgte).
  const anyShownSelected = shown.some((r) => selected.has(r.id));
  return anyShownSelected ? { kind: "selected", ids: [] } : { kind: "team", ids: selectable };
}

/**
 * Holdlinjens indsats paa flere ryttere via spillets masse-kald (eet valg pr.
 * kald). Med en valgt traening (holdlinjens vaelger) bruges den paa den indsats
 * den findes paa; ellers er Hvile, Let og Mellem eet kald, og Haard samles pr.
 * rytterens haarde session, og en rytter uden kendt haard session springes over
 * (aldrig et gaet).
 */
export function bulkPlan(
  effort: Effort,
  ids: readonly string[],
  focusOf: (id: string) => { storedFocus: string | null | undefined; assistantFocus: string | null | undefined },
  training: string = PROGRAM_CHOICE,
): { calls: Array<{ choice: string; ids: string[] }>; skipped: string[] } {
  const all = (choice: string) => ({ calls: ids.length ? [{ choice, ids: [...ids] }] : [], skipped: [] as string[] });
  if (effort === "rest") return all("rest");
  if (training !== PROGRAM_CHOICE && effortOf(training) === effort) return all(training);
  if (effort === "easy") return all("endurance");
  if (effort === "medium") return all("tempo");
  const bySession = new Map<string, string[]>();
  const skipped: string[] = [];
  for (const id of ids) {
    const w = writeForEffort("hard", focusOf(id));
    if (w.kind === "pick" || !w.session) { skipped.push(id); continue; }
    bySession.set(w.session, [...(bySession.get(w.session) ?? []), id]);
  }
  return { calls: [...bySession.entries()].map(([choice, list]) => ({ choice, ids: list })), skipped };
}

/** "Markér alle": er alle viste markeret, fjernes markeringen; ellers markeres alle viste. */
export function toggleAllSelection(selected: ReadonlySet<string>, shownIds: readonly string[]): Set<string> {
  const all = shownIds.length > 0 && shownIds.every((id) => selected.has(id));
  return all ? new Set() : new Set(shownIds);
}

export function toggleOne(selected: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

// --- Visningsvalg der huskes pr. spiller -------------------------------------------

export const ALL_SESSIONS_STORAGE_KEY = "cz_training_r5_all_sessions";

export function readStoredFlag(storage: Pick<Storage, "getItem"> | null | undefined, key: string): boolean {
  try {
    return storage?.getItem(key) === "1";
  } catch {
    return false;
  }
}

export function writeStoredFlag(storage: Pick<Storage, "setItem"> | null | undefined, key: string, on: boolean): void {
  try {
    storage?.setItem(key, on ? "1" : "0");
  } catch {
    // catch-ok: privat vindue eller blokeret lager; valget gaelder saa kun dette besoeg.
  }
}

// "Dage 70+": et tal pr. rytter. Feltet mangler hele vejen (flag off, fejl) =
// null = en streg, aldrig et opdigtet 0. Feltet findes men rytteren er ikke
// med = 0 dage.
export function daysOverLimit(
  byRider: Record<string, number> | null | undefined,
  riderId: string,
): number | null {
  if (!byRider) return null;
  const n = Number(byRider[riderId] ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}
