// #8604 Trend-prognosen: batchen, der forbereder prognoserne uden for anmodningen.
//
// Beregningen bor i prognosisTrend8604.js (ren). Her: læs, opsummer, regn, publicer
// idempotent pr. (rytter, hold). Samme input giver samme hash, og så skrives intet.
// Bag kontakten prognosis_trend_8604 (seedet "off"): slukket læses kun kontakten.
// #9230: hver række bærer alle otte typer fra samme beregning som det store tal, og hver
// fulde kørsel måler træningen igen og efterprøver de gemte rækker (auditPrognoses).
// Hard rule 17: begrundelser for konstanterne ligger i balance-internals/.

import { createHash } from "node:crypto";

import { readDevelopmentXpFromDate } from "./developmentXpFlag.ts";
import { REGISTRY_ABILITY_KEYS } from "./abilityRegistry.js";
import { VISIBLE_ABILITIES } from "./abilityDerivation.js";
import { ageForSeason } from "./riderSeasonAge.js";
import { FULL_SEASON, loadSeasonCourse } from "./seasonCourse8810.ts";
import { copenhagenDateString, copenhagenHour } from "./copenhagenTime.js";
import { fetchAllRows, fetchAllRowsChunkedIn } from "./supabasePagination.js";
import { captureException } from "./sentry.js";
import { privateConfigHash } from "./privateConfig.ts";
import { POTENTIAL_ESTIMATES_TABLE, loadEstimateDevelopmentXp, loadEstimateTeamIds, raiseEstimatesToLowest } from "./potentialEstimateWriter.js";
import {
  DEFAULT_PERSISTENCE, PROGNOSIS_TREND_STATE_TABLE, PROGNOSIS_TREND_TABLE, PROGNOSIS_TREND_VERSION, TREND_RECENT_DAYS,
  clamp, computeTrendPrognosis, dateRatios, daysBetween, isPrognosisTrendEnabled, measurePersistenceByAge, priorDatesAt, priorFactorFromSamples,
  priorPotentialFromEstimate, validPersistence, settledXpDates, standardPriorPace, trendPace, trendRowContradicts,
} from "./prognosisTrend8604.js";

// Den daglige fulde kørsel starter fra denne time (Europe/Copenhagen), efter nattens afregning.
export const TREND_DAILY_FROM_HOUR = 5;

// ── Batch: forbered prognoserne uden for anmodningen ─────────────────────────────

const ABILITY_COLUMNS = `rider_id, ability_progress, ${REGISTRY_ABILITY_KEYS.join(", ")}`;

function inputHash(parts) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}

const roundPace = (pace) => (pace
  ? Object.fromEntries(Object.entries(pace).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, Math.round(v * 1000) / 1000]))
  : null);

/** Standard-I/O mod Supabase. Testene giver deres egen. */
export function supabaseTrendIo(supabase) {
  return {
    async activeSeason() {
      const { data, error } = await supabase.from("seasons")
        .select("id, number, start_date, race_days_completed, race_days_total").eq("status", "active").maybeSingle();
      if (error) throw new Error(`seasons: ${error.message}`);
      return data ?? null;
    },
    seasonCourse: (season, now) => loadSeasonCourse(supabase, season, now),
    seasons: () => fetchAllRows(() => supabase.from("seasons")
      .select("id, number, status, start_date, end_date").order("number")),
    xpFromDate: () => readDevelopmentXpFromDate(supabase),
    teamIds: () => loadEstimateTeamIds(supabase),
    // Ejer 28/11: det skjulte potentiale læses ikke; startfarten bygger på holdets synlige skøn.
    riders: (teamId) => fetchAllRows(() => supabase.from("riders")
      .select("id, team_id, birthdate, primary_type, secondary_type, is_retired")
      .eq("team_id", teamId).order("id")),
    estimates: (teamId) => fetchAllRows(() => supabase.from(POTENTIAL_ESTIMATES_TABLE)
      .select("rider_id, value").eq("team_id", teamId).order("rider_id")),
    abilities: (riderIds) => fetchAllRowsChunkedIn(riderIds, (chunk) => supabase.from("rider_derived_abilities")
      .select(ABILITY_COLUMNS).in("rider_id", chunk).order("rider_id")),
    // Hele karrieren på XP-systemet, på alle hold, kun afregnede felter og kun de felter, farten bruger.
    ticks: (riderIds, since) => fetchAllRowsChunkedIn(riderIds, (chunk) => supabase.from("training_rider_ticks")
      .select("rider_id, team_id, season_id, game_day, tick_date, xp:report->xp, injured:report->injured, illness:report->illness_days")
      .in("rider_id", chunk).not("settled_at", "is", null).gte("tick_date", since)
      .order("rider_id").order("season_id").order("game_day").order("tick_date")),
    published: (teamId) => fetchAllRows(() => supabase.from(PROGNOSIS_TREND_TABLE)
      .select("rider_id, input_hash, model_version").eq("team_id", teamId).order("rider_id")),
    // schema-columns-ok: types kommer fra 2026-12-17-9230-prognosis-types.sql
    // #9230: skøn under det lavest mulige løftes, før de læses til prognosen.
    raiseEstimates: ({ params, seasonNumber, course, now }) => raiseEstimatesToLowest({ supabase, developmentXp: params, seasonNumber, course, now }),
    audit: () => fetchAllRows(() => supabase.from(PROGNOSIS_TREND_TABLE)
      .select("rider_id, team_id, value, types").eq("model_version", PROGNOSIS_TREND_VERSION)
      .order("rider_id").order("team_id")),
    async upsert(rows) {
      for (let i = 0; i < rows.length; i += 500) {
        const { error } = await supabase.from(PROGNOSIS_TREND_TABLE).upsert(rows.slice(i, i + 500), { onConflict: "rider_id,team_id" });
        if (error) throw new Error(`${PROGNOSIS_TREND_TABLE} upsert: ${error.message}`);
      }
    },
    async remove(teamId, riderIds) {
      if (!riderIds.length) return;
      const { error } = await supabase.from(PROGNOSIS_TREND_TABLE).delete().eq("team_id", teamId).in("rider_id", riderIds);
      if (error) throw new Error(`${PROGNOSIS_TREND_TABLE} delete: ${error.message}`);
    },
  };
}

/**
 * Første trin for ét hold: læs og opsummer rytterne (farten, datoerne, historikken), uden
 * at skrive. Opsummeringen er lille, så hele kørslen kan måle "normal træning" på tværs af
 * hold, før noget skrives.
 */
export async function summarizeTeam({ io, teamId, season, seasons, params, today, since, course = FULL_SEASON, onlyMissing = false }) {
  const riders = (await io.riders(teamId)).filter((rider) => rider.is_retired !== true);
  const publishedRows = await io.published(teamId);
  const published = new Map(publishedRows.map((row) => [row.rider_id, row.input_hash]));
  // En række fra en ældre beregning har ingen typer og regnes som manglende.
  const current = new Set(publishedRows.filter((row) => row.model_version === PROGNOSIS_TREND_VERSION).map((row) => row.rider_id));
  const gone = [...published.keys()].filter((id) => !riders.some((rider) => rider.id === id));
  const wanted = onlyMissing ? riders.filter((rider) => !current.has(rider.id)) : riders;
  if (!wanted.length) return { teamId, published, gone, riders: [] };
  const ids = wanted.map((rider) => rider.id);
  const [abilityRows, ticks, estimateRows] = await Promise.all([
    io.abilities(ids), io.ticks(ids, since), io.estimates ? io.estimates(teamId) : [],
  ]);
  const seasonNumberById = new Map(seasons.map((row) => [row.id, Number(row.number)]));
  const abilitiesBy = new Map(abilityRows.map((row) => [row.rider_id, row]));
  const estimateBy = new Map(estimateRows.map((row) => [row.rider_id, Number(row.value)]));
  const ticksBy = new Map();
  for (const tick of ticks) {
    if (!ticksBy.has(tick.rider_id)) ticksBy.set(tick.rider_id, []);
    ticksBy.get(tick.rider_id).push(tick);
  }
  const summaries = [];
  for (const rider of wanted) {
    const dates = settledXpDates(ticksBy.get(rider.id), { seasonNumberById, birthdate: rider.birthdate });
    const estimate = estimateBy.get(rider.id);
    const visibleEstimate = Number.isFinite(estimate) ? estimate : null;
    const primaryType = rider.primary_type ?? null;
    const secondaryType = rider.secondary_type ?? null;
    // Regnes for alle: farten glider mod normal træning, og målingen af "normal træning"
    // (priorFactorFromSamples) bruger den for alle med nok datoer (Fable 28/11).
    const potentiale = priorPotentialFromEstimate({
      id: rider.id, abilities: abilitiesBy.get(rider.id) ?? null,
      seasonAge: ageForSeason(rider.birthdate, Number(season.number)), primaryType, secondaryType, ...course,
    }, visibleEstimate, params);
    const riderInput = { id: rider.id, potentiale, visibleEstimate, birthdate: rider.birthdate, primaryType, secondaryType };
    const recentDates = dates.filter((entry) => daysBetween(entry.date, today) < TREND_RECENT_DAYS).length;
    summaries.push({
      rider: riderInput,
      abilities: abilitiesBy.get(rider.id) ?? null,
      dates,
      trend: dates.length ? trendPace(dates, { today, params }) : null,
      // Uden synligt skøn er der ingen ærlig "normal træning" at måle mod: rytteren tæller ikke i målingen.
      standard: potentiale == null ? null : standardPriorPace(riderInput, params),
      recentDates,
    });
    // Halveringen er ren CPU (Fable 28/11): giv event-loopet fri mellem rytterne.
    await new Promise((resolve) => setImmediate(resolve));
  }
  return { teamId, published, gone, riders: summaries };
}

/** Andet trin for ét hold: regn og publicer idempotent. Returnerer tællingen. */
export async function publishTeam({ io, summary, season, params, factor, persistence = DEFAULT_PERSISTENCE, course = FULL_SEASON, today, now, onlyMissing = false }) {
  const counts = { riders: summary.riders.length, written: 0, unchanged: 0, skipped: 0, removed: onlyMissing ? 0 : summary.gone.length };
  if (!onlyMissing) await io.remove(summary.teamId, summary.gone);
  // Med gradvis aldring skal fremdriften følge datoerne, som faldet gør; ellers som før.
  const { gradualAging } = course;
  const seasonProgress = gradualAging ? course.seasonProgress : Number(season.race_days_total) > 0
    ? clamp(Number(season.race_days_completed) / Number(season.race_days_total), 0, 1) : 0;
  const paramsVersion = privateConfigHash(params);
  const rows = [];
  for (const s of summary.riders) {
    const seasonAge = ageForSeason(s.rider.birthdate, Number(season.number));
    if (!s.abilities || seasonAge == null) { counts.skipped += 1; continue; }
    const visible = Object.fromEntries(VISIBLE_ABILITIES.map((ability) => [ability, s.abilities[ability] ?? null]));
    const bars = s.abilities.ability_progress ?? null;
    const hash = inputHash([
      PROGNOSIS_TREND_VERSION, paramsVersion, s.rider.id, summary.teamId, seasonAge, Math.round(seasonProgress * 1000),
      s.rider.primaryType, s.rider.secondaryType, s.rider.visibleEstimate ?? null, visible, bars, roundPace(s.trend),
      Math.round(factor * 1000), Math.round(priorDatesAt(persistence, seasonAge) * 1000), persistence.carryPerDate, s.dates.length, s.dates.filter((entry) => entry.teams.includes(summary.teamId)).length,
      s.dates.length ? s.dates.at(-1).date : null, s.recentDates,
      // Sæsonens forløb ændrer tallet, når det ændrer sig, og kræver derfor ingen ny model_version.
      Math.round(course.seasonProgress * 1000), gradualAging,
    ]);
    if (summary.published.get(s.rider.id) === hash) { counts.unchanged += 1; continue; }
    const result = computeTrendPrognosis({
      rider: { ...s.rider, abilities: visible, bars },
      dates: s.dates, teamId: summary.teamId, factor, persistence, today, seasonAge, seasonProgress, gradualAging,
    }, params);
    // En rytters fremtid er ren CPU: giv event-loopet fri mellem rytterne, så batchen aldrig
    // holder anmodninger hen.
    await new Promise((resolve) => setImmediate(resolve));
    if (!result) { counts.skipped += 1; continue; }
    rows.push({
      rider_id: s.rider.id, team_id: summary.teamId, value: result.value, types: result.types, learning: result.learning,
      horizon: result.horizon, own_dates: Math.min(32767, result.ownDates),
      career_dates: Math.min(32767, result.careerDates), model_version: PROGNOSIS_TREND_VERSION,
      input_hash: hash, computed_at: now.toISOString(),
    });
  }
  await io.upsert(rows);
  counts.written = rows.length;
  return counts;
}

// Kørslens hukommelse (ejer 28/11): dagens fulde kørsel, målingen af "normal træning" og
// holdene, der fejlede, gemmes i databasen, så et deploy eller en genstart ikke starter en
// ny fuld kørsel, og et fejlende hold prøves alene næste time.
export { PROGNOSIS_TREND_STATE_TABLE };

/** Hukommelsen i databasen (én række, id 1). */
export function supabaseTrendStateStore(supabase) {
  return {
    async read() {
      const { data, error } = await supabase.from(PROGNOSIS_TREND_STATE_TABLE)
        // schema-columns-ok: de to sidste kommer fra 2026-12-17-9230-prognosis-types.sql
        .select("full_run_date, factor, failed_team_ids, model_version, persistence").eq("id", 1).maybeSingle();
      if (error) throw Object.assign(new Error(`${PROGNOSIS_TREND_STATE_TABLE}: ${error.message}`), { code: error.code });
      return {
        fullRunDate: data?.full_run_date ?? null,
        factor: Number.isFinite(Number(data?.factor)) && data?.factor != null ? Number(data.factor) : null,
        failedTeamIds: Array.isArray(data?.failed_team_ids) ? data.failed_team_ids : [],
        modelVersion: data?.model_version ?? null,
        persistence: validPersistence(data?.persistence),
      };
    },
    async write({ fullRunDate, factor, failedTeamIds, modelVersion, persistence }, now) {
      const { error } = await supabase.from(PROGNOSIS_TREND_STATE_TABLE).upsert({
        id: 1, full_run_date: fullRunDate, factor, failed_team_ids: failedTeamIds, updated_at: now.toISOString(),
        model_version: modelVersion, persistence: persistence ?? null,
      }, { onConflict: "id" });
      if (error) throw new Error(`${PROGNOSIS_TREND_STATE_TABLE} upsert: ${error.message}`);
    },
  };
}

/** Hukommelse i processen (testene giver et objekt). */
export function memoryTrendStateStore(state) {
  return {
    async read() {
      return {
        fullRunDate: state.fullRunDate ?? null, factor: state.factor ?? null, failedTeamIds: [...(state.failedTeamIds ?? [])],
        modelVersion: state.modelVersion ?? null, persistence: state.persistence ?? null,
      };
    },
    async write(next) { Object.assign(state, next); },
  };
}

/**
 * Vagten på data (#9230): alle rækker fra denne beregning læses tilbage, og rækker, hvor det
 * store tal ikke er den højeste type, tælles. Kun antallet forlader kørslen, aldrig tal.
 */
export async function auditPrognoses(io) {
  return io.audit ? (await io.audit()).filter(trendRowContradicts).length : 0;
}

// Kolonnerne kommer fra 2026-12-17-9230-prognosis-types.sql, der køres før koden udgives (#9524).
const isSchemaPending = (error) => error?.code === "42703" || error?.code === "PGRST204";

/**
 * Batchen. Daglig fuld kørsel fra TREND_DAILY_FROM_HOUR (én gang pr. dag, husket i databasen),
 * og straks efter en ny beregning (modelVersion),
 * ellers kun ryttere uden række, så en ny rytter får sin prognose inden for en time. Et hold,
 * der fejlede, regnes helt igen alene ved næste kørsel. Kontakt slukket = intet læses ud over
 * kontakten. Ét hold, der fejler, vælter ikke resten.
 */
export async function runPrognosisTrendBatch({ supabase, now = new Date(), io = null, state = null, store = null, params: given = null, log = console }) {
  if (!(await isPrognosisTrendEnabled(supabase))) return { ran: false, skipped: "flag_off" };
  // `given` er kun til testene (de private tal ligger ikke i repoet).
  const params = given ?? await loadEstimateDevelopmentXp(supabase, { now, log });
  const dataIo = io ?? supabaseTrendIo(supabase);
  const memory = store ?? (state ? memoryTrendStateStore(state) : supabaseTrendStateStore(supabase));
  let remembered;
  try {
    remembered = await memory.read();
  } catch (err) {
    if (!isSchemaPending(err)) throw err;
    return { ran: false, skipped: "schema_pending" };
  }
  // Står kørslen stille, glemmes den fulde kørsels dato (#9511), så skærmen ikke lover
  // "klar inden for en time" ud fra gårsdagens kørsel. Starter den igen, kører den fulde kørsel straks.
  const stop = async (skipped) => {
    if (remembered.fullRunDate) await memory.write({ ...remembered, fullRunDate: null }, now);
    return { ran: false, skipped };
  };
  if (!params) return stop("xp_off");
  const [season, seasons, since] = await Promise.all([dataIo.activeSeason(), dataIo.seasons(), dataIo.xpFromDate()]);
  if (!season?.id || !Number.isFinite(Number(season.number))) return stop("no_season");
  if (!since) return stop("xp_off");
  const course = dataIo.seasonCourse ? await dataIo.seasonCourse(season, now) : FULL_SEASON;
  const today = copenhagenDateString(now);
  const sameModel = remembered.modelVersion === PROGNOSIS_TREND_VERSION;
  const full = (remembered.fullRunDate !== today || !sameModel) && copenhagenHour(now) >= TREND_DAILY_FROM_HOUR;
  const retry = new Set(full ? [] : remembered.failedTeamIds);
  const failedIds = new Set();
  const totals = { teams: 0, riders: 0, written: 0, unchanged: 0, skipped: 0, removed: 0 };
  let failedTeams = 0;
  let firstError = null;
  const fail = (teamId, err) => {
    // best-effort: holdet tages igen ved næste kørsel; ét samlet Sentry-event pr. kørsel.
    failedTeams += 1;
    failedIds.add(teamId);
    firstError ??= err.message;
    log?.error?.(`  prognosis trend failed for team ${teamId}: ${err.message}`);
  };
  let raised = 0;
  if (full && dataIo.raiseEstimates) {
    try {
      ({ raised } = await dataIo.raiseEstimates({ params, seasonNumber: Number(season.number), course, now }));
    } catch (err) {
      // best-effort: prognosen regner ens med og uden løftet; skønnene tages igen ved næste fulde kørsel og om søndagen.
      log?.error?.(`  raising estimates to the lowest possible failed: ${err.message}`);
      captureException(err, { tags: { cron: "prognosis-trend", stage: "raise-estimates" } });
    }
  }
  const summaries = [];
  const teamIds = await dataIo.teamIds();
  const fullFor = (teamId) => full || retry.has(teamId);
  for (const teamId of teamIds) {
    try {
      summaries.push(await summarizeTeam({ io: dataIo, teamId, season, seasons, params, today, since, course, onlyMissing: !fullFor(teamId) }));
    } catch (err) {
      // best-effort: holdet tages igen ved næste kørsel; fail() samler ét Sentry-event pr. kørsel.
      fail(teamId, err);
    }
  }
  // Den fulde kørsel måler "normal træning", og hvor meget en rytters egen fart kan bære, på
  // alle ryttere; timekørslen genbruger målingerne.
  const measured = summaries.flatMap((summary) => summary.riders);
  const factor = full || remembered.factor == null ? priorFactorFromSamples(measured) : remembered.factor;
  const persistence = full || remembered.persistence == null
    ? measurePersistenceByAge(measured.map((s) => ({
      age: ageForSeason(s.rider.birthdate, Number(season.number)), ratios: dateRatios(s.dates, s.standard, params),
    })), remembered.persistence)
    : remembered.persistence;
  for (const summary of summaries) {
    try {
      const counts = await publishTeam({ io: dataIo, summary, season, params, factor, persistence, course, today, now, onlyMissing: !fullFor(summary.teamId) });
      totals.teams += 1;
      for (const key of Object.keys(counts)) totals[key] += counts[key];
    } catch (err) {
      // best-effort: holdet tages igen ved næste kørsel; fail() samler ét Sentry-event pr. kørsel.
      fail(summary.teamId, err);
    }
  }
  // Den fulde kørsel huskes, også når enkelte hold fejlede: de hold prøves alene næste gang
  // (alle huskede fejl prøves hver kørsel, så listen er netop denne kørsels fejl). Et hold, der
  // er væk fra listen, falder ud. Fejlede ALLE hold, huskes intet (Fable 28/11: ellers stod
  // faktoren på 1 hele dagen); så prøves den fulde kørsel igen næste time.
  const allFailed = summaries.length === 0 && teamIds.length > 0;
  const next = {
    fullRunDate: full && !allFailed ? today : remembered.fullRunDate,
    // Kun den fulde kørsel måler faktoren (som før); timekørslen genbruger den huskede.
    factor: full && !allFailed ? factor : remembered.factor,
    persistence: full && !allFailed ? persistence : remembered.persistence,
    modelVersion: full && !allFailed ? PROGNOSIS_TREND_VERSION : remembered.modelVersion,
    failedTeamIds: [...failedIds].sort(),
  };
  const changed = next.fullRunDate !== remembered.fullRunDate || next.factor !== remembered.factor
    || next.modelVersion !== remembered.modelVersion
    || JSON.stringify(next.persistence) !== JSON.stringify(remembered.persistence)
    || next.failedTeamIds.join(",") !== [...remembered.failedTeamIds].sort().join(",");
  if (changed) await memory.write(next, now);
  const contradictions = full && !allFailed ? await auditPrognoses(dataIo) : 0;
  return { ran: true, full, retried: retry.size, raised, ...totals, failedTeams, contradictions, ...(firstError ? { firstError } : {}) };
}

// Fable 28/11: to kørsler i samme proces (time-tick + boot-run) må ikke overlappe. Mellem to
// instanser under et deploy kan de stadig overlappe; rækkerne er idempotente, og hukommelsen
// tager i værste fald et fejlet hold igen næste dag.
let tickRunning = false;

/** Cron-indgangen. */
export async function runPrognosisTrendTick({ supabase, now = new Date(), capture = captureException }) {
  if (tickRunning) return { ran: false, skipped: "already_running" };
  tickRunning = true;
  let result;
  try {
    result = await runPrognosisTrendBatch({ supabase, now });
  } finally {
    tickRunning = false;
  }
  if (result.ran && result.written > 0) {
    console.log(`Prognosis trend (${result.full ? "full" : "missing"}): ${result.teams} teams, ${result.written} written, ${result.unchanged} unchanged, ${result.raised} estimates raised`);
  }
  if (result.failedTeams > 0) {
    capture(new Error(`prognosis-trend: ${result.failedTeams} teams failed: ${result.firstError}`), { tags: { cron: "prognosis-trend" } });
  }
  if (result.contradictions > 0) {
    capture(new Error(`prognosis-trend: ${result.contradictions} rows where the overall forecast is not the highest type`), { tags: { cron: "prognosis-trend", check: "one-prognosis" } });
  }
  return result;
}

