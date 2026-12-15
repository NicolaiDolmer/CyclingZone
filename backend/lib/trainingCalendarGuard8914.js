// backend/lib/trainingCalendarGuard8914.js
// ============================================================
// #8914 (ejer-beslutning 30/11, punkt 3): BLOKERENDE kalendervagt for traeningens
// dato-kontrakt.
//
// Traeningen (Maade B) registrerer én dato ad gangen og kraever PRAECIS
// `MAX_TRAINING_DAYS_PER_DATE` loebsdage pr. dato (register_training_date_work afviser
// alt andet). Kalenderpakkeren har sin egen sandhed om loebsdage pr. dato, og S6 viste,
// at de to kan glide fra hinanden uden at noget stopper genereringen (#8719).
//
// Vagten SIMULERER aftenens sweep dato for dato med den SAMME funktion som sweepen,
// "Traen nu" og prognosen bruger (`gameDaySpansByDivision` i trainingDayCloseTrigger.js,
// inkl. design A's dato-loft). Den er ikke en kopi af reglen: aendres reglen, aendres
// vagten med. For hver division og dato spoerges:
//
//   · stage_day_dropped: dato-loftet ville springe en loebsdag MED etape over
//     (`TrainingDateSpanError`). Det vaelter sweepen for HELE bestanden, saa det er et
//     brud i alle divisioner, ogsaa ungdommens.
//   · cardinality: datoens spaend har ikke praecis kontraktens antal loebsdage. Kun i
//     divisioner med hold (senioren): ungdomsgrupperne har ingen hold, der traener paa
//     deres akse.
//   · no_span: divisionen har ingen etape paa en af saesonens datoer, saa sweepen kan
//     ikke bygge et spaend den aften (holdene faar ingen traeningsdato). Kun senioren.
//
// Datoer hvor design A springer en loebsdag UDEN etape over, er IKKE et brud (ejer-
// beslutning 30/11); de taelles i `perDateSkippedGameDays`, saa de kan ses.
//
// Ren: ingen DB, intet ur, ingen fil-I/O. Det daglige varsel for morgendagens dato
// (punkt 4) bor i trainingDayCloseTrigger.js (dryRunTomorrowTrainingDate) ved sweepens
// loader. Ops-tekst, ingen spillertekst.
// Refs #8914 #8719
// ============================================================

import {
  gameDaySpansByDivision, TrainingDateSpanError, MAX_TRAINING_DAYS_PER_DATE, NO_PRIOR_GAME_DAY,
} from "./trainingDateSpans.js";
import { resolveFixedCalendarAnchor } from "./calendarStartDate.js";
import { copenhagenDateString } from "./copenhagenTime.js";

/**
 * Foerste saeson vagten DOEMMER i kalendergeneratoren. S6 er den foerste saeson, hvis
 * traening koerer paa dato-kontrakten (Maade B, #8719); aeldre saesoners kalendere er
 * pakket foer kontrakten fandtes og kan ikke opfylde den. En saeson uden kendt nummer
 * doemmes ikke (generatoren kender da heller ikke saesonens profil-model).
 */
export const TRAINING_DATE_CONTRACT_FIRST_SEASON = 6;

/** Skal kalenderen for denne saeson opfylde traeningens dato-kontrakt? */
export function trainingDateContractApplies(seasonNumber) {
  const n = seasonNumber === null || seasonNumber === undefined ? NaN : Number(seasonNumber);
  return Number.isSafeInteger(n) && n >= TRAINING_DATE_CONTRACT_FIRST_SEASON;
}

/**
 * @typedef {{divisionId: string, requireTrainingEveryDate?: boolean,
 *   dates: Array<{date: string, gameDays: number[]}>}} GuardDivision
 * @typedef {{divisionId: string, date: string, code: "stage_day_dropped"|"cardinality"|"no_span",
 *   message: string, gameDays?: number[]}} GuardBreach
 */

/**
 * PUR: passer kalenderen til traeningens dato-kontrakt?
 *
 * @param {object} args
 * @param {GuardDivision[]} [args.divisions]
 * @param {number|null} [args.raceDaysPerSeason]: kalenderens eget saesonmaal
 *   (`resolveCalendarRaceDayTarget`), som sweepen forlaenger sidste dato med. null ⇒
 *   ingen forlaengelse, praecis som sweepen.
 * @param {number} [args.maxPerDate]
 * @returns {{ok: boolean, breaches: GuardBreach[], dates: string[],
 *   perDateSkippedGameDays: Array<{divisionId: string, date: string, gameDays: number[]}>}}
 */
export function checkTrainingCalendarFit({
  divisions = [], raceDaysPerSeason = null, maxPerDate = MAX_TRAINING_DAYS_PER_DATE,
} = {}) {
  // Hele saesonens kalenderdatoer fra foerste til sidste, ogsaa en dato INGEN division har
  // etaper paa: den aften har sweepen intet spaend for nogen.
  const allDates = continuousDates(divisions.flatMap((d) => (d.dates ?? []).map((x) => String(x.date))));
  const target = raceDaysPerSeason === null || raceDaysPerSeason === undefined ? NaN : Number(raceDaysPerSeason);
  const breaches = [];
  const perDateSkippedGameDays = [];

  for (const division of divisions) {
    const divisionId = String(division.divisionId);
    const exact = division.requireTrainingEveryDate !== false;
    const byDate = new Map();
    for (const entry of division.dates ?? []) {
      const date = String(entry.date);
      const days = (entry.gameDays ?? []).map(Number).filter(Number.isFinite);
      if (!days.length) continue;
      if (!byDate.has(date)) byDate.set(date, new Set());
      for (const gd of days) byDate.get(date).add(gd);
    }
    const ownDates = [...byDate.keys()].sort();
    const lastOwnDate = ownDates[ownDates.length - 1] ?? null;

    let prior = NO_PRIOR_GAME_DAY;
    for (const date of allDates) {
      const todays = byDate.get(date);
      if (!todays) {
        // Ingen etape paa datoen: sweepen bygger intet spaend for divisionen (se
        // gameDaySpansByDivision). Kun et brud for divisioner med hold, og kun inde i
        // divisionens egen saeson (foer foerste dato er der intet at traene paa).
        if (exact && ownDates.length && date > ownDates[0] && date < lastOwnDate) {
          breaches.push({ divisionId, date, code: "no_span", message: `division ${divisionId} ${date}: no stage, no training span` });
        } else if (exact && ownDates.length && date > lastOwnDate) {
          breaches.push({ divisionId, date, code: "no_span", message: `division ${divisionId} ${date}: no stage after the division's last race date` });
        }
        continue;
      }
      const gameDays = [...todays].sort((a, b) => a - b);
      const rows = gameDays.map((gd) => ({ race_id: "guard", game_day: gd }));
      const divisionByRace = new Map([["guard", divisionId]]);
      const priorMap = new Map([[divisionId, prior]]);
      const axisEnd = date === lastOwnDate && Number.isSafeInteger(target) && target > 0
        ? new Map([[divisionId, target - 1]])
        : null;
      try {
        const span = gameDaySpansByDivision(rows, divisionByRace, priorMap, { maxPerDate, axisEndByDivision: axisEnd })
          .get(divisionId);
        if (span?.perDateSkippedGameDays?.length) {
          perDateSkippedGameDays.push({ divisionId, date, gameDays: span.perDateSkippedGameDays });
        }
        const trained = span?.gameDays ?? [];
        if (exact && trained.length !== maxPerDate) {
          breaches.push({
            divisionId, date, code: "cardinality", gameDays: trained,
            message: `division ${divisionId} ${date}: training span has ${trained.length} race day(s), the date contract requires ${maxPerDate}`,
          });
        }
      } catch (err) {
        if (!(err instanceof TrainingDateSpanError)) throw err;
        breaches.push({
          divisionId, date, code: "stage_day_dropped", gameDays: err.droppedGameDays,
          message: `division ${divisionId} ${date}: ${err.message}`,
        });
      }
      prior = gameDays[gameDays.length - 1];
    }
  }

  return { ok: breaches.length === 0, breaches, dates: allDates, perDateSkippedGameDays };
}


/** From S7, validate the packed date axis before the legacy sweep can truncate it. */
export function checkFixedSeasonTrainingCalendar({ seasonStartDate, seasonNumber, divisions = [], remainingFrom = null }) {
  const breaches = [];
  const report = (divisionId, date, code, count, detail) => {
    breaches.push({ divisionId, date, code, count, message: `${divisionId} ${date}: ${detail} (count ${count})` });
  };
  let window;
  try {
    window = resolveFixedCalendarAnchor({ seasonNumber, seasonStartDate });
  } catch (error) { // best-effort: preserve the anchor error as a blocking breach for the caller to report.
    report("season", seasonStartDate, "window", 0, error.message);
    return { ok: false, breaches, dates: [], perDateSkippedGameDays: [] };
  }

  const dates = continuousDates([seasonStartDate, window.lastRaceDay]);
  const fullRaceDates = dates.slice(1);
  const startIndex = remainingFrom == null ? 0 : fullRaceDates.indexOf(remainingFrom);
  if (startIndex < 0) {
    report("season", remainingFrom, "outside_window", 0, "remaining calendar starts outside the season");
    return { ok: false, breaches, dates, perDateSkippedGameDays: [] };
  }
  const raceDates = fullRaceDates.slice(startIndex);
  const dateIndex = new Map(raceDates.map((date, index) => [date, startIndex + index]));
  const slots = MAX_TRAINING_DAYS_PER_DATE;
  if (!divisions.length) report("season", seasonStartDate, "no_divisions", 0, "missing calendar pools");

  for (const division of divisions) {
    const { divisionId, dates: scheduled = [], raceDaysPerDate = [], requireTrainingEveryDate = true } = division;
    const racingDates = new Set(scheduled.filter(entry => entry.gameDays.length).map(entry => entry.date));
    if (requireTrainingEveryDate) {
      if (raceDaysPerDate.length !== raceDates.length) {
        report(divisionId, seasonStartDate, "window", raceDaysPerDate.length, `expected ${raceDates.length} race dates`);
      }
      for (const [index, date] of raceDates.entries()) {
        const count = raceDaysPerDate[index] ?? 0;
        if (count !== slots) report(divisionId, date, "cardinality", count, `expected ${slots} training slots before applying a cap`);
        if (!racingDates.has(date)) report(divisionId, date, "missing_race", 0, "senior pool requires a stage on this race date");
      }
    }

    for (const { date, gameDays } of scheduled) {
      if (gameDays.length > slots) {
        report(divisionId, date, "too_many_stage_positions", gameDays.length, `expected at most ${slots} stage positions`);
      }
      const index = dateIndex.get(date);
      if (index === undefined) {
        report(divisionId, date, "outside_window", gameDays.length, "stages must be within the race window");
        continue;
      }
      const startSlot = index * slots;
      const outside = gameDays.filter(day => !Number.isInteger(day) || day < startSlot || day >= startSlot + slots);
      if (outside.length) {
        report(divisionId, date, "wrong_date_slots", outside.length, `stages use slots assigned to another date: ${outside.join(", ")}`);
      }
    }
  }
  return { ok: breaches.length === 0, breaches, dates, perDateSkippedGameDays: [] };
}

function continuousDates(dates) {
  const sorted = [...new Set(dates)].sort();
  if (!sorted.length) return [];
  const out = [];
  const end = Date.parse(`${sorted[sorted.length - 1]}T12:00:00Z`);
  for (let ms = Date.parse(`${sorted[0]}T12:00:00Z`); ms <= end; ms += 86_400_000) {
    out.push(new Date(ms).toISOString().slice(0, 10));
  }
  return out;
}

/**
 * Adapter: en planlagt kalender (tierCalendarMaterializer's `tierPlans[].pools[]`, eller
 * DB-raekker grupperet pr. pulje) → vagtens divisioner. Datoen er den DANSKE
 * kalenderdato af `scheduled_at`, samme doegn sweepen laeser etaperne paa.
 *
 * @param {Array<{leagueDivisionId: string|number, stageRows: Array<{scheduled_at: string, game_day: number}>}>} pools
 * @param {{requireTrainingEveryDate?: boolean, validateGameDay?: boolean}} [opts]: required dates for senior pools (hold traener
 *   paa divisionens akse), false for en trups grupper.
 * @returns {GuardDivision[]}
 */
export function guardDivisionsFromPools(pools, { requireTrainingEveryDate = true, validateGameDay = false } = {}) {
  return (pools ?? []).map((pool) => {
    const byDate = new Map();
    for (const s of pool.stageRows ?? []) {
      if (s?.scheduled_at == null) continue;
      const date = copenhagenDateString(new Date(s.scheduled_at));
      if (!byDate.has(date)) byDate.set(date, []);
      byDate.get(date).push(validateGameDay && !Number.isInteger(s.game_day) ? NaN : Number(s.game_day));
    }
    return {
      divisionId: String(pool.leagueDivisionId),
      requireTrainingEveryDate,
      dates: [...byDate].map(([date, gameDays]) => ({ date, gameDays })),
    };
  });
}

/**
 * Adapter: den gyldne kalender-snapshot (scripts/dev/lib/calendarGoldenSnapshotBuilder.mjs,
 * én repraesentativ seniorpulje pr. tier) → vagtens divisioner.
 *
 * @param {{tiers?: Array<{tier: number, dage?: Array<{dato: string, etaper?: Array<{game_day: number}>}>}>}} snapshot
 * @returns {GuardDivision[]}
 */
export function guardDivisionsFromGoldenSnapshot(snapshot) {
  return (snapshot?.tiers ?? []).map((t) => ({
    divisionId: `D${t.tier}`,
    requireTrainingEveryDate: true,
    dates: (t.dage ?? []).map((dag) => ({ date: String(dag.dato), gameDays: (dag.etaper ?? []).map((e) => Number(e.game_day)) })),
  }));
}

/** Kompakt ops-linje pr. brud (til fejlbeskeder og rapporter). */
export function formatTrainingCalendarBreaches(result, limit = 10) {
  const lines = (result?.breaches ?? []).slice(0, limit).map((b) => b.message);
  const more = (result?.breaches?.length ?? 0) - lines.length;
  if (more > 0) lines.push(`... and ${more} more`);
  return lines;
}
