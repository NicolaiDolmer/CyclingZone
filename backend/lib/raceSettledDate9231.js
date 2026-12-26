// #9231 (ejer 6/12: "Disse fejl accepteres aldrig fremadrettet"): en etape må aldrig
// køres, efter at dens træningsdato er afregnet.
//
// Prod 5/12: et junior-etapeløb fik sit felt for sent. Etape 1 var planlagt 4/12 og blev
// kørt 5/12. Én af de seks startende havde allerede en færdig træningsafregning for 4/12,
// så record_training_race_load afviste etapens belastning ("Race load arrived after date
// settlement"), og træthedstrinnet fejlede hvert femte minut.
//
// Reglen er ledgerens egen forudsætning, tjekket FØR første skrivning:
//   - Ingen indgang (autofyld, generator, Race Hub, manuel udtagelse) sætter en rytter ind,
//     hvis dag på en af løbets datoer allerede er afregnet (dirigent 6/12).
//   - Etape 1: en udtaget med en færdig afregning (status <> 'needs_reconciliation') tages ud
//     af feltet, og gulvet (#4295) afgør resten. Tømmes feltet derved, aflyses løbet varigt
//     (#9205-modellen, grund 'missed_date'). Hele løbet aflyses aldrig af vagten selv.
//   - En senere etape med en sådan startende køres ikke: løbet holdes til ejer-gennemgang
//     (condition_recovery_hold) med én alarm.
//   - Et løb, der allerede har skrevet resultater, og hvis træthedstrin afvises af samme grund,
//     holdes på samme måde. Scheduleren springer et holdt løb over, så fejlen ikke gentages.
// Reparation af et allerede skrevet løb er ejer-gated (dry-run + backup, rule 38).

import { copenhagenDateString } from "./copenhagenTime.js";
import { trainingDateDeadline } from "./trainingDateReadiness.js";
import { notifyTeamOwner } from "./notificationService.js";
import { captureException } from "./sentry.js";
import { notifyRaceCancelled, normalizeCancelOutcome, CANCEL_OUTCOME_ALREADY } from "./raceCancellation.js";
import { invalidateNamespace } from "./responseCache.js";
import { RACE_AVAILABILITY_NOTIFICATION_TYPE } from "./raceAvailabilityNotifications.js";
import { fetchAllRowsKeyset } from "./supabasePagination.js";

export const RACE_CANCEL_REASON_MISSED_DATE = "missed_date";
export const SETTLED_DATE_HOLD_REASON = "stage_date_settled";
const SETTLED_DATE_LOAD_ERROR = /after date settlement/i;

/** Ledgerens afvisning af en belastning efter afregningen. */
export function isSettledDateLoadError(err) {
  return SETTLED_DATE_LOAD_ERROR.test(String(err?.message ?? err ?? ""));
}

/** Etapens træningsdato: den danske dato for scheduled_at, som record_training_race_load. */
export async function loadStageTickDate({ supabase, raceId, stageNumber }) {
  const { data, error } = await supabase.from("race_stage_schedule")
    .select("scheduled_at").eq("race_id", raceId).eq("stage_number", stageNumber).maybeSingle();
  if (error) throw new Error(`race_stage_schedule (settled-date guard): ${error.message}`);
  const at = data?.scheduled_at ? Date.parse(data.scheduled_at) : NaN;
  return Number.isFinite(at) ? copenhagenDateString(new Date(at)) : null;
}

/** Antal startende med en færdig afregning på datoen (samme prædikat som ledgeren afviser på). */
export async function countSettledStarters(args) {
  return (await countStarterSettlements(args)).settled;
}

/**
 * #9231: `settled` = startende med en færdig afregning (ledgeren afviser deres belastning);
 * `missing` = startende uden nogen afregning endnu på datoen.
 */
export async function countStarterSettlements({ supabase, seasonId, tickDate, riderIds }) {
  const ids = [...new Set((riderIds ?? []).filter(Boolean))];
  let settled = 0;
  const present = new Set();
  for (let i = 0; i < ids.length; i += 500) {
    // pagination-safe: PK (rider_id, season_id, tick_date) => højst én række pr. rytter, 500 pr. kald.
    const { data, error } = await supabase.from("training_condition_settlements")
      .select("rider_id,status").eq("season_id", seasonId).eq("tick_date", tickDate)
      .in("rider_id", ids.slice(i, i + 500));
    if (error) throw new Error(`training_condition_settlements (settled-date guard): ${error.message}`);
    settled += (data ?? []).filter((row) => row.status !== "needs_reconciliation").length;
    for (const row of data ?? []) present.add(row.rider_id);
  }
  const missingIds = ids.filter((id) => !present.has(id));
  return { settled, missing: missingIds.length, missingIds };
}

/** Ryttere, som datoen forventer at afregne for holdene (training_date_work.expected_rider_ids). */
export async function loadExpectedSettlementRiderIds({ supabase, seasonId, tickDate, teamIds }) {
  const teams = [...new Set((teamIds ?? []).filter(Boolean))];
  const expected = new Set();
  if (!teams.length) return expected;
  for (let i = 0; i < teams.length; i += 200) {
    // pagination-safe: én række pr. (hold, sæson, dato), højst 200 pr. kald.
    const { data, error } = await supabase.from("training_date_work")
      .select("team_id,expected_rider_ids").eq("season_id", seasonId).eq("tick_date", tickDate).in("team_id", teams.slice(i, i + 200));
    if (error) throw new Error(`training_date_work (settled-date guard #9231): ${error.message}`);
    for (const row of data ?? []) for (const id of row.expected_rider_ids ?? []) expected.add(id);
  }
  return expected;
}

/**
 * #9231 (ejer 6/12, valg A): autofyld kan kun hente ryttere med åben dato. En rytter med en
 * afregning (enhver status) på en af løbets etapedatoer er lukket for løbet: hans dag er
 * gjort op uden etapen. Prod 5/12: løbsstartens autofyld hentede to sådanne ryttere, én på
 * etape 1's dato og én på etape 2's. Fail-closed: kan datoerne eller afregningerne ikke
 * læses, kaster vi, så autofyldet aldrig vælger blindt.
 * `finalOnly`: kun en færdig afregning tæller (en startende på listen, se ovenfor).
 * @returns {Promise<Set<string>>} ryttere, der ikke må fyldes ind
 */
export async function loadRaceSettledRiderIds({ supabase, raceId, riderIds, finalOnly = false }) {
  const ids = [...new Set((riderIds ?? []).filter(Boolean))];
  if (!raceId || !ids.length) return new Set();
  // pagination-safe: ét løbs etaper (højst ~21 rækker).
  const { data: schedule, error } = await supabase.from("race_stage_schedule")
    .select("scheduled_at").eq("race_id", raceId);
  if (error) throw new Error(`race_stage_schedule (settled-date autofill #9231): ${error.message}`);
  const dates = [...new Set((schedule ?? []).filter((row) => row?.scheduled_at)
    .map((row) => copenhagenDateString(new Date(row.scheduled_at))))];
  if (!dates.length) return new Set();
  const settled = new Set();
  for (let i = 0; i < ids.length; i += 40) {
    // pagination-safe: PK (rider_id, season_id, tick_date) => højst 40 ryttere x ~21 datoer < 1000 rækker pr. kald.
    const { data, error: readError } = await supabase.from("training_condition_settlements")
      .select("rider_id,status").in("tick_date", dates).in("rider_id", ids.slice(i, i + 40));
    if (readError) throw new Error(`training_condition_settlements (settled-date autofill #9231): ${readError.message}`);
    // finalOnly (en startende, der allerede står på listen): kun en færdig afregning lukker
    // datoen. 'needs_reconciliation' venter på løbets belastning, som ledgeren tager imod.
    for (const row of data ?? []) if (!finalOnly || row.status !== "needs_reconciliation") settled.add(row.rider_id);
  }
  return settled;
}

/**
 * #9231 (dirigent 6/12): den samme regel for de indgange, der fylder mange løb på én gang
 * (generator-sweepen). Map<dato, Set<rytter>> for datoerne, alle ryttere. Kun datoer til og
 * med i dag kan være afregnet; senere datoer læses ikke. Fail-closed: en læsefejl kaster.
 */
export async function loadSettledRidersByDate({ supabase, dates, today = copenhagenDateString(new Date()), fetchAll = fetchAllRowsKeyset }) {
  const open = [...new Set((dates ?? []).filter((date) => date && date <= today))].sort();
  const byDate = new Map();
  // Én dato ad gangen med keyset på rider_id (PK'ens første kolonne): tabellen har intet
  // indeks på tick_date, og offset-paginering ville scanne forfra pr. side (#4010).
  // En rytter med rækker i to sæsoner samme dato kan springes over ved en sidegrænse,
  // men vi samler kun rytter-id'er, så han er allerede med.
  for (const date of open) {
    const rows = await fetchAll((after) => {
      let query = supabase.from("training_condition_settlements")
        .select("rider_id, tick_date").eq("tick_date", date).order("rider_id");
      if (after != null) query = query.gt("rider_id", after);
      return query;
    }, { keyColumn: "rider_id" });
    for (const row of rows ?? []) {
      if (!row?.rider_id) continue;
      if (!byDate.has(date)) byDate.set(date, new Set());
      byDate.get(date).add(row.rider_id);
    }
  }
  return byDate;
}

/** PURE: ryttere afregnet på mindst én af datoerne. */
export function settledRidersOnDates(settledByDate, dates) {
  const out = new Set();
  for (const date of dates ?? []) for (const id of settledByDate?.get(date) ?? []) out.add(id);
  return out;
}

// Afregningen sker ved fristen (02:00 dagen efter) også med ventende løb. Vagten læser
// før den skriver, så en etape, der starter lige før fristen, kunne nå at blive afregnet
// mellem tjek og bogføring. Inden for marginen behandles datoen derfor som afregnet.
export const SETTLEMENT_DEADLINE_MARGIN_MS = 15 * 60 * 1000;

export function isStageDateClosing(tickDate, now = new Date()) {
  return now.getTime() >= trainingDateDeadline(tickDate).getTime() - SETTLEMENT_DEADLINE_MARGIN_MS;
}

// Etape 1 inden for marginen venter, til datoens afregning har kørt for alle startende (så
// står de som 'needs_reconciliation', og ledgeren tager imod belastningen). Kører afregningen
// ikke inden for denne grænse efter fristen, er det en systemfejl og skal larme.
export const SETTLEMENT_WAIT_LIMIT_MS = 2 * 60 * 60 * 1000;

export function isSettlementOverdue(tickDate, now = new Date()) {
  return now.getTime() >= trainingDateDeadline(tickDate).getTime() + SETTLEMENT_WAIT_LIMIT_MS;
}

/** En forventet, kort ventetid: scheduleren logger den uden alarm og prøver igen næste tick. */
export function settlementPendingError(message) {
  const err = new Error(message);
  err.benign = true;
  err.status = 409;
  return err;
}

/**
 * Fail-closed: kan datoen ikke bestemmes, eller fejler læsningen, kaster vi (etapen venter),
 * i stedet for at køre en etape, hvis belastning måske ikke kan bogføres.
 * `closing` = datoens afregningsfrist er inden for marginen: kør ikke.
 * @returns {Promise<{ tickDate: string, settled: number, missing: number, closing: boolean, overdue: boolean }>}
 */
export async function checkStageDateOpen({ supabase, race, stageNumber, riderIds, teamIds = [], now = new Date() }) {
  const tickDate = await loadStageTickDate({ supabase, raceId: race.id, stageNumber });
  if (!tickDate) throw new Error(`Race ${race.id} stage ${stageNumber}: no canonical stage date (settled-date guard #9231)`);
  const { settled, missingIds } = await countStarterSettlements({ supabase, seasonId: race.season_id, tickDate, riderIds });
  // Kun ryttere, datoen forventer at afregne (training_date_work), kan mangle: AI-holdenes
  // ryttere afregnes aldrig pr. dato, og etape 1 må ikke vente på dem.
  const expected = missingIds.length ? await loadExpectedSettlementRiderIds({ supabase, seasonId: race.season_id, tickDate, teamIds }) : new Set();
  const missing = missingIds.filter((id) => expected.has(id)).length;
  return { tickDate, settled, missing, closing: isStageDateClosing(tickDate, now), overdue: isSettlementOverdue(tickDate, now) };
}

/**
 * Aflys et løb, hvis første etape ikke kan køres på sin dato. Atomisk og fail-closed i RPC'en.
 * @returns {Promise<"cancelled"|"already_cancelled"|null>} samme udfald som #9205.
 */
export async function cancelRaceMissedDate({ supabase, race, now = new Date() }) {
  const { data, error } = await supabase.rpc("cancel_race_missed_date", {
    p_race_id: race.id, p_now: now.toISOString(),
  });
  if (error) {
    // Før auto-migrate (#2642) findes funktionen ikke: intet aflyses, etapen holdes i stedet.
    if (error.code === "PGRST202" || error.code === "42883") return null;
    throw new Error(`cancel_race_missed_date: ${error.message}`);
  }
  return normalizeCancelOutcome(data);
}

export function buildRaceMissedDateNotification({ raceId, raceName }) {
  const race = raceName || "your race";
  return {
    type: RACE_AVAILABILITY_NOTIFICATION_TYPE,
    title: "Race cancelled",
    message: `${race} was cancelled: it could not be ridden on its date. Your riders train as normal instead.`,
    relatedId: raceId ?? null,
    metadata: {
      raceId: raceId ?? null,
      titleCode: "notif.raceCancelledMissedDate.title",
      titleParams: {},
      messageCode: "notif.raceCancelledMissedDate.message",
      messageParams: { race },
    },
  };
}

/** Byg holdet: bevarer den eksisterende trin-markering og lægger holdet ovenpå. */
export function buildSettledDateHold({ state, stageIndex, stageNumber, isFinalStage, tickDate, settled, now = new Date() }) {
  const base = state && typeof state === "object" && !Array.isArray(state)
    ? state
    : { stage_index: stageIndex, stage_number: stageNumber, final: isFinalStage === true, started_at: now.toISOString(), done: [] };
  return {
    ...base,
    condition_recovery_hold: {
      reason: SETTLED_DATE_HOLD_REASON, requires_review: true,
      stage_number: stageNumber, tick_date: tickDate ?? null, settled_starters: settled ?? null,
      held_at: now.toISOString(),
    },
  };
}

/**
 * Hold løbet og alarmér med ét fast Sentry-fingerprint pr. løb (raceFinalizeWatch melder
 * stadig holdte løb, til ejeren har set dem). Skrivningen er det eneste, der
 * stopper gentagelsen, så en fejl her kastes videre.
 */
export async function holdRaceForSettledDate({ supabase, race, stageClaim = null, stageIndex, stageNumber, isFinalStage, tickDate, settled, now = new Date(), capture = captureException }) {
  const { data, error } = await supabase.from("races").select("finalize_state").eq("id", race.id).maybeSingle();
  if (error) throw new Error(`settled-date hold read: ${error.message}`);
  if (data?.finalize_state?.condition_recovery_hold) return false; // allerede holdt: ingen ny alarm
  const state = buildSettledDateHold({ state: data?.finalize_state ?? null, stageIndex, stageNumber, isFinalStage, tickDate, settled, now });
  if (stageClaim) {
    await stageClaim.checkpoint(state);
  } else {
    const { error: writeError } = await supabase.from("races")
      .update({ finalize_state: state, finalize_updated_at: now.toISOString() }).eq("id", race.id);
    if (writeError) throw new Error(`settled-date hold write: ${writeError.message}`);
  }
  capture(new Error(`Race held: stage ${stageNumber} date ${tickDate ?? "?"} already settled for ${settled ?? "?"} starter(s) (#9231)`), {
    tags: { flow: "race-run", stage: "settled-date-hold" },
    fingerprint: ["race-settled-date-hold", race.id],
    raceId: race.id, stageNumber,
  });
  console.error(`  ⛔ race ${race.id} stage ${stageNumber}: date ${tickDate} is already settled, race held for owner review (#9231)`);
  return true;
}

/**
 * Motorens gren for etape 1: aflys og send den sande besked, kun ved en NY aflysning.
 * Kalender-cachen tømmes. En beskedfejl vælter aldrig aflysningen.
 */
export async function cancelRaceMissedDateAtStart({ supabase, race, now = new Date(), cancel = cancelRaceMissedDate, notify = notifyTeamOwner, invalidate = invalidateNamespace }) {
  const outcome = normalizeCancelOutcome(await cancel({ supabase, race, now }));
  if (!outcome) return false;
  invalidate("calendar");
  if (outcome === CANCEL_OUTCOME_ALREADY) return true;
  console.log(`  🚫 Race cancelled, its date is already settled: ${race.name ?? race.id} (#9231)`);
  try {
    await notifyRaceCancelled({ supabase, race, now, notify, build: buildRaceMissedDateNotification });
  } catch (err) {
    captureException(err, { tags: { flow: "race-run", stage: "race-cancelled-notice" }, raceId: race.id });
  }
  return true;
}

// ── #9248 (ejer 6/12: "alarm + Claude frigiver") ───────────────────────────────────────
// Et holdt etapeløb køres aldrig automatisk efter sin dato. Claude frigiver det med
// backend/scripts/releaseSettledDateHold.mjs bag ejerens "kør". Frigivelsen erstatter holdet
// med en engangs-markering for netop den etape og dato. Motoren kører etapen, kun hvis ingen
// startende har en færdig afregning, og alle forventede er afregnet ('needs_reconciliation':
// ledgeren tager imod belastningen). Ellers holdes løbet igen. Markeringen forsvinder af sig
// selv, når etapens første afslutningstrin skrives (writeFinalizeState bygger en ny markering).
// Dommer 6/12 (fund 1+3): frigivelsen bærer KUN engangs-markeringen, ingen trin-markering
// (stage_index/done). Så tager scheduleren etapen op ad den normale due-sti (stale-tick-vagt,
// daglig cap) og aldrig som en genoptagelse, der kunne gentage en skrevet etape hvert tick.
export const SETTLED_DATE_RELEASE_KEY = "condition_recovery_release";

/** PURE: er etapen frigivet af ejeren til netop denne dato? */
export function isStageReleasedForDate(finalizeState, stageNumber, tickDate) {
  const release = finalizeState?.[SETTLED_DATE_RELEASE_KEY];
  if (!release || typeof release !== "object" || !tickDate) return false;
  return Number(release.stage_number) === Number(stageNumber) && release.tick_date === tickDate;
}

/** PURE: må en frigivet etape køres nu? Kun uden færdige og uden manglende afregninger. */
export function releasedStageMayRun({ released, settled, missing }) {
  return released === true && settled === 0 && missing === 0;
}

/**
 * PURE: vurdér om et holdt løb kan frigives, og byg den nye markering.
 * Afviser alt andet end datovagtens hold før etapens første skrivning: et hold efter en
 * skrevet etape (ledgerens afvisning af trætheden) hører til recoverRecordedRaceLoads.
 * @returns {{ canRelease: boolean, blockers: string[], nextState: object | null }}
 */
export function evaluateSettledDateRelease({ race, finalizeState, stageRunExists, check, now = new Date() }) {
  const blockers = [];
  const hold = finalizeState?.condition_recovery_hold;
  if (!race) blockers.push("race_not_found");
  if (!hold) blockers.push("race_not_held");
  else if (hold.reason !== SETTLED_DATE_HOLD_REASON) blockers.push(`hold_reason_${hold.reason ?? "unknown"}_not_settled_date`);
  if (race?.cancelled_at) blockers.push("race_cancelled");
  if (race && race.status !== "scheduled") blockers.push(`race_status_${race.status}`);
  const stageNumber = Number(hold?.stage_number);
  if (hold && (!Number.isInteger(stageNumber) || stageNumber < 2)) blockers.push("held_stage_not_a_later_stage");
  if (hold && !hold.tick_date) blockers.push("hold_has_no_stage_date_use_recoverRecordedRaceLoads");
  if (hold && Number.isInteger(stageNumber) && Number(race?.stages_completed ?? 0) !== stageNumber - 1) blockers.push("stages_completed_does_not_match_held_stage");
  const done = Array.isArray(finalizeState?.done) ? finalizeState.done : [];
  if (done.length) blockers.push("held_stage_already_written_use_recoverRecordedRaceLoads");
  if (stageRunExists) blockers.push("held_stage_already_simulated");
  if (check && hold?.tick_date && check.tickDate !== hold.tick_date) blockers.push("stage_date_changed_since_hold");
  if (!check) blockers.push("stage_date_not_checked");
  else {
    if (check.settled > 0) blockers.push(`starters_with_final_settlement_${check.settled}_owner_decision_needed`);
    if (check.missing > 0) blockers.push(`starters_not_settled_yet_${check.missing}_wait_for_date_close`);
  }
  if (blockers.length) return { canRelease: false, blockers, nextState: null };
  return {
    canRelease: true,
    blockers,
    nextState: {
      [SETTLED_DATE_RELEASE_KEY]: {
        stage_number: stageNumber, tick_date: hold.tick_date,
        released_at: now.toISOString(), held_at: hold.held_at ?? null,
      },
    },
  };
}

/**
 * Motorens startende på en senere etape: etape-1-feltet (race_simulation_runs.entrant_snapshot)
 * minus udgåede (race_incidents outcome='abandon'), skåret med den aktuelle startliste
 * (dommer 6/12, fund 2). Skadede tages ikke ud her: scriptet er da strengere end motoren,
 * aldrig mildere, og de blokerende ryttere vises i rapporten.
 */
async function loadReleaseStarters({ supabase, raceId }) {
  // pagination-safe: ét løbs startliste (højst ~200 rækker).
  const { data: entries, error } = await supabase.from("race_entries")
    .select("rider_id,team_id").eq("race_id", raceId).limit(1000);
  if (error) throw new Error(`race_entries (release #9248): ${error.message}`);
  const { data: runs, error: runError } = await supabase.from("race_simulation_runs")
    .select("stage_number,entrant_snapshot").eq("race_id", raceId).order("stage_number", { ascending: true }).limit(1);
  if (runError) throw new Error(`race_simulation_runs (release start field #9248): ${runError.message}`);
  const snap = runs?.[0]?.entrant_snapshot;
  const field = Array.isArray(snap) ? new Set(snap.map((x) => (typeof x === "string" ? x : x?.rider_id)).filter(Boolean)) : null;
  // pagination-safe: ét løbs udgåede (højst ~200 rækker).
  const { data: incidents, error: incidentError } = await supabase.from("race_incidents")
    .select("rider_id").eq("race_id", raceId).eq("outcome", "abandon").limit(1000);
  if (incidentError) throw new Error(`race_incidents (release #9248): ${incidentError.message}`);
  const abandoned = new Set((incidents ?? []).map((row) => row.rider_id));
  return (entries ?? []).filter((row) => (!field || field.has(row.rider_id)) && !abandoned.has(row.rider_id));
}

/** Rytter-id'er med en færdig afregning på datoen (det, der blokerer frigivelsen). */
async function loadFinalSettledIds({ supabase, seasonId, tickDate, riderIds }) {
  const out = [];
  for (let i = 0; i < riderIds.length; i += 500) {
    // pagination-safe: PK (rider_id, season_id, tick_date) => højst én række pr. rytter.
    const { data, error } = await supabase.from("training_condition_settlements")
      .select("rider_id,status").eq("season_id", seasonId).eq("tick_date", tickDate).in("rider_id", riderIds.slice(i, i + 500));
    if (error) throw new Error(`training_condition_settlements (release #9248): ${error.message}`);
    for (const row of data ?? []) if (row.status !== "needs_reconciliation") out.push(row.rider_id);
  }
  return out;
}

/**
 * I/O: dry-run (standard) eller frigivelse (apply). Apply kræver markeringens tidsstempel fra
 * den dry-run, ejeren godkendte (`expectUpdatedAt`, dommer fund 4), og skriver kun, hvis løbet
 * stadig står præcis sådan. Et nyt hold eller en kørsel imellem afviser frigivelsen.
 */
export async function releaseSettledDateHold({ supabase, raceId, apply = false, expectUpdatedAt = null, now = new Date(), check = checkStageDateOpen }) {
  if (apply && !expectUpdatedAt) throw new Error("--apply needs --expect-updated-at=<finalizeUpdatedAt from the approved dry-run> (#9248)");
  // schema-columns-ok: races.cancelled_at tilfoejes af database/2026-12-05-9205-race-cancelled-no-field.sql i denne PR-stak (#9243 -> #9248).
  const { data: race, error } = await supabase.from("races")
    .select("id,name,season_id,status,stages,stages_completed,cancelled_at,finalize_state,finalize_updated_at")
    .eq("id", raceId).maybeSingle();
  if (error) throw new Error(`races (release #9248): ${error.message}`);
  const hold = race?.finalize_state?.condition_recovery_hold ?? null;
  const stageNumber = Number(hold?.stage_number);
  let stageRunExists = false;
  let result = null;
  let starters = [];
  let blockingRiderIds = [];
  if (race && hold && Number.isInteger(stageNumber)) {
    const { data: runs, error: runError } = await supabase.from("race_simulation_runs")
      .select("id").eq("race_id", raceId).eq("stage_number", stageNumber).limit(1);
    if (runError) throw new Error(`race_simulation_runs (release #9248): ${runError.message}`);
    stageRunExists = (runs ?? []).length > 0;
    starters = await loadReleaseStarters({ supabase, raceId });
    result = await check({
      supabase, race, stageNumber, now,
      riderIds: starters.map((row) => row.rider_id), teamIds: starters.map((row) => row.team_id),
    });
    if (result?.settled > 0 && result.tickDate) {
      blockingRiderIds = await loadFinalSettledIds({ supabase, seasonId: race.season_id, tickDate: result.tickDate, riderIds: starters.map((row) => row.rider_id) });
    }
  }
  const evaluation = evaluateSettledDateRelease({ race, finalizeState: race?.finalize_state ?? null, stageRunExists, check: result, now });
  const blockers = [...evaluation.blockers];
  if (apply && race && race.finalize_updated_at !== expectUpdatedAt) blockers.push("race_changed_since_the_approved_dry_run");
  const report = {
    raceId, raceName: race?.name ?? null, apply, finalizeUpdatedAt: race?.finalize_updated_at ?? null,
    hold: hold ? { stage_number: hold.stage_number ?? null, tick_date: hold.tick_date ?? null, held_at: hold.held_at ?? null } : null,
    starters: starters.length, settledFinal: result?.settled ?? null, notSettledYet: result?.missing ?? null, blockingRiderIds,
    canRelease: blockers.length === 0, blockers, released: false,
  };
  if (!apply || blockers.length) return report;
  const { data: written, error: writeError } = await supabase.from("races")
    .update({ finalize_state: evaluation.nextState, finalize_updated_at: now.toISOString() })
    .eq("id", raceId).eq("finalize_updated_at", expectUpdatedAt).select("id");
  if (writeError) throw new Error(`races release write (#9248): ${writeError.message}`);
  if (!(written ?? []).length) throw new Error("Race state changed since the approved dry-run; run the dry-run again (#9248)");
  invalidateNamespace("calendar");
  return { ...report, released: true };
}
