// #3459 V3 — PRE-hoc "har rytteren løbsdag I DAG" lookup til trænings-UI'ets badge
// (frontend TrainingPage.jsx). Adskilt fra dailyTrainingEngine.js's
// loadRacedRiderIdsToday, som er POST-hoc (race_results.imported_at, læses EFTER
// løbet er kørt af motoren selv). Denne lookup viser badge'et FØR løbet afvikles:
// race_entries (holdets startfelt) JOIN race_stage_schedule (dagens etaper,
// scheduled_at i dagens danske kalenderdøgn) JOIN races (navn).
//
// Kun kaldt af GET /api/training/me når race_day_development_enabled er on
// (kald-stedet gater query'en helt - flag off = ingen ekstra DB-belastning, samme
// mønster som dailyTrainingEngine's raceDayDevelopmentOn-gate på D1-lookuppet;
// #4375 rettede kald-stedet fra motor-flagget til udviklings-flagget efter #4277
// splittede dem). Fail-safe by construction: ALDRIG throw, enhver fejl giver {}
// (ingen badge for nogen rytter) i stedet for at vælte hele
// /api/training/me-responsen for én best-effort-berigelse.

import { copenhagenMidnightUTC, copenhagenDateString } from "./copenhagenTime.js";
import { applyRiderEligibilityFilter, isRiderInjured, raceSquadOf } from "./riderEligibility.js";
import { teamWillStart, loadTeamsInStartedField, overlapRuleApplies, loadStartDaySpentRiderIds } from "./raceStartOutlook.js";
import { loadWithdrawnRaceIdsForTeam } from "./raceWithdrawal.js"; // #6740
import { loadTrainNowLocksForRaces } from "./trainNowLock.js"; // #6740
import { loadSpentRaceDays } from "./raceSpentDays.js"; // #6740
import { raceBindingWindow } from "./raceBinding.js"; // #6739

/** #6739: binding-vinduet pr. løb (game_day-nøgler, som motoren). Map<raceId, window>. */
async function loadRaceWindows({ supabase, raceIds }) {
  const out = new Map();
  if (!raceIds?.length) return out;
  // pagination-safe: få løb pr. hold pr. dag, hvert med ≤ ~21 etaper.
  const { data, error } = await supabase.from("race_stage_schedule")
    .select("race_id, game_day, scheduled_at").in("race_id", raceIds);
  if (error) throw new Error(`race_stage_schedule (windows): ${error.message ?? error}`);
  const byRace = new Map();
  for (const row of data ?? []) {
    if (!byRace.has(row.race_id)) byRace.set(row.race_id, []);
    byRace.get(row.race_id).push(row);
  }
  for (const [id, rows] of byRace) {
    const w = raceBindingWindow(rows);
    if (w) out.set(id, w);
  }
  return out;
}

// Ren sammenkobling — INGEN I/O. Holdets (race_id, rider_id)-entries krydses mod
// mængden af race_id'er der har en etape planlagt i dag, og løbsnavnet slås op.
// 1-rytter-1-løb/dag-invarianten (låst, #3113) betyder normalt højst ét match pr.
// rytter; ved en uventet dobbelt-række vinder sidste skrivning (harmløst — rent
// display, ingen game-state røres).
//
// #5945: startsByRaceId (race_id -> boolean) er holdets start-udsigt pr. løb. Et løb
// hvor holdet IKKE stiller op (under startgulvet, kan ikke fyldes op) giver ingen
// badge — ellers står rytteren som "løber i dag" mens motoren fjerner holdet ved
// start. Manglende nøgle = stiller op (bit-identisk med før #5945).
//
// #6740 (Codex P2): notStartingByRaceId (race_id -> Set<rider_id>) er udtagne ryttere i et
// løb der IKKE er startet endnu, som motoren fjerner ved start (skadet eller brugt dagen),
// også når holdet starter via regel B. Et startet løb har intet sæt: en rytter der
// styrtede i dagens løb, kørte det.
export function computeRacingTodayByRider({ entryRows = [], todayRaceIds = [], raceNameById = new Map(), startsByRaceId = new Map(), notStartingByRaceId = new Map() } = {}) {
  const todaySet = new Set(todayRaceIds);
  const out = {};
  for (const entry of entryRows) {
    if (!todaySet.has(entry.race_id)) continue;
    if (startsByRaceId.get(entry.race_id) === false) continue;
    if (notStartingByRaceId.get(entry.race_id)?.has(entry.rider_id)) continue;
    out[entry.rider_id] = { race: raceNameById.get(entry.race_id) ?? null };
  }
  return out;
}

// I/O-wrapper: dagens globale etape-vindue først, derefter holdets entries KUN for
// dagens løb (#8797), + én opfølgende races-select for KUN de ramte løb — ingen N+1. race_stage_schedule-queryen er ikke team-scoped (globalt "hvilke løb
// har en etape i dag"-vindue, tabellen har et indeks på scheduled_at), men
// afgrænset til ét kalenderdøgn ad gangen — samme størrelsesorden som andre
// dags-scopede sweeps i repoet.
export async function loadRacingTodayByRider(supabase, teamId, riderIds, now = new Date()) {
  if (!supabase?.from || !teamId || !riderIds?.length) return {};
  try {
    const dayStart = copenhagenMidnightUTC(now);
    const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
    // pagination-safe: dagens etape-vindue FØRST, dags-scopet (ét Copenhagen-kalenderdøgn), bundet af hvor
    // mange etaper der reelt kører I DAG på tværs af spillet (typisk højst nogle titaller).
    const { data: schedRows, error: schedErr } = await supabase.from("race_stage_schedule").select("race_id")
      .gte("scheduled_at", dayStart.toISOString())
      .lt("scheduled_at", dayEnd.toISOString());
    if (schedErr) return {};

    const todayRaceIds = [...new Set((schedRows ?? []).map((r) => r.race_id))];
    if (!todayRaceIds.length) return {};
    const todaySet = new Set(todayRaceIds);

    // pagination-safe: (#8797, CYCLINGZONE-BM 29/11) holdets entries afgrænses til DAGENS løb.
    // Før læste vi holdets entries for HELE sæsonen (.in("rider_id")), og et hold med en fuld
    // kalender ramte PostgREST's 1.000-rækkers-loft, så en rytter der kører i dag kunne mangle.
    // Nu: højst (dagens løb) x (holdets udtagne), langt under loftet.
    const riderSet = new Set(riderIds);
    const { data: entryRowsAll, error: entryErr } = await supabase.from("race_entries")
      .select("race_id, rider_id").eq("team_id", teamId).in("race_id", todayRaceIds);
    if (entryErr) return {};
    const entryRows = (entryRowsAll ?? []).filter((e) => riderSet.has(e.rider_id));

    const raceIdsNeeded = [...new Set((entryRows ?? []).filter((e) => todaySet.has(e.race_id)).map((e) => e.race_id))];
    if (!raceIdsNeeded.length) return {};

    const { data: raceRows, error: raceErr } = await supabase.from("races").select("id, name, stages_completed, squad, stages").in("id", raceIdsNeeded);
    if (raceErr) return {};

    const raceNameById = new Map((raceRows ?? []).map((r) => [r.id, r.name]));
    const { starts: startsByRaceId, notStarting: notStartingByRaceId } = await loadStartsByRaceId({
      supabase, now, teamId, entryRows: entryRows ?? [], raceRows: raceRows ?? [], todaySet,
    });
    return computeRacingTodayByRider({ entryRows: entryRows ?? [], todayRaceIds, raceNameById, startsByRaceId, notStartingByRaceId });
  } catch {
    // best-effort: en synkron/netværks-fejl her må ALDRIG vælte hele
    // /api/training/me-responsen pga. én best-effort-berigelse (samme fail-safe-
    // kontrakt som dailyTrainingEngine.js's loadRacedRiderIdsToday).
    return {};
  }
}

// #5945: pr. løb i dag — stiller holdet op? Frie egnede ryttere = holdets løbs-berettigede
// ryttere i LØBETS trup (raceSquadOf + applyRiderEligibilityFilter, samme kilde som
// stage-roles-stien) der hverken er skadet eller allerede står i et ANDET løb i dag eller i
// dette løb (samme begreber som frontendens partialSquadOutlook). Et juniorløb tæller
// derfor aldrig senior-/u23-/akademi-/pending-ryttere som frie. Kan truppens roster ikke
// hentes, sættes løbet ikke i mappet (badge som før #5945). Skadesopslaget er best-effort: svigter
// det, tæller ingen som skadet, så udsigten fejler mod "stiller op" (badge som før)
// frem for at skjule et badge pga. en fejl. Kaster aldrig.
//
// #6740: returnerer også, pr. ikke-startet løb, de udtagne motoren fjerner ved start.
async function loadStartsByRaceId({ supabase, now, teamId, entryRows, raceRows, todaySet }) {
  const starts = new Map();
  const notStarting = new Map();
  let injured = new Set();
  try {
    const entryRiderIds = entryRows.map((e) => e.rider_id);
    const raceById = new Map(raceRows.map((r) => [r.id, r]));
    const squads = [...new Set(raceRows.filter((r) => todaySet.has(r.id)).map((r) => raceSquadOf(r)))];
    const stagesCompletedByRace = new Map(raceRows.map((r) => [r.id, Number(r.stages_completed) || 0]));
    const entriesByRace = new Map();
    for (const e of entryRows) {
      if (!todaySet.has(e.race_id)) continue;
      if (!entriesByRace.has(e.race_id)) entriesByRace.set(e.race_id, new Set());
      entriesByRace.get(e.race_id).add(e.rider_id);
    }
    // #6740: afmeldte hold (entries bevares, #4306), det faktiske felt for startede løb,
    // og Train now-låste ryttere (aldrig frie ved start, raceRunner/#6139). Hver læsning er
    // best-effort for sig: svigter den, gælder reglen fra før #6740 for netop den del.
    const raceIds = [...entriesByRace.keys()];
    const startedIds = raceIds.filter((id) => (stagesCompletedByRace.get(id) ?? 0) > 0);
    // #8389: disse tre afhænger kun af løbene og hentes samtidig med rosteret.
    const byRacesP = Promise.all([
      loadWithdrawnRaceIdsForTeam({ supabase, teamId, raceIds }).catch(() => new Set()),
      startedIds.length ? loadTeamsInStartedField({ supabase, raceIds: startedIds, teamId }).catch(() => new Map()) : new Map(),
      // #6739 (Codex P2): overlap måles på startens game_day, som motoren
      // (startDayOverlapRiderIds), ikke på kalenderdagen. Svigter opslaget, tæller ingen
      // binding som overlap (samme retning som motoren: holdet stiller ikke op).
      loadRaceWindows({ supabase, raceIds }).catch(() => new Map()),
    ]);
    const rosterBySquad = new Map();
    await Promise.all(squads.map(async (squad) => {
      const { data, error } = await applyRiderEligibilityFilter(
        // pagination-safe: .eq("team_id") afgraenser til ÉT holds egen trup (typisk < 30 ryttere),
        // langt under PostgREST's 1000-raekkers-loft.
        supabase.from("riders").select("id").eq("team_id", teamId),
        { squad },
      );
      if (!error) rosterBySquad.set(squad, (data ?? []).map((r) => r.id));
    }));
    const conditionIds = [...new Set([...rosterBySquad.values()].flat().concat(entryRiderIds))];
    // Låsen afhænger af hvem rytterne er, ikke af deres skader, så den hentes samtidig med dem.
    const lockP = loadTrainNowLocksForRaces({ supabase, raceIds, riderIds: conditionIds, teamId }).catch(() => new Map());
    try {
      const { data, error } = conditionIds.length
        ? await supabase.from("rider_condition").select("rider_id, injured_until").in("rider_id", conditionIds)
        : { data: [], error: null };
      if (!error) {
        const todayStr = copenhagenDateString(now);
        injured = new Set((data ?? []).filter((c) => isRiderInjured(c.injured_until ?? null, todayStr)).map((c) => c.rider_id));
      }
    } catch {
      // best-effort: skadesopslaget er berigelse; uden det tæller ingen som skadet.
      injured = new Set();
    }
    const [withdrawnIds, inFieldByRace, windowByRace] = await byRacesP;
    // #6740 (Codex P2): en rytter der allerede har brugt løbsdagen fjernes af motoren før
    // regel B og fyldes aldrig ind. Best-effort: svigter opslaget, tæller ingen som spent.
    // #8389: ét opslag pr. ikke-startet løb, alle samtidig.
    const spentByRace = new Map(await Promise.all([...entriesByRace].map(async ([raceId, entered]) => {
      const roster = rosterBySquad.get(raceSquadOf(raceById.get(raceId)));
      if (!roster || withdrawnIds.has(raceId) || (stagesCompletedByRace.get(raceId) ?? 0) > 0) return [raceId, []];
      return [raceId, await loadSpentRaceDays({ supabase, raceId, riderIds: [...new Set([...entered, ...roster])] }).catch(() => [])];
    })));
    const lockByRace = await lockP;
    for (const [raceId, entered] of entriesByRace) {
      const stagesCompleted = stagesCompletedByRace.get(raceId) ?? 0;
      const withdrawn = withdrawnIds.has(raceId);
      const inField = inFieldByRace.has(raceId) ? inFieldByRace.get(raceId) : null;
      // Afmeldt eller startet: rosteret er ligegyldigt, svaret afgøres uden det.
      if (withdrawn || stagesCompleted > 0) {
        starts.set(raceId, teamWillStart({ stagesCompleted, inField, withdrawn }).starts);
        continue;
      }
      const roster = rosterBySquad.get(raceSquadOf(raceById.get(raceId)));
      if (!roster) continue;
      const boundElsewhere = new Set();
      for (const [otherId, otherRiders] of entriesByRace) {
        // Et afmeldt løb binder ingen (Rod A, #1823).
        if (otherId === raceId || withdrawnIds.has(otherId)) continue;
        for (const id of otherRiders) boundElsewhere.add(id);
      }
      // Bundet på netop løbets startdag: kun andre løb hvis vindue rummer startens game_day.
      const startDay = windowByRace.get(raceId)?.start;
      const boundAtStart = new Set();
      if (Number.isFinite(startDay)) {
        for (const [otherId, otherRiders] of entriesByRace) {
          if (otherId === raceId || withdrawnIds.has(otherId)) continue;
          if (!windowByRace.get(otherId)?.days?.includes(startDay)) continue;
          for (const id of otherRiders) boundAtStart.add(id);
        }
      }
      const locked = lockByRace.get(raceId)?.riderIds ?? new Set();
      const spentRows = spentByRace.get(raceId) ?? [];
      const spent = new Set(spentRows.map((row) => row.rider_id));
      // #6739: kun spent på startdagen er overlap (regel A, kun etapeløb).
      const spentStart = overlapRuleApplies(raceById.get(raceId)) ? await loadStartDaySpentRiderIds({ supabase, raceId, spentRows }) : new Set();
      const freeEligibleCount = roster.filter((id) => !entered.has(id) && !injured.has(id) && !boundElsewhere.has(id)
        && !locked.has(id) && !spent.has(id)).length;
      // #6740: kun udtagne der stadig er i løbets trup og ikke har brugt dagen tæller, som i
      // motoren (ghost- og spent-filtrene).
      const rosterSet = new Set(roster);
      const keptEntered = [...entered].filter((id) => rosterSet.has(id) && !spent.has(id));
      notStarting.set(raceId, new Set([...entered].filter((id) => injured.has(id) || spent.has(id))));
      const { starts: willStart } = teamWillStart({
        entryCount: keptEntered.filter((id) => !injured.has(id)).length,
        // #6740 regel B: skadede udtagne holder holdet i løbet med de raske der er tilbage.
        injuredEntryCount: keptEntered.filter((id) => injured.has(id)).length,
        freeEligibleCount, stagesCompleted,
        // #6739 regel A: ryttere i et andet løb i dag (eller som har kørt det) giver start med mindst 4.
        overlapCount: !overlapRuleApplies(raceById.get(raceId)) ? 0 : roster.filter((id) => (entered.has(id) ? spentStart.has(id)
          : !injured.has(id) && !locked.has(id) && (boundAtStart.has(id) || spentStart.has(id)))).length,
      });
      starts.set(raceId, willStart);
    }
  } catch {
    // best-effort: ren berigelse, tomt map = badge som før #5945.
    return { starts: new Map(), notStarting: new Map() };
  }
  return { starts, notStarting };
}
