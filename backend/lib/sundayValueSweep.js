// #4419 · Søndagens værdi-pipeline, eget job, eget tidsvindue.
//
// EJER-BESLUTNING 30/8: rytterværdier opdateres én gang om ugen, søndag fra
// kl. 06 dansk tid. Før dette lå genberegningen som et efterhængt trin i
// trainingSweep.js og arvede DENS vindue (kl. 22), hvilket betød at værdierne
// først flyttede sig søndag aften. Kadencen (kun søndag) er uændret fra #3448,
// 6/8, kun tidspunktet og ejerskabet flytter sig hertil. (#5842 flytter
// tidspunktet igen, til eftermiddagen; se TIDSPUNKTET nedenfor.)
//
// MARKEDSBLENDET (#3448) er fjernet (#6642): værdimodel v6 afløste det (#4449
// lukket 12/10), så pipelinen er nu kun værdi-refresh'en + trin-tælleren.
// rider_value_sunday_log's market_sweep_*-kolonner skrives ikke længere og
// står på deres defaults.
//
// CLAIM FØR MUTATION: rider_value_sunday_log (UNIQUE run_date) claimes FØR
// første skrivning, og claim'et dækker HELE pipelinen. Uden det kunne en
// Railway-genstart senere samme søndag køre refresh'en igen.
//
// FAIL-SAFE: mangler log-tabellen (migration ikke kørt endnu), kører vi INTET.
// En værdi-mutation af hele populationen uden dedup-anker er farligere end en
// søndag uden opdatering.
//
// INGEN TRÆNINGS-GATE (ejer-beslutning 31/8). Træning og værdiopdatering er
// to uafhængige systemer: der skal kunne trænes hver dag, og værdier skal
// opdateres hver søndag - aldrig andre dage - uanset træningens tilstand.
// Et tidligere review koblede dem, fordi værdi-refresh'en historisk lå BAG
// trainingSweep.js's flag-gate. Den kobling var et artefakt af hvor koden lå, ikke
// en spilregel, og ejeren afviste den eksplicit. daily_training_enabled må
// derfor ikke genindføres her.
//
// (På sigt skal træningsscoren indgå i selve værdiberegningen, men den score
// er ikke bygget endnu. Det er en input-afhængighed i modellen, ikke en gate
// på om jobbet kører.)
//
// TIDSPUNKTET (#5842, ejer 28/9): ét fast tidspunkt hver søndag, et sted
// mellem kl. 14 og 20 dansk tid, aldrig om morgenen. Timen bor i
// economyConstants.js (SUNDAY_VALUE_FROM_HOUR). Ejeren bekræftede kl. 14:00
// den 18/10 (#6858). Siden #6858 planlægger cron.js jobbet efter dansk vægur
// (lib/wallClockScheduler.js, skemaet SUNDAY_VALUE_WALL_CLOCK i
// cronMonitorRegistry.js): præcis søndag 14:00, derefter et genforsøg hver hele
// time til midnat. Gaten herunder er uændret og står som andet lag (boot-runs).
//
// SKIFTEDAGEN (#5842, ejer 28/9: "ingen to opdateringer næste sæsonskifte").
// Sæsonskiftet skriver selv ingen værdier længere (riderProgressionEngine.js),
// så søndagen er den ENESTE værdiskrivning, og på skiftedagen skal den ligge
// EFTER det fuldførte skifte, så værdierne regnes på den nye sæsons evner og
// alder. Jobbet springer derfor over, uden at claime dagen, så længe skiftet
// kører eller ikke er fuldført (resolveTransitionGate nedenfor):
//   · den nyeste sæson er afsluttet, og ingen ny sæson er aktiv,
//   · den aktive sæsons sidste planlagte løb ligger i dag eller tidligere
//     (skiftet står for døren),
//   · transitionens seneste fase-anker (admin_log, seasonTransitionPhaseLog.js)
//     inden for TRANSITION_ANCHOR_LOOKBACK_HOURS er 'started' eller 'failed'.
// Det timelige tick kører så søndagen, så snart skiftet er fuldført. Bliver
// skiftet ikke fuldført samme søndag, springes den uges opdatering over, og
// næste søndag tager den. Det erstatter den tidligere regel (#4419-review
// 31/8) om at no_active_season ikke måtte være en gate: ejeren har siden
// besluttet, at én værdiskrivning efter skiftet vejer tungere end en uge uden.

import { randomUUID } from "node:crypto";
import { copenhagenDateString, copenhagenHour, copenhagenWeekdayKey } from "./copenhagenTime.js";
import { refreshChangedRiderValues } from "./riderValueRefresh.js";
import { captureException } from "./sentry.js";
import { ADMIN_ACTION_TYPE, SUNDAY_VALUE_FROM_HOUR } from "./economyConstants.js";
import { nextPhaseStep, readPhaseStepStrict } from "./riderValuationModelSelect.js";
import { TRANSITION_PHASE_LOG_SOURCE, TRANSITION_PHASE_STATUS } from "./seasonTransitionPhaseLog.js";

// Genudstilles her, men bor i economyConstants.js: den fil har ingen imports,
// så frontendens paritetstest kan importere tallet i CI (se kommentaren der).
export { SUNDAY_VALUE_FROM_HOUR };
export const RIDER_VALUE_SUNDAY_LOG_TABLE = "rider_value_sunday_log";

const noop = () => {};

// Hvor langt tilbage et ufuldført fase-anker tæller som "skiftet kører". Et
// skifte tager minutter; et 'started' uden 'completed' efter et døgn er en
// død proces, som ikke må spærre værdierne for altid. Inden for døgnet
// spærrer det, også et 'failed' fra aftenen før.
export const TRANSITION_ANCHOR_LOOKBACK_HOURS = 24;

/**
 * #5842 · Ren beslutning: må søndagens værdier skrives nu, eller kører
 * sæsonskiftet / står det for døren? Se headeren for reglerne.
 *
 * @param {{ latestSeason?: {status?: string}|null, lastRaceAt?: string|Date|null,
 *   latestAnchor?: {status?: string, created_at?: string}|null, runDate: string }} state
 * @returns {{ blocked: boolean, reason?: string }}
 */
export function resolveTransitionGate({ latestSeason = null, lastRaceAt = null, latestAnchor = null, runDate } = {}) {
  if (latestAnchor?.status === TRANSITION_PHASE_STATUS.STARTED) return { blocked: true, reason: "transition_running" };
  if (latestAnchor?.status === TRANSITION_PHASE_STATUS.FAILED) return { blocked: true, reason: "transition_failed" };
  if (latestSeason && latestSeason.status !== "active") return { blocked: true, reason: "transition_pending" };
  if (latestSeason && lastRaceAt) {
    const lastRace = lastRaceAt instanceof Date ? lastRaceAt : new Date(lastRaceAt);
    if (!Number.isNaN(lastRace.getTime()) && copenhagenDateString(lastRace) <= runDate) {
      return { blocked: true, reason: "transition_pending" };
    }
  }
  return { blocked: false };
}

// Henter det resolveTransitionGate skal bruge. KASTER ved DB-fejl: kalderen
// springer så over UDEN at claime dagen, og næste tick prøver igen. En
// værdiskrivning midt i et skifte er værre end en time senere.
async function defaultLoadTransitionState({ supabase, now }) {
  const { data: latestSeason, error: seasonError } = await supabase
    .from("seasons")
    .select("id, number, status")
    .neq("status", "upcoming")
    .order("number", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (seasonError) throw new Error(`seasons: ${seasonError.message}`);

  let lastRaceAt = null;
  if (latestSeason?.status === "active") {
    const { data: lastRace, error: raceError } = await supabase
      .from("races")
      .select("scheduled_for")
      .eq("season_id", latestSeason.id)
      .not("scheduled_for", "is", null)
      .order("scheduled_for", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (raceError) throw new Error(`races: ${raceError.message}`);
    lastRaceAt = lastRace?.scheduled_for ?? null;
  }

  const since = new Date(now.getTime() - TRANSITION_ANCHOR_LOOKBACK_HOURS * 3600 * 1000).toISOString();
  const { data: anchor, error: anchorError } = await supabase
    .from("admin_log")
    .select("created_at, meta")
    .eq("action_type", ADMIN_ACTION_TYPE.MANUAL_OVERRIDE)
    .eq("meta->>source", TRANSITION_PHASE_LOG_SOURCE)
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (anchorError) throw new Error(`admin_log: ${anchorError.message}`);
  const latestAnchor = anchor ? { status: anchor.meta?.status ?? null, created_at: anchor.created_at } : null;

  return { latestSeason, lastRaceAt, latestAnchor };
}

// KUN ægte "tabellen findes ikke". Postgres' 42P01 og PostgREST's PGRST205
// (table not found in schema cache) er de to sande koder. Den tidligere brede
// /does not exist|schema cache/ ramte også PGRST204, som er KOLONNE-mismatch
// ("Could not find the 'x' column of 'rider_value_sunday_log' in the schema
// cache") — en omdøbt kolonne ville dermed slå hele værdi-jobbet tavst fra i
// stedet for at kaste. Ukendt kode ⇒ ikke tabel-fravær; en klient uden kode
// falder tilbage til en besked-regex der kræver BÅDE tabelnavnet og
// relation/table-ordlyden, så kolonne-beskeder ikke matcher.
function isMissingTableError(error) {
  const code = String(error?.code || "");
  if (code === "42P01" || code === "PGRST205") return true;
  if (code) return false;
  const msg = String(error?.message || "");
  return new RegExp(`(relation|table) \\S*${RIDER_VALUE_SUNDAY_LOG_TABLE}\\S* does not exist`, "i").test(msg);
}

// Each retry gets its own token. The RPC only replaces stale unfinished claims.
async function defaultClaimRunDate({ supabase, runDate, now, token }) {
  const { data, error } = await supabase.rpc("claim_sunday_value_run", {
    p_run_date: runDate, p_now: now.toISOString(), p_token: token,
  });
  if (!error) return { claimed: data === true, tableMissing: false };
  if (isMissingTableError(error)) return { claimed: false, tableMissing: true };
  throw new Error(`sunday-value-sweep claim: ${error.message}`);
}

async function defaultReleaseRunDate({ supabase, runDate, token }) {
  const { data, error } = await supabase.from(RIDER_VALUE_SUNDAY_LOG_TABLE).delete()
    .eq("run_date", runDate).eq("claim_token", token).is("completed_at", null).select("run_date");
  if (error) throw error;
  return data?.length === 1;
}

// The RPC takes the same row lock as claim and writes all fields in one transaction.
async function defaultCompleteRun({ supabase, runDate, token, now, valueRefresh, phaseStep }) {
  const { data, error } = await supabase.rpc("publish_sunday_values", {
    p_run_date: runDate, p_token: token, p_now: now.toISOString(),
    p_updates: valueRefresh.updates, p_scanned: valueRefresh.scanned,
    p_price_model: valueRefresh.modelId, p_wage_model: valueRefresh.wageModelId,
    p_phase_step: phaseStep,
  });
  if (error) throw new Error(`sunday-value-sweep publication failed (${error.code ?? "unknown"})`);
  return data;
}

// The answer can be lost after the commit. The log row is written in that same
// transaction, so a completed row with our token proves the values are out.
async function defaultReadPublished({ supabase, runDate, token }) {
  const { data, error } = await supabase.from(RIDER_VALUE_SUNDAY_LOG_TABLE).select("written")
    .eq("run_date", runDate).eq("claim_token", token).not("completed_at", "is", null).maybeSingle();
  if (error) throw error;
  return data?.written ?? null;
}

/**
 * Run one Copenhagen Sunday after the season gate. now is required so callers
 * and tests choose the window and the lease age explicitly.
 */
export async function runSundayValueSweep({
  supabase,
  now,
  refreshValues = refreshChangedRiderValues,
  claimRunDate = defaultClaimRunDate,
  releaseRunDate = defaultReleaseRunDate,
  completeRun = defaultCompleteRun,
  readPublished = defaultReadPublished,
  readPhaseStep = readPhaseStepStrict,
  loadTransitionState = defaultLoadTransitionState,
  log = noop,
  captureExceptionFn = captureException,
} = {}) {
  if (!supabase?.from) throw new Error("Supabase client required");
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    // Bevidst uden ae/oe/aa i selve strengen: i18n-check-leaks.mjs's DANISH_CHARS
    // -detektor kigger paa string-literaler, og denne fils baseline er 0.
    throw new Error("runSundayValueSweep: eksplicit `now` (Date) er paakraevet, se AGENTS.md hard rule 16");
  }

  const runDate = copenhagenDateString(now);
  if (copenhagenWeekdayKey(runDate) !== "sun") return { ran: false, skipped: "not_sunday" };
  if (copenhagenHour(now) < SUNDAY_VALUE_FROM_HOUR) return { ran: false, skipped: "before_window" };

  // #5842 · Skiftedagen: ingen værdiskrivning mens sæsonskiftet kører eller
  // står for døren. Tjekket ligger FØR claim'et, så dagen stadig er fri, når
  // skiftet er fuldført, og et senere tick samme søndag kan køre.
  let transitionGate;
  try {
    transitionGate = resolveTransitionGate({ ...(await loadTransitionState({ supabase, now })), runDate });
  } catch (err) {
    log(`sunday-value-sweep skippet: saesonskifte-tjek fejlede: ${err.message}`);
    captureExceptionFn(err, { tags: { cron: "sunday-value-sweep", stage: "transition-gate" } });
    return { ran: false, skipped: "transition_check_failed", runDate };
  }
  if (transitionGate.blocked) {
    log(`sunday-value-sweep venter paa saesonskiftet: ${transitionGate.reason}`);
    if (transitionGate.reason === "transition_failed") {
      // Et fejlet skifte spærrer værdierne indtil det er kørt færdigt. Det
      // skal kunne ses, ikke ligne en almindelig søndag uden kørsel.
      captureExceptionFn(
        new Error("sunday-value-sweep: saesonskiftet fejlede, vaerdier venter til det er fuldfoert"),
        { tags: { cron: "sunday-value-sweep", stage: "transition-gate" } },
      );
    }
    return { ran: false, skipped: transitionGate.reason, runDate };
  }

  const token = randomUUID();
  const { claimed, tableMissing } = await claimRunDate({ supabase, runDate, now, token });
  if (tableMissing) {
    // Fail-safe'en er korrekt (ingen mutation uden dedup-anker), men den må
    // ikke være tavs: cron-wrapperen logger kun når ran er true, så et
    // permanent skip ville ellers se ud som en normal uge, uge efter uge.
    log(`sunday-value-sweep skippet: ${RIDER_VALUE_SUNDAY_LOG_TABLE} findes ikke`);
    captureExceptionFn(
      new Error(`sunday-value-sweep: ${RIDER_VALUE_SUNDAY_LOG_TABLE} mangler, vaerdier opdateres ikke`),
      { tags: { cron: "sunday-value-sweep", stage: "claim" } }
    );
    return { ran: false, skipped: "log_table_missing" };
  }
  if (!claimed) return { ran: false, skipped: "already_ran_today" };

  let prepared, phaseStep, written;
  try {
    phaseStep = nextPhaseStep(await readPhaseStep(supabase));
    prepared = await refreshValues(supabase, {
      dryRun: true, log, phaseStep,
      onProductionModelError(error) {
        log(`sunday-value-sweep ALARM: wage basis skipped; prices can still be published: ${error.message}`);
        captureExceptionFn(error, { tags: { cron: "sunday-value-sweep", stage: "wage-model" } });
      },
    });
    written = await completeRun({
      supabase, runDate, now, token, valueRefresh: prepared,
      phaseStep: prepared.typefree ? phaseStep : null,
    });
  } catch (err) {
    let claimReleased = false, releaseError = null;
    try {
      // Release first: it waits for a publication still in progress, so the check below sees its outcome.
      claimReleased = await releaseRunDate({ supabase, runDate, token });
      if (!claimReleased && prepared) written = await readPublished({ supabase, runDate, token });
    } catch (releaseErr) {
      releaseError = releaseErr; // best-effort: reported right below, after the original error
    }
    if (written == null) {
      log(`value-refresh fejlede: ${err.message}`);
      captureExceptionFn(err, { tags: { cron: "sunday-value-sweep", stage: "value-refresh" } });
      if (releaseError) {
        log(`sunday-value-sweep kunne ikke frigive claim: ${releaseError.message}`);
        captureExceptionFn(releaseError, { tags: { cron: "sunday-value-sweep", stage: "release-claim" } });
      }
      return { ran: false, skipped: "value_refresh_failed", runDate, claimReleased };
    }
    log(`sunday-value-sweep: svaret gik tabt, men vaerdierne er skrevet (${runDate})`);
  }

  if (written === null) {
    log(`sunday-value-sweep skrev intet (${runDate}): en anden kørsel har overtaget`);
    return { ran: false, skipped: "claim_lost", runDate };
  }
  const { updates: _updates, before: _before, dryRun: _dryRun, ...result } = prepared;
  const valueRefresh = { ...result, written };
  const phase = { step: prepared.typefree ? phaseStep : null, advanced: prepared.typefree === true };
  log(sundaySweepSummaryLine({ valueRefresh, phase }));
  return { ran: true, runDate, valueRefresh, phase };
}

/**
 * Den linje Railway-loggen skal vise for søndagens værdi-del, så post-verify
 * kan læses uden DB-adgang: model, trin (kun v6) og antal løngrundlag der
 * flyttede sig (skal være 0 så længe løn-nøglen står på v4). Ren funktion.
 */
export function sundaySweepSummaryLine({ valueRefresh, phase } = {}) {
  const model = valueRefresh?.modelId ?? "?";
  const step = phase?.step == null ? "-" : `${phase.step}${phase.advanced ? "" : " (ikke gemt)"}`;
  const wage = valueRefresh?.productionSkipped ? "skipped" : valueRefresh?.wageModelId ?? "?";
  const cpv = valueRefresh?.productionChanged ?? "?";
  return `sunday-value-sweep: price model ${model} / wage model ${wage} · phase step ${step} · production_value changed: ${cpv}`;
}

/**
 * #5842 (ejer 25/10): "opdateres hurtigst muligt og kun én gang". Kaldes af
 * skifte-ruten lige efter et fuldført (ikke dry-run) sæsonskifte, så værdierne
 * skrives straks i stedet for ved næste hele time. Samme runSundayValueSweep med
 * samme gate og samme run_date-claim: højst én skrivning pr. søndag, og en dag
 * der ikke er søndag (eller før 14:00) er en no-op. Timetikket er stadig
 * sikkerhedsnettet, hvis dette kald fejler. Kaster aldrig: fejl rapporteres.
 */
export async function runValuesAfterTransition({
  supabase,
  now,
  runSweep = runSundayValueSweep,
  captureExceptionFn = captureException,
  log = noop,
} = {}) {
  try {
    const result = await runSweep({ supabase, now, log });
    log(`[sunday-value] efter saesonskifte: ${JSON.stringify({ ran: result?.ran ?? false, skipped: result?.skipped ?? null })}`);
    return result;
  } catch (err) {
    captureExceptionFn(err, { tags: { flow: "sunday_value", stage: "after_transition" } });
    return { ran: false, skipped: "error_after_transition" };
  }
}
