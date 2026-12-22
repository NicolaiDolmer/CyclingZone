// #7250: den automatiske påmindelse før sæsonskiftet.
//
// To trin: 7 dage før ("7d") og 48 timer før ("48h"). Hvert trin giver højst én
// besked pr. hold pr. sæson, kun til menneskehold, der mister mindst én rytter.
//
// SANDHEDEN BESKEDEN BYGGER PÅ (seasonTransition.js, samme regler):
//   - contract_end_season <= den sæson der slutter: rytteren frigives ved skiftet,
//     i ALLE trupper (senior, U23, junior, akademi). Intet forlænges af sig selv.
//   - Pension: det frosne svar i retirement_notice_* følges ved skiftet. En
//     rytter der stopper, nævnes kun dér, aldrig som en kontrakt der bør forlænges.
//   - En solgt rytter (pending_team_id) flytter til køberen og regnes ikke med.
//
// FEJLER LUKKET: `season_transition_planned_at` skal være en gyldig fremtidig
// dato, der passer til den aktive sæsons sidste etape. Ellers sendes intet, og
// driften får en advarsel. fetchSeasonTransitionBoundary bruges bevidst IKKE: den
// falder tilbage til en gættet dato, og en gættet dato må aldrig nå en spiller.
//
// DEDUP bor i databasen (deliver_season_transition_reminder): kvittering og besked
// skrives i samme transaktion, så genstart, deploy-overlap og en slettet
// indbakkebesked hverken giver en ekstra eller en tabt påmindelse.
//
// TÆTHED: kun hold, der var berørt ved trinnets FØRSTE kørsel, kan få det; et hold,
// der køber en rytter bagefter, har fået enkeltadvarslen. Samme funktion udskyder
// ("postponed"), når ALLE berørte ryttere er varslet enkeltvis for nylig, og på
// 7d-trinnet også, når holdet har fået en anden samlet kontraktbesked samme danske dag.
// Den prøver igen, så længe trinnet er åbent. Et hold med en rytter, der ikke er
// varslet, ender aldrig uden besked. Enkeltadvarsler følger af managerens handlinger
// og sendes altid.

import { copenhagenDateString, copenhagenHour } from "./copenhagenTime.js";
import { evaluateFlagStage, readFlagStage } from "./featureStage.js";
import { translate } from "./i18nServer.js";
import { isParkedTeam } from "./managerParking.js";
import { contractNoticeRider } from "./contractNoticeRoster.js";
import { buildKeyedNotification } from "./notificationKeys.js";
import { RETIREMENT_NOTICE_COLUMNS, resolveNoticeFromRow } from "./retirementNotice.js";
import { loadRiderIdsWaitingForRelease } from "./stageRaceTransferDefer.js";
import { SEASON_TRANSITION_PLANNED_AT_KEY } from "./seasonTransitionBoundary.js";
import { SEASON_TRANSITION_RISK_TYPE } from "./seasonTransitionNotice.js";
import { isContractExpiringAtTransition } from "./squadRiskGuard.js";
import { fetchAllRows } from "./supabasePagination.js";

export const SEASON_TRANSITION_REMINDER_FLAG_KEY = "season_transition_reminder_enabled";
export const SEASON_TRANSITION_REMINDER_TABLE = "season_transition_reminders";
export const SEASON_TRANSITION_REMINDER_STEP_TABLE = "season_transition_reminder_steps";
export const REMINDER_STEPS = Object.freeze(["7d", "48h"]);

/** Dagvindue i dansk tid: første forsøg kl. 10, sidste kl. 19. */
export const REMINDER_FROM_HOUR = 10;
export const REMINDER_UNTIL_HOUR = 20;
/** Så mange navne står i selve beskeden; resten tælles ("og 12 mere"). */
export const REMINDER_NAMES_SHOWN = 5;
/** Skiftet kan ligge højst så længe efter sæsonens sidste etape, før datoen er mistænkelig. */
export const MAX_DAYS_AFTER_LAST_STAGE = 7;
/** Er sidste etape længere væk end dette, er en gammel dato endnu ikke et problem. */
export const DATE_REQUIRED_WITHIN_DAYS = 8;
/** Krav 5 på #7250: så tæt på må det ikke ske i stilhed, at varslet ikke bliver sendt. */
export const ALARM_WITHIN_DAYS = 6;

/** Skiftet tager tid: i den første time er den passerede dato og en manglende aktiv sæson normale. */
export const TRANSITION_GRACE_MS = 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Kun "on" tænder; en cron har ingen beta-tester at vise noget til. */
export async function isSeasonTransitionReminderEnabled(supabase, opts = {}) {
  return evaluateFlagStage(await readFlagStage(supabase, SEASON_TRANSITION_REMINDER_FLAG_KEY), opts);
}

/** Hele danske kalenderdage fra `now` til skiftet (sommer-/vintertid flytter intet). */
export function copenhagenDaysUntil(plannedAt, now) {
  const noon = (date) => Date.parse(`${copenhagenDateString(date)}T12:00:00Z`);
  return Math.round((noon(plannedAt) - noon(now)) / DAY_MS);
}

/**
 * REN: hvilket trin gælder lige nu?
 *
 * 7d åbner 7 danske kalenderdage før og må indhentes til og med 4 dage før.
 * 48h gælder kun 2 kalenderdage før (ejeren 17/12: sidste besked 24/12, aldrig 25/12).
 * 3 dage før er tom, så en forsinket 7d aldrig lander lige oven i 48h.
 */
export function reminderStepAt({ plannedAt, now }) {
  const days = copenhagenDaysUntil(plannedAt, now);
  if (now.getTime() >= plannedAt.getTime()) return null;
  const hour = copenhagenHour(now);
  if (hour < REMINDER_FROM_HOUR || hour >= REMINDER_UNTIL_HOUR) return null;
  if (days <= 7 && days >= 4) return "7d";
  if (days === 2) return "48h";
  return null;
}

const ISO_INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;

/** REN: er vi i den første time efter det planlagte skifte? */
export function isTransitionHour(raw, now) {
  if (typeof raw !== "string" || !ISO_INSTANT_RE.test(raw)) return false;
  const since = now.getTime() - Date.parse(raw);
  return since >= 0 && since <= TRANSITION_GRACE_MS;
}

/**
 * REN: kan datoen bruges? `ok` kun for et entydigt tidspunkt i fremtiden, der
 * ligger efter den aktive sæsons sidste etape og højst en uge efter den.
 * `quiet` = sæsonens slutning er endnu langt væk, så en gammel dato er normal.
 */
export function assessPlannedTransition({ raw, lastStageAt, now }) {
  const plannedAt = typeof raw === "string" && ISO_INSTANT_RE.test(raw) ? new Date(raw) : null;
  const valid = plannedAt != null && !Number.isNaN(plannedAt.getTime());
  const bad = (reason) => ({
    ok: false,
    reason,
    plannedAt: valid ? plannedAt : null,
    quiet: isTransitionHour(raw, now)
      || (lastStageAt != null && lastStageAt.getTime() - now.getTime() > DATE_REQUIRED_WITHIN_DAYS * DAY_MS),
  });
  if (raw == null || raw === "") return bad("date_missing");
  if (!valid) return bad("date_invalid");
  if (plannedAt.getTime() <= now.getTime()) return bad("date_passed");
  if (!lastStageAt) return bad("no_stage_schedule");
  if (plannedAt.getTime() <= lastStageAt.getTime()) return { ...bad("date_before_last_stage"), quiet: false };
  if (plannedAt.getTime() - lastStageAt.getTime() > MAX_DAYS_AFTER_LAST_STAGE * DAY_MS) {
    return bad("date_too_long_after_last_stage");
  }
  return { ok: true, plannedAt };
}

/** Den aktive sæson, den rå dato og sæsonens sidste etape. Bruges også af lønbeskeden (#8875). */
export async function readTransitionContext(supabase) {
  const { data: seasons, error: seasonError } = await supabase
    .from("seasons").select("id, number").eq("status", "active").order("number").limit(2);
  if (seasonError) throw new Error(`seasons: ${seasonError.message}`);
  const season = seasons?.length === 1 ? seasons[0] : null;

  const { data: config, error: configError } = await supabase
    .from("app_config").select("value").eq("key", SEASON_TRANSITION_PLANNED_AT_KEY).maybeSingle();
  if (configError) throw new Error(`app_config: ${configError.message}`);

  let lastStageAt = null;
  if (season) {
    const { data: stages, error: stageError } = await supabase
      .from("race_stage_schedule")
      .select("scheduled_at, races!inner(season_id)")
      .eq("races.season_id", season.id)
      .order("scheduled_at", { ascending: false })
      .limit(1);
    if (stageError) throw new Error(`race_stage_schedule: ${stageError.message}`);
    if (stages?.[0]?.scheduled_at) lastStageAt = new Date(stages[0].scheduled_at);
  }
  return { season, raw: config?.value ?? null, lastStageAt };
}

const byValueThenId = (a, b) =>
  Number(b.market_value ?? 0) - Number(a.market_value ?? 0) || String(a.id).localeCompare(String(b.id));

/** REN: de ryttere ét hold mister ved skiftet. En rytter står højst ét sted. */
export function splitAffectedRiders(riders, seasonNumber) {
  const expiring = [];
  const retiring = [];
  for (const rider of riders) {
    if (rider.pending_team_id != null) continue;
    if (resolveNoticeFromRow(rider, seasonNumber).announced) retiring.push(rider);
    else if (isContractExpiringAtTransition(rider, seasonNumber)) expiring.push(rider);
  }
  return { expiring: expiring.sort(byValueThenId), retiring: retiring.sort(byValueThenId) };
}

/** Alle berørte menneskehold. Parkerede hold får ingen besked, men tælles for sig. */
export async function fetchReminderRecipients({ supabase, seasonNumber }) {
  const teams = await fetchAllRows(() => supabase
    .from("teams").select("id, user_id, parked_at")
    .eq("is_ai", false).eq("is_bank", false).eq("is_frozen", false).eq("is_test_account", false)
    .not("user_id", "is", null)
    .order("id"));
  const riders = await fetchAllRows(() => supabase
    .from("riders")
    .select(`id, firstname, lastname, team_id, pending_team_id, squad, is_academy, market_value, birthdate, contract_end_season, ${RETIREMENT_NOTICE_COLUMNS}, team:team_id!inner(is_ai, is_bank, is_frozen, is_test_account)`)
    .eq("is_retired", false)
    .eq("team.is_ai", false).eq("team.is_bank", false).eq("team.is_frozen", false).eq("team.is_test_account", false)
    .order("id"));
  // En rytter der allerede er på vej væk (frigivet, venter på at etapeløbet slutter),
  // kan ikke reddes af en forlængelse.
  const leaving = await loadRiderIdsWaitingForRelease(supabase);

  const byTeam = new Map(teams.map((team) => [team.id, []]));
  for (const rider of riders) {
    if (!leaving.has(rider.id)) byTeam.get(rider.team_id)?.push(rider);
  }
  const recipients = [];
  let parkedTeams = 0;
  for (const team of teams) {
    const affected = splitAffectedRiders(byTeam.get(team.id), seasonNumber);
    if (!affected.expiring.length && !affected.retiring.length) continue;
    if (isParkedTeam(team)) parkedTeams += 1;
    else recipients.push({ teamId: team.id, ...affected });
  }
  return { recipients, parkedTeams };
}

function shownNames(riders) {
  const names = riders.map((rider) => contractNoticeRider(rider).rider);
  return { names: names.slice(0, REMINDER_NAMES_SHOWN).join(", "), more: Math.max(0, names.length - REMINDER_NAMES_SHOWN) };
}

/** Nøgler og parametre. Teksten bor i backendMessages (en/da/es/fr/nl). */
export function buildSeasonTransitionReminder({ step, seasonNumber, plannedAt, expiring, retiring }) {
  if (!REMINDER_STEPS.includes(step)) throw new RangeError(`unknown reminder step: ${step}`);
  if (!expiring.length && !retiring.length) throw new RangeError("a reminder needs at least one rider");
  const variant = expiring.length && retiring.length ? "Both" : expiring.length ? "Expiring" : "Retiring";
  const exp = shownNames(expiring);
  const ret = shownNames(retiring);
  return {
    type: SEASON_TRANSITION_RISK_TYPE,
    ...buildKeyedNotification({
      titleCode: `notif.seasonTransitionRisk.${step === "48h" ? "lastReminderTitle" : "reminderTitle"}`,
      titleParams: { count: expiring.length + retiring.length },
      messageCode: `notif.seasonTransitionRisk.reminder${variant}`,
      messageParams: {
        // Sæsonen knytter beskeden til enkeltadvarsler om samme skifte, når push samler dem.
        season: seasonNumber,
        changeDate: copenhagenDateString(plannedAt),
        expiringCount: expiring.length, expiringNames: exp.names, expiringMore: exp.more,
        retiringCount: retiring.length, retiringNames: ret.names, retiringMore: ret.more,
        // Alle berørte kontrakter: push tæller og navngiver dem herfra (pushService.deadlineNames).
        contractRiders: expiring.map(contractNoticeRider),
      },
      metadata: { reminderStep: step },
    }),
  };
}

/** Første kørsel gemmer de berørte hold; senere kald ændrer intet (primærnøglen). */
async function openReminderStep({ supabase, seasonId, step, recipients }) {
  const { error } = await supabase.rpc("open_season_transition_reminder_step", {
    p_season_id: seasonId, p_step: step, p_team_ids: recipients.map((row) => row.teamId),
  });
  if (error) throw new Error(`open_season_transition_reminder_step: ${error.message}`);
}

async function deliverReminder({ supabase, seasonId, teamId, step, riderIds, payload }) {
  const { data, error } = await supabase.rpc("deliver_season_transition_reminder", {
    p_season_id: seasonId,
    p_team_id: teamId,
    p_step: step,
    p_rider_ids: riderIds,
    p_title: payload.title,
    p_message: payload.message,
    p_metadata: payload.metadata,
  });
  if (error) throw new Error(error.message);
  return data;
}

async function countDelivered(supabase, seasonId, step) {
  const { count, error } = await supabase
    // schema-columns-ok: tabellen tilfoejes af database/2026-12-17-7250-season-transition-reminders.sql i samme PR.
    .from(SEASON_TRANSITION_REMINDER_TABLE)
    .select("team_id", { count: "exact", head: true })
    .eq("season_id", seasonId).eq("step", step);
  if (error) throw new Error(`${SEASON_TRANSITION_REMINDER_TABLE}: ${error.message}`);
  return count ?? 0;
}

/** Er trinnet udeblevet? Uden berørte hold var der intet at sende. */
async function isStepMissing(supabase, seasonId, step) {
  const { data, error } = await supabase
    // schema-columns-ok: tabellen tilfoejes af database/2026-12-17-7250-season-transition-reminders.sql i samme PR.
    .from(SEASON_TRANSITION_REMINDER_STEP_TABLE)
    .select("team_ids").eq("season_id", seasonId).eq("step", step).maybeSingle();
  if (error) throw new Error(`${SEASON_TRANSITION_REMINDER_STEP_TABLE}: ${error.message}`);
  if (data && data.team_ids.length === 0) return false;
  return (await countDelivered(supabase, seasonId, step)) === 0;
}

/** Det trin, der skulle være sendt nu, men ikke er det. Sidste trin går forud. */
async function missingStepWarning({ supabase, seasonId, days, hour }) {
  const lastStepOver = days < 2 || (days === 2 && hour >= REMINDER_UNTIL_HOUR);
  if (lastStepOver && await isStepMissing(supabase, seasonId, "48h")) return "last_step_not_sent";
  if (days <= ALARM_WITHIN_DAYS && await isStepMissing(supabase, seasonId, "7d")) return "seven_day_step_not_sent";
  return null;
}

/**
 * Ét tick. `warning` er sat, når driften skal have besked; `errors` er hold, hvor
 * leveringen fejlede (de prøves igen næste time, fordi intet blev skrevet).
 */
export async function runSeasonTransitionReminder({
  supabase,
  now = new Date(),
  isEnabled = isSeasonTransitionReminderEnabled,
  fetchRecipients = fetchReminderRecipients,
}) {
  if (!supabase?.from) throw new Error("Supabase client required");
  const hour = copenhagenHour(now);
  if (hour < REMINDER_FROM_HOUR) return { ran: false, reason: "outside_hours" };

  const enabled = await isEnabled(supabase);
  const { season, raw, lastStageAt } = await readTransitionContext(supabase);
  const date = assessPlannedTransition({ raw, lastStageAt, now });
  if (hour >= REMINDER_UNTIL_HOUR) {
    // Om aftenen sendes intet. Er sidste trin udeblevet i dag, skal driften vide det nu, ikke i morgen.
    const days = season && enabled && date.ok ? copenhagenDaysUntil(date.plannedAt, now) : null;
    const warning = days === 2 ? await missingStepWarning({ supabase, seasonId: season.id, days, hour }) : null;
    return { ran: false, reason: "outside_hours", seasonNumber: season?.number, warning };
  }
  if (!season) {
    const alarm = enabled && !isTransitionHour(raw, now);
    return { ran: false, reason: "no_single_active_season", warning: alarm ? "no_single_active_season" : null };
  }
  if (!date.ok) {
    // Slukket advares der først tæt på. Datovagten (seasonTransitionKeyGuard.js) dækker det
    // ikke: den tier, når den kommende sæson ikke er oprettet.
    const alarm = enabled ? !date.quiet : !isTransitionHour(raw, now) && lastStageAt != null && copenhagenDaysUntil(lastStageAt, now) <= ALARM_WITHIN_DAYS;
    return { ran: false, reason: date.reason, seasonNumber: season.number, warning: alarm ? date.reason : null };
  }

  const { plannedAt } = date;
  const days = copenhagenDaysUntil(plannedAt, now);
  if (!enabled) {
    return { ran: false, reason: "switched_off", seasonNumber: season.number, warning: days <= ALARM_WITHIN_DAYS ? "switched_off_close_to_change" : null };
  }

  const step = reminderStepAt({ plannedAt, now });
  if (!step) {
    const warning = await missingStepWarning({ supabase, seasonId: season.id, days, hour });
    return { ran: false, reason: "not_due", seasonNumber: season.number, warning };
  }

  const { recipients, parkedTeams } = await fetchRecipients({ supabase, seasonNumber: season.number });
  await openReminderStep({ supabase, seasonId: season.id, step, recipients });
  const stats = { delivered: 0, duplicate: 0, ineligible: 0, postponed: 0, not_first_run: 0 };
  const errors = [];
  for (const { teamId, expiring, retiring } of recipients) {
    try {
      const payload = buildSeasonTransitionReminder({ step, seasonNumber: season.number, plannedAt, expiring, retiring });
      const outcome = await deliverReminder({
        supabase, seasonId: season.id, teamId, step, payload, riderIds: [...expiring, ...retiring].map((rider) => rider.id),
      });
      if (outcome === "switched_off") {
        return { ran: true, reason: "switched_off_midway", step, seasonNumber: season.number, recipients: recipients.length, parkedTeams, ...stats, errors, warning: null };
      }
      if (!(outcome in stats)) throw new Error(`unexpected outcome: ${outcome}`);
      stats[outcome] += 1;
    } catch (err) {
      // best-effort: ét holds fejl stopper ikke de andre; cron.js sender errors[] til Sentry og ops.
      errors.push(`${teamId}: ${err?.message ?? err}`);
    }
  }
  return {
    ran: true, step, seasonNumber: season.number, recipients: recipients.length, parkedTeams, ...stats, errors,
    warning: errors.length ? "delivery_failed" : null,
  };
}

/** Prøvekørsel: hvem ville få hvad. Skriver intet og kalder aldrig leveringen. */
export async function previewSeasonTransitionReminder({ supabase, now = new Date(), step = "7d", plannedAtOverride = null, samples = 3 }) {
  const { season, raw, lastStageAt } = await readTransitionContext(supabase);
  if (!season) throw new Error("no single active season");
  const date = assessPlannedTransition({ raw: plannedAtOverride ?? raw, lastStageAt, now });
  const { recipients, parkedTeams } = await fetchReminderRecipients({ supabase, seasonNumber: season.number });
  const sum = (key) => recipients.reduce((n, row) => n + row[key].length, 0);
  // Uden en gyldig dato kan beskeden ikke skrives: vis tallene, aldrig en gættet tekst.
  const messages = date.ok ? recipients.slice(0, samples).map((row) => {
    const { metadata } = buildSeasonTransitionReminder({ step, seasonNumber: season.number, plannedAt: date.plannedAt, ...row });
    return Object.fromEntries(["en", "da"].map((language) => [language, {
      title: translate(metadata.titleCode, metadata.titleParams, { language }),
      message: translate(metadata.messageCode, metadata.messageParams, { language }),
    }]));
  }) : [];
  return {
    enabled: await isSeasonTransitionReminderEnabled(supabase),
    seasonNumber: season.number,
    date: { ok: date.ok, reason: date.ok ? null : date.reason, storedValue: raw, plannedAt: date.plannedAt?.toISOString() ?? null },
    step, stepDueNow: date.ok ? reminderStepAt({ plannedAt: date.plannedAt, now }) : null,
    recipients: recipients.length, parkedTeams, expiringRiders: sum("expiring"), retiringRiders: sum("retiring"),
    messages,
  };
}
