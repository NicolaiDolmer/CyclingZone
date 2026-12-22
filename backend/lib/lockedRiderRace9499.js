// #9499: en rytter, der er låst af "Træn nu" og skal køre i dag, må ikke miste sin plads.
//
// Udtagelsen har hele tiden afvist at sætte en låst rytter ind eller tage ham ud (#6139).
// Flytning mellem trupper og fyring kendte ikke låsen: de slettede pladsen, og låsen
// forhindrede så, at den blev givet tilbage. Holdet kunne komme under seks ryttere.
//
// Ejer 17/12 (trin 1): flytning og fyring afvises, til løbet er slut, med løbets navn og
// tid. En rytter, der ikke er låst, må flyttes, men dialogen nævner løbene og holdstørrelsen.
// Midt i et etapeløb gælder de eksisterende regler (rider_in_stage_race, #8153).

import { loadTrainNowLocksForRaces } from "./trainNowLock.js";
import { loadWithdrawnPairs, withdrawalKey } from "./raceWithdrawal.js";
import { ageForSeason } from "./riderSeasonAge.js";
import { isRiderInjured, raceSelectionReferenceDateStr } from "./riderEligibility.js";
import { copenhagenDateString } from "./copenhagenTime.js";
import { effectiveSquad, isSquad, isYouthSquad, DEFAULT_SQUAD } from "./squads.js";

export const RIDER_LOCKED_MOVE_CODE = "rider_locked_for_race_move";
export const RIDER_LOCKED_RELEASE_CODE = "rider_locked_for_race_release";

// HH:MM i spillets tid, samme form som resten af spillet (intlLocale.formatClock24).
const CLOCK = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Copenhagen", hour: "2-digit", minute: "2-digit", hour12: false });
const formatCopenhagenClock = (iso) => (iso ? CLOCK.format(new Date(iso)) : "");

const squadOfRace = (race) => (isSquad(race?.squad) ? race.squad : DEFAULT_SQUAD);

/**
 * Rytterens pladser i løb, der ikke er startet, for holdet og ikke afmeldt, med starttid.
 * Sorteret efter start. En læsefejl kaster: et gæt her kunne koste pladsen.
 * @returns {Promise<Array<{raceId:string, name:string|null, squad:string, startsAt:string|null}>>}
 */
async function loadUnstartedRaces(supabase, { riderId, teamId }) {
  // pagination-safe: én rytters tilmeldinger, langt under 1000.
  const { data, error } = await supabase.from("race_entries")
    .select("race_id, team_id, races!inner(id, name, squad, status, stages_completed)")
    .eq("rider_id", riderId);
  if (error) throw new Error(`locked rider entries: ${error.message}`);
  const open = (data ?? []).filter((e) => e.team_id === teamId && e.races?.status === "scheduled"
    && (e.races.stages_completed ?? 0) === 0); // et aflyst løb har status 'completed' (#9205)
  if (!open.length) return [];
  const ids = [...new Set(open.map((e) => e.race_id))];
  const withdrawn = await loadWithdrawnPairs({ supabase, raceIds: ids });
  // pagination-safe: kun 1. etape pr. løb.
  const { data: stages, error: stageError } = await supabase.from("race_stage_schedule")
    .select("race_id, scheduled_at").in("race_id", ids).eq("stage_number", 1);
  if (stageError) throw new Error(`locked rider race start: ${stageError.message}`);
  const start = new Map((stages ?? []).map((s) => [s.race_id, s.scheduled_at ?? null]));
  return open.filter((e) => !withdrawn.has(withdrawalKey(e.race_id, teamId)))
    .map((e) => ({ raceId: e.race_id, name: e.races.name ?? null, squad: squadOfRace(e.races), startsAt: start.get(e.race_id) ?? null }))
    .sort((a, b) => String(a.startsAt ?? "9").localeCompare(String(b.startsAt ?? "9")) || a.raceId.localeCompare(b.raceId));
}

/**
 * Løbet, der holder på den låste rytter, eller null. Kun løb for rytterens nuværende trup:
 * en gammel plads i en anden trups løb køres alligevel ikke og må ikke binde ham.
 * @param {any} supabase
 * @param {{riderId:string, teamId:string, squad:string}} args
 * @returns {Promise<null | {raceId:string, name:string|null, startsAt:string|null}>}
 */
export async function findLockedRiderRace(supabase, { riderId, teamId, squad }) {
  const races = (await loadUnstartedRaces(supabase, { riderId, teamId })).filter((r) => r.squad === squad);
  if (!races.length) return null;
  const locks = await loadTrainNowLocksForRaces({ supabase, raceIds: races.map((r) => r.raceId), riderIds: [riderId] });
  const held = races.find((r) => locks.get(r.raceId)?.riderIds.has(riderId));
  return held ? { raceId: held.raceId, name: held.name, startsAt: held.startsAt } : null;
}

/**
 * Løbet, der ikke er startet, og som holder på rytteren, fordi holdet har trykket "Træn nu",
 * eller null. Samme regel som ved flytning og fyring (findLockedRiderRace), for kaldere, der kun
 * kender rytterens id: holdskifte og frigivelse efter et etapeløb. Sker de nu, slettes hans plads,
 * og låsen forhindrer holdet i at sætte en anden ind. Kaster ved læsefejl: hellere vente til
 * næste kørsel end at koste pladsen.
 *
 * @param {any} supabase
 * @param {string} riderId
 * @returns {Promise<null | {raceId:string, name:string|null, startsAt:string|null}>}
 */
export async function findTrainNowHoldRace(supabase, riderId) {
  // De fleste har ingen kommende plads; så er der intet at vente på. Samme løb, som oprydningen
  // ville slette pladsen i (clearFutureRaceEntries). pagination-safe: én rytters tilmeldinger.
  const { data: upcoming, error: entryError } = await supabase.from("race_entries")
    .select("race_id, races!inner(status, stages_completed)")
    .eq("rider_id", riderId).eq("races.status", "scheduled").eq("races.stages_completed", 0);
  if (entryError) throw new Error(`train-now hold, entries (${riderId}): ${entryError.message}`);
  if (!upcoming?.length) return null;

  // pagination-safe: riders.id er unik, højst én række.
  const { data, error } = await supabase.from("riders")
    .select("id, team_id, squad, is_academy, birthdate").eq("id", riderId);
  if (error) throw new Error(`train-now hold, rider lookup (${riderId}): ${error.message}`);
  const rider = data?.[0];
  if (!rider?.team_id) return null;
  let squad = effectiveSquad(rider, null) ?? DEFAULT_SQUAD;
  if (rider.is_academy === true && !isYouthSquad(rider.squad)) {
    // Akademirytter uden ungdomstrup på rækken: truppen følger sæsonalderen.
    const { data: seasons, error: seasonError } = await supabase.from("seasons")
      .select("number").eq("status", "active").order("number", { ascending: false }).limit(1);
    if (seasonError) throw new Error(`train-now hold, season lookup: ${seasonError.message}`);
    squad = effectiveSquad(rider, ageForSeason(rider.birthdate, seasons?.[0]?.number)) ?? DEFAULT_SQUAD;
  }
  return findLockedRiderRace(supabase, { riderId, teamId: rider.team_id, squad });
}

/** @param {any} supabase @param {string} riderId @returns {Promise<boolean>} */
export async function isHeldByTrainNowRace(supabase, riderId) {
  return Boolean(await findTrainNowHoldRace(supabase, riderId));
}

/** 409-svaret for flytning ("move") eller fyring ("release"). Tiden er spillets tid (København). */
export function lockedRiderIssue(race, rider, action) {
  const riderName = `${rider?.firstname ?? ""} ${rider?.lastname ?? ""}`.trim();
  const time = formatCopenhagenClock(race.startsAt);
  const code = action === "release" ? RIDER_LOCKED_RELEASE_CODE : RIDER_LOCKED_MOVE_CODE;
  return {
    status: 409,
    body: {
      error: `${riderName} is racing ${race.name ?? ""} today at ${time} and is locked because you pressed Train now. You can ${action} the rider when the race is over.`,
      errorCode: code,
      errorParams: { rider: riderName, race: race.name ?? "", time },
    },
  };
}

/** Samlet vagt til ruterne: null = fri, ellers 409-svaret. */
export async function lockedRiderIssueFor(supabase, { rider, teamId, squad, action }) {
  const race = await findLockedRiderRace(supabase, { riderId: rider.id, teamId, squad });
  return race ? lockedRiderIssue(race, rider, action) : null;
}

/**
 * Vagten for ruterne, der kun kender rytterens id ("move" eller "release"). Ukendt rytter eller et andet holds
 * rytter giver null: ruten svarer selv rider_not_found / not_owned.
 * @param {any} supabase
 * @param {{riderId:string, teamId:string, seasonNumber:number|null, action?:"move"|"release"}} args
 */
export async function lockedRiderIssueById(supabase, { riderId, teamId, seasonNumber, action = "move" }) {
  const { data: rider, error } = await supabase.from("riders")
    .select("id, firstname, lastname, team_id, squad, is_academy, birthdate").eq("id", riderId).maybeSingle();
  if (error) throw new Error(`locked rider lookup: ${error.message}`);
  if (!rider || rider.team_id !== teamId) return null;
  const squad = effectiveSquad(rider, ageForSeason(rider.birthdate, seasonNumber)) ?? DEFAULT_SQUAD;
  return lockedRiderIssueFor(supabase, { rider, teamId, squad, action });
}

async function loadInjuredUntil(supabase, riderIds, today) {
  const ids = [...new Set(riderIds)];
  if (!ids.length) return new Map();
  // pagination-safe: ét holds ryttere (højst klubbens loft).
  const { data, error } = await supabase.from("rider_condition")
    .select("rider_id, injured_until").in("rider_id", ids).gte("injured_until", today);
  if (error) throw new Error(`move race impact injuries: ${error.message}`);
  return new Map((data ?? []).map((row) => [row.rider_id, row.injured_until]));
}

/**
 * Flyt-dialogens oplysninger om løb: hvad holder rytteren, og hvilke pladser mister han.
 * ridersLeft tæller kun holdets ryttere, der kan køre løbet (samme trup, samme hold, ikke
 * skadet på løbsdagen), som advarslen ved "Træn nu".
 * @param {any} supabase
 * @param {{rider:any, teamId:string, targetSquad:string, seasonAge:number|null, minRiders:number, now?:Date}} args
 */
export async function loadMoveRaceImpact(supabase, { rider, teamId, targetSquad, seasonAge, minRiders, now = new Date() }) {
  const squad = effectiveSquad(rider, seasonAge) ?? DEFAULT_SQUAD;
  const locked = await lockedRiderIssueFor(supabase, { rider, teamId, squad, action: "move" });
  const lost = (await loadUnstartedRaces(supabase, { riderId: rider.id, teamId })).filter((r) => r.squad !== targetSquad);
  const raceById = new Map(lost.map((r) => [r.raceId, r]));
  const mates = [];
  for (let i = 0; i < lost.length; i += 40) {
    // pagination-safe: højst 40 løb x ét holds startfelt (maks 8-9 ryttere) pr. kald.
    const { data, error } = await supabase.from("race_entries")
      .select("race_id, rider_id, riders!inner(team_id, squad, is_academy)")
      .eq("team_id", teamId).in("race_id", lost.slice(i, i + 40).map((r) => r.raceId));
    if (error) throw new Error(`move race impact: ${error.message}`);
    for (const e of data ?? []) {
      if (e.rider_id === rider.id || e.riders?.team_id !== teamId) continue;
      const own = effectiveSquad(e.riders, null);
      if (own && own !== raceById.get(e.race_id)?.squad) continue;
      mates.push(e);
    }
  }
  const today = copenhagenDateString(now);
  const injuredUntil = await loadInjuredUntil(supabase, mates.map((e) => e.rider_id), today);
  const counts = new Map();
  for (const e of mates) {
    const raceDay = raceSelectionReferenceDateStr({ scheduled_for: raceById.get(e.race_id)?.startsAt }, today);
    if (!isRiderInjured(injuredUntil.get(e.rider_id), raceDay)) counts.set(e.race_id, (counts.get(e.race_id) ?? 0) + 1);
  }
  return {
    locked: locked ? locked.body : null,
    minRiders,
    races: lost.map((r) => ({ raceId: r.raceId, name: r.name, startsAt: r.startsAt, ridersLeft: counts.get(r.raceId) ?? 0 })),
  };
}
