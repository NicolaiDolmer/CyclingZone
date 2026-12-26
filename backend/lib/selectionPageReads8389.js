// #9392: udtagelsens egne opslag og opvarmningen af dem.
//
// GET /races/:raceId/selection beholder sin rækkefølge og sine regler. Her startes de læsninger,
// ruten ved den får brug for, så snart det, de afhænger af, er kendt. Når ruten når frem til dem,
// ligger svaret i sidens klient (pageReads8389.js). Rammer opvarmningen forkert, sender ruten sit
// eget opslag som før, så den kan aldrig ændre et tal eller en fejl.
import { firstPage, warm } from "./pageReads8389.js";
import { copenhagenDateString } from "./copenhagenTime.js";
import { loadDoctorReportForSelection } from "./doctorReport.js";
import { warmInstantEvidence } from "./instantEvidenceWarm8389.js";
import { loadTrainingStaffContext } from "./trainingStaffContext.js";
import { loadTeamBindingContext, mapRiderBindingDetails, teamInRaceSquadPool } from "./raceBinding.js";
import { isRaceClearedForTeam } from "./raceEntryClears.js";
import { nextStageForFatigue7801, selectionConditionQuery, selectionRidersQuery } from "./raceSelection.js";
import { loadSpentRaceDays } from "./raceSpentDays.js";
import { isRaceLineupLockedNow } from "./raceStartLock.js";
import { loadEligibleEntries } from "./raceEntriesLoader.js";
import { ANY_SQUAD } from "./riderEligibility.js";
import { raceFatigueNowForSurface } from "./riderFatigueNow.js";
import { isFatigueNow7801Enabled } from "./riderFatigueNowFlag.js";
import { loadStageStartFatigues7715, raceTimeLimitFatigue7715Applies } from "./timeLimitFatigue7715.js";
import { loadRaceTrainNowLock } from "./trainNowLock.js";

/** Databasefunktion på udtagelsen, der kun læser (STABLE) og derfor må deles i sidevisningen. */
export const SELECTION_PAGE_RPCS = ["find_spent_race_days"];

// #2637: stages_completed er med — panelet skal kunne se om løbet er "live"
// (0 < stages_completed < stages), så det kan forhindre TILFØJELSER til en frosset trup
// client-side (fjernelse er stadig altid tilladt, se PUT /selection).
// #4701: scheduled_for skal med — getSelectionContext vurderer skadesstatus mod LØBETS
// startdato, ikke "nu" (raceSelectionReferenceDateStr, riderEligibility.js).
export const readSelectionRace = (db, raceId) => db.from("races")
  .select("id, name, race_type, race_class, stages, stages_completed, status, season_id, league_division_id, scheduled_for, squad, engine_rules_revision")
  .eq("id", raceId).maybeSingle();

export const readWithdrawal = (db, { raceId, teamId }) => db.from("race_withdrawals")
  .select("race_id, withdrawn_reason").eq("race_id", raceId).eq("team_id", teamId).maybeSingle();

// pagination-safe: løbene, holdets egne ryttere er bundet til.
export const readRaceNames = (db, raceIds) => db.from("races").select("id, name").in("id", raceIds);

/**
 * Start sidens læsninger, så snart deres forudsætninger er kendt.
 * @param {{ db: any, team: any, raceId: string, now: Date }} args  `db` = sidens klient
 */
export function warmSelectionPage({ db, team, raceId, now }) {
  const teamId = team.id;
  const race = Promise.resolve(readSelectionRace(db, raceId)).then(({ data }) => data ?? null);
  const withRace = (load) => warm(async () => { const row = await race; if (row) await load(row); });
  const ifEligible = (load) => withRace(async (row) => { if (teamInRaceSquadPool({ team, race: row })) await load(row); });
  const riderIds = race.then(async (row) => {
    if (!row) return [];
    const { data } = await selectionRidersQuery(db, { race: row, teamId });
    return (data ?? []).map((r) => r.id);
  });
  riderIds.catch(() => {
    // best-effort: ruten læser selv rytterne og melder fejlen.
  });
  // pagination-safe: ét løbs etaper, højst ~21.
  const stagesOf = async () => (await db.from("race_stage_schedule").select("stage_number, scheduled_at, game_day").eq("race_id", raceId)).data ?? [];

  warm(() => readWithdrawal(db, { raceId, teamId }));
  // Bindingen til andre løb: dens tre lister afhænger kun af holdet og løbets id.
  warm(async () => {
    // pagination-safe: kun første side med .range(); læseren henter selv resten.
    const owned = await firstPage(db.from("riders").select("id").eq("team_id", teamId).eq("is_retired", false).order("id"));
    await loadSpentRaceDays({ supabase: db, raceId, riderIds: owned.map((r) => r.id) });
  });
  // pagination-safe: kun første side med .range(); læseren henter selv resten.
  warm(() => firstPage(db.from("race_withdrawals").select("race_id").eq("team_id", teamId).order("race_id")));
  warm(() => loadEligibleEntries({
    supabase: db, squad: ANY_SQUAD, paged: true,
    // pagination-safe: loadEligibleEntries sideinddeler selv (paged: true).
    baseQuery: () => db.from("race_entries").select("race_id, rider_id, team_id").eq("team_id", teamId).neq("race_id", raceId).order("race_id").order("rider_id"),
  }));
  // ... og navnene på de løb, rytterne er bundet til.
  ifEligible(async (row) => {
    const [ids, binding] = await Promise.all([riderIds, loadTeamBindingContext({ supabase: db, race: row, teamId })]);
    const bound = new Set(mapRiderBindingDetails({ riderIds: ids, thisWindow: binding.thisWindow, otherRaces: binding.otherRaces }).values());
    if (bound.size) await readRaceNames(db, [...bound]);
  });

  warm(() => loadTrainingStaffContext(db, teamId, { track: "medical", captureExceptionFn: null }));
  warm(() => isRaceClearedForTeam({ supabase: db, teamId, raceId, riderCount: 0 }));
  withRace((row) => isRaceLineupLockedNow({ supabase: db, race: row, now }));
  warm(async () => loadRaceTrainNowLock({ supabase: db, raceId, riderIds: await riderIds, teamId, withRejoin: true }));

  // Trætheden: opslagene afhænger ikke af evnerne, så de venter ikke på dem (pladsholder 50).
  // Resultatet kasseres; ruten regner selv med de rigtige tal.
  const conditions = riderIds.then(async (ids) => (ids.length ? (await selectionConditionQuery(db, ids)).data ?? [] : []));
  conditions.catch(() => {
    // best-effort: ruten læser det selv og melder fejlen.
  });
  warm(async () => warmInstantEvidence({ db, riderIds: (await conditions).map((row) => row.rider_id), tickDate: copenhagenDateString(now) }));
  const withAbilities = async () => (await conditions).map((row) => ({ ...row, abilities: { recovery: 50 } }));
  withRace(async (row) => {
    const [riders, stages, on] = await Promise.all([withAbilities(), stagesOf(), isFatigueNow7801Enabled(db)]);
    if (!on || !riders.length) return;
    await raceFatigueNowForSurface({
      supabase: db, teamId, now,
      columns: [{
        race: row, stageNumber: nextStageForFatigue7801({ race: row, stages }),
        conditions: riders, abilityByRider: new Map(riders.map((r) => [r.rider_id, r.abilities])),
      }],
    });
  });
  withRace(async (row) => {
    const [riders, stages, applies] = await Promise.all([withAbilities(), stagesOf(), raceTimeLimitFatigue7715Applies({ supabase: db, race: row })]);
    if (applies) await loadStageStartFatigues7715({ supabase: db, race: row, riders, stages });
  });
  ifEligible(async (row) => {
    const riders = await withAbilities();
    await loadDoctorReportForSelection({ supabase: db, race: row, teamId, riders: riders.map((r) => ({ ...r, id: r.rider_id })), captureExceptionFn: null });
  });
}
