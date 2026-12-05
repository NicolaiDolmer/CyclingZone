// #9205 / #6490 (ejer 5/12, valg A: "Aflys nu"): et løb uden felt ved første start
// aflyses varigt. Før stod det i 'scheduled' og fejlede "No start list" hvert minut,
// og træningsafregningen ventede for evigt på løbsbevis for autopick-kandidaterne.
//
// Feltgulvet er den eksisterende regel (filterTeamsBelowMinimumEntries, MIN_RACE_ENTRIES
// pr. hold med skade-/overlap-undtagelser). Et felt på 1-5 ryttere fra et undtaget hold
// kører derfor som hidtil. Aflysning sker KUN, når intet hold er tilbage efter
// autofyld og gulv, ved en rigtig start (etape 1, persist).
//
// Modellen: status 'completed' + cancelled_at/cancel_reason (database/2026-12-05-9205-
// race-cancelled-no-field.sql). Scheduler og sæson-gates ser et afsluttet løb.

import { fetchAllRows } from "./supabasePagination.js";
import { notifyTeamOwner } from "./notificationService.js";
import { captureException } from "./sentry.js";
import { raceSquadOf } from "./riderEligibility.js";
import { teamPoolIdForSquad } from "./raceBinding.js";
import { RACE_AVAILABILITY_NOTIFICATION_TYPE } from "./raceAvailabilityNotifications.js";

export const RACE_CANCEL_REASON_NO_FIELD = "no_field";

/** Et aflyst løb blev aldrig afholdt: ingen af dets etaper er en aktivitet. */
export function isRaceCancelled(race) {
  return Boolean(race?.cancelled_at);
}

function isMissingFunction(error) {
  return error?.code === "PGRST202" || error?.code === "42883";
}

/**
 * Aflys et løb, der ikke fik et felt ved første start. Atomisk og fail-closed i
 * RPC'en: den nægter, hvis en etape er kørt, eller hvis der findes resultater.
 * @returns {Promise<boolean>} true = løbet er (nu) aflyst. false = ikke aflyst (motoren
 *   kaster som før). I deploy-vinduet før auto-migrate (#2642) findes funktionen ikke
 *   endnu: false, så adfærden er præcis som før denne ændring.
 */
export async function cancelRaceWithoutField({ supabase, race, now = new Date() }) {
  const { data, error } = await supabase.rpc("cancel_race_without_field", {
    p_race_id: race.id, p_now: now.toISOString(),
  });
  if (error) {
    if (isMissingFunction(error)) return false;
    throw new Error(`cancel_race_without_field: ${error.message}`);
  }
  return data === true;
}

export function buildRaceCancelledNotification({ raceId, raceName }) {
  const race = raceName || "your race";
  return {
    type: RACE_AVAILABILITY_NOTIFICATION_TYPE,
    title: "Race cancelled",
    message: `${race} was cancelled: no team had enough fit riders at the start. Your riders train as normal instead.`,
    relatedId: raceId ?? null,
    metadata: {
      raceId: raceId ?? null,
      titleCode: "notif.raceCancelledNoField.title",
      titleParams: {},
      messageCode: "notif.raceCancelledNoField.message",
      messageParams: { race },
    },
  };
}

/** Holdene i løbets pulje (trup-bevidst). AI-hold har ingen ejer: notifyTeamOwner er no-op. */
export function teamsInRacePool(race, teams) {
  const squad = raceSquadOf(race);
  if (race?.league_division_id == null) return [];
  return (teams ?? [])
    .filter((team) => !team.is_ai && teamPoolIdForSquad(team, squad) === race.league_division_id)
    .map((team) => team.id)
    .sort();
}

/** Én indbakke-besked pr. menneskehold i puljen. Fejl isoleres pr. hold. */
export async function notifyRaceCancelled({ supabase, race, notify = notifyTeamOwner, now = new Date() }) {
  const teams = await fetchAllRows(() => supabase.from("teams")
    .select("id,is_ai,league_division_id,u23_league_division_id,junior_league_division_id").order("id"));
  let sent = 0;
  for (const teamId of teamsInRacePool(race, teams)) {
    try {
      const result = await notify({ supabase, teamId, now, ...buildRaceCancelledNotification({ raceId: race.id, raceName: race.name }) });
      if (result?.delivered) sent += 1;
    } catch (err) {
      captureException(err, { tags: { flow: "race-run", stage: "race-cancelled-notice" }, raceId: race.id, teamId });
    }
  }
  return { sent };
}

/**
 * Motorens gren for "intet felt ved første start". Aflyser og sender beskeden; en fejl
 * i beskeden vælter aldrig aflysningen. Returnerer true, når løbet er aflyst.
 */
export async function cancelEmptyRaceAtStart({ supabase, race, now = new Date(), cancel = cancelRaceWithoutField, notifyCancelled = notifyRaceCancelled }) {
  const cancelled = await cancel({ supabase, race, now });
  if (!cancelled) return false;
  console.log(`  🚫 Løb aflyst uden felt ved start: ${race.name ?? race.id} (#9205)`);
  try {
    await notifyCancelled({ supabase, race, now });
  } catch (err) {
    captureException(err, { tags: { flow: "race-run", stage: "race-cancelled-notice" }, raceId: race.id });
  }
  return true;
}
