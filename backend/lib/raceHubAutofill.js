// backend/lib/raceHubAutofill.js
// #5789 (Sentry CYCLINGZONE-4P): Race Hubs "Auto-udfyld igen"
// (POST /api/races/distribution/regenerate) kunne booke en rytter i to løb samme
// løbsdag, og DB-invarianten no_rider_double_booking_day (#3420) afviste så skrivningen.
// To huller, begge lukket her:
//
// 1. SKRIVE-RÆKKEFØLGEN (prod-formen 22/9): endpointet skriver dagens løb ét ad gangen
//    (delete-så-insert pr. løb). To seniorløb i holdets pulje samme løbsdag er begge
//    targets. Flytter assistenten en rytter fra det løb der skrives SIDST til det der
//    skrives FØRST, står hans gamle række stadig i det sene løb, når det tidlige løbs
//    insert kører → afvist. Samme klasse som sweepens fallback (#5693/PR #5697), og
//    samme prædikat (findCrossUnitMoves): flyttede ryttere slippes i kilden FØR løkken.
//
// 2. LÅSNINGEN (S4 og frem): committede ryttere i løb der ikke regenereres låses via
//    lockedWindowsFromEntries, men vindue-mappet blev kun bygget for seniorløb (#5517),
//    mens entries kom fra alle løb. En entry i et U23-/juniorløb låste derfor ikke
//    rytterens løbsdag. Nu får ALLE holdets løb i sæsonen et binding-vindue, uanset trup
//    (samme ANY_SQUAD-princip som loadTeamBindingContext, #5645).
//    Et løb UDEN schedule-rækker får intet vindue og låser intet. Det er korrekt: DB-
//    invarianten (race_entry_days_rebuild) skriver heller ingen dag-rækker for et løb
//    uden game_day, så sådan en entry kan aldrig kollidere.

import { raceBindingWindow, isRiderDayInvariantViolation } from "./raceBinding.js";
import { findCrossUnitMoves } from "./raceEntryGenerator.js";
import { AUTO_FILL_SOURCES, writeRaceEntriesWithSource, replaceTeamRaceEntries, startListDateErrorCode } from "./raceEntryAutoFillSource.js";
import { isRaceLineupFrozen } from "./raceActiveGuard.js";
import { loadLockedRaceIds } from "./raceStartLock.js";
import { captureException } from "./sentry.js";

const PAGE = 1000;

/**
 * Holdets race_entries i ÉN sæson, range-pagineret med stabil ORDER BY. Erstatter en
 * upagineret læsning af holdets entries på tværs af ALLE sæsoner: den kunne ramme
 * PostgRESTs tavse 1000-rækkers cap (og dermed tabe låse), og game_day er sæson-relativ
 * (#3070), så en anden sæsons entry må aldrig nå ind i låse-mappet.
 */
export async function loadTeamSeasonEntries({ supabase, teamId, seasonId }) {
  if (!teamId || !seasonId) return [];
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("race_entries")
      .select("race_id, rider_id, is_auto_filled, race_role, races!inner()")
      .eq("team_id", teamId)
      .eq("races.season_id", seasonId)
      .order("race_id", { ascending: true })
      .order("rider_id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`race_entries (distribution/regenerate): ${error.message}`);
    for (const r of data || []) {
      rows.push({ race_id: r.race_id, rider_id: r.rider_id, is_auto_filled: r.is_auto_filled, race_role: r.race_role });
    }
    if (!data || data.length < PAGE) break;
  }
  return rows;
}

/** Løb med entries som endnu ikke har en nøgle i vindue-mappet (fx U23/junior). Ren. */
export function raceIdsMissingWindow({ entries = [], windowByRace }) {
  const missing = new Set();
  for (const e of entries) if (!windowByRace.has(e.race_id)) missing.add(e.race_id);
  return [...missing];
}

/**
 * Udvid binding-vindue-mappet med vinduer for de ekstra løbs schedule-rækker.
 * Eksisterende nøgler bevares uændret. Ren.
 */
export function withEntryRaceWindows({ windowByRace, scheduleRows = [] }) {
  const byRace = new Map();
  for (const s of scheduleRows) {
    if (windowByRace.has(s.race_id)) continue;
    if (!byRace.has(s.race_id)) byRace.set(s.race_id, []);
    byRace.get(s.race_id).push(s);
  }
  const merged = new Map(windowByRace);
  for (const [raceId, rows] of byRace) merged.set(raceId, raceBindingWindow(rows));
  return merged;
}

/**
 * Skriv regenererede trupper for dagens target-løb uden at en rytter der FLYTTES
 * mellem to af dem rammer rider-day-invarianten midt i skrivningen.
 *
 * Rækkefølge:
 *   1. Slip flyttede ryttere i deres kilde-løb (findCrossUnitMoves; alle mål pr. rytter, #9506).
 *   2. Pr. løb: slet holdets rækker, indsæt de nye picks (uændret semantik).
 *   3. Fejler et løb: genskab de sluppede rækker hvis ikke alle rytterens mål landede OG
 *      kilde-løbet ikke selv nåede at blive skrevet om, så en rytter aldrig forsvinder
 *      fra begge løb pga. trin 1. Fejlen kastes derefter videre.
 *
 * @param {{ supabase, teamId: string, target: Array<object>, picksByRace: Record<string, Array<{rider_id, race_role}>>,
 *           existingEntries: Array<{race_id, rider_id, is_auto_filled, race_role}>, clock?: (() => Date) | null,
 *           beforeWrite?: ((raceIds: string[]) => Promise<void>) | null }} args
 * @returns {Promise<{ regenerated: number, released: number }>}
 */
export async function writeRegeneratedLineups({ supabase, teamId, target = [], picksByRace = {}, existingEntries = [], clock = null, beforeWrite = null }) {
  // Kun løb der faktisk skrives: frosne (#1825/#2074) og løb uden picks/kaptajn røres ikke.
  const planned = [];
  for (const race of target) {
    if (isRaceLineupFrozen(race)) continue;
    const picks = picksByRace[race.id] || [];
    const captainId = picks.find((p) => p.race_role === "captain")?.rider_id ?? picks[0]?.rider_id ?? null;
    if (!picks.length || !captainId) continue;
    planned.push({ race, picks });
  }
  // #6959: genkontrollér laasen LIGE foer skrivning. Ruten beregnede lineup_locked tidligt;
  // starter loebet (etape 1's tid passeres) mens der regnes, maa truppen ikke skrives om.
  // clock injiceres af ruten (hard rule 16); uden clock (tests/aeldre kaldere) springes
  // genkontrollen over, og den tidlige laas gaelder.
  if (clock) {
    const lockedNow = await loadLockedRaceIds({ supabase, raceIds: planned.map((p) => p.race.id), now: clock() });
    for (let i = planned.length - 1; i >= 0; i--) if (lockedNow.has(planned[i].race.id)) planned.splice(i, 1);
  }
  if (!planned.length) return { regenerated: 0, released: 0 };
  // #6959 (Codex P1): rutens bivirkninger (fx slet race_entry_clears) kun for de loeb der
  // faktisk skrives, efter den friske laas-kontrol.
  if (beforeWrite) await beforeWrite(planned.map((p) => p.race.id));

  const plannedIds = new Set(planned.map((p) => p.race.id));
  const existingByRace = new Map();
  for (const e of existingEntries) {
    if (!plannedIds.has(e.race_id)) continue;
    if (!existingByRace.has(e.race_id)) existingByRace.set(e.race_id, new Map());
    existingByRace.get(e.race_id).set(e.rider_id, e);
  }

  const units = planned.map(({ race, picks }) => {
    const existing = existingByRace.get(race.id) || new Map();
    const pickIds = new Set(picks.map((p) => p.rider_id));
    return {
      race_id: race.id,
      toDelete: [...existing.keys()].filter((rid) => !pickIds.has(rid)),
      toInsert: [...pickIds].filter((rid) => !existing.has(rid)),
    };
  });
  const { deleteRidersByRace } = findCrossUnitMoves(units);
  // #9506: ALLE maal pr. rytter. findCrossUnitMoves' targetRaceByRider har kun det sidste, saa en
  // rytter med flytninger paa to loebsdage (A->B, C->D) fik genskabelsen styret af det forkerte maal.
  const movedRiders = new Set([...deleteRidersByRace.values()].flat());
  const targetsByRider = new Map();
  for (const { race_id: raceId, toInsert } of units) {
    for (const riderId of toInsert) {
      if (!movedRiders.has(riderId)) continue;
      if (!targetsByRider.has(riderId)) targetsByRider.set(riderId, new Set());
      targetsByRider.get(riderId).add(raceId);
    }
  }

  const released = []; // { sourceRaceId, row, targetRaceId }
  const touched = new Set(); // løb hvis rækker er slettet i trin 2
  const written = new Set(); // løb hvis nye picks landede
  let regenerated = 0;
  try {
    for (const [sourceRaceId, riderIdList] of deleteRidersByRace) {
      const riderIds = [...new Set(riderIdList)]; // en rytter med flere maal staar her een gang pr. maal
      const { error: relErr } = await supabase.from("race_entries").delete()
        .eq("race_id", sourceRaceId).eq("team_id", teamId).in("rider_id", riderIds);
      if (relErr) throw new Error(`race_entries release (${sourceRaceId}): ${relErr.message}`);
      const existing = existingByRace.get(sourceRaceId) || new Map();
      for (const riderId of riderIds) {
        const row = existing.get(riderId);
        if (row) released.push({ sourceRaceId, row, targetRaceIds: [...(targetsByRider.get(riderId) || [])] });
      }
    }

    for (const { race, picks } of planned) {
      const rows = picks.map((p) => ({
        race_id: race.id, rider_id: p.rider_id, team_id: teamId, race_role: p.race_role, is_auto_filled: true,
        // #5246: Race Hubs udfyld er managerens egen handling, ikke assistentens late-fill.
        auto_filled_source: AUTO_FILL_SOURCES.MANAGER_AUTO,
      }));
      // #9231 fund 3 (Codex P1 på #9247): erstatningen er atomisk (replace_team_race_entries).
      // Afviser startliste-triggeren en rytter, står holdets tidligere startliste for løbet urørt.
      const { error: insErr, stage, oldRowsDeleted } = await replaceTeamRaceEntries({ supabase, teamId, raceId: race.id, rows });
      // Kun et løb, hvis gamle rækker faktisk er væk, tæller som rørt (restoreReleased springer det over).
      if (oldRowsDeleted) touched.add(race.id);
      if (insErr && stage === "delete") throw new Error(`race_entries delete (${race.id}): ${insErr.message}`);
      if (insErr) {
        // #9231 fund 3: startliste-triggeren (afregnet dato eller dato under afregning).
        const dateCode = startListDateErrorCode(insErr);
        if (dateCode) {
          const err = new Error(`race_entries insert (${race.id}): ${insErr.message}`);
          err.code = dateCode;
          throw err;
        }
        // #3420: DB-backstoppet er den sidste linje hvis laasningen alligevel overser en
        // konflikt; samme navngivne fejlkode som PUT /selection (#3098).
        if (isRiderDayInvariantViolation(insErr)) {
          const err = new Error(`race_entries insert (${race.id}): DB-invariant (#3420) afviste insert: ${insErr.message}`);
          err.code = "selection_rider_bound";
          throw err;
        }
        throw new Error(`race_entries insert (${race.id}): ${insErr.message}`);
      }
      written.add(race.id);
      regenerated++;
    }
  } catch (err) {
    await restoreReleased({ supabase, teamId, released, touched, written });
    throw err;
  }
  return { regenerated, released: released.length };
}

// Genskab sluppede rækker, hvis ikke alle rytterens mål landede, og kilde-løbet står urørt.
// #9506: hver række skrives for sig. En rytter med flytninger på to løbsdage (A->B, C->D), hvor B
// landede og D ikke, genskabes i C; rækken til A afvises af dag-invarianten (han står i B samme
// dag), og det er det rigtige udfald, ikke en fejl. Best-effort: en anden fejlet genskabelse
// logges højlydt, men den oprindelige fejl vinder.
async function restoreReleased({ supabase, teamId, released, touched, written }) {
  const rows = released
    .filter((r) => !touched.has(r.sourceRaceId) && !(r.targetRaceIds.length && r.targetRaceIds.every((id) => written.has(id))))
    .map(({ row, targetRaceIds }) => ({
      landedElsewhere: targetRaceIds.some((id) => written.has(id)),
      row: {
        race_id: row.race_id, rider_id: row.rider_id, team_id: teamId,
        race_role: row.race_role ?? "helper", is_auto_filled: row.is_auto_filled !== false,
      },
    }));
  for (const { row, landedElsewhere } of rows) {
    try {
      const { error: restoreErr } = await writeRaceEntriesWithSource({
        supabase, rows: [row], upsertOptions: { onConflict: "race_id,rider_id", ignoreDuplicates: true },
      });
      // Rytteren landede i et af sine skrevne mål samme dag: rækken skal ikke tilbage.
      if (restoreErr && landedElsewhere && isRiderDayInvariantViolation(restoreErr)) continue;
      if (restoreErr) throw new Error(`race_entries restore (#5789, ${row.race_id}/${row.rider_id}): ${restoreErr.message}`);
    } catch (thrown) {
      // Dobbelt uheld: rytteren er nu reelt ude af kilde-loebet. Rapportér, men lad den
      // oprindelige fejl (som kalderen kaster videre) vaere den spilleren faar.
      captureException(thrown instanceof Error ? thrown : new Error(String(thrown)));
    }
  }
}
