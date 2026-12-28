// Udloeseren "dagens loebsdage lukker" (#4847, fase B4).
// ============================================================================
// Spec: docs/superpowers/specs/2026-09-06-traening-pr-loebsdag-og-traeningsscore-design.md
//       §3.1 ("Udloeser"), §3.2 ("Udloeser og kapacitet"), §7 G6.
// Ejer-beslutninger 15/9: docs/TRAINING_RULES.md §13.3 beslutning 3 + 4.
//
// HVAD DEN ER. EEN samlet sweep pr. KALENDERDAG der koerer ALLE dagens loebsdage i
// ALLE divisioner i EEN koersel. Den erstatter IKKE trainingSweep.js — den loeber
// ved siden af og tager over naar `training_tick_per_race_day` er on (se §"To sweeps"
// nedenfor). Flag off ⇒ den returnerer { ran:false, skipped:"flag_off" } uden et
// eneste DB-kald ud over selve flag-opslaget.
//
// DE TO BETINGELSER (ejer 15/9, beslutning 3+4) — BEGGE skal vaere opfyldt:
//   1. Klokken er mindst 20:00 DANSK tid. Maalt aktivitet: kl. 16 = 218 aktive
//      spillerdage/time, 17-20 ≈ 185-199, 21 = 127. Kl. 20 er "dagens oejeblik":
//      sent nok til at dagens loeb er kaldt hjem, tidligt nok til at rapporten
//      bliver laest samme aften.
//   2. Dagens SIDSTE finalization er faerdig. En etape der stadig afvikles eller
//      sidder i en halv afslutning (races.finalize_state != null, #4147) ville
//      ellers give rytteren en TRAENINGSDAG for en loebsdag han faktisk KOERTE —
//      dailyTrainingEngine.js's racedToday-opslag ville simpelthen ikke se resultatet
//      endnu. Vi UDSKYDER derfor i stedet for at gaette.
//
// MAKS-VENTETID OG ALARM. En etape der haenger maa ikke koste hele bestanden en
// loebsdags udvikling: en udeblevet loebsdag kan ikke hentes igen (noeglen er
// (team, season, game_day), og i morgen er det en anden game_day). Efter
// MAX_WAIT_HOUR koerer sweepen derfor ALLIGEVEL og fyrer en alarm med praecis hvilke
// etaper der stadig var aabne. Byttet er bevidst: en haandfuld ryttere faar en
// traeningsdag hvor de skulle have haft en loebsdag (udbyttet er i samme
// stoerrelsesorden — se dailyTraining.js' RACE_DEV_CONFIG.devMult 1.15), mod at
// HELE bestanden ellers mistede dagen.
//
// IDEMPOTENS. Tre lag, i den raekkefoelge:
//   a) overlap-guard (modul-lokal) — samme moenster som stage-scheduleren fik efter
//      #2090. Sweepen tager 130-150 s i dag og ca. 5x det ved 5 loebsdage/dag; et
//      5-min-tick ville ellers starte tick nr. 2 OVENI.
//   b) dags-claim (modul-lokal) — naar dagen er koert faerdig, springer resten af
//      dagens ticks over uden DB-arbejde.
//   c) det PARTIELLE unikke index paa training_day_runs (team_id, season_id,
//      COALESCE(squad,'senior'), game_day) — den ENESTE af de tre der overlever en
//      proces-genstart, og derfor den der faktisk BAERER idempotensen. a) og b) er
//      kapacitet, ikke korrekthed.
//
// AKSE-FAELDEN (CALENDAR_RULES §0). `game_day` LAESES fra race_stage_schedule.game_day.
// Den udledes ALDRIG af scheduled_at — `scheduled_at` bruges KUN til at afgraense
// hvilke raekker der hoerer til DAGENS danske kalenderdoegn.
//
// Refs #4847 #4846 #4850 #4620 #2090 #4147

import { copenhagenHour, copenhagenDateString, copenhagenMidnightUTC } from "./copenhagenTime.js";
import { isDailyTrainingEnabled } from "./dailyTrainingFlag.js";
import { isRaceDayEngineEnabled } from "./raceDayEngineFlag.js";
import { isTrainingTickPerRaceDayEnabled } from "./trainingTickRaceDayFlag.js";
import { runTeamTrainingDay, isLegacyLoadingReservation, isReclaimableLegacyReservation } from "./dailyTrainingEngine.js";
import { resolveCalendarRaceDayTarget } from "./trainingRaceDayTick.js";
import { fetchAllRows } from "./supabasePagination.js";
import { isTrainingConditionPerDateEnabled } from './trainingDateConditionFlag.js';
import { isLegacyCalendarTickTeam, runNormalizedTrainingDateSweep } from './trainingDateClose.js';
import { isCalendarTickAiOnly } from './trainingCalendarTickFlag.js'; // #6110 ejer 19/11
import { startRaceSessionSettlementAfterStages } from './trainingSettleRaceSession7982.js';
import { withFixedDateGameDays } from './trainingFixedDateDays9727.js';
import { captureException as sentryCapture } from "./sentry.js"; // #8914
import { trainingDateContractApplies } from "./trainingCalendarGuard8914.js"; // #8914
import { isSeniorSquadRow, withSeniorSquadScope } from "./squads.js"; // #8914
// #8914: spaend-reglen bor i et rent modul (genbruges af kalendervagten); re-eksporteret her.
import {
  MAX_GAME_DAY_CATCH_UP, MAX_TRAINING_DAYS_PER_DATE, TrainingDateSpanError, NO_PRIOR_GAME_DAY,
  gameDaysByDivision, gameDaySpansByDivision,
} from "./trainingDateSpans.js";
export {
  MAX_GAME_DAY_CATCH_UP, MAX_TRAINING_DAYS_PER_DATE, TrainingDateSpanError, NO_PRIOR_GAME_DAY,
  gameDaysByDivision, gameDaySpansByDivision,
};

/**
 * Fjern den indlejrede `races`-join fra etape-rækkerne, så resten af filen ser
 * præcis de samme felter som før (race_id, stage_number, game_day, scheduled_at).
 * @param {Array<Record<string, any>>|null|undefined} rows
 * @returns {Array<{race_id: string, stage_number: number, game_day: number, scheduled_at: string}>}
 */
function stripJoin(rows) {
  return (rows ?? []).map(({ races: _join, ...rest }) => /** @type {any} */ (rest));
}

/**
 * #6759: hvilke division-loese hold har en legacy-raekke for datoen, der betyder
 * "faerdig"? En uafregnet "loading"-reservation taeller IKKE som koert: sweepen kalder
 * motoren, der enten frigiver en forældet reservation og afregner (hoejst én gang)
 * eller kaster en retryable fejl for en frisk, saa datoen ikke caches som faerdig
 * foer holdet er afregnet. Afregnede raekker og "writing"-raekker springes over.
 * @param {{supabase: any, tickDate: string}} args
 * @returns {Promise<Set<string>>}
 */
export async function loadLegacyRunBlockingTeamIds({ supabase, tickDate }) {
  const rows = await fetchAllRows(() => supabase.from("training_day_runs")
    .select("team_id, stage:report->>stage")
    .eq("tick_date", tickDate).is("game_day", null).order("team_id"));
  return new Set(rows.filter((row) => !isLegacyLoadingReservation(row)).map((row) => row.team_id));
}

/** Tidligste danske klokketime sweepen maa koere (ejer 15/9, beslutning 4). */
export const SWEEP_FROM_HOUR = 20;

/**
 * Efter denne danske klokketime venter vi ikke laengere paa en haengende
 * finalization — vi koerer og alarmerer. Tre timers slack fra kl. 20 er rundhaandet
 * i forhold til den maalte stage-scheduler-kadence (5 min) og #4147-vagtens
 * 10-minutters stuck-marker-graense.
 */
export const MAX_WAIT_HOUR = 23;

/** Standard-truppen. #4620 giver senere U23/junior deres egen loebsdags-akse. */
export const DEFAULT_SQUAD = "senior";

/**
 * Hvor mange hold der traenes samtidig. 1 = sekventielt, praecis som
 * trainingSweep.js koerer i dag. G6-harnessen (backend/scripts/dev/
 * trainingDayCloseCapacity.mjs) maaler hvad tallet betyder for varigheden;
 * vaerdien her er den KONSERVATIVE default, ikke et maal.
 */
export const TEAM_CONCURRENCY = 1;

/**
 * #5911: hold-paralleliteten i den NORMALISEREDE datoafregning (den sti prod koerer,
 * `training_condition_per_date` on). Den gamle sti ovenfor beholder TEAM_CONCURRENCY:
 * dens plan har samme hold flere gange i traek (én post pr. loebsdag), og de poster
 * maa aldrig koere samtidig.
 *
 * Tallet laeses fra app_config-noeglen nedenfor. Mangler den, er den ugyldig, eller
 * fejler opslaget, er svaret 1 = praecis den sekventielle afregning fra foer. At
 * haeve tallet er et ejer-skridt efter load-test-gaten (#5904), ikke en kode-default:
 * det flytter skrivetryk, ikke resultater (holdene er uafhaengige, se
 * `forEachTeamBounded` i trainingDateClose.js og paritetstesten).
 */
export const TEAM_CONCURRENCY_CONFIG_KEY = "training_day_close_team_concurrency";

/** Loft paa app_config-vaerdien, saa en tastefejl ikke kan aabne hundredvis af kald. */
export const MAX_TEAM_CONCURRENCY = 16;

/**
 * PUR: app_config-vaerdi → hold-parallelitet. Tal eller tal-streng (jsonb gemmer
 * begge), afrundet ned og klemt til 1..MAX_TEAM_CONCURRENCY. Alt andet ⇒ 1.
 * @param {unknown} raw
 * @returns {number}
 */
export function parseTeamConcurrency(raw) {
  const text = typeof raw === "string" ? raw.trim() : raw;
  const n = typeof text === "number" ? text : typeof text === "string" && /^\d+$/.test(text) ? Number(text) : NaN;
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(MAX_TEAM_CONCURRENCY, Math.floor(n));
}

/**
 * I/O: laes hold-paralleliteten. Kaster aldrig: et kapacitets-knap maa ikke kunne
 * vaelte aftenens afregning.
 * @param {object} supabase
 * @returns {Promise<number>}
 */
export async function resolveTeamConcurrency(supabase) {
  try {
    const { data, error } = await supabase
      .from("app_config")
      .select("value")
      .eq("key", TEAM_CONCURRENCY_CONFIG_KEY)
      .maybeSingle();
    if (error) return 1;
    return parseTeamConcurrency(data?.value ?? null);
  } catch {
    // best-effort: ukendt knap-vaerdi ⇒ den sekventielle afregning (1), som er den
    // sikre side. Afregningen selv koerer videre og fejler/alarmerer paa sine egne vilkaar.
    return 1;
  }
}

// ── Modul-lokal tilstand (lag a + b i idempotens-kaskaden) ───────────────────
let sweepRunning = false;
let lastCompletedDate = null;
// #4848: off-season logges ÉN gang pr. dansk dato (se runTrainingDayCloseSweep).
let lastOffSeasonLogDate = null;

/** Kun til test: nulstil overlap-guard, dags-claim og off-season-loggen. */
export function __resetTrainingDayCloseStateForTests() {
  sweepRunning = false;
  lastCompletedDate = null;
  lastOffSeasonLogDate = null;
}

/** Kun til test/ops: er en sweep i gang lige nu? */
export function isTrainingDayCloseSweepRunning() {
  return sweepRunning;
}

/**
 * PUR: er dansk tid inden for sweep-vinduet?
 * @param {Date} [now]
 * @returns {boolean}
 */
export function shouldSweepNow(now = new Date()) {
  return copenhagenHour(now) >= SWEEP_FROM_HOUR;
}

/**
 * PUR: er maks-ventetiden paa en haengende finalization udloebet?
 * @param {Date} [now]
 * @returns {boolean}
 */
export function waitedLongEnough(now = new Date()) {
  return copenhagenHour(now) >= MAX_WAIT_HOUR;
}

/**
 * PUR: hvilke af dagens etaper er endnu IKKE lukket?
 *
 * En etape regnes lukket naar BEGGE holder:
 *   - loebet har afviklet mindst saa mange etaper som etapens nummer
 *     (races.stages_completed >= stage_number), og
 *   - loebet baerer INGEN halv trin-markering (races.finalize_state == null, #4147).
 *
 * Et loeb der slet ikke findes i `raceById` regnes som AABENT — en manglende raekke
 * er en ukendt tilstand, og den fail-safe der udskyder er den rigtige her (vi
 * risikerer hoejst at vente til MAX_WAIT_HOUR).
 *
 * @param {Array<{race_id: string, stage_number: number, game_day: number}>} stageRows
 * @param {Map<string, {stages_completed?: number, finalize_state?: unknown, cancelled_at?: string|null}>} raceById
 * @returns {Array<{race_id: string, stage_number: number, reason: string}>}
 */
export function pendingStagesFor(stageRows, raceById) {
  const pending = [];
  for (const row of stageRows ?? []) {
    const race = raceById.get(row.race_id);
    if (!race) {
      pending.push({ race_id: row.race_id, stage_number: row.stage_number, reason: "race_missing" });
      continue;
    }
    // #9205: et aflyst loeb (cancelled_at) koeres aldrig; dets etaper er lukkede, selv om
    // stages_completed bliver 0. Ellers ventede dagslukningen til MAX_WAIT_HOUR med alarm.
    if (race.cancelled_at) continue;
    const completed = Number(race.stages_completed ?? 0);
    if (!Number.isFinite(completed) || completed < Number(row.stage_number)) {
      pending.push({ race_id: row.race_id, stage_number: row.stage_number, reason: "stage_not_run" });
      continue;
    }
    if (race.finalize_state != null) {
      pending.push({ race_id: row.race_id, stage_number: row.stage_number, reason: "finalizing" });
    }
  }
  return pending;
}

/**
 * PUR: divisions-id → divisionens loeb-id'er. Input til det per-divisions opslag
 * af "sidste loebsdag foer i dag". Loeb uden division springes over — de hoerer
 * ikke til en akse (samme semantik som `gameDaysByDivision`).
 *
 * @param {Array<{id: string, league_division_id?: string|null}>} raceRows
 * @returns {Map<string, string[]>}
 */
export function groupRaceIdsByDivision(raceRows) {
  const out = new Map();
  for (const row of raceRows ?? []) {
    const divisionId = row?.league_division_id ?? null;
    if (!divisionId || !row.id) continue;
    if (!out.has(divisionId)) out.set(divisionId, []);
    out.get(divisionId).push(row.id);
  }
  return out;
}

/**
 * I/O: hoejeste loebsdag FOER dagens danske kalenderdoegn, pr. division.
 *
 * Een lille query pr. division, hver bounded af `.limit(1)` paa en
 * `order by game_day desc`. `game_day` LAESES; `scheduled_at` bruges kun som filter.
 *
 * ANTAL: `loadDayCloseSpans` sender kun divisioner MED etaper i dag. Det er ikke fire:
 * prod har 15 `league_division_id`'er (maalt 24/9, alle med loeb i den aktive saeson),
 * fordi en tier kan have flere puljer og trupper. Sammen med
 * `loadLastRaceDateByDivision` er det derfor op til 30 SEKVENTIELLE opslag pr. aften
 * (to pr. division) — smaa og bounded, men sekventielle.
 *
 * TRE SVAR, og de maa ikke blandes sammen (#4846):
 *   · et tal ⇒ divisionens sidste loebsdag foer i dag.
 *   · NO_PRIOR_GAME_DAY ⇒ opslaget LYKKEDES og fandt intet: i dag er divisionens
 *     foerste loebsdato, og spaendet starter paa loebsdag 0.
 *   · null ⇒ opslaget FEJLEDE (eller svarede med en ulaeselig raekke). FAIL-SAFE:
 *     kun dagens EGNE loebsdage tickes. Vi mister i vaerste fald de tomme dage foran;
 *     vi opfinder aldrig en loebsdag paa et gaet.
 *
 * @param {{supabase: object, raceIdsByDivision: Map<string, string[]>, dayStart: Date}} args
 * @returns {Promise<Map<string, number|null>>}
 */
export async function loadPriorMaxGameDayByDivision({ supabase, raceIdsByDivision, dayStart }) {
  const out = new Map();
  for (const [divisionId, raceIds] of raceIdsByDivision) {
    if (!raceIds.length) { out.set(divisionId, null); continue; }
    try {
      const { data, error } = await supabase
        .from("race_stage_schedule")
        .select("game_day")
        // pagination-safe: limit(1) paa ÉN divisions loeb i ÉN saeson.
        .in("race_id", raceIds)
        .lt("scheduled_at", dayStart.toISOString())
        .order("game_day", { ascending: false })
        .limit(1);
      // Et svar der ikke er en liste er en ukendt tilstand, ikke "ingen raekker".
      if (error || !Array.isArray(data)) { out.set(divisionId, null); continue; }
      if (!data.length) { out.set(divisionId, NO_PRIOR_GAME_DAY); continue; }
      const raw = data[0]?.game_day;
      const gd = raw === null || raw === undefined ? NaN : Number(raw);
      out.set(divisionId, Number.isFinite(gd) ? gd : null);
    } catch {
      // best-effort: "sidste loebsdag foer i dag" er en BERIGELSE, ikke en
      // regel-gate. Kan den ikke besvares, tickes divisionens EGNE loebsdage som
      // hidtil — vi taber i vaerste fald en ren traeningsdag, og vi opfinder
      // aldrig en loebsdag paa et gaet. En fejl her maa derfor ikke vaelte
      // aftenens sweep for hele bestanden.
      out.set(divisionId, null);
    }
  }
  return out;
}

/**
 * I/O: er i dag divisionens SIDSTE loebsdato? (#4846, kanten ved saesonens slutning)
 *
 * Een lille query pr. division, bounded af `.limit(1)`: findes der en etape planlagt
 * EFTER dagens danske kalenderdoegn? `scheduled_at` bruges kun som filter — ingen
 * loebsdag udledes af det (akse-faelden, CALENDAR_RULES §0).
 *
 * TRE SVAR, samme disciplin som `loadPriorMaxGameDayByDivision`:
 *   · true  ⇒ opslaget LYKKEDES og fandt intet efter i dag: sidste loebsdato.
 *   · false ⇒ der ligger etaper efter i dag.
 *   · null  ⇒ opslaget FEJLEDE. FAIL-SAFE: spaendet forlaenges ikke. Vi taber i
 *     vaerste fald de tomme loebsdage efter saesonens sidste loeb; vi skriver aldrig
 *     en loebsdag paa et gaet.
 *
 * @param {{supabase: object, raceIdsByDivision: Map<string, string[]>, dayEnd: Date}} args
 * @returns {Promise<Map<string, boolean|null>>}
 */
export async function loadLastRaceDateByDivision({ supabase, raceIdsByDivision, dayEnd }) {
  const out = new Map();
  for (const [divisionId, raceIds] of raceIdsByDivision) {
    if (!raceIds.length) { out.set(divisionId, null); continue; }
    try {
      const { data, error } = await supabase
        .from("race_stage_schedule")
        .select("game_day")
        // pagination-safe: limit(1) paa ÉN divisions loeb i ÉN saeson — et
        // eksistens-opslag, ikke en liste.
        .in("race_id", raceIds)
        .gte("scheduled_at", dayEnd.toISOString())
        .limit(1);
      if (error || !Array.isArray(data)) { out.set(divisionId, null); continue; }
      out.set(divisionId, data.length === 0);
    } catch {
      // best-effort: forlaengelsen er en BERIGELSE af aftenens spaend, ikke en
      // regel-gate. Kan den ikke besvares, slutter spaendet paa dagens hoejeste
      // loebsdag som hidtil, og en fejl her maa ikke vaelte sweepen for hele
      // bestanden.
      out.set(divisionId, null);
    }
  }
  return out;
}

/**
 * PUR: aksens sidste loebsdag pr. division — kun for de divisioner hvor i dag BEVISLIGT
 * er den sidste loebsdato (`true` fra `loadLastRaceDateByDivision`).
 *
 * Aksen er 0-baseret (§0b), saa med `raceDaysPerSeason` loebsdage er den sidste
 * loebsdag `raceDaysPerSeason - 1`. Et ukendt eller ugyldigt maal giver en TOM map —
 * ingen forlaengelse, samme fail-safe som et fejlet opslag.
 *
 * Maalet SKAL vaere kalenderens eget (`resolveCalendarRaceDayTarget`): et arvet maal paa
 * en saeson hvis kalender er pakket uden et, peger ud over aksens ende.
 *
 * @param {{lastRaceDateByDivision: Map<string, boolean|null>, raceDaysPerSeason: number|null}} args
 * @returns {Map<string, number>}
 */
export function axisEndByDivisionFor({ lastRaceDateByDivision, raceDaysPerSeason }) {
  const out = new Map();
  const n = raceDaysPerSeason === null || raceDaysPerSeason === undefined ? NaN : Number(raceDaysPerSeason);
  if (!Number.isSafeInteger(n) || n <= 0) return out;
  for (const [divisionId, isLast] of lastRaceDateByDivision ?? []) {
    if (isLast === true) out.set(divisionId, n - 1);
  }
  return out;
}

/**
 * I/O: aftenens fulde spaend pr. division — EEN sandhed for sweepen OG knappen
 * (ejer 15/9, beslutning 3: "samme betingelse som sweepen").
 *
 * Kun divisioner MED etaper i dag kan faa et spaend (`gameDaySpansByDivision`), saa
 * kun deres akse slaas op: hoejst to smaa, bounded queries pr. division.
 *
 * `raceDaysPerSeason` er en DOVEN kilde til maalet: den kaldes kun hvis mindst een
 * division er paa sin sidste loebsdato, saa knappens status-opslag ikke betaler et
 * saeson-opslag de andre 27 aftener. Kaster den eller svarer den ikke et tal,
 * forlaenges intet. Begge kaldere svarer med kalenderens EGET saesonmaal
 * (`resolveCalendarRaceDayTarget`): en saeson uden eget tal forlaenges ikke.
 *
 * @param {object} args
 * @param {object} args.supabase
 * @param {Array<{id: string, league_division_id?: string|null}>} args.raceRows
 * @param {Array<{race_id: string, game_day: number}>} args.todaysStages
 * @param {Date} args.dayStart
 * @param {Date} args.dayEnd
 * @param {() => (number|null|Promise<number|null>)} args.raceDaysPerSeason
 * @returns {Promise<Map<string, {gameDays: number[], skippedGameDays: number[], droppedExtensionGameDays: number[]}>>}
 */
export async function loadDayCloseSpans({
  supabase, raceRows, todaysStages, dayStart, dayEnd, raceDaysPerSeason,
}) {
  const divisionByRace = new Map((raceRows ?? []).map((r) => [r.id, r.league_division_id ?? null]));
  const todaysDivisions = new Set(gameDaysByDivision(todaysStages, divisionByRace).keys());
  const raceIdsByDivision = new Map(
    [...groupRaceIdsByDivision(raceRows)].filter(([divisionId]) => todaysDivisions.has(divisionId)),
  );
  // #8389: to uafhaengige opslag, der begge selv fanger deres fejl; de venter ikke paa hinanden.
  const [priorMaxByDivision, lastRaceDateByDivision] = await Promise.all([
    loadPriorMaxGameDayByDivision({ supabase, raceIdsByDivision, dayStart }),
    loadLastRaceDateByDivision({ supabase, raceIdsByDivision, dayEnd }),
  ]);

  let axisEndByDivision = null;
  if ([...lastRaceDateByDivision.values()].some((isLast) => isLast === true)) {
    let target = null;
    try {
      target = await raceDaysPerSeason?.();
    } catch {
      // best-effort: et maal der ikke kan slaas op betyder "forlaeng ikke" — den
      // samme fail-safe som et fejlet sidste-dato-opslag. Aftenens egne loebsdage
      // koeres stadig; de tomme dage efter sidste loeb er det eneste der kan tabes.
      target = null;
    }
    axisEndByDivision = axisEndByDivisionFor({ lastRaceDateByDivision, raceDaysPerSeason: target });
  }
  return gameDaySpansByDivision(todaysStages, divisionByRace, priorMaxByDivision, { axisEndByDivision });
}

/**
 * #9240: forventede spring uden etaper er info for seniorpuljerne. Databasens
 * claim er fælles for sweep-instancer og overlever deploy. Spændet returneres
 * uanset logningen, så diagnostik aldrig stopper afregningen.
 */
export function makeLoggedDayCloseSpanLoader({ logger = console, load = loadDayCloseSpans } = {}) {
  return async (args) => {
    const spans = await load(args);
    const seniorDivisions = new Set(args.raceRows.filter(isSeniorSquadRow).map((race) => race.league_division_id));
    const skipped = [...spans]
      .filter(([divisionId, span]) => seniorDivisions.has(divisionId) && span.perDateSkippedGameDays.length)
      .map(([divisionId, span]) => `${divisionId}:${span.perDateSkippedGameDays.join("/")}`)
      .sort();
    if (!skipped.length) return spans;

    try {
      const { data: claimed, error } = await args.supabase.rpc("claim_training_date_cap_log", {
        p_tick_date: copenhagenDateString(args.dayStart), p_skipped: skipped,
      });
      // During roll-out, the writer can start before auto-migrate.
      if (error && !["42883", "PGRST202"].includes(error.code)) throw error;
      if (claimed === true) logger.info?.(
        `  Traenings-lukning: dato-loftet (${MAX_TRAINING_DAYS_PER_DATE} pr. dato) sprang loebsdag(e) uden etape over i ${skipped.length} seniordivision(er): ${skipped.slice(0, 20).join(", ")}`,
      );
    } catch (error) {
      // best-effort: a diagnostic claim must never stop training settlement.
      logger.error?.("Traenings-lukning: kunne ikke registrere dato-loftets spring", error.message);
    }
    return spans;
  };
}

/**
 * PUR: hvad skal koeres, for hvem?
 *
 * Bygger den fulde arbejdsliste FOER foerste write, saa kapaciteten (G6) kan maales
 * paa ét tal i stedet for at vokse undervejs.
 *
 * AI-HOLD UDEN `league_division_id` (4 maalt 6/9 blandt 362 berettigede hold) har
 * ingen loebsdags-akse. DE FAAR ET DEFINERET SVAR, ikke en stille stopper: praecis
 * ÉT tick paa den GAMLE kalenderdags-noegle (gameDay = null), som
 * dailyTrainingEngine.js's fail-safe-kaskade i forvejen falder tilbage til. De
 * udvikler sig altsaa videre i samme takt som i dag — de foelger bare ikke
 * loebsdags-aksen, fordi de ikke HAR en.
 *
 * PARKEREDE HOLD (#6536) faar INTET tick. Parkering nulstiller league_division_id
 * (managerParking.js), saa et parkeret menneskehold lignede foer et division-loest
 * AI-hold og fik et legacy-tick hver aften. Et parkeret hold er uroert ud over
 * parked_at. Legacy-grenen gaelder hold uden division der ikke er parkeret
 * (isLegacyCalendarTickTeam), inkl. nye menneskehold oprettet uden division.
 *
 * @param {object} args
 * @param {Array<{id: string, league_division_id?: string|null, is_ai?: boolean|null, parked_at?: string|null}>} args.teams
 * @param {Map<string, number[]>} args.gameDaysByDivisionMap
 * @param {Set<string>} args.alreadyRanRaceDayKeys  — `${teamId}#${squad}#${gameDay}`
 * @param {Set<string>} args.alreadyRanLegacyTeamIds
 * @param {string} [args.squad]
 * `dateGameDays` (#4629) er divisionens HELE liste for datoen, ogsaa de allerede
 * koerte: programslottet er loebsdagens plads paa den liste, ikke paa restplanen.
 *
 * @returns {Array<{teamId: string, gameDay: number|null, squad: string, dateGameDays?: number[]}>}
 */
export function buildSweepPlan({
  teams, gameDaysByDivisionMap, alreadyRanRaceDayKeys, alreadyRanLegacyTeamIds, squad = DEFAULT_SQUAD,
  calendarTickAiOnly = false, // #6110 ejer 19/11: kun AI-hold uden division faar reservevejens tick
}) {
  const plan = [];
  for (const team of teams ?? []) {
    if (team.parked_at != null) continue; // samme regel som managerParking.isParkedTeam
    const divisionId = team.league_division_id ?? null;
    if (!divisionId) {
      if (isLegacyCalendarTickTeam(team, { aiOnly: calendarTickAiOnly }) && !alreadyRanLegacyTeamIds.has(team.id)) {
        plan.push({ teamId: team.id, gameDay: null, squad });
      }
      continue;
    }
    const dateGameDays = gameDaysByDivisionMap.get(divisionId) ?? [];
    for (const gameDay of dateGameDays) {
      if (alreadyRanRaceDayKeys.has(`${team.id}#${squad}#${gameDay}`)) continue;
      plan.push({ teamId: team.id, gameDay, squad, dateGameDays });
    }
  }
  return plan;
}

/**
 * I/O: saesonens loeb til dagslukningen. #9205: cancelled_at med, saa et aflyst loeb ikke
 * holder dagen aaben. Foer migrationen findes kolonnen ikke: hent uden (intet er aflyst endnu),
 * samme fallback som trainingDateReadiness.loadTrainingDateRaces.
 */
const DAY_CLOSE_RACE_COLUMNS = "id, league_division_id, squad, stages_completed, finalize_state";
export function isMissingCancelledAtColumn(error) {
  if (error?.code !== "42703" && error?.code !== "PGRST204") return false;
  return String(error?.message ?? "").includes("cancelled_at");
}
// `extraColumns` (#9727): the status page takes the season's dates along on this read.
export async function loadDayCloseRaces(supabase, seasonId, divisionId = null, extraColumns = "") {
  const build = (columns) => {
    let q = supabase.from("races").select(columns).eq("season_id", seasonId);
    if (divisionId) q = q.eq("league_division_id", divisionId);
    return q;
  };
  // schema-columns-ok: finalize_state (#4147) og cancelled_at (database/2026-12-05-9205-race-cancelled-no-field.sql, applied post-merge).
  const res = await build(`${DAY_CLOSE_RACE_COLUMNS}, cancelled_at${extraColumns}`);
  if (res?.error && isMissingCancelledAtColumn(res.error)) return build(`${DAY_CLOSE_RACE_COLUMNS}${extraColumns}`);
  return res;
}

/**
 * Slaa dagens LUKKE-TILSTAND op — den betingelse BAADE sweepen og den frivillige
 * knap "Koer dagens traening nu" haenger paa (ejer 15/9, beslutning 3: "samme
 * betingelse som sweepen"). Een sandhed, to forbrugere.
 *
 * `divisionId` afgraenser til EEN divisions loebsdage (knappen: holdets egne).
 * Udeladt ⇒ hele bestanden (sweepen).
 *
 * FAIL-SAFE: kaster aldrig. Alt der ikke kan besvares giver closed:false med en
 * `reason` — en ukendt tilstand maa ikke kunne AABNE knappen.
 *
 * `seasonNumber` er valgfri. Udeladt slaas den op (dovent, kun paa saesonens sidste
 * loebsdato — se `loadDayCloseSpans`), saa knappen forlaenger spaendet med SAMME maal
 * som sweepen. Fejler opslaget, forlaenges intet: knappen koerer da faerre dage end
 * sweepen ville, og aftenens sweep samler resten op (alreadyRan-noeglerne springer de
 * allerede koerte over). Faerre er den sikre side; flere ville vaere et gaet.
 *
 * @param {{supabase: object, seasonId: string, now?: Date, divisionId?: string|null, seasonNumber?: number|null}} args
 * @returns {Promise<{closed: boolean, reason: string, gameDays: number[], pending: number}>}
 */
export async function resolveDayCloseStatus({
  supabase, seasonId, now = new Date(), divisionId = null, seasonNumber = undefined, includeStages = false,
  captureExceptionFn = sentryCapture,
}) {
  const empty = { closed: false, reason: "unknown", gameDays: [], pending: 0 };
  if (!supabase?.from || !seasonId) return { ...empty, reason: "bad_args" };
  try {
    const { data: races, error: racesError } = await loadDayCloseRaces(supabase, seasonId, divisionId, ", created_at, seasons!inner(number, start_date)");
    if (racesError) return { ...empty, reason: "races_error" };
    const raceRows = races ?? [];
    // #9727: samme datoregel som sweepen og "Traen nu", ogsaa for en ny gruppe uden etape i dag.
    // Fejler opslaget, gaelder etapernes egne dage: faerre dage er den sikre side (se ovenfor).
    // Saesonens nummer og startdato foelger med loebene, saa siden ikke venter paa et opslag mere
    // (loftet i riderFatigueNowCalls7801). Kun en gruppe helt uden loeb slaar saesonen op selv.
    const anchor = raceRows[0]?.seasons;
    const withDateDays = async (stages, gameDaysByDivision) => {
      if (raceRows.length && !anchor) return gameDaysByDivision;
      try {
        return await withFixedDateGameDays({
          supabase, season: { id: seasonId, number: seasonNumber ?? undefined, ...anchor }, tickDate: copenhagenDateString(now),
          races: raceRows, divisionIds: divisionId ? [divisionId] : null, stages, gameDaysByDivision,
        });
      } catch (error) {
        captureExceptionFn?.(error, { tags: { flow: "training_day_close_status", read: "fixed_date_days" } });
        return gameDaysByDivision;
      }
    };
    if (!raceRows.length) {
      const own = divisionId ? (await withDateDays([], new Map())).get(divisionId) : null;
      return { closed: true, reason: "no_races", gameDays: own ?? [], pending: 0 };
    }

    const raceById = new Map(raceRows.map((r) => [r.id, r]));

    const dayStart = copenhagenMidnightUTC(now);
    const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
    // pagination-safe: afgraenset til ÉT dansk kalenderdoegn, og naar `divisionId`
    // er sat endda til ÉN division. D1 koerer 5 slots/dag, saa raekkerne er i
    // titals-, ikke tusindtals-omraadet (PostgREST's loft er 1000).
    // S4 28/9: sæsonen filtreres I databasen (races!inner-join) i stedet for at
    // sende alle sæsonens race-id'er i URL'en. Med ungdomsløbene har S4 ~500 løb
    // (~19 KB URL), og requesten døde som "fetch failed" før den nåede PostgREST.
    // pagination-safe: ét dansk kalenderdøgn (titals rækker), se ovenfor.
    let stagesQuery = supabase
      .from("race_stage_schedule") // pagination-safe: season + one Danish calendar day, well below 1000 stages.
      .select("race_id, stage_number, game_day, scheduled_at, races!inner(season_id, league_division_id)")
      .eq("races.season_id", seasonId)
      .gte("scheduled_at", dayStart.toISOString())
      .lt("scheduled_at", dayEnd.toISOString());
    if (divisionId) stagesQuery = stagesQuery.eq("races.league_division_id", divisionId);
    const { data: stageRows, error: stageError } = await stagesQuery;
    if (stageError) return { ...empty, reason: "stages_error" };

    const todaysStages = stripJoin(stageRows).filter((row) => raceById.has(row.race_id));
    const pending = pendingStagesFor(todaysStages, raceById);
    // #4847 (ejer-regel 4): knappen skal vise SAMME loebsdage som sweepen vil koere,
    // inklusive de rene traeningsdage i hullet — ellers ville fladen love faerre dage
    // end den faktisk kunne koere. Een sandhed, to forbrugere (ejer 15/9, beslutning 3).
    // #4846: samme loader som sweepen, altsaa ogsaa de to kanter (loebsdag 0 og
    // dagene efter saesonens sidste loeb).
    const spansByDivision = await loadDayCloseSpans({
      supabase, raceRows, todaysStages, dayStart, dayEnd,
      raceDaysPerSeason: async () => {
        if (seasonNumber !== undefined && seasonNumber !== null) {
          return resolveCalendarRaceDayTarget({ seasonNumber });
        }
        const { data: season, error: seasonError } = await supabase
          .from("seasons")
          .select("number")
          .eq("id", seasonId)
          .maybeSingle();
        // `Number(null)` er 0 — en raekke uden nummer maa ikke blive "saeson 0".
        const raw = seasonError ? null : season?.number;
        const n = raw === null || raw === undefined ? NaN : Number(raw);
        // Ukendt saesonnummer, eller en saeson uden eget maal i kalenderen ⇒ ingen
        // forlaengelse (se doc-blokken).
        return Number.isFinite(n) ? resolveCalendarRaceDayTarget({ seasonNumber: n }) : null;
      },
    });
    const daysByDivision = await withDateDays(todaysStages, new Map([...spansByDivision].map(([id, span]) => [id, span.gameDays])));
    const gameDays = [...new Set([...daysByDivision.values()].flat())].sort((a, b) => a - b);

    const stageContext = includeStages ? {
      stages: todaysStages,
      divisionRaceIds: [...raceById.keys()],
      hasRecordedStage: todaysStages.some((stage) =>
        Number(raceById.get(stage.race_id)?.stages_completed) >= Number(stage.stage_number)),
    } : {};
    if (pending.length > 0) {
      return { closed: false, reason: "awaiting_finalization", gameDays, pending: pending.length, ...stageContext };
    }
    return { closed: true, reason: "closed", gameDays, pending: 0, ...stageContext };
  } catch (err) {
    // best-effort: en netvaerks-/synkron fejl maa ALDRIG kunne AABNE knappen eller
    // sweepen. En ukendt tilstand svarer "ikke lukket"; naeste cron-tick (5 min)
    // spoerger igen. #8914 (Fables fund): fejlen sluges ikke laengere tavst. En
    // `TrainingDateSpanError` heler ikke sig selv (kalenderen er forkert), og S6 viste,
    // at knappen kan staa lukket for alle uden spor. Den gaar til Sentry, droslet pr.
    // besked, fordi status-opslaget koeres ved hver sidevisning.
    // Det injicerede ur styrer ogsaa drosslingen (AGENTS regel 16): ingen skjult
    // `Date.now()`, saa testene kan rykke uret forbi intervallet.
    const nowMs = now instanceof Date ? now.getTime() : Number(new Date(now));
    captureDayCloseStatusError(err, { seasonId, divisionId }, captureExceptionFn, Number.isFinite(nowMs) ? nowMs : Date.now());
    // Samme `reason` som foer: fladerne kender kun "exception" (ingen ny spillertekst).
    return { ...empty, reason: "exception" };
  }
}

/** #8914: hoejst én Sentry-capture pr. fejlbesked pr. interval (status-opslaget er hyppigt). */
export const DAY_CLOSE_STATUS_CAPTURE_INTERVAL_MS = 10 * 60 * 1000;
const dayCloseStatusCapturedAt = new Map();

/** Kun til test: nulstil drosslingen af status-opslagets Sentry-captures. */
export function __resetDayCloseStatusCaptureForTests() {
  dayCloseStatusCapturedAt.clear();
}

function captureDayCloseStatusError(err, { seasonId, divisionId }, captureExceptionFn, nowMs = Date.now()) {
  if (typeof captureExceptionFn !== "function") return;
  const key = `${err?.code ?? err?.name ?? "Error"}|${err?.message ?? ""}`;
  const last = dayCloseStatusCapturedAt.get(key);
  if (last !== undefined && nowMs - last < DAY_CLOSE_STATUS_CAPTURE_INTERVAL_MS) return;
  dayCloseStatusCapturedAt.set(key, nowMs);
  if (dayCloseStatusCapturedAt.size > 200) dayCloseStatusCapturedAt.delete(dayCloseStatusCapturedAt.keys().next().value);
  try {
    captureExceptionFn(err instanceof Error ? err : new Error(String(err)), {
      tags: { area: "training-day-close-status", code: err?.code ?? "exception" },
      fingerprint: ["training-day-close-status", err?.code ?? err?.name ?? "exception"],
      seasonId, divisionId,
    });
  } catch {
    // best-effort: en fejlende alarm maa aldrig vaelte status-opslaget (fail-safe svaret
    // er allerede bestemt).
  }
}

/**
 * PUR: hvilke loebsdage gaelder for ÉT hold?
 *
 * `resolveDayCloseStatus` kaldes med `divisionId: team.league_division_id ?? null`,
 * og et NULL divisionId betyder dér "hele bestanden" — ikke "ingen loebsdage". Et
 * hold UDEN division ville derfor faa ALLE divisioners loebsdage tilbage.
 *
 * Det korrekte svar for et division-loest hold er det SAMME som sweepen giver
 * (`buildSweepPlan`): praecis ÉT tick paa den gamle kalenderdags-noegle, altsaa
 * `[null]`. Denne helper er den ene sandhed for de tre forbrugere — knappens
 * POST /api/training/run-today og de to GET-svar der viser knappens tilstand — saa
 * fladen ikke kan love andre loebsdage end POST'en faktisk koerer.
 *
 * @param {{teamDivisionId: string|null|undefined, gameDays: number[]|null|undefined}} args
 * @returns {Array<number|null>}
 */
export function teamGameDaysFromDayClose({ teamDivisionId, gameDays }) {
  if (!teamDivisionId) return [null];
  return gameDays ?? [];
}

/**
 * Koer den samlede daglige sweep.
 *
 * @param {object} args
 * @param {object} args.supabase      — service-role client
 * @param {Date}   [args.now]
 * @param {Function} [args.runDay]    — DI-hook; default runTeamTrainingDay
 * @param {Function} [args.onAlarm]   — kaldes med (Error, context) ved maks-ventetid
 * @param {object} [args.logger]
 * @returns {Promise<object>}
 */
export async function runTrainingDayCloseSweep(args = {}) {
  // ── a) Overlap-guard (#2090-moenstret, G6-krav) ─────────────────────────────
  // Kode-invariant: to sweeps kan ALDRIG vaere i luften samtidig i samme proces.
  // #5911: guarden tages SYNKRONT foer foerste await (flag-opslagene), ellers kan
  // stage-schedulerens tidlige start og 5-min-cron'en begge naa forbi tjekket.
  if (sweepRunning) {
    return { ran: false, skipped: "overlap" };
  }
  sweepRunning = true;
  const now = args.now ?? new Date();
  try {
    return await runTrainingDayCloseSweepGuarded({ ...args, now });
  } catch (error) {
    if (!(error instanceof TrainingDateSpanError)) throw error;
    captureDayCloseStatusError(error, { divisionId: error.divisionId }, args.captureExceptionFn ?? sentryCapture, now.getTime());
    throw error;
  } finally {
    sweepRunning = false;
  }
}

async function runTrainingDayCloseSweepGuarded({
  supabase,
  now = new Date(),
  runDay = runTeamTrainingDay,
  onAlarm = null,
  logger = console,
  runNormalized = runNormalizedTrainingDateSweep,
} = {}) {
  const tickDate = copenhagenDateString(now);

  // The normalized writer has durable per-rider work across midnight. It must
  // inspect that work BEFORE the legacy same-date cache and evening-only gate.
  if (await isTrainingConditionPerDateEnabled(supabase)) {
    if (!await isDailyTrainingEnabled(supabase)) return { ran: false, skipped: 'daily_training_off' };
    const teamConcurrency = await resolveTeamConcurrency(supabase);
    return await runNormalized({ supabase, now, runDay, onAlarm, logger, loadDaySpans: makeLoggedDayCloseSpanLoader({ logger }), teamConcurrency,
      loadLegacyRuns: loadLegacyRunBlockingTeamIds });
  }

  // ── b) Dags-claim ───────────────────────────────────────────────────────────
  if (lastCompletedDate === tickDate) {
    return { ran: false, skipped: "already_done_today", tickDate };
  }

  // ── Flag ────────────────────────────────────────────────────────────────────
  // `engineWrite` fordi en cron ingen viewer har (featureStage.js' skrive-gate).
  const raceDayTickOn = await isTrainingTickPerRaceDayEnabled(supabase, { engineWrite: true });
  if (!raceDayTickOn) return { ran: false, skipped: "flag_off" };

  const trainingOn = await isDailyTrainingEnabled(supabase);
  if (!trainingOn) return { ran: false, skipped: "daily_training_off" };

  // ── Betingelse 1: dansk tid >= kl. 20 ───────────────────────────────────────
  if (!shouldSweepNow(now)) return { ran: false, skipped: "before_window", tickDate };

  const startedAt = Date.now();
  try {
    // ── Aktiv saeson ──────────────────────────────────────────────────────────
    const { data: season, error: seasonError } = await supabase
      .from("seasons")
      .select("id, number")
      .eq("status", "active")
      .maybeSingle();
    if (seasonError) throw new Error(`seasons: ${seasonError.message}`);
    // ── Off-season (#4848): defineret, logget skip — ikke en stille no-op ─────
    // Mellem to sæsoner findes ingen løbsdags-akse at ticke paa. En off-season-dato
    // er IKKE en traeningsdag: intet tick (heller ikke tickets restitution), ingen historik, og
    // INGEN loebsdag springes over — aksen starter forfra i den nye saeson, og
    // `gameDaySpansByDivision` opfinder aldrig traeningsdage foer saesonens foerste
    // loebsdato. Samme regel som trainingSweep.js; én linje pr. dansk dato (cron er
    // 5-min), ASCII-only fordi det er ops-log. Dags-claimen saettes IKKE: en saeson
    // der aktiveres senere samme aften skal kunne naa at koere.
    if (!season) {
      if (lastOffSeasonLogDate !== tickDate) {
        lastOffSeasonLogDate = tickDate;
        logger.warn?.(
          `  ⏸️ Traenings-lukning ${tickDate}: ingen aktiv saeson (off-season) - ingen loebsdage at ticke, intet traenings-tick i dag (heller ikke tickets restitution)`,
        );
      }
      return { ran: false, skipped: "no_active_season", offSeason: true, tickDate };
    }

    // ── Dagens loeb + etaper ──────────────────────────────────────────────────
    const { data: races, error: racesError } = await loadDayCloseRaces(supabase, season.id);
    if (racesError) throw new Error(`races: ${racesError.message}`);
    const raceRows = races ?? [];
    if (!raceRows.length) return { ran: false, skipped: "no_races", tickDate };

    const raceById = new Map(raceRows.map((r) => [r.id, r]));

    const dayStart = copenhagenMidnightUTC(now);
    const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
    // pagination-safe: afgraenset til ÉT dansk kalenderdoegn paa tvaers af fire
    // divisioner — D1 koerer 5 slots/dag, saa raekkerne er i titals-, ikke
    // tusindtals-omraadet (PostgREST's loft er 1000).
    // S4 28/9: sæson-filter i databasen, ikke ~500 id'er i URL'en (se
    // resolveDayCloseStatus). CYCLINGZONE-79: "race_stage_schedule: fetch failed".
    const { data: stageRows, error: stageError } = await supabase
      .from("race_stage_schedule") // pagination-safe: season + one Danish calendar day, well below 1000 stages.
      .select("race_id, stage_number, game_day, scheduled_at, races!inner(season_id)")
      .eq("races.season_id", season.id)
      .gte("scheduled_at", dayStart.toISOString())
      .lt("scheduled_at", dayEnd.toISOString());
    if (stageError) throw new Error(`race_stage_schedule: ${stageError.message}`);
    const todaysStages = stripJoin(stageRows).filter((row) => raceById.has(row.race_id));

    // ── #4847, ejer-regel 4 (18/9): rene traeningsdage tickes ogsaa ───────────
    // Ikke kun de loebsdage der HAR en etape i dag, men hele det spaend aftenen
    // lukker: fra divisionens sidste loebsdag foer i dag til dagens hoejeste. De
    // loebsdage i spaendet der ingen etape har, ER de rene traeningsdage.
    // #4846: ogsaa de to kanter — saesonens foerste loebsdato starter paa loebsdag 0,
    // og den sidste forlaenges til aksens sidste loebsdag (kalenderens eget saesonmaal
    // - 1), saa hver division ender paa PRAECIS maalet (140) tickede loebsdage. En
    // saeson uden eget maal i kalenderen forlaenges ikke (resolveCalendarRaceDayTarget).
    const spansByDivision = await makeLoggedDayCloseSpanLoader({ logger })({
      supabase, raceRows, todaysStages, dayStart, dayEnd,
      raceDaysPerSeason: () => resolveCalendarRaceDayTarget({ seasonNumber: season.number }),
    });
    const byDivision = new Map(
      [...spansByDivision].map(([divisionId, span]) => [divisionId, span.gameDays]),
    );
    const todaysGameDays = [...new Set([...byDivision.values()].flat())].sort((a, b) => a - b);
    const skippedGameDays = [...spansByDivision]
      .filter(([, span]) => span.skippedGameDays.length)
      .map(([divisionId, span]) => ({ divisionId, gameDays: span.skippedGameDays }));
    if (skippedGameDays.length) {
      // Synligt, ikke tavst (se MAX_GAME_DAY_CATCH_UP). ASCII-only: ops-log.
      logger.warn?.(
        `  ⚠️ Traenings-lukning: ${skippedGameDays.length} division(er) havde flere end ${MAX_GAME_DAY_CATCH_UP} uafviklede loebsdage - de aeldste springes over`,
      );
    }
    const droppedExtensionGameDays = [...spansByDivision]
      .filter(([, span]) => span.droppedExtensionGameDays?.length)
      .map(([divisionId, span]) => ({ divisionId, gameDays: span.droppedExtensionGameDays }));
    if (droppedExtensionGameDays.length) {
      // Synligt, ikke tavst. Aarsagen er enten en akse der ikke passer til
      // saesonmaalet eller et efterslaeb foran i dag (se gameDaySpansByDivision) —
      // loglinjen paastaar ingen af dem. ASCII-only: ops-log.
      logger.warn?.(
        `  ⚠️ Traenings-lukning: ${droppedExtensionGameDays.length} division(er) paa sidste loebsdato - forlaengelsen til saesonmaalet fik ikke plads under loftet (${MAX_GAME_DAY_CATCH_UP}) og er IKKE koert (akse != maal eller efterslaeb)`,
      );
    }

    // ── Betingelse 2: er dagens sidste finalization faerdig? ──────────────────
    const pending = pendingStagesFor(todaysStages, raceById);
    let ranDespitePending = false;
    if (pending.length > 0) {
      if (!waitedLongEnough(now)) {
        return {
          ran: false, skipped: "awaiting_finalization", tickDate,
          pending: pending.length, pendingStages: pending,
        };
      }
      // Maks-ventetid udloebet: koer alligevel + alarmér (se hoved-docblokken).
      ranDespitePending = true;
      const err = new Error(
        `training day-close sweep ran with ${pending.length} stage(s) still open after ${MAX_WAIT_HOUR}:00 Europe/Copenhagen`,
      );
      logger.error?.(`  ⚠️ Traenings-lukning: ${pending.length} etape(r) stadig aabne efter kl. ${MAX_WAIT_HOUR} — koerer alligevel (alarm sendt)`);
      try {
        await onAlarm?.(err, { tickDate, pending });
      } catch {
        // best-effort: en fejlende alarm (Sentry nede, DNS-fejl) maa ALDRIG vaelte
        // sweepen — dagens traening er vigtigere end notifikationen om at den er sen.
      }
    }

    // ── Hold ──────────────────────────────────────────────────────────────────
    // Samme hold-diskriminator som trainingSweep.js (kanonik for "rigtige hold").
    // #3459 D4: race_day_engine_enabled fjerner is_ai-filteret.
    const raceDayEngineOn = await isRaceDayEngineEnabled(supabase);
    let teamsQuery = supabase
      .from("teams")
      .select("id, league_division_id, is_ai, parked_at")
      .eq("is_bank", false)
      .eq("is_frozen", false)
      .eq("is_test_account", false)
      // #6536: parkerede hold er uroerte ud over parked_at, ogsaa i traeningen.
      .is("parked_at", null);
    if (!raceDayEngineOn) teamsQuery = teamsQuery.eq("is_ai", false);
    const { data: teams, error: teamsError } = await teamsQuery;
    if (teamsError) throw new Error(`teams: ${teamsError.message}`);
    if (!teams) throw new Error("teams query returned null (unexpected)");

    // ── Allerede koerte ticks ─────────────────────────────────────────────────
    // To akser, to opslag: loebsdags-noeglen for hold MED division, den gamle
    // kalenderdags-noegle for de division-loese AI-hold.
    const [raceDayRunsRes, legacyRunsRes] = await Promise.all([
      todaysGameDays.length
        // PAGINERET (#3331-klassen): dette er det ENESTE bestands-brede opslag i
        // sweepen. 362 hold x 2-5 loebsdage er 724-1.810 raekker, og PostgREST's
        // 1.000-raekkers-cap ville TAVST kappe resten — hvorefter buildSweepPlan
        // ville planlaegge ticks der allerede er koert. Mutexen fanger dem (23505
        // ⇒ alreadyRan foer noget rytter-arbejde), saa skaden er spildte
        // reservations-kald, ikke dobbelt-traening — men op til 790 spildte kald
        // pr. sweep er ikke noget vi skal leve med. Regel 4 goer det kun vaerre:
        // spaendet kan nu indeholde flere loebsdage end dagens etaper alene.
        // `.order("team_id")` + `.order("game_day")`: fetchAllRows kraever en
        // stabil, unik sortering, ellers kan raekker falde mellem to sider.
        //
        // schema-columns-ok: `game_day`/`season_id` tilfoejes af database/
        // 2026-09-14-4846-training-tick-game-day.sql og `squad` af database/
        // 2026-09-15-4847-training-day-close-trigger.sql i denne PR. Snapshottet er
        // fra 10/9 og kender dem derfor ikke endnu (refresh kraever prod-adgang og
        // koeres post-merge af ejer/orkestrator).
        ? fetchAllRows(() => supabase
          .from("training_day_runs")
          .select("team_id, game_day, squad")
          .eq("season_id", season.id)
          .in("game_day", todaysGameDays)
          .order("team_id", { ascending: true })
          .order("game_day", { ascending: true }))
          .then((data) => ({ data, error: null }), (error) => ({ data: null, error }))
        : Promise.resolve({ data: [], error: null }),
      supabase
        .from("training_day_runs")
        .select("team_id, created_at, stage:report->>stage")
        .eq("tick_date", tickDate)
        .is("game_day", null),
    ]);
    if (raceDayRunsRes.error) throw new Error(`training_day_runs (race day): ${raceDayRunsRes.error.message}`);
    if (legacyRunsRes.error) throw new Error(`training_day_runs (legacy): ${legacyRunsRes.error.message}`);

    const alreadyRanRaceDayKeys = new Set(
      (raceDayRunsRes.data ?? []).map((r) => `${r.team_id}#${r.squad ?? DEFAULT_SQUAD}#${r.game_day}`),
    );
    // #6798: en forældet "loading"-reservation er IKKE en koersel (samme regel som
    // trainingSweep.teamsNeedingSweep): holdet planlaegges, og motoren overtager
    // reservationen. En frisk reservation taeller stadig som koert i denne runde.
    const alreadyRanLegacyTeamIds = new Set((legacyRunsRes.data ?? [])
      .filter((r) => !isReclaimableLegacyReservation(r, now))
      .map((r) => r.team_id));

    const plan = buildSweepPlan({
      teams,
      gameDaysByDivisionMap: byDivision,
      alreadyRanRaceDayKeys,
      alreadyRanLegacyTeamIds,
      // #6110 ejer 19/11: kun laest, naar et hold uden division findes (ellers intet ekstra kald).
      calendarTickAiOnly: (teams ?? []).some((team) => !team.league_division_id && team.parked_at == null)
        ? await isCalendarTickAiOnly(supabase) : false,
    });

    // ── Eksekvering ───────────────────────────────────────────────────────────
    // Sekventielt pr. default (TEAM_CONCURRENCY = 1), praecis som trainingSweep.js:
    // én fejl maa aldrig stoppe resten, og skrivetrykket skal vaere forudsigeligt.
    let swept = 0;
    let alreadyRan = 0;
    let failed = 0;
    const failures = [];

    for (let i = 0; i < plan.length; i += TEAM_CONCURRENCY) {
      const slice = plan.slice(i, i + TEAM_CONCURRENCY);
      await Promise.all(slice.map(async (item) => {
        try {
          const result = await runDay({
            supabase,
            teamId: item.teamId,
            seasonId: season.id,
            seasonNumber: season.number,
            executedBy: "assistant",
            now,
            gameDay: item.gameDay,
            squad: item.squad,
            dateGameDays: item.dateGameDays ?? null,
          });
          if (result?.alreadyRan) alreadyRan += 1;
          else swept += 1;
        } catch (err) {
          // best-effort PR. HOLD: ét holds fejl maa aldrig stoppe de oevrige 361
          // (samme per-team-isolation som trainingSweep.js). Fejlen sluges IKKE —
          // den taelles i `failed` og returneres i `failures`, og cron.js laver ÉN
          // aggregeret sentryCapture pr. tick af dem (#2389 A2-moenstret). En
          // capture pr. hold ville give 362 Sentry-issues af én systemisk aarsag.
          failed += 1;
          failures.push({ teamId: item.teamId, gameDay: item.gameDay, message: err.message });
          logger.error?.(`  ❌ Traenings-lukning fejlede for hold ${item.teamId} (loebsdag ${item.gameDay}):`, err.message);
        }
      }));
    }

    // Dags-claimen saettes KUN naar HELE planen gik igennem uden fejl.
    //
    // Hvorfor ikke ubetinget: en Phase 1-fejl i motoren SLETTER reservationen igen
    // (dailyTrainingEngine.js's catch), saa netop det (hold, loebsdag) ville staa
    // paa planen igen ved naeste tick — men en claim ville forhindre naeste tick i
    // overhovedet at kigge. Den gamle trainingSweep.js er ingen bagstopper: den
    // filtrerer paa (team_id, tick_date), saa en ANDEN vellykket loebsdag samme dato
    // faar den til at springe holdet over. Uden guarden her ville en forbigaaende
    // netvaerksfejl altsaa koste netop det hold netop den loebsdag, permanent.
    //
    // BEGRAENSNING (bevidst): en Phase 2-fejl BEVARER reservationen med vilje (en
    // blokeret dag er sikrere end et dobbelt-tick efter delvise evne-writes), og
    // buildSweepPlan laeser enhver eksisterende raekke som "koert". Retry-forsoeget
    // her hjaelper derfor kun Phase 1-fejl. AEgte pending/completed-semantik paa
    // training_day_runs er et selvstaendigt stykke arbejde — se PR-body.
    if (failed === 0) {
      lastCompletedDate = tickDate;
    }

    return {
      ran: true,
      tickDate,
      seasonId: season.id,
      gameDays: todaysGameDays,
      skippedGameDays,
      droppedExtensionGameDays,
      divisions: byDivision.size,
      planned: plan.length,
      swept,
      alreadyRan,
      failed,
      failures,
      ranDespitePending,
      pending: pending.length,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    // #5911: overlap-guarden frigives af runTrainingDayCloseSweep (én finally for alle stier).
  }
}

/**
 * #5911: start lukningen STRAKS naar stage-scheduleren har afviklet etaper, i stedet
 * for at vente paa naeste 5-min-tick af training-day-close-cron'en. Cron'en er
 * uaendret og er stadig fallback og retry-sti.
 *
 * Kaldes af stageScheduler.js efter hvert tick. Startes KUN naar tick'et faktisk
 * afviklede eller afsluttede noget (`stagesRan > 0`), naar klokken er efter
 * SWEEP_FROM_HOUR, og naar ingen sweep allerede koerer. Selve sweepen afgoer resten
 * med sine egne betingelser (flag, aabne etaper, idempotens): et kald for tidligt er
 * et billigt skip, aldrig et ekstra tick.
 *
 * Fire-and-forget: scheduleren venter ikke paa afregningen (den tager minutter).
 * Fejl logges; en ryttergruppe der fejler bliver liggende som durable work, og cron'en
 * proever igen inden for 5 min og laver dér den aggregerede Sentry-capture. Kun
 * maks-ventetids-alarmen sendes herfra (samme indhold som cron'ens).
 *
 * @param {object} args
 * @param {object} args.supabase
 * @param {number} args.stagesRan — afviklede + genoptagne + afsluttede etaper i tick'et
 * @param {Function} [args.captureExceptionFn]
 * @param {() => Date} [args.clock]
 * @param {Function} [args.runSweep] — DI-hook; default runTrainingDayCloseSweep
 * @param {object} [args.logger]
 * @returns {Promise<object>|null} sweep-loeftet naar en sweep blev startet, ellers null
 */
export function startTrainingDayCloseAfterStages({
  supabase, stagesRan, captureExceptionFn = null, clock = () => new Date(),
  runSweep = runTrainingDayCloseSweep, logger = console,
  // #7982: loebets session afregnes straks efter etapen (egen slukket kontakt, egen catch).
  settleRaceSession = startRaceSessionSettlementAfterStages,
}) {
  // Startes kun naar aftenkoerslen ikke koerer; den samler alt op, der mangler.
  if (stagesRan > 0 && supabase?.from && !sweepRunning) {
    settleRaceSession({ supabase, stagesRan, clock, logger, captureExceptionFn, loadDaySpans: loadDayCloseSpans });
  }
  if (!(stagesRan > 0) || !supabase?.from || sweepRunning) return null;
  const now = clock();
  if (!shouldSweepNow(now)) return null;
  return Promise.resolve()
    .then(() => runSweep({
      supabase, now, logger,
      onAlarm: (err, ctx) => captureExceptionFn?.(err, {
        tags: { cron: "training-day-close", trigger: "stage-scheduler" },
        tickDate: ctx?.tickDate, pending: ctx?.pending?.slice(0, 20), pendingEvidence: ctx?.pendingEvidence,
      }),
    }))
    .then((result) => {
      if (result?.ran) {
        logger.log?.(`  🚴 Traenings-lukning startet af stage-scheduler: ${result.swept} tick(s), ${result.failed} fejl, ${Math.round((result.durationMs ?? 0) / 1000)} s`);
      }
      if (result?.failed) {
        logger.error?.(`  ❌ Traenings-lukning (stage-scheduler): ${result.failed} fejl - cron proever igen`, formatTrainingDayCloseFailures(result));
      }
      return result;
    })
    .catch((err) => {
      // best-effort: den tidlige start er en genvej, ikke sandheden. Cron'en koerer
      // samme sweep inden for 5 min og capturer vedvarende fejl dér (cron.js).
      logger.error?.("  ❌ Traenings-lukning (stage-scheduler) fejlede - cron proever igen:", err?.message ?? err);
      return null;
    });
}

// ─── Laesbare Sentry-failures + eskalering ved gentagelse (#6609) ─────────────
// Sentrys normalize-dybde flader objekter til "[Object]", saa failures sendes som
// strenge: `${tickDate}|${teamId}|${gameDay}|${message}`.
export function formatTrainingDayCloseFailure(failure, tickDate = null) {
  const date = failure?.tickDate ?? tickDate ?? "?";
  return `${date}|${failure?.teamId ?? "?"}|${failure?.gameDay ?? "?"}|${failure?.message ?? ""}`;
}

export function formatTrainingDayCloseFailures(result, limit = 20) {
  return (result?.failures ?? []).slice(0, limit).map((f) => formatTrainingDayCloseFailure(f, result?.tickDate));
}

// Identitet for et (dato, hold, loebsdag)-tilfaelde uden besked: en forbigaaende
// fejl med skiftende tekst er stadig "samme hold, samme loebsdag" naar den gentager.
function failureIdentity(failure, tickDate) {
  return `${failure?.tickDate ?? tickDate ?? "?"}|${failure?.teamId ?? "?"}|${failure?.gameDay ?? "?"}`;
}

/**
 * Tracker for cron'ens Sentry-capture. Ét kald pr. tick med sweep-resultatet.
 *  - level "warning": foerste gang et (hold, loebsdag) fejler (retry heler typisk).
 *  - level "error": mindst ét (hold, loebsdag) fejlede ogsaa i forrige tick.
 * #6004-dedupe bevares: uaendret saet giver kun EN capture pr. level, ikke en pr. tick.
 * @returns {{ track(result): { capture: boolean, level: "warning"|"error"|null, failures: string[], repeated: boolean } }}
 */
export function createTrainingDayCloseFailureTracker() {
  let prevIdentities = new Set();
  let prevKey = "";
  let prevEscalated = false;
  return {
    track(result) {
      if (!result?.failed) {
        prevIdentities = new Set();
        prevKey = "";
        prevEscalated = false;
        return { capture: false, level: null, failures: [], repeated: false };
      }
      const tickDate = result.tickDate ?? null;
      const failures = formatTrainingDayCloseFailures(result);
      const identities = new Set((result.failures ?? []).map((f) => failureIdentity(f, tickDate)));
      const key = `${result.failed}|${(result.failures ?? []).map((f) => formatTrainingDayCloseFailure(f, tickDate)).sort().join("||")}`;
      const level = [...identities].some((id) => prevIdentities.has(id)) ? "error" : "warning";
      const unchanged = key === prevKey;
      const capture = !unchanged || (level === "error" && !prevEscalated);
      const escalated = level === "error";
      prevIdentities = identities;
      prevKey = key;
      prevEscalated = escalated;
      return { capture, level, failures, repeated: unchanged && !capture };
    },
  };
}

// ─── #8914 punkt 4: dagligt varsel for MORGENDAGENS traeningsdato ─────────────

/**
 * I/O, READ-ONLY: ligger datoen [dayStart, dayEnd) strengt inde i saesonens etape-raekke,
 * altsaa med mindst én etape foer OG mindst én etape efter? To opslag med `limit(1)`.
 */
async function isMidSeasonDate({ supabase, seasonId, dayStart, dayEnd }) {
  const edge = async (ascending) => {
    let query = supabase
      .from("race_stage_schedule") // pagination-safe: limit(1).
      .select("scheduled_at, races!inner(season_id)")
      .eq("races.season_id", seasonId);
    query = ascending ? query.lt("scheduled_at", dayStart.toISOString()) : query.gte("scheduled_at", dayEnd.toISOString());
    const { data, error } = await query.order("scheduled_at", { ascending }).limit(1);
    if (error) throw new Error(`race_stage_schedule: ${error.message}`);
    return (data ?? []).length > 0;
  };
  return (await edge(true)) && (await edge(false));
}

/**
 * I/O, READ-ONLY: proev morgendagens traeningsdato af, som aftenens sweep vil se den, uden
 * at skrive noget. Samme loader som sweepen og "Traen nu" (`loadDayCloseSpans`), saa et
 * `TrainingDateSpanError` her er praecis det sweepen vil kaste i morgen aften. Derudover
 * doemmes dato-kontrakten for divisioner med hold (seniorpuljerne): et spaend med et
 * andet antal loebsdage end kontrakten afvises af dato-registreringen, og en division
 * uden etaper paa en saesondato faar intet spaend.
 *
 * Kaster ved query-fejl (kalderen sender dem til Sentry); svaret er ellers altid
 * defineret.
 *
 * @param {{supabase: object, now?: Date, maxPerDate?: number}} args
 * @returns {Promise<{ran: boolean, skipped?: string, tickDate: string, seasonNumber?: number|null,
 *   divisionsChecked?: number, breaches: Array<{divisionId: string, date: string, code: string, message: string, gameDays?: number[]}>,
 *   perDateSkippedGameDays: Array<{divisionId: string, gameDays: number[]}>}>}
 */
export async function dryRunTomorrowTrainingDate({ supabase, now = new Date(), maxPerDate = MAX_TRAINING_DAYS_PER_DATE } = {}) {
  const todayStart = copenhagenMidnightUTC(now);
  // Naeste danske doegn, DST-robust: +36 t lander altid paa naeste dato.
  const dayStart = copenhagenMidnightUTC(new Date(todayStart.getTime() + 36 * 3600 * 1000));
  const dayEnd = copenhagenMidnightUTC(new Date(dayStart.getTime() + 36 * 3600 * 1000));
  const tickDate = copenhagenDateString(dayStart);
  const empty = { tickDate, breaches: [], perDateSkippedGameDays: [] };

  const { data: season, error: seasonError } = await supabase
    .from("seasons").select("id, number, start_date").eq("status", "active").maybeSingle();
  if (seasonError) throw new Error(`seasons: ${seasonError.message}`);
  if (!season) return { ran: false, skipped: "no_active_season", ...empty };

  // Pagineret: en saeson med ungdomsloebene kan naerme sig PostgREST's 1000-raekkers-loft.
  const raceRows = await fetchAllRows(() => supabase
    .from("races").select("id, league_division_id").eq("season_id", season.id).order("id", { ascending: true }));
  if (!raceRows.length) return { ran: false, skipped: "no_races", seasonNumber: season.number ?? null, ...empty };
  const raceIds = new Set(raceRows.map((r) => r.id));

  // pagination-safe: saeson + ét dansk kalenderdoegn (samme afgraensning som sweepen).
  const { data: stageRows, error: stageError } = await supabase
    .from("race_stage_schedule") // pagination-safe: season + one Danish calendar day, well below 1000 stages.
    .select("race_id, stage_number, game_day, scheduled_at, races!inner(season_id)")
    .eq("races.season_id", season.id)
    .gte("scheduled_at", dayStart.toISOString())
    .lt("scheduled_at", dayEnd.toISOString());
  if (stageError) throw new Error(`race_stage_schedule: ${stageError.message}`);
  const todaysStages = (stageRows ?? []).filter((row) => raceIds.has(row.race_id));
  const breaches = [];
  let spans;
  if (!todaysStages.length) {
    // #8914 (Codex P2 + Fable): en dato uden etaper er kun sund UDEN FOR saesonen (foer
    // foerste eller efter sidste etape). Midt i saesonen faar INGEN division et spaend,
    // og dato-registreringen kan ikke bygge datoen; seniorpuljerne doemmes nedenfor som
    // `no_span` paa samme maade som naar én pulje mangler etaper.
    const midSeason = await isMidSeasonDate({ supabase, seasonId: season.id, dayStart, dayEnd });
    if (!midSeason) return { ran: true, skipped: "no_stages_tomorrow", seasonNumber: season.number ?? null, divisionsChecked: 0, ...empty };
    spans = new Map();
  } else {
    try {
      spans = await loadDayCloseSpans({
        supabase, raceRows, todaysStages, dayStart, dayEnd,
        raceDaysPerSeason: () => resolveCalendarRaceDayTarget({ seasonNumber: season.number }),
      });
    } catch (err) {
      if (!(err instanceof TrainingDateSpanError)) throw err;
      // Sweepen ville kaste for HELE bestanden i morgen aften.
      breaches.push({
        divisionId: String(err.divisionId), date: tickDate, code: "stage_day_dropped", gameDays: err.droppedGameDays,
        message: `division ${err.divisionId} ${tickDate}: ${err.message}`,
      });
      return { ran: true, tickDate, seasonNumber: season.number ?? null, divisionsChecked: 0, breaches, perDateSkippedGameDays: [] };
    }
  }

  const perDateSkippedGameDays = [...spans]
    .filter(([, span]) => span?.perDateSkippedGameDays?.length)
    .map(([divisionId, span]) => ({ divisionId: String(divisionId), gameDays: span.perDateSkippedGameDays }));

  let divisionsChecked = 0;
  if (trainingDateContractApplies(season.number)) {
    // Kun puljer med hold traener paa divisionens akse: senioren (ungdomsgrupperne har
    // ingen hold). Samme senior-scope som alle andre puljelaesere (#5517).
    // schema-columns-ok: overflow_season_id tilfoejes af database/2026-12-08-9307-smart-signup-z-overflow.sql (set i drift 28/12).
    const { data: divisions, error: divisionsError } = await withSeniorSquadScope((senior) =>
      senior(supabase.from("league_divisions").select("id, overflow_season_id")));
    if (divisionsError) throw new Error(`league_divisions: ${divisionsError.message}`);
    const senior = new Set((divisions ?? []).map((d) => String(d.id)));
    const seasonDivisions = new Set(raceRows.map((r) => r.league_division_id).filter((id) => id != null).map(String));
    // #9727: en ekstragruppe uden etape i morgen traener datoens faste loebsdage og er ikke et brud.
    // En ordinaer gruppe uden etape traener ogsaa, men dens kalender er i stykker og meldes stadig.
    const daysByDivision = await withFixedDateGameDays({
      supabase, season, tickDate, races: raceRows, stages: todaysStages,
      divisionIds: (divisions ?? []).filter((d) => d.overflow_season_id === season.id).map((d) => d.id),
      gameDaysByDivision: new Map([...spans].map(([id, span]) => [id, span.gameDays])),
    });
    for (const divisionId of [...seasonDivisions].filter((id) => senior.has(id)).sort()) {
      divisionsChecked += 1;
      const gameDays = daysByDivision.get(divisionId) ?? daysByDivision.get(Number(divisionId));
      if (!gameDays) {
        breaches.push({ divisionId, date: tickDate, code: "no_span", message: `division ${divisionId} ${tickDate}: no stage, no training span` });
        continue;
      }
      if (gameDays.length !== maxPerDate) {
        breaches.push({
          divisionId, date: tickDate, code: "cardinality", gameDays,
          message: `division ${divisionId} ${tickDate}: training span has ${gameDays.length} race day(s), the date contract requires ${maxPerDate}`,
        });
      }
    }
  }
  return { ran: true, tickDate, seasonNumber: season.number ?? null, divisionsChecked, breaches, perDateSkippedGameDays };
}
