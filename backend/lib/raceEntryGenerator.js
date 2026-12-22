// backend/lib/raceEntryGenerator.js
// Race Hub Fase 0b: proaktiv entry-generator. Kerne = kronologisk binding-bevidst
// tildeling: ét holds ryttere fordeles over puljens løb, så ingen rytter er i to
// tidsoverlappende løb. Deterministisk (autopick er deterministisk; løb sorteres
// stabilt på vindue-start, så race_id). Pure — ingen DB.

import { runWithRetry } from "./dbChunk.js";
import { autopickTeamSelection, selectionSizeForRace, routeFitScorer, SELECTION_SIZE, MIN_RACE_ENTRIES } from "./raceAutopick.js";
import { ROUTE_MATCH_STAGE_COLUMNS } from "./routeMatch.js"; // #6207
import { OVERLAP_MIN_START, overlapStartsShort } from "./raceFieldIntegrity.js";
import { peakConcurrentNeed } from "./raceDayFloorPlan.js";
import { isAiTeamRetireEnabled } from './aiTeamRetireFlag.js';
import {
  windowsOverlap, raceBindingWindow,
  isRiderDayInvariantViolation, isConstraintNotDeferrable, isDrainingAiObligation,
  isRaceEntriesInflightRejection,
} from "./raceBinding.js";
import {
  ASSISTANT_MODES, DEFAULT_ASSISTANT_MODE, DEFAULT_LATE_FILL_HOURS,
  normalizeAssistantMode, normalizeLateFillHours,
} from "./assistantSelectionMode.js";
import { ABILITY_KEYS } from "./raceSimulator.js";
import { raceTerrainBucket } from "./raceTerrain.js";
import { loadStrategiesForTeams } from "./raceStrategy.js";
import { applyRiderEligibilityFilter, applyInjuredFilter, raceSquadOf, loadSeasonNumber } from "./riderEligibility.js";
import { teamPoolIdForSquad } from "./raceBinding.js";
import { DEFAULT_SQUAD } from "./squads.js";
import { copenhagenDateString } from "./copenhagenTime.js";
import { notifyAssistantFilledSquad } from "./assistantFilledSquadNotification.js";
import { AUTO_FILL_SOURCES, writeRaceEntriesWithSource } from "./raceEntryAutoFillSource.js";
import { loadLeavingRiderIds8153 } from "./riderRelease8153.js"; // #8153
import { captureException } from "./sentry.js";
import { fetchAllRowsChunkedIn } from "./supabasePagination.js"; // #9504
import { invalidateNamespace } from "./responseCache.js"; // #6680
import { loadOptedOutKeys, optOutKey } from "./youthRaceOptOut.ts";
import { loadTrainNowLockedRidersByDate, lockedRidersOnDates, raceStageDates } from "./trainNowLock.js"; // #6006/#6139
import { loadSettledRidersByDate, settledRidersOnDates } from "./raceSettledDate9231.js"; // #9231
import { indexGeneratorBindings, generatorBindingLocks } from "./raceEntryGeneratorBindings.ts";

/**
 * #7339: hvor mange ryttere skal ÉT løb have, før holdet stiller op? Kalderen sender
 * `floor` når løbet allerede har manuelle ryttere (gulvet minus dem). Ellers gulvet,
 * dog aldrig over løbets max.
 */
// #9504: apply_race_entry_unit_batch findes ikke (PGRST202 / 42883 / "does not exist").
function isMissingUnitBatchRpc(err) {
  if (!err) return false;
  const message = String(err.message ?? "");
  return (err.code === "PGRST202" || err.code === "42883" || /could not find the function|does not exist/i.test(message))
    && message.includes("apply_race_entry_unit_batch");
}

// #9504: uden apply_race_entry_unit_batch (mangler, eller #4163: constrainten er ikke deferrable)
// findes ingen skrivning under holdlaasen. Assistenten skriver saa ingen nye ryttere i dette tick.
function isTeamLockUnavailable(err) {
  return err?.teamLockUnavailable === true || isMissingUnitBatchRpc(err) || isConstraintNotDeferrable(err);
}
function teamLockUnavailableError(cause, reason = "unavailable") {
  const detail = cause?.message ? ` (${cause.message})` : "";
  const err = new Error(`apply_race_entry_unit_batch ${reason}${detail}: no insert without the team lock (#9504)`);
  err.teamLockUnavailable = true;
  if (cause) err.cause = cause;
  return err;
}

// #9504 (kontrol 6): deploy-vinduet. Backend deployes ca. 3 min FOER auto-migrate.yml koerer
// 2026-12-18-9504-clear-mark-in-unit-batch.sql. Den gamle RPC tjekker ikke ryddet-maerket under
// holdlaasen og kan fylde et ryddet loeb igen. Den nye svarer altid med skipped_cleared og
// skipped_moves (ogsaa paa en tom batch), saa et tomt kald viser, hvilken version der koerer.
// Er det ikke den nye (gammel, mangler, #4163, eller svaret kan ikke laeses), skriver koerslen
// ingen nye ryttere: hver enhed med inserts fejler foer nogen skrivning, som naar RPC'en mangler.
// Et tomt p_units-kald laaser kun en nul-holdnoegle og skriver intet.
const UNIT_BATCH_PROBE_TEAM_ID = "00000000-0000-0000-0000-000000000000";
export async function probeUnitBatchRpc(supabase) {
  if (typeof supabase?.rpc !== "function") return teamLockUnavailableError(null);
  let res;
  try {
    res = await supabase.rpc("apply_race_entry_unit_batch", { p_team_id: UNIT_BATCH_PROBE_TEAM_ID, p_units: [] });
  } catch (thrown) {
    // swallow-ok: fejlen sluges ikke. Den returneres som teamLockUnavailable, og koerslen skriver ingen ryttere.
    return teamLockUnavailableError(thrown, "could not be checked");
  }
  if (res?.error) return teamLockUnavailableError(res.error, isTeamLockUnavailable(res.error) ? "unavailable" : "could not be checked");
  const data = res?.data;
  if (!data || !Array.isArray(data.skipped_cleared) || !Array.isArray(data.skipped_moves)) {
    return teamLockUnavailableError(null, "is the old version without the clear check (migration pending)");
  }
  return null;
}

/**
 * #9504: enheder, der ikke maa skrives, fordi deres sletning fodrer en enhed, der er sprunget over.
 * Flytter en enhed en rytter (sletter ham) til en enhed, der ikke skrives (ryddet eller fejlet),
 * ville rytteren forsvinde fra begge loeb. Saa afvises hele flytningen: kildeenheden springes ogsaa
 * over, og det gentages, til ingen ny enhed kommer til (kaeder af flytninger).
 * Samme regel som apply_race_entry_unit_batch (skipped_moves).
 * @param {{ race_id: string, toInsert?: string[], toDelete?: string[] }[]} units  alle enheder,
 *   ogsaa de oversprungne. toInsert/toDelete er rider_ids.
 * @param {Iterable<string>} droppedRaceIds  race_id for enheder, der ikke skrives.
 * @returns {Set<string>} race_id for de enheder, der ogsaa skal springes over.
 */
export function unitsFeedingDroppedUnits(units = [], droppedRaceIds = []) {
  const dropped = new Set(droppedRaceIds);
  const extra = new Set();
  for (;;) {
    const blocked = new Set();
    for (const u of units) if (dropped.has(u.race_id)) for (const r of u.toInsert || []) blocked.add(r);
    let grew = false;
    for (const u of units) {
      if (dropped.has(u.race_id)) continue;
      if ((u.toDelete || []).some((r) => blocked.has(r))) {
        dropped.add(u.race_id);
        extra.add(u.race_id);
        grew = true;
      }
    }
    if (!grew) return extra;
  }
}

export function raceEntryFloor(race) {
  if (Number.isFinite(race?.floor)) return Math.max(0, race.floor);
  const max = race?.sizeRule?.max;
  return Math.max(0, Math.min(MIN_RACE_ENTRIES, Number.isFinite(max) ? max : MIN_RACE_ENTRIES));
}

/**
 * #9283: er løbets felt frosset for sweepen? Spejler guarden i databasens
 * apply_race_entry_unit_batch (sweep_race_lineup_frozen): kørte etaper, eller en anden
 * status end 'scheduled' (NULL-status = ikke frosset, som i SQL). Bredere end
 * raceActiveGuard.isRaceLineupFrozen, der kun kender 'completed'. Planlæggeren og
 * fallbackens genlæsning skal bruge samme regel, ellers planlægges et løb, som
 * databasen afviser i hvert eneste tick.
 */
const isFrozenForSweep = (race) =>
  (race?.stages_completed ?? 0) > 0 || (race?.status ?? "scheduled") !== "scheduled";

const isStageRace = (race) => Array.isArray(race?.stages) && race.stages.length > 1;

// #6739 regel A: et etapeløb kan starte med OVERLAP_MIN_START ryttere når resten kører
// et andet løb samme løbsdag. Managerens egne knapper (dropBelowFloor=false) bruger
// stadig denne ubetingede lempelse; sweepen bruger canFieldRace nedenfor.
function viableMinimum(race) {
  const floor = raceEntryFloor(race);
  if (!isStageRace(race)) return floor;
  return Math.max(0, floor - (MIN_RACE_ENTRIES - OVERLAP_MIN_START));
}

const windowCoversDay = (w, day) => (Array.isArray(w?.days) ? w.days.includes(day) : w?.start <= day && day <= w?.end);

/**
 * #7339 (12/11): hvor mange af holdets ryttere er optaget af et ANDET løb på løbets
 * startdag? Det er overlappet, som regel A ved start tæller (raceFieldIntegrity
 * overlapStartsShort). Kun startdagen tæller, ikke senere dage i løbets vindue.
 * Løbets egne manuelle ryttere (race.manualRiderIds, låst i løbets eget vindue) og
 * ryttere løbet ikke kan bruge (race.excludedRiderIds) tæller ikke som overlap.
 */
function startDayOverlapCount(race, riders, busy) {
  const day = race?.window?.start;
  if (!Number.isFinite(day)) return 0;
  const own = race.manualRiderIds ? new Set(race.manualRiderIds) : null;
  let n = 0;
  for (const r of riders) {
    if (race.excludedRiderIds?.has(r.rider_id) || own?.has(r.rider_id)) continue;
    if ((busy.get(r.rider_id) || []).some((w) => windowCoversDay(w, day))) n += 1;
  }
  return n;
}

/**
 * #7339 (12/11): må sweepen stille `race` op med `count` auto-ryttere? Ja når gulvet
 * nås, og for et etapeløb også under gulvet, når #6739 regel A faktisk lader holdet
 * starte: ryttere optaget af et andet løb på startdagen, og count + de optagne når
 * gulvet. Samme regel som ved start (overlapStartsShort), med manuelle ryttere talt
 * med via raceEntryFloor.
 */
function canFieldRace(race, count, startDayOverlap) {
  const floor = raceEntryFloor(race);
  if (count >= floor) return true;
  if (!isStageRace(race)) return false;
  return overlapStartsShort({
    starters: count, overlap: startDayOverlap, injured: 0, minEntries: floor,
    overlapMin: Math.max(0, floor - (MIN_RACE_ENTRIES - OVERLAP_MIN_START)),
  });
}

const scorableRiders = (list) => list.filter((r) => r?.rider_id && r.abilities);

/**
 * #7339: max-cap for `race` når holdet har andre løb samme løbsdag (`later` = de senere
 * løb i tildelingen der overlapper). Løbene rangeres (mål-løb fra strategien først, så
 * kronologisk), og løb tages med så længe ALLE medtagne kan nå gulvet. Dette løb får så
 * resten op til sit max, efter at de medtagne senere løb har fået reserveret deres gulv.
 * 0 = løbet kan ikke stilles op (eller kun ved at tage ryttere fra et højere rangeret
 * løb) og står tomt. Når alle løb kan fyldes helt, er cap = max (uændret adfærd).
 */
function floorAwareCap({ race, available, later, availableFor, strategy, startDayBusy = null }) {
  const max = Number.isFinite(race.sizeRule?.max) ? race.sizeRule.max : SELECTION_SIZE.default.max;
  const supply = scorableRiders(available).length;
  const ownIds = new Set(available.map((r) => r.rider_id));
  const isTarget = (r) => (strategy?.targetRaceIds?.has(r.race_id) ? 1 : 0);
  const self = { race, need: raceEntryFloor(race), window: race.window, self: true, order: 0 };
  const others = [];
  // Codex P2: en rytter uden for dette løbs pulje kan kun dække ÉT af de senere løb,
  // der overlapper hinanden. Han tælles derfor kun med i det første af dem.
  const outsideClaims = []; // { window, ids }
  later.forEach((l, idx) => {
    const avail = scorableRiders(availableFor(l));
    const floor = raceEntryFloor(l);
    if (avail.length < floor) return; // kan alligevel ikke nå gulvet: reservér intet til det
    const claimedNearby = new Set(outsideClaims.filter((c) => windowsOverlap(c.window, l.window)).flatMap((c) => c.ids));
    const ownOnly = avail.filter((r) => !ownIds.has(r.rider_id) && !claimedNearby.has(r.rider_id))
      .slice(0, floor).map((r) => r.rider_id); // ryttere kun det kan bruge
    outsideClaims.push({ window: l.window, ids: ownOnly });
    const shared = avail.filter((r) => ownIds.has(r.rider_id)).map((r) => r.rider_id);
    others.push({ race: l, need: Math.max(0, floor - ownOnly.length), window: l.window, order: idx + 1, shared, restricted: shared.length < supply });
  });
  const ranked = [self, ...others].sort((a, b) => isTarget(b.race) - isTarget(a.race) || a.order - b.order);
  const kept = [];
  let selfKept = false;
  for (const item of ranked) {
    const trial = item.self ? kept : [...kept, item];
    const selfNeed = selfKept || item.self ? self.need : 0;
    if (selfNeed + peakConcurrentNeed(trial) > supply) continue;
    if (item.self) selfKept = true;
    else kept.push(item);
  }
  const room = supply - peakConcurrentNeed(kept);
  // #7339 (12/11): de medtagne senere løb, der kører på dette løbs startdag, binder
  // mindst deres gulv den dag. Sammen med de allerede optagne er det overlappet, som
  // regel A ved start tæller.
  const plannedOnStart = kept
    .filter((it) => windowCoversDay(it.window, race.window?.start))
    .reduce((sum, it) => sum + raceEntryFloor(it.race), 0);
  const startDayOverlap = startDayBusy === null ? null : startDayBusy + plannedOnStart;
  let cap;
  if (selfKept) cap = Math.max(0, Math.min(max, room));
  else if (startDayOverlap === null) {
    // Managerens egne knapper (dropBelowFloor=false): uændret.
    const viable = viableMinimum(race);
    cap = viable > 0 && room >= viable ? Math.min(max, room) : 0;
  } else {
    // Sweepen: et etapeløb under gulvet holdes kun, når regel A lader holdet starte.
    const floor = raceEntryFloor(race);
    const fieldable = floor > 0 && (room >= floor || canFieldRace(race, Math.min(max, room), startDayOverlap));
    cap = fieldable ? Math.min(max, room) : 0;
  }
  // Kan et medtaget senere løb kun bruge NOGLE af dette løbs ryttere (fx en Train now-lås),
  // reserveres ryttere til det. Dette løb kan i værste fald tage `cap` af de fælles: er der
  // stadig `need` tilbage, reserveres intet (udtagelsen er som før #7339, review 1/11);
  // ellers reserveres hele `need` (Codex P1: et underskud alene sikrer ikke gulvet), og
  // det er de ryttere der passer DÅRLIGST til dette løb.
  const reservations = []; // [{ item, ids }] i rangorden
  const reserved = new Set();
  if (cap > 0) {
    const fit = routeFitScorer(race.stages);
    const fitForSelf = new Map(scorableRiders(available).map((r) => [r.rider_id, fit(r.abilities)]));
    for (const item of kept) {
      if (!item.restricted) continue;
      const pool = item.shared.filter((id) => !reserved.has(id));
      if (pool.length - cap >= item.need) continue;
      const weakest = [...pool].sort((a, b) => (fitForSelf.get(a) ?? 0) - (fitForSelf.get(b) ?? 0) || String(a).localeCompare(String(b)));
      const ids = weakest.slice(0, item.need);
      ids.forEach((id) => reserved.add(id));
      reservations.push({ item, ids });
    }
    // Codex P1: reservationer til senere løb på HVER SIN dag kan tilsammen tage så mange,
    // at dette løb falder under sit gulv. Så slippes det lavest rangerede løbs
    // reservation, indtil dette løb kan stilles op (det løb kan så stå tomt i stedet).
    // Kun løb rangeret UNDER dette løb kan miste reservationen (Codex P1: et mål-løb
    // ofres ikke for et lavere rangeret løb); er det ikke nok, står dette løb tomt.
    if (selfKept) {
      const rank = new Map(ranked.map((it, i) => [it, i]));
      const selfRank = rank.get(self);
      reservations.sort((a, b) => rank.get(a.item) - rank.get(b.item));
      while (supply - reserved.size < self.need && reservations.length && rank.get(reservations[reservations.length - 1].item) > selfRank) {
        const dropped = reservations.pop();
        dropped.ids.forEach((id) => reserved.delete(id));
      }
      if (supply - reserved.size < self.need) return { cap: 0, reserved, plannedOnStart };
    }
  }
  return { cap, reserved, plannedOnStart };
}

/**
 * @param {{ riders: Array<{rider_id, abilities, fatigue?}>,
 *           races: Array<{race_id, window:{start,end}, stages, sizeRule, floor?}>,
 *           lockedWindows?: Array<{window:{start,end}, riderIds:Array<string>}> }} args
 * @returns {Record<string, Array<{rider_id, race_role}>>} entries pr. race_id
 *
 * `lockedWindows` (valgfri, additiv): tidsvinduer hvor bestemte ryttere allerede er
 * bundet UDEN at vi genererer for dem — fx manager-udtagne (manuelle) løb. De
 * forbruger rytterens tid, så et overlappende auto-løb ikke dobbeltbooker rytteren,
 * men der skrives ingen picks for selve det låste løb. Tom default → uændret adfærd
 * for eksisterende kald.
 *
 * `dropBelowFloor` (#7339 B, valgfri): et løb der ikke kan nå sit gulv får 0 picks i
 * stedet for 1-5. Sweepen (runRaceEntryGenerator) sætter den; default = uændret adfærd.
 * Et etapeløb under gulvet beholdes kun ved overlap på startdagen (#6739 regel A);
 * `race.manualRiderIds` (valgfri) er løbets egne manuelle ryttere, som ikke tæller
 * som overlap.
 */
export function assignTeamAcrossRaces({ riders = [], races = [], lockedWindows = [], strategy = null, dropBelowFloor = false }) {
  // Kronologisk, stabil rækkefølge: tidligste vindue først, så race_id.
  const ordered = [...races].sort(
    (a, b) => (a.window?.start ?? 0) - (b.window?.start ?? 0) || String(a.race_id).localeCompare(String(b.race_id))
  );
  // #7339: hvilke af holdets løb i DENNE tildeling konkurrerer om de samme ryttere
  // (overlappende binding-vindue)? Kun dem får gulv-bevidst fordeling; et løb uden
  // konkurrent fyldes præcis som før.
  const laterCompetitors = ordered.map(() => []);
  const hasCompetitor = ordered.map(() => false);
  for (let i = 0; i < ordered.length; i += 1) {
    const w = ordered[i].window;
    if (!w) continue;
    for (let j = i + 1; j < ordered.length; j += 1) {
      const lw = ordered[j].window;
      if (!lw) continue;
      if (Number.isFinite(lw.start) && Number.isFinite(w.end) && lw.start > w.end) break; // sorteret på start
      if (!windowsOverlap(w, lw)) continue;
      laterCompetitors[i].push(ordered[j]);
      hasCompetitor[i] = true;
      hasCompetitor[j] = true;
    }
  }
  // Optaget-liste pr. rytter: array af vinduer rytteren allerede er bundet i.
  const busy = new Map(); // rider_id → [{start,end}]
  // Seed med låste vinduer (manuelle entries): rytteren er optaget i det vindue.
  for (const lock of lockedWindows) {
    if (!lock?.window) continue;
    for (const rid of lock.riderIds || []) {
      if (!busy.has(rid)) busy.set(rid, []);
      busy.get(rid).push(lock.window);
    }
  }
  const out = {};
  // #7801: valgfri race.fatigueByRider = træthed ved løbets egen etapestart; uden den er rytterne uændrede.
  const availableFor = (race) => riders.filter((r) => {
    // #6139: en rytter der traenede (Train now) paa en af loebets datoer kan ikke udtages hertil.
    if (race.excludedRiderIds?.has(r.rider_id)) return false;
    const windows = busy.get(r.rider_id) || [];
    return !windows.some((w) => windowsOverlap(w, race.window));
  }).map((r) => (race.fatigueByRider?.has(r.rider_id) ? { ...r, fatigue: race.fatigueByRider.get(r.rider_id) } : r));

  for (let i = 0; i < ordered.length; i += 1) {
    const race = ordered[i];
    const available = availableFor(race);
    // S3: udled per-race preference fra team-niveau strategi. null → uændret autopick
    // (idempotens: strategy=null ≡ bit-for-bit gammel adfærd).
    const preference = strategy
      ? {
          aChain: strategy.aChain || [],
          captains: strategy.captainPriorities?.[raceTerrainBucket(race.stages)] || [],
          roleRules: strategy.roleRules || {},
          isTargetRace: !!strategy.targetRaceIds?.has(race.race_id),
        }
      : null;
    // #7339: konkurrerer løbet med holdets andre løb samme løbsdag, fyldes hele løb til
    // gulvet først (cap ≤ sizeRule.max). cap 0 = løbet kan ikke stilles op uden at tage
    // ryttere fra et løb der kan; det står tomt i stedet for at binde 1-5 ryttere.
    let sizeRule = race.sizeRule;
    let pool = available;
    // #7339 (12/11): kun sweepen (dropBelowFloor) kender overlappet på startdagen.
    const startDayBusy = dropBelowFloor ? startDayOverlapCount(race, riders, busy) : null;
    let plannedOnStart = 0;
    if (hasCompetitor[i]) {
      const fac = floorAwareCap({ race, available, later: laterCompetitors[i], availableFor, strategy, startDayBusy });
      sizeRule = { ...(race.sizeRule || SELECTION_SIZE.default), max: fac.cap };
      if (fac.reserved.size) pool = available.filter((r) => !fac.reserved.has(r.rider_id));
      plannedOnStart = fac.plannedOnStart;
    }
    let picks = sizeRule?.max === 0
      ? []
      : autopickTeamSelection({ riders: pool, stages: race.stages, sizeRule, preference });
    // #7339 B (3/11): sweepen (dropBelowFloor) skriver 0 i stedet for 1-5 ryttere, når
    // løbet ikke kan nå gulvet (fx fordi et igangværende etapeløb binder resten af truppen):
    // de ville alligevel blive taget ud ved start. Samme adfærd som redningen ved start
    // (raceRunner.fillMissingTeamEntries), og rytterne står frie til et andet løb. Gulvet er
    // raceEntryFloor (manuelle ryttere tæller med). #7339 (12/11): et etapeløb må kun stå
    // under gulvet, når #6739 regel A faktisk lader holdet starte (ryttere optaget af et
    // andet løb på startdagen); uden det overlap blev holdet taget ud ved start, efter
    // at assistenten havde meldt "udtaget". Managerens egne knapper (Race Hub,
    // indbakken) er uændrede.
    if (dropBelowFloor && picks.length && !canFieldRace(race, picks.length, startDayBusy + plannedOnStart)) picks = [];
    out[race.race_id] = picks;
    for (const p of picks) {
      if (!busy.has(p.rider_id)) busy.set(p.rider_id, []);
      busy.get(p.rider_id).push(race.window);
    }
  }
  return out;
}

/**
 * #5693/#5789: find de ryttere der FLYTTES mellem to af ÉT holds løb i samme skrivning
 * (rytteren slettes fra én enhed OG indsættes i en ANDEN). Skrives enhederne én ad
 * gangen, kolliderer mål-enhedens insert med kilde-enhedens endnu-ikke-slettede række
 * på rider-day-invarianten (#3420) — uanset om skriveren er insert-før-delete (sweepens
 * fallback) eller delete-så-insert pr. løb (Race Hubs regenerate). Kalderen sletter
 * derfor netop disse rækker i kilden FØR den skriver. Ren + deterministisk.
 *
 * @param {Array<{ race_id: string, toDelete?: string[], toInsert?: string[] }>} units
 *   toDelete/toInsert er rider_ids.
 * @returns {{ deleteRidersByRace: Map<string, string[]>, targetRaceByRider: Map<string, string> }}
 */
export function findCrossUnitMoves(units = []) {
  const deleteRaceIdsByRider = new Map(); // rider_id → Set(race_id) enheden vil slette rytteren fra
  for (const { race_id: raceId, toDelete = [] } of units) {
    for (const riderId of toDelete) {
      if (!deleteRaceIdsByRider.has(riderId)) deleteRaceIdsByRider.set(riderId, new Set());
      deleteRaceIdsByRider.get(riderId).add(raceId);
    }
  }
  const deleteRidersByRace = new Map(); // race_id → [rider_id] der skal forudslettes
  const targetRaceByRider = new Map(); // rider_id → race_id enheden skal lande i
  for (const { race_id: raceId, toInsert = [] } of units) {
    for (const riderId of toInsert) {
      const sourceRaceIds = deleteRaceIdsByRider.get(riderId);
      if (!sourceRaceIds) continue;
      for (const sourceRaceId of sourceRaceIds) {
        if (sourceRaceId === raceId) continue; // samme enhed — ikke en cross-enheds-flytning
        if (!deleteRidersByRace.has(sourceRaceId)) deleteRidersByRace.set(sourceRaceId, []);
        deleteRidersByRace.get(sourceRaceId).push(riderId);
        targetRaceByRider.set(riderId, raceId);
      }
    }
  }
  return { deleteRidersByRace, targetRaceByRider };
}

// PostgREST .in() encoder id-listen i URL'en — ved relaunch-skala (600-800 UUID'er)
// rammer det 414/proxy-grænser. Batch derfor alle id-opslag i bidder. (kopieret fra
// raceRunner.js, hvor den er modul-privat — #1307-review.)
const IN_CHUNK_SIZE = 200;
const PAGE_SIZE = 1000;

// uq_race_entries_captain/_sprint_captain/_hunter (database/2026-06-12-race-entries-roles.sql):
// maks ÉN af hver af disse roller pr. (race_id, team_id) — på tværs af manuelle OG auto-rækker.
const SPECIAL_ROLES = new Set(["captain", "sprint_captain", "hunter"]);

// #2436 (Sentry CYCLINGZONE-32): manageren kan gemme sin udtagelse (replace_race_selection,
// raceSelection.js) i VINDUET mellem vores manual-scan (trin 6 nedenfor) og selve skrivningen
// af denne enhed — manualSpecialByRaceTeam er da forældet, guarden i skrivelaget ser ingen
// manuel special-rolle, og vores auto-insert/rolle-opdatering kolliderer med
// uq_race_entries_captain/_sprint_captain/_hunter (Postgres 23505). Matcher KUN disse tre
// constraint-navne — ingen generel 23505-slugning.
function isUqRaceEntriesViolation(err) {
  return !!err && /uq_race_entries_(captain|sprint_captain|hunter)/.test(String(err.message || ""));
}

// #3482 (Sentry CYCLINGZONE-32): samme TOCTOU-klasse, anden constraint. Bliver et holds
// ryttere slettet (AI-trim/removeAiTeams) i vinduet mellem trup-læsningen og skrivningen,
// peger insert-batchen på rider_id'er der ikke findes længere → FK-brud (Postgres 23503)
// på HELE enhedens upsert. Prod 15/7 + 5/8: 28 enheder = ét slettet hold × 28 løb.
// Matcher KUN denne ene FK — ingen generel 23503-slugning.
function isRiderFkViolation(err) {
  return !!err && /race_entries_rider_id_fkey/.test(String(err.message || ""));
}
async function selectInChunks({ supabase, table, columns, inColumn, ids, extra = null, orderBy = null, retryOpts }) {
  const out = [];
  for (let i = 0; i < ids.length; i += IN_CHUNK_SIZE) {
    const chunk = ids.slice(i, i + IN_CHUNK_SIZE);
    // Range-paginer hver chunk: PostgREST's default 1000-rækkers cap trunkerer ellers
    // TAVST (fx race_entries: 168 hold × 6-8 ryttere ≫ 1000 rækker pr. løb-chunk) →
    // manglende manuelle entries blev overskrevet (captain-constraint-brud). Bidt 25/6.
    for (let from = 0; ; from += PAGE_SIZE) {
      // #2375 (12/7): .range() UDEN ORDER BY er ustabil på tværs af side-queries —
      // Postgres garanterer ingen rækkefølge, så samme række kan dubleres/springes
      // over mellem sider. En dubleret rytter-række → autopick vælger ham to gange →
      // dublet (race_id, rider_id) i insert-batchen → race_entries_pkey-crash i prod.
      // Callers angiver en UNIK nøgle via orderBy; fallback = inColumn (grupperende —
      // bedre end ingen, men kun en unik nøgle giver hård stabilitets-garanti).
      // CYCLINGZONE-9A: forbigående gateway-hikke retry'es (frisk builder pr. forsøg).
      const { data, error } = await runWithRetry(() => {
        let q = supabase.from(table).select(columns).in(inColumn, chunk);
        for (const col of orderBy || [inColumn]) q = q.order(col);
        q = q.range(from, from + PAGE_SIZE - 1);
        return extra ? extra(q) : q;
      }, retryOpts);
      if (error) return { data: null, error };
      out.push(...(data || []));
      if (!data || data.length < PAGE_SIZE) break;
    }
  }
  return { data: out, error: null };
}

/**
 * DB-orkestrator: for én sæson, fyld puljernes løb proaktivt med assistent-udtagne
 * hold. Idempotent + diff-baseret (#2375): indsætter kun manglende, sletter kun
 * forældede og rolle-opdaterer kun ændrede is_auto_filled=true-rækker; manuelle
 * entries (is_auto_filled=false) røres ALDRIG. Binding-bevidst (én rytter pr.
 * tidsvindue) via den rene kerne assignTeamAcrossRaces. Afmeldte hold
 * (race_withdrawals) springes over. Én (race,team)-enheds fejl aborterer ikke
 * resten — se failed_units/errors i resultatet.
 *
 * #4201: `mode` afgoer om MANAGER-hold overhovedet er med. Default (proactive) er
 * bit-for-bit dagens adfaerd — kun hold uden bruger. Se assistantSelectionMode.js
 * og docs/ASSISTANT_RULES.md §1b. `now` injiceres af tests (hard rule 16).
 *
 * @param {{ supabase: object, seasonId: string, dryRun?: boolean, mode?: string,
 *           lateFillHours?: number, now?: number|Date }} args
 * @returns {Promise<{dryRun:boolean, races:number, teams:number, generated:number,
 *   skipped:number, inserted:number, removed:number, role_updated:number,
 *   failed_units:number, errors:Array<string>, mode:string}>}
 */
// #5645 (Y4): gruppe-nøgle for (trup, pulje). Senior = puljens id eller null, altså
// PRÆCIS nøglen fra før trupperne (bit-identisk gruppering). Ungdom = "<trup>|<id>",
// så et U23-løb aldrig deler gruppe med et senior- eller juniorløb.
export function poolKeyFor(squad, poolId) {
  if (squad === DEFAULT_SQUAD) return poolId ?? null;
  return `${squad}|${poolId ?? "none"}`;
}

export async function runRaceEntryGenerator({
  supabase, seasonId, dryRun = true,
  mode: rawMode = DEFAULT_ASSISTANT_MODE,
  lateFillHours: rawLateFillHours = DEFAULT_LATE_FILL_HOURS,
  now = Date.now(),
  // #4759: injicérbar for test (samme mønster som notificationService.js's
  // `notify`-parametre) — default rammer den rigtige notifikationsfunktion i drift.
  notify = notifyAssistantFilledSquad,
  includeStaged = false, // #6909: motor-testporten laaner dry-run-tildelingen (intet skrives)
}) {
  let mode = normalizeAssistantMode(rawMode);
  const lateFillHours = normalizeLateFillHours(rawLateFillHours);
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  // 1. Sæsonens løb. `name` med (#4759): kun brugt til notifikationsteksten
  // "assistenten udtog dit hold til {race}" — påvirker intet i selve tildelingen.
  // #5645 (Y4): `squad` med — løbets trup afgør hvilken pulje og hvilke ryttere der
  // gælder (se poolKeyFor/ridersFor nedenfor). Manglende felt = senior.
  const { data: races, error: raceErr } = await supabase
    .from("races").select("id, name, race_class, league_division_id, stages_completed, squad, status").eq("season_id", seasonId);
  if (raceErr) throw new Error(`races: ${raceErr.message}`);
  if (!races || !races.length) return { dryRun, races: 0, teams: 0, teams_written: 0, generated: 0, skipped: 0, inserted: 0, mode };
  const raceIds = races.map((r) => r.id);
  const raceById = new Map(races.map((r) => [r.id, r])); // #2436: retry rebygger sizeRule pr. race_class
  // Frys (#1825): et igangværende etapeløb (stages_completed>0) må ALDRIG regenereres —
  // dets trup er låst midt i afviklingen. Vi springer det over for ALLE hold og låser
  // dets ryttere, så et overlappende ikke-startet løb ikke dobbeltbooker dem.
  const startedRaceIds = new Set((races || []).filter((r) => (r.stages_completed ?? 0) > 0).map((r) => r.id));
  // #9283: alle løb databasen afviser at ændre. Et aflyst løb er frosset uden at være
  // startet: det planlægges aldrig, men låser heller ikke sine ryttere, fordi databasen
  // ikke binder dem (race_entries_binding_span er NULL for et afsluttet løb).
  const frozenRaceIds = new Set(races.filter(isFrozenForSweep).map((r) => r.id));
  // #9283 (Codex-kontrol 18/12): et afsluttet løb (også aflyst) binder ikke længere sine
  // ryttere i databasen (binding_span er NULL). Dets efterladte rækker må derfor ikke låse
  // rytterne i sweepen, heller ikke på tværs af trupper. Kørte løbsdage binder stadig via
  // race_day_participation (#9411).
  const releasedRaceIds = new Set(races.filter((r) => r.status === "completed").map((r) => r.id));

  // 2. Tidsvinduer pr. løb (fra race_stage_schedule). Løb uden vindue kan ikke binde.
  // #3119: game_day SKAL med i selecten, så raceBindingWindow binder i in-game-dag-
  // rummet — SAMME nøgle-rum som save-guarden i PUT /selection, regenerate-endpointet
  // og raceRunner-autofyldet. Uden game_day faldt sweep'en altid tilbage til CET-
  // kalenderdage; i en komprimeret sæson deler flere in-game-dage samme danske dato,
  // så sweep'en så 156 falske konflikter (målt i prod 28/7) og efterlod trupper
  // underfyldte eller tomme.
  const { data: schedRows, error: schedErr } = await selectInChunks({
    supabase, table: "race_stage_schedule", columns: "race_id, scheduled_at, game_day",
    inColumn: "race_id", ids: raceIds, orderBy: ["race_id", "stage_number"], // PK → stabil paginering (#2375)
  });
  if (schedErr) throw new Error(`race_stage_schedule: ${schedErr.message}`);
  const schedByRace = new Map();
  for (const row of schedRows || []) {
    if (!schedByRace.has(row.race_id)) schedByRace.set(row.race_id, []);
    schedByRace.get(row.race_id).push(row);
  }
  // Binding-vindue (dag-granulært): én rytter pr. in-game løbsdag. Instant-vinduer
  // (raceTimeWindow) fik to samme-dag-løb til ikke at overlappe → dobbeltbooking (#1823).
  // B2 (#4075): monumenter har nu normal game_day og binder via raceBindingWindow som
  // alle andre løb — den afledte pulje-lokale monument-undtagelse (#3114) er fjernet.
  const windowByRace = new Map();
  for (const r of races) {
    windowByRace.set(r.id, raceBindingWindow(schedByRace.get(r.id)));
  }
  // #4201 (late_fill): foerste etapes faktiske starttid. Binding-vinduet ovenfor er
  // in-game-dag-granulaert (raceBindingWindow) og kan derfor IKKE bruges til "N timer
  // foer start" — det tal skal maales paa wall-clock (scheduled_at), som er den tid
  // spilleren selv ser i kalenderen.
  const firstStartByRace = new Map();
  for (const [raceId, rows] of schedByRace) {
    let earliest = null;
    for (const row of rows) {
      const t = row.scheduled_at ? Date.parse(row.scheduled_at) : NaN;
      if (!Number.isFinite(t)) continue;
      if (earliest === null || t < earliest) earliest = t;
    }
    if (earliest !== null) firstStartByRace.set(raceId, earliest);
  }
  // #6006/#6139: "Train now"-laase (I3, #5267), pr. rytter. En rytter der traenede paa en
  // af loebets datoer kan ikke udtages til loebet, og en enhed der allerede har en saadan
  // rytter er frosset (han kan heller ikke fjernes). Kun datoer fra i dag.
  const todayStr = copenhagenDateString(new Date(nowMs));
  const raceDatesByRace = new Map([...schedByRace].map(([raceId, rows]) => [raceId, raceStageDates(rows)]));
  const trainNowLockedByDate = await loadTrainNowLockedRidersByDate({
    supabase, dates: [...raceDatesByRace.values()].flat().filter((date) => date >= todayStr),
  });
  const trainNowLockedByRace = new Map([...raceDatesByRace].map(([raceId, dates]) =>
    [raceId, lockedRidersOnDates(trainNowLockedByDate, dates)]));
  // #9231 (dirigent 6/12): en rytter afregnet paa en af loebets datoer har faaet sin dag gjort
  // op uden loebet og kan aldrig udtages til det. Kun datoer til og med i dag kan vaere afregnet,
  // og kun loeb, sweepen kan fylde (ikke startet og ikke afsluttet; en aflysning er ogsaa completed), skal laese dem.
  // Normalt er der ingen: et kommende loeb har datoer efter i dag. Dagens dato kan derimod
  // afregnes samme dag (typisk om aftenen, naar dagens loeb er lukket; fristen er kl. 02 dagen
  // efter), saa et loeb med etape i dag kan ramme reglen. Ellers kun et forsinket loeb.
  const fillableDates = [...raceDatesByRace].filter(([raceId]) => {
    return raceById.has(raceId) && !frozenRaceIds.has(raceId);
  }).flatMap(([, dates]) => dates);
  const settledByDate = await loadSettledRidersByDate({ supabase, dates: fillableDates, today: todayStr });
  const excludedByRace = new Map([...raceDatesByRace].map(([raceId, dates]) => [raceId,
    new Set([...(trainNowLockedByRace.get(raceId) ?? []), ...settledRidersOnDates(settledByDate, dates)])]));
  // Holdenes nuvaerende raekker i de loeb hvor nogen traenede (kun dem; normalt ingen).
  const trainNowUnitRiders = new Map(); // "race|team" → [rider_id]
  const trainNowRaceIds = [...trainNowLockedByRace].filter(([, ids]) => ids.size).map(([raceId]) => raceId);
  if (trainNowRaceIds.length) {
    const { data: lockRaceRows, error: lockRaceErr } = await selectInChunks({
      supabase, table: "race_entries", columns: "race_id, team_id, rider_id",
      inColumn: "race_id", ids: trainNowRaceIds, orderBy: ["race_id", "rider_id"], // PK (#2375)
    });
    if (lockRaceErr) throw new Error(`race_entries (train now scan): ${lockRaceErr.message}`);
    for (const e of lockRaceRows || []) {
      const key = `${e.race_id}|${e.team_id}`;
      if (!trainNowUnitRiders.has(key)) trainNowUnitRiders.set(key, []);
      trainNowUnitRiders.get(key).push(e.rider_id);
    }
  }

  // 3. Etapeprofiler pr. løb (autopick scorer på dem), sorteret på stage_number.
  const { data: profileRows, error: profileErr } = await selectInChunks({
    supabase, table: "race_stage_profiles",
    columns: ROUTE_MATCH_STAGE_COLUMNS,
    inColumn: "race_id", ids: raceIds, orderBy: ["race_id", "stage_number"], // unik nøgle → stabil paginering (#2375)
  });
  if (profileErr) throw new Error(`race_stage_profiles: ${profileErr.message}`);
  const stagesByRace = new Map();
  for (const row of profileRows || []) {
    if (!stagesByRace.has(row.race_id)) stagesByRace.set(row.race_id, []);
    stagesByRace.get(row.race_id).push(row);
  }
  for (const stages of stagesByRace.values()) stages.sort((a, b) => (a.stage_number || 0) - (b.stage_number || 0));

  // 4. Grupper løb pr. pulje (league_division_id; null = egen standalone-gruppe).
  // Kun løb med brugbart vindue indgår — løb uden vindue kan ikke binde.
  //
  // #5645 (Y4): nøglen er trup-bevidst. Seniorløb bruger præcis dagens nøgle (puljens
  // id eller null), så en ren seniorsæson grupperes bit-identisk. Et ungdomsløb får
  // nøglen "<trup>|<pulje-id>" og møder derfor kun hold hvis pulje FOR TRUPPEN er den
  // samme (trin 5). Ungdomstrupperne i spil afgør om trin 5/8 overhovedet laver noget
  // ekstra — ingen ungdomsløb = ingen ekstra opslag.
  const usableRaces = races.filter((r) => windowByRace.get(r.id));
  const racesByPool = new Map();
  const squadByPoolKey = new Map();
  for (const r of usableRaces) {
    const squad = raceSquadOf(r);
    const key = poolKeyFor(squad, r.league_division_id ?? null);
    if (!racesByPool.has(key)) racesByPool.set(key, []);
    racesByPool.get(key).push(r);
    squadByPoolKey.set(key, squad);
  }
  const youthSquadsInPlay = [...new Set(usableRaces.map(raceSquadOf))].filter((s) => s !== DEFAULT_SQUAD);

  // 5. Egnede hold: ikke test-konto, ikke frosset, INGEN ejer. Grupper pr. pulje.
  //
  // #4217 (ejer-direktiv 25/8): den proaktive sweep må ALDRIG udtage på en spillers vegne.
  // Tre spillere rapporterede 24/8 at deres ryddede trupper blev fyldt igen (#4200), og
  // arongreve/thelamba brugte over en time på planer sweepen overskrev. Ejeren 25/8:
  // "Vil du være sød at lade være med hele tiden at lave nye udtagelser på vegne af
  // spillerne? ... De vil hellere selv udtage." Clear-markeringen (#2599) var det forkerte
  // sted at løse det — den forudsætter at spilleren FØRST rydder og bekræfter, og en enkelt
  // tabt markering giver hele oplevelsen tilbage. Grænsen går ved ejerskab i stedet: har
  // holdet en bruger, rører sweepen det ikke.
  //
  // AI-hold (user_id is null) fyldes fortsat — uden dem starter deres løb tomme.
  // Spillerens EGEN auto-fill-knap er upåvirket: den går gennem selectionAutoFill.js, som
  // kalder assignTeamAcrossRaces direkte og aldrig denne funktion. Assistenten er dermed
  // pull, ikke push (#4201).
  //
  // #4201: `mode` aabner doeren for MANAGER-hold igen, men aldrig paa dagens
  // praemisser. late_fill lader dem med, og LOEBS-gaten nedenfor (trin 9) afgoer
  // resten: kun tomme trupper, kun inden for lateFillHours. opt_in lader kun de
  // hold med der selv har slaaet assistenten til. proactive = uaendret #4217.
  // #5645: ungdomspuljernes kolonner hentes kun når der er ungdomsløb i spil.
  const { data: allTeams, error: teamErr } = await supabase
    .from("teams").select(youthSquadsInPlay.length
      ? "id, is_ai, pending_removal_at, is_test_account, is_frozen, parked_at, league_division_id, u23_league_division_id, junior_league_division_id, user_id"
      : "id, is_ai, pending_removal_at, is_test_account, is_frozen, league_division_id, user_id")
    .or("is_test_account.is.null,is_test_account.eq.false");
  if (teamErr) throw new Error(`teams: ${teamErr.message}`);

  // opt_in: laes spillerens eget valg. Kolonnen kommer med database/2026-09-03-4201-
  // assistant-mode.sql; er den ikke applied endnu, fejler selecten → fail-safe
  // tilbage til proactive i stedet for at gaette at alle har sagt ja.
  let optInTeamIds = null;
  if (mode === ASSISTANT_MODES.OPT_IN) {
    // schema-columns-ok: assistant_autopick_enabled tilfoejes af
    // database/2026-09-03-4201-assistant-mode.sql, som foerst koeres EFTER merge
    // under #2642-rammerne (idempotent + post-verify). schema-snapshot.json er et
    // spejl af prod og opdateres derfor foerst naar migrationen er applied - ikke
    // i denne PR, hvor kolonnen endnu ikke findes i prod.
    const { data: optInRows, error: optInErr } = await supabase
      .from("teams").select("id, assistant_autopick_enabled");
    if (optInErr) {
      mode = DEFAULT_ASSISTANT_MODE;
    } else {
      // Default TRUE: en NULL-raekke (foer backfill) betyder "ikke fravalgt".
      optInTeamIds = new Set((optInRows || [])
        .filter((t) => t.assistant_autopick_enabled !== false).map((t) => t.id));
    }
  }

  const drainingEnabled = await isAiTeamRetireEnabled(supabase);
  const eligibleTeams = (allTeams || []).filter((t) => {
    if (t.is_frozen || (drainingEnabled && t.is_ai && t.pending_removal_at)) return false;
    if (!t.user_id) return true; // AI-hold: uaendret i ALLE tilstande (#2622-bindingen).
    if (mode === ASSISTANT_MODES.LATE_FILL) return true;
    if (mode === ASSISTANT_MODES.OPT_IN) return optInTeamIds?.has(t.id) === true;
    return false; // proactive (#4217): sweepen udtager aldrig paa en spillers vegne.
  });
  const ownerTeamIds = new Set(
    (allTeams || []).filter((t) => t.user_id).map((t) => t.id)
  );
  // #5246: kilden paa de raekker generatoren skriver (race_entries.auto_filled_source).
  // AI-hold er altid ai_generator. Et menneskehold naas kun i late_fill/opt_in (trin 5's
  // filter), og kilden er den EFFEKTIVE tilstand, saa assistentens late-fill kan maales
  // for sig. null = ukendt (burde ikke ske; maalingen taeller det som unknown).
  const humanSource = mode === ASSISTANT_MODES.LATE_FILL
    ? AUTO_FILL_SOURCES.LATE_FILL
    : mode === ASSISTANT_MODES.OPT_IN ? AUTO_FILL_SOURCES.OPT_IN : null;
  const sourceForTeam = (teamId) => (ownerTeamIds.has(teamId) ? humanSource : AUTO_FILL_SOURCES.AI_GENERATOR);
  // #5246: hold der FAKTISK fik mindst een ny raekke skrevet i denne koersel
  // (race_entry_generator_runs.teams_filled). `teams` nedenfor er alle behandlede hold.
  const teamsWrittenIds = new Set();
  const teamsByPool = new Map();
  const addTeamToPool = (key, t) => {
    if (!teamsByPool.has(key)) teamsByPool.set(key, []);
    teamsByPool.get(key).push(t);
  };
  // #5645: hvert hold har én pulje pr. trup. Senior: uændret (null = standalone-gruppen).
  // Ungdom: kun hvis holdet HAR en pulje for truppen — null = ikke i noget ungdomsfelt.
  const youthTeamIdsBySquad = new Map(youthSquadsInPlay.map((s) => [s, []]));
  // #5944: en trup sat til "Train only" udtages aldrig af assistenten.
  const trainOnlyKeys = youthSquadsInPlay.length ? await loadOptedOutKeys(supabase) : new Set();
  for (const t of eligibleTeams) {
    addTeamToPool(t.league_division_id ?? null, t);
    // #8931: et parkeret hold har ingen ungdomsplads, heller ikke hvis en gammel
    // gruppe-FK hænger ved (parkering ryddede før kun seniordivisionen). Uden dette
    // late-fyldte sweepen parkerede hold ind i ungdomsløb, de aldrig skulle køre.
    if (t.parked_at != null) continue;
    for (const squad of youthSquadsInPlay) {
      const poolId = teamPoolIdForSquad(t, squad);
      if (poolId == null || trainOnlyKeys.has(optOutKey(t.id, squad))) continue;
      addTeamToPool(poolKeyFor(squad, poolId), t);
      youthTeamIdsBySquad.get(squad).push(t.id);
    }
  }

  // 6. Manuelle entries: (race,team) hvor manageren selv har udtaget — generér ALDRIG der.
  // Vi gemmer også rytter-id'erne, så manuelle løb forbruger rytterens tid og et
  // overlappende auto-løb ikke dobbeltbooker samme rytter (binding-bevidsthed).
  // Kun MANUELLE entries (is_auto_filled=false) — langt færre rækker end alle entries,
  // så vi undgår at hente ~200k auto-rækker bare for at finde de manuelle.
  const { data: manualRows, error: entryErr } = await selectInChunks({
    supabase, table: "race_entries", columns: "race_id, team_id, rider_id, race_role",
    inColumn: "race_id", ids: raceIds, orderBy: ["race_id", "rider_id"], // PK → stabil paginering (#2375)
    extra: (q) => q.eq("is_auto_filled", false),
  });
  if (entryErr) throw new Error(`race_entries (manual scan): ${entryErr.message}`);
  const manualByRaceTeam = new Set();
  const manualRidersByRaceTeam = new Map(); // "race|team" → [rider_id]
  // #2375 hotfix 2 (CYCLINGZONE-2D): manager-satte special-roller (captain/sprint_captain/
  // hunter) ejer uq_race_entries_*-slottet for (race, hold). Skrivelaget må ALDRIG give en
  // auto-række samme special-rolle — manager-valget vinder altid, og manuelle rækker røres
  // aldrig. topUp-neutraliseringen (staging) dækker normalstien; dette er den hårde garanti.
  const manualSpecialByRaceTeam = new Map(); // "race|team" → Set(special-roller taget af manager)
  for (const e of manualRows || []) {
    const key = `${e.race_id}|${e.team_id}`;
    manualByRaceTeam.add(key);
    if (!manualRidersByRaceTeam.has(key)) manualRidersByRaceTeam.set(key, []);
    manualRidersByRaceTeam.get(key).push(e.rider_id);
    if (SPECIAL_ROLES.has(e.race_role)) {
      if (!manualSpecialByRaceTeam.has(key)) manualSpecialByRaceTeam.set(key, new Set());
      manualSpecialByRaceTeam.get(key).add(e.race_role);
    }
  }
  // Igangværende løbs entries (alle roller) → binding-lås. Kun de få startede løb.
  const startedRidersByRaceTeam = new Map(); // "race|team" → [rider_id]
  if (startedRaceIds.size) {
    const { data: startedRows, error: sErr } = await selectInChunks({
      supabase, table: "race_entries", columns: "race_id, team_id, rider_id",
      inColumn: "race_id", ids: [...startedRaceIds], orderBy: ["race_id", "rider_id"], // PK (#2375)
    });
    if (sErr) throw new Error(`race_entries (started lock): ${sErr.message}`);
    for (const e of startedRows || []) {
      const key = `${e.race_id}|${e.team_id}`;
      if (!startedRidersByRaceTeam.has(key)) startedRidersByRaceTeam.set(key, []);
      startedRidersByRaceTeam.get(key).push(e.rider_id);
    }
  }

  // 7. Afmeldinger pr. løb (race_withdrawals) — batched.
  const { data: wRows, error: wErr } = await selectInChunks({
    supabase, table: "race_withdrawals", columns: "race_id, team_id",
    inColumn: "race_id", ids: raceIds, orderBy: ["race_id", "team_id"], // PK → stabil paginering (#2375)
  });
  if (wErr) throw new Error(`race_withdrawals: ${wErr.message}`);
  const withdrawnByRace = new Map();
  for (const w of wRows || []) {
    if (!withdrawnByRace.has(w.race_id)) withdrawnByRace.set(w.race_id, new Set());
    withdrawnByRace.get(w.race_id).add(w.team_id);
  }

  // 7b. #2599: eksplicitte "ryd"-markeringer (race_entry_clears). Semantikken er skrevet
  // ét sted: backend/lib/raceEntryClears.js — læs den FØR du ændrer her. Løbs-tidens
  // autofyld (raceRunner.fillMissingTeamEntries) håndhæver den samme regel via
  // loadClearedTeamIds; de to stier skal blive ved med at være enige (#4200).
  // Spilleren har trykket
  // "Ryd dag"/"Ryd alt" og bekræftet — generatoren må ALDRIG fylde den (race,team)-enhed
  // ud igen, mirror afmeldings-mønsteret ovenfor, men pr. (race,team) i stedet for globalt
  // pr. race (holdet deltager stadig, kun auto-udtagelsen er sat på pause). En efterfølgende
  // manuel udtagelse ELLER et spiller-initieret auto-fill sletter markeringen igen
  // (raceSelection.js / /races/distribution/regenerate) — først da må vi fylde ud igen.
  // Rod-årsag for #2599's "manuelt ryddede trupper kommer tilbage": FØR denne markering
  // fandtes var et tomt race_entries-sæt umuligt at skelne fra "aldrig rørt".
  const { data: clearRows, error: clearErr } = await selectInChunks({
    supabase, table: "race_entry_clears", columns: "race_id, team_id",
    inColumn: "race_id", ids: raceIds, orderBy: ["race_id", "team_id"], // PK → stabil paginering
  });
  if (clearErr) throw new Error(`race_entry_clears: ${clearErr.message}`);
  const clearedRaceTeamKeys = new Set((clearRows || []).map((c) => `${c.race_id}|${c.team_id}`));

  // 7c. #4201 (kun late_fill): naere loeb + hvad der ALLEREDE staar i dem.
  //
  // "Naer" maales paa foerste etapes scheduled_at, ikke paa binding-vinduet (§1b i
  // docs/ASSISTANT_RULES.md). Kun for naere loeb — og for de loeb hvis binding-vindue
  // OVERLAPPER et naert loeb — skal vi kende holdets eksisterende raekker: de laases,
  // saa en tom trup i naboloebet ikke faar en rytter der allerede koerer et andet loeb
  // samme in-game-dag (samme fejlklasse som #1823/#3113).
  //
  // Manager-hold i late_fill roeres KUN naar enheden er HELT tom (hverken manuelle
  // eller auto-raekker). Spillerens egen "Auto-udfyld"-knap skriver ogsaa
  // is_auto_filled=true (selectionAutoFill.js), saa "tom" maa ikke defineres som
  // "ingen manuelle" — ellers ville sweepen diffe spillerens egne bestilte picks.
  const nearRaceIds = new Set();
  const entriesByRaceTeam = new Map(); // "race|team" → [rider_id]
  if (mode === ASSISTANT_MODES.LATE_FILL) {
    const horizonMs = lateFillHours * 60 * 60 * 1000;
    for (const r of races) {
      const start = firstStartByRace.get(r.id);
      if (start === undefined) continue; // uden starttid kan naerhed ikke afgoeres.
      if (start - nowMs <= horizonMs) nearRaceIds.add(r.id);
    }
    const bindingRelevantRaceIds = new Set(nearRaceIds);
    for (const r of races) {
      if (bindingRelevantRaceIds.has(r.id)) continue;
      const w = windowByRace.get(r.id);
      if (!w) continue;
      for (const nearId of nearRaceIds) {
        const nw = windowByRace.get(nearId);
        if (nw && windowsOverlap(w, nw)) { bindingRelevantRaceIds.add(r.id); break; }
      }
    }
    if (bindingRelevantRaceIds.size) {
      const { data: nearEntryRows, error: nearErr } = await selectInChunks({
        supabase, table: "race_entries", columns: "race_id, team_id, rider_id",
        inColumn: "race_id", ids: [...bindingRelevantRaceIds], orderBy: ["race_id", "rider_id"], // PK (#2375)
      });
      if (nearErr) throw new Error(`race_entries (late-fill scan): ${nearErr.message}`);
      for (const e of nearEntryRows || []) {
        const key = `${e.race_id}|${e.team_id}`;
        if (!entriesByRaceTeam.has(key)) entriesByRaceTeam.set(key, []);
        entriesByRaceTeam.get(key).push(e.rider_id);
      }
    }
  }

  // 8. Ryttere + abilities + fatigue for alle egnede hold (på tværs af puljer).
  const eligibleTeamIds = eligibleTeams.map((t) => t.id);
  const ridersByTeam = new Map();
  // #5645: ungdomsryttere pr. "<trup>|<hold>". Seniorer bliver i ridersByTeam (uændret).
  const youthRidersBySquadTeam = new Map();
  if (eligibleTeamIds.length) {
    const { data: seniorRiders, error: riderErr } = await selectInChunks({
      supabase, table: "riders", columns: "id, team_id", inColumn: "team_id",
      // Rod B: ét delt eligibility-filter (ikke-akademi + ikke-pensioneret). Tidligere
      // manglede is_academy her → akademiryttere blev auto-valgt (#1742/#1800).
      // orderBy id (PK): DENNE fetch var #2375-synderen — en 200-holds-chunk er langt
      // over 1000 rytter-rækker (flere sider), og uden ORDER BY kunne samme rytter
      // dubleres mellem sider → autopick valgte ham to gange → PK-crash i prod 12/7.
      ids: eligibleTeamIds, orderBy: ["id"], extra: (q) => applyRiderEligibilityFilter(q),
    });
    if (riderErr) throw new Error(`riders: ${riderErr.message}`);
    // #5645: ungdomstruppernes ryttere — kun for trupper med løb i spil og kun for hold
    // med en pulje for truppen. #6964 (ejer 20/10): alder afgør ungdomsløb — seasonNumber
    // slår aldersgaten i applyRiderEligibilityFilter til (for gammel = aldrig kandidat).
    const youthRiders = [];
    const seasonNumber = youthSquadsInPlay.length ? await loadSeasonNumber({ supabase, seasonId }) : undefined;
    for (const squad of youthSquadsInPlay) {
      const teamIds = youthTeamIdsBySquad.get(squad) || [];
      if (!teamIds.length) continue;
      const { data: squadRiders, error: sqErr } = await selectInChunks({
        supabase, table: "riders", columns: "id, team_id",
        inColumn: "team_id", ids: teamIds, orderBy: ["id"],
        extra: (q) => applyRiderEligibilityFilter(q, { squad, seasonNumber }),
      });
      if (sqErr) throw new Error(`riders (${squad}): ${sqErr.message}`);
      for (const r of squadRiders || []) youthRiders.push({ ...r, youthSquad: squad });
    }
    const riders = [...(seniorRiders || []), ...youthRiders];
    const riderIds = riders.map((r) => r.id);

    const abilityByRider = new Map();
    if (riderIds.length) {
      const { data: abilities, error: aErr } = await selectInChunks({
        supabase, table: "rider_derived_abilities",
        columns: ["rider_id", ...ABILITY_KEYS].join(", "), inColumn: "rider_id", ids: riderIds,
        orderBy: ["rider_id"], // PK → stabil paginering (#2375)
      });
      if (aErr) throw new Error(`rider_derived_abilities: ${aErr.message}`);
      for (const a of abilities || []) abilityByRider.set(a.rider_id, a);
    }

    // Fatigue: degradér til tom map ved fejl (mirror raceRunner).
    let fatigueByRider = new Map();
    if (riderIds.length) {
      const { data: conditions, error: condErr } = await selectInChunks({
        supabase, table: "rider_condition", columns: "rider_id, fatigue",
        inColumn: "rider_id", ids: riderIds, orderBy: ["rider_id"], // PK → stabil paginering (#2375)
      });
      if (!condErr) fatigueByRider = new Map((conditions || []).map((c) => [c.rider_id, c.fatigue]));
    }

    // #2637 (Discord-bug, opfølgning på #2599): skadede ryttere (injured_until >= i dag)
    // må ALDRIG auto-udtages — hverken af den proaktive sweep her eller af manuel
    // "auto-fill" (regenerate-endpointet, api.js). Spec 6.5 (#1306) lukkede allerede dette
    // hul for raceRunner.fillMissingTeamEntries (race-tids-autofyld); denne sweep manglede
    // den samme guard, så en rytter kunne blive skadet EFTER at være auto-udtaget til en
    // etapeløbs-trup, og ingen efterfølgende sweep-kørsel fjernede ham igen. Nu udelukkes
    // skadede ryttere fra kandidat-poolen HVER kørsel — er han allerede en auto-række,
    // forsvinder han fra `desired` og bliver diff'et ud (toDelete) af applyUnitDiff.
    let injuredIds = new Set();
    if (riderIds.length) {
      const { data: injured, error: injErr } = await selectInChunks({
        supabase, table: "rider_condition", columns: "rider_id, injured_until",
        inColumn: "rider_id", ids: riderIds, orderBy: ["rider_id"],
        // #3896: kanonisk skades-filter (riderEligibility.applyInjuredFilter).
        extra: (q) => applyInjuredFilter(q, todayStr),
      });
      if (injErr) throw new Error(`rider_condition (injured): ${injErr.message}`);
      injuredIds = new Set((injured || []).map((r) => r.rider_id));
    }

    const leavingIds = await loadLeavingRiderIds8153(supabase); // #8153: bestilt frigivelse -> aldrig kandidat (slukket = tomt)
    for (const r of riders) {
      if (leavingIds.has(r.id)) continue;
      const abRow = abilityByRider.get(r.id);
      if (!abRow) continue; // rytter uden abilities kan ikke scores → spring over (mirror raceRunner).
      if (injuredIds.has(r.id)) continue; // #2637: skadet → aldrig kandidat til auto-udtagelse.
      const target = r.youthSquad ? youthRidersBySquadTeam : ridersByTeam;
      const key = r.youthSquad ? `${r.youthSquad}|${r.team_id}` : r.team_id;
      if (!target.has(key)) target.set(key, []);
      target.get(key).push({ rider_id: r.id, abilities: abRow, fatigue: fatigueByRider.get(r.id) });
    }
  }
  // #5645: kandidat-ryttere for (hold, trup). Senior = ridersByTeam, præcis som før.
  const ridersFor = (teamId, squad) => (squad === DEFAULT_SQUAD
    ? ridersByTeam.get(teamId)
    : youthRidersBySquadTeam.get(`${squad}|${teamId}`)) || [];

  // #5860: the DB binds rider identity, not current ownership/pool/squad.
  // One canonical binding_span per entry avoids loading every occupied day.
  // Recorded participation
  // survives completed races and entry deletion. Both reads are season-scoped.
  const candidateIds = [...new Set([...ridersByTeam.values(), ...youthRidersBySquadTeam.values()]
    .flat().map((r) => r.rider_id))];
  const targetWindows = usableRaces.filter((r) => !frozenRaceIds.has(r.id)).map((r) => windowByRace.get(r.id));
  const firstTargetDay = Math.min(...targetWindows.map((w) => w.start));
  const lastTargetDay = Math.max(...targetWindows.map((w) => w.end));
  const bindingRows = [];
  for (const table of ["race_entries", "race_day_participation"]) {
    const { data, error } = await selectInChunks({
      supabase, table, columns: table === "race_entries"
        ? "race_id, rider_id, team_id, binding_span, races!inner(season_id)" : "race_id, rider_id, game_day",
      inColumn: "rider_id", ids: targetWindows.length ? candidateIds : [],
      orderBy: table === "race_entries" ? ["race_id", "rider_id"] : ["rider_id", "game_day"],
      extra: (q) => table === "race_entries"
        ? q.eq("races.season_id", seasonId).not("binding_span", "is", null)
        : q.eq("season_id", seasonId).gte("game_day", firstTargetDay).lte("game_day", lastTargetDay),
    });
    if (error) throw new Error(`${table} (generator bindings): ${error.message}`);
    bindingRows.push(data || []);
  }
  const canonicalBindings = indexGeneratorBindings(bindingRows[0], bindingRows[1]);
  // CYCLINGZONE-32 (prod 10/12 + 13/12): sweepets laesninger er ikke eet oejebliksbillede.
  // `races` laeses foerst, deltagelsen her 10-40 sekunder senere. Koerer et loeb sin foerste
  // etape i mellemtiden, staar det som ustartet (stages_completed 0) i vores billede, mens
  // dets ryttere allerede har en koert loebsdag. Deltagelsen laaste dem saa ude af deres
  // EGET loeb, sweepet troede holdet ikke kunne stille op og gav rytterne til et andet loeb
  // i samme vindue. En koert loebsdag ER beviset for at loebet er i gang: behandl det som
  // startet (frosset, springes over). Dets raekker binder rytterne via canonicalBindings,
  // fordi loebet saa ikke laengere er blandt holdets loeb der planlaegges om.
  for (const row of bindingRows[1]) {
    if (raceById.has(row.race_id)) { startedRaceIds.add(row.race_id); frozenRaceIds.add(row.race_id); } // #9283: startet = frosset
  }

  // 8b. S3: load holdstrategier for egnede hold. rosterByTeam = holdets ryttere (til
  // stale-filter). Hold uden strategi-row/regler → null → uændret generator-adfærd.
  const rosterByTeam = new Map();
  for (const [teamId, list] of ridersByTeam) rosterByTeam.set(teamId, new Set(list.map((r) => r.rider_id)));
  const strategyByTeam = await loadStrategiesForTeams({
    supabase, teamIds: eligibleTeamIds, rosterByTeam, selectInChunks,
  });

  // 9. Pr. pulje, pr. hold: byg holdets løb-liste (vindue + ikke-afmeldt + ikke-manuel),
  // kald kernen, og stage de idempotente skrivninger.
  const staged = []; // { race_id, team_id, picks }
  // #4759: (race,team)-enheder der er kandidater til "assistenten udtog dit
  // hold"-notifikationen — kun menneske-hold, og kun når enheden var HELT tom
  // (hverken manuel eller tidligere auto-række) FØR denne kørsel. Populeres i
  // trin 10a (nedenfor); proactive når aldrig hertil for et menneske-hold
  // (eligibleTeams-filtret i trin 5 udelukker dem allerede der).
  const assistantNotifyCandidates = new Map(); // "race|team" → { raceId, teamId }
  const writtenNotifyUnitKeys = new Set(); // "race|team" der rent faktisk blev skrevet
  // Top-up-løb (delvis manuel trup): den manuelle trup ejer ALLEREDE special-rollerne
  // (validering kræver en kaptajn ved ≥1 rytter). Auto-fyldet må derfor IKKE udpege en
  // anden kaptajn/sprint-kaptajn → ellers dobbelt special-rolle pr. (race,team). De
  // top-fyldte ryttere skrives som "helper".
  const topUpKeys = new Set(); // "race|team"
  let skipped = 0;
  // #5645 (spec-risiko 7): holdets manuelle og igangværende entries i ANDRE trupper binder
  // stadig rytterens løbsdag (1 rytter = 1 løb pr. løbsdag, på tværs af trupper). Bygges
  // kun når der er ungdomsløb i spil; en ren seniorsæson har én pulje pr. hold og ingen
  // ekstra låse (bit-identisk).
  const crossSquadLocksByTeam = new Map(); // teamId → [{ squad, window, riderIds }]
  if (youthSquadsInPlay.length) {
    const unitKeys = new Set([...manualRidersByRaceTeam.keys(), ...startedRidersByRaceTeam.keys()]);
    for (const key of unitKeys) {
      const [raceId, teamId] = key.split("|");
      const race = raceById.get(raceId);
      const window = windowByRace.get(raceId);
      if (!race || !window || withdrawnByRace.get(raceId)?.has(teamId)) continue;
      const riderIds = [...new Set([...(manualRidersByRaceTeam.get(key) || []), ...(startedRidersByRaceTeam.get(key) || [])])];
      if (!riderIds.length) continue;
      if (!crossSquadLocksByTeam.has(teamId)) crossSquadLocksByTeam.set(teamId, []);
      crossSquadLocksByTeam.get(teamId).push({ squad: raceSquadOf(race), window, riderIds });
    }
  }
  for (const [poolKey, poolRaces] of racesByPool) {
    const poolTeams = teamsByPool.get(poolKey) || [];
    const poolSquad = squadByPoolKey.get(poolKey) ?? DEFAULT_SQUAD;
    for (const team of poolTeams) {
      const teamRaces = [];
      const lockedWindows = []; // manuelle løb: forbruger rytter-tid uden at vi genererer.
      for (const lock of crossSquadLocksByTeam.get(team.id) || []) {
        if (lock.squad !== poolSquad) lockedWindows.push({ window: lock.window, riderIds: lock.riderIds });
      }
      for (const race of poolRaces) {
        const window = windowByRace.get(race.id);
        if (!window) continue; // dækket af usableRaces, men defensivt.
        const key = `${race.id}|${team.id}`;
        const isWithdrawn = withdrawnByRace.get(race.id)?.has(team.id);
        const hasManual = manualByRaceTeam.has(key);
        const isStarted = startedRaceIds.has(race.id);
        const isFrozen = frozenRaceIds.has(race.id); // #9283: startet, afsluttet eller aflyst
        const sizeRule = selectionSizeForRace(race);
        const manualRiders = manualRidersByRaceTeam.get(key) || [];
        const fullManual = hasManual && manualRiders.length >= sizeRule.max;
        // #2599: spilleren har eksplicit ryddet (og bekræftet) denne (race,team)-enhed —
        // gælder KUN så længe der ikke er manuelle rækker igen (en efterfølgende manuel
        // udtagelse sletter markeringen, se raceSelection.js, men hasManual vinder alligevel
        // defensivt hvis sletningen skulle fejle/forsinkes).
        const isCleared = !hasManual && clearedRaceTeamKeys.has(key);
        // #4201 (late_fill): et manager-hold er kun med naar loebet starter inden for
        // horisonten OG enheden er helt tom. "Ryd dag"/"Ryd alt" (isCleared ovenfor)
        // vinder fortsat ubetinget — ogsaa inden for horisonten; markeringen er
        // spillerens eksplicitte "nej" og har aldrig en udloebsdato (gate 3, §7).
        const existingUnitRiders = entriesByRaceTeam.get(key) || [];
        // #6006/#6139: enheden er frosset naar en af dens ryttere traenede paa loebets dato.
        const trainNowRiders = trainNowUnitRiders.get(key) || [];
        const isTrainNowLocked = trainNowRiders.some((rid) => trainNowLockedByRace.get(race.id)?.has(rid));
        const lateFillBlocked = mode === ASSISTANT_MODES.LATE_FILL
          && ownerTeamIds.has(team.id)
          && (!nearRaceIds.has(race.id) || existingUnitRiders.length > 0);
        // Afmeldt, frosset, ryddet, eller FULD manuel trup → spring over (lås rytter-tid).
        if (isWithdrawn || fullManual || isFrozen || isCleared || lateFillBlocked || isTrainNowLocked) {
          skipped += 1;
          // #3119-opfølgning (CYCLINGZONE-44, prod 5/8): en FULD manuel trup skal stadig
          // PRUNES. Enheden genererer ingen picks, men dens forældede is_auto_filled=true-
          // rækker fra en tidligere kørsel overlevede før for evigt, fordi enheden aldrig
          // nåede `staged` — og de blev heller ikke låst nedenfor (kun `manualRiders` låses).
          // Dobbelt skade: (a) truppen står med max+N ryttere i et løb med hård
          // selection-cap, (b) den residuale rytter regnes som FRI af assignTeamAcrossRaces
          // og bliver udtaget til et tidsoverlappende søsterløb → binding-invariant-brud.
          // Prod 5/8: Team Fakta havde 6 manuelle + 1 residual auto (Marcos S. Ortega) i
          // O Gran Camiño Menor (Class2, max 6, game_day 10-13) og fik ham derfor OGSÅ som
          // kaptajn i Settimana di Coppi e Bartali Minore (game_day 11-14).
          // Samme klasse som #3113's "enhed med NUL picks skal stadig stages" — tredje variant.
          // Kun fullManual prunes: et AFMELDT løbs entries bevares bevidst (#1823, gen-
          // tilmelding giver samme trup), et IGANGVÆRENDE løbs felt er frosset (#1825), og
          // en RYDDET enhed (#2599) er uden for dette fixs scope.
          // #4201: en late_fill-blokeret enhed maa ALDRIG stages med tomme picks —
          // det ville diffe spillerens egne raekker vaek (hans auto-udfyld skriver
          // ogsaa is_auto_filled=true). Sweepen skriver kun ind i tomme enheder.
          if (fullManual && !isWithdrawn && !isFrozen && !isCleared && !lateFillBlocked && !isTrainNowLocked) {
            staged.push({ race_id: race.id, team_id: team.id, picks: [] });
          }
          // Manuelt ELLER igangværende løb låser sine ryttere i sit vindue (afmeldte/ryddede gør ikke).
          // #3113: de to tilfælde er IKKE gensidigt udelukkende — et igangværende løb kan sagtens
          // have en DELVIS manuel trup. Den gamle `else if` lod da hasManual-grenen vinde og låste
          // KUN de manuelle ryttere, så løbets auto-fyldte stod som "frie" og blev genudtaget til
          // et overlappende søsterløb i næste kørsel. Præcis prod-bruddet 27/7 (Team Brutaliste:
          // Hauts Plateaux var startet med 1 manuel + 4 auto → de 4 kørte OGSÅ Tour de Malaisie
          // på game_day 0-1). Lås derfor UNIONEN.
          // #3122 (Rod A, #1823): et AFMELDT løb låser ALDRIG — holdet stiller ikke op, så dets
          // udtagne ryttere er frie til det overlappende løb. Entries bevares kun så en gen-
          // tilmelding giver samme trup. Samme semantik som loadTeamBindingContext og
          // /races/distribution/regenerate; sweep'en var den ene kaldevej der stadig låste.
          if (!isWithdrawn && !releasedRaceIds.has(race.id)) {
            const lockedRiderIds = new Set();
            if (hasManual) for (const rid of manualRiders) lockedRiderIds.add(rid);
            if (isStarted) for (const rid of startedRidersByRaceTeam.get(key) || []) lockedRiderIds.add(rid);
            // #4201: en sprunget late_fill-enhed laaser HELE sin trup (manuel OG auto) —
            // ellers regnes spillerens egne ryttere som frie og bliver udtaget til et
            // overlappende naboloeb → dobbeltbooking (samme klasse som #3113).
            if (lateFillBlocked) for (const rid of existingUnitRiders) lockedRiderIds.add(rid);
            // #6006: en Train now-laast enhed er frosset; dens ryttere er bundet i vinduet.
            if (isTrainNowLocked) for (const rid of trainNowRiders) lockedRiderIds.add(rid);
            if (lockedRiderIds.size) lockedWindows.push({ window, riderIds: [...lockedRiderIds] });
          }
          continue;
        }
        // Delvis manuel trup (ejer 28/6): TOP-FYLD gabet — lås de manuelle rytteres tid (så de
        // ikke genbruges i et overlappende løb) og generér KUN de resterende pladser. De manuelle
        // entries (is_auto_filled=false) bevares; top-up er is_auto_filled=true.
        if (hasManual) { lockedWindows.push({ window, riderIds: manualRiders }); topUpKeys.add(key); }
        teamRaces.push({
          race_id: race.id, window,
          stages: stagesByRace.get(race.id) || [],
          sizeRule: { min: Math.max(0, sizeRule.min - manualRiders.length), max: sizeRule.max - manualRiders.length },
          floor: Math.max(0, MIN_RACE_ENTRIES - manualRiders.length), // #7339: manuelle ryttere tæller mod gulvet
          manualRiderIds: manualRiders, // #7339 (12/11): løbets egne manuelle ryttere er ikke overlap
          excludedRiderIds: excludedByRace.get(race.id), // #6139 + #9231
        });
      }
      lockedWindows.push(...generatorBindingLocks({
        bindings: canonicalBindings, riderIds: ridersFor(team.id, poolSquad).map((r) => r.rider_id),
        teamId: team.id, regeneratingRaceIds: new Set(teamRaces.map((r) => r.race_id)),
      }));
      const assignment = assignTeamAcrossRaces({
        riders: ridersFor(team.id, poolSquad), races: teamRaces, lockedWindows,
        strategy: strategyByTeam.get(team.id) ?? null, dropBelowFloor: true, // #7339 B
      });
      for (const [race_id, picks] of Object.entries(assignment)) {
        // #3113: en enhed med NUL picks skal STADIG stages. Tidligere sprang vi den over,
        // så enhedens forældede auto-rækker fra en tidligere kørsel aldrig blev diffet væk:
        // rytteren stod fortsat i løb A i databasen, mens denne kørsels tildeling regnede
        // ham som fri og gav ham det overlappende løb B (prod 27/7, Aquila–L3gatus: Tour du
        // Danube stod tilbage med præcis ÉN residual-entry). applyUnitDiff med tomt `desired`
        // sletter kun is_auto_filled=true-rækker — manuelle entries røres aldrig.
        // Top-up: neutralisér roller til "helper" (manuel trup ejer kaptajn/sprint-kaptajn).
        const finalPicks = topUpKeys.has(`${race_id}|${team.id}`)
          ? picks.map((p) => ({ ...p, race_role: "helper" }))
          : picks;
        staged.push({ race_id, team_id: team.id, picks: finalPicks });
      }
    }
  }

  // 10. Idempotente, DIFF-baserede skrivninger (kun hvis !dryRun) — #2375-hotfix 12/7.
  // PK er (race_id, rider_id) UDEN team_id. Den gamle wholesale delete(team-scoped)+insert
  // kunne (a) crashe på race_entries_pkey når batchen indeholdt en dublet-rytter eller en
  // residual (race,rytter)-række under et ANDET hold (ghost) overlevede den team-scopede
  // delete, og (b) efterlade et løb TØMT for holdets entries når insert fejlede EFTER
  // delete (prod: Grand Prix du Saint-Laurent, hold 34ea9bcb). Nu pr. (race,team)-enhed:
  //   1) vacate: eksisterende auto-rækker der mister en special-rolle → helper (frigør
  //      uq_race_entries_*-slottet FØR den nye holder skrives — CYCLINGZONE-2D),
  //   2) upsert KUN manglende ryttere (ignoreDuplicates → PK-kollision kan aldrig vælte),
  //   3) slet KUN forældede ryttere, 4) promotér KUN rolle-ændrede — insert FØR delete,
  //   så en fejl aldrig efterlader løbet tommere end før. Per-enhed try/catch: én enheds
  //   fejl aborterer ikke resten (heal-sweep-mønsteret). Manuelle (is_auto_filled=false)
  //   er aldrig i delete-/update-filtrene, ignoreDuplicates opdaterer aldrig en
  //   eksisterende række, og manager-satte special-roller demoterer auto-ønsket til
  //   helper — manuelle entries kan strukturelt ikke røres, manager-valget vinder altid.
  let generated = 0;
  let inserted = 0;
  let removed = 0;
  let roleUpdated = 0;
  let failedUnits = 0;
  let replannedUnits = 0; // CYCLINGZONE-32: enheder planlagt om efter en afvist optaget rytter
  const errors = [];
  // #4163: batch-RPC'en kan afvises fordi no_rider_double_booking ikke er deferrable
  // (skema-drift, ikke en dobbeltbooking). Det er en SYSTEMISK tilstand — hvert hold
  // rammer den, hver enhed falder tilbage i insert-før-delete-dødvandet — så den skal
  // rapporteres ÉN gang og som det FØRSTE i errors, ikke drukne bag fem generiske
  // enheds-fejl der peger på den forkerte diagnose.
  let constraintNotDeferrable = false;

  // Eksisterende auto-rækker for de berørte løb (kun live-kørsel) → diff-grundlag.
  const existingByUnit = new Map(); // "race|team" → Map(rider_id → race_role)
  if (!dryRun && staged.length) {
    const stagedRaceIds = [...new Set(staged.map((s) => s.race_id))];
    const { data: autoRows, error: autoErr } = await selectInChunks({
      supabase, table: "race_entries", columns: "race_id, team_id, rider_id, race_role",
      inColumn: "race_id", ids: stagedRaceIds, orderBy: ["race_id", "rider_id"], // PK (#2375)
      extra: (q) => q.eq("is_auto_filled", true),
    });
    if (autoErr) throw new Error(`race_entries (auto scan): ${autoErr.message}`);
    for (const e of autoRows || []) {
      const key = `${e.race_id}|${e.team_id}`;
      if (!existingByUnit.has(key)) existingByUnit.set(key, new Map());
      existingByUnit.get(key).set(e.rider_id, e.race_role);
    }
  }

  // #3934: REN diff-beregning for ÉN (race,team)-enhed — delt mellem batch-RPC-vejen
  // (payload-bygning nedenfor) og per-enheds-vejen (applyUnitDiff), så de to veje
  // strukturelt ikke kan divergere i HVAD der skal skrives, kun i HVORDAN.
  // Vacate-semantik (CYCLINGZONE-2D-klassen, se applyUnitDiff): en eksisterende
  // auto-række der HOLDER en special-rolle men mister den (rolle-skift ELLER stale)
  // demoteres til helper, så uq_race_entries_*-slottet er frit for den nye holder.
  // Promotions: blivende rækker hvis ønskede rolle afviger fra deres EFFEKTIVE rolle
  // (efter vacate = helper for de vacatede). vacateNetHelper: blivende vacatede hvis
  // ENDELIGE rolle ER helper — de tælles som rolle-opdateret uden yderligere update
  // (batch-RPC'en tæller kun promotions, så JS-laget lægger dette til selv).
  function computeUnitDiff({ desired, existing }) {
    const toInsert = [...desired]
      .filter(([riderId]) => !existing.has(riderId))
      .map(([riderId, role]) => ({ rider_id: riderId, race_role: role }));
    const toDelete = [...existing.keys()].filter((riderId) => !desired.has(riderId));
    const toDeleteSet = new Set(toDelete);
    const toVacate = [...existing]
      .filter(([riderId, role]) =>
        SPECIAL_ROLES.has(role) && (toDeleteSet.has(riderId) || desired.get(riderId) !== role))
      .map(([riderId]) => riderId);
    const vacatedSet = new Set(toVacate);
    const promotions = [...desired]
      .filter(([riderId, role]) => {
        if (!existing.has(riderId)) return false;
        const effective = vacatedSet.has(riderId) ? "helper" : existing.get(riderId);
        return effective !== role;
      })
      .map(([riderId, role]) => ({ rider_id: riderId, race_role: role }));
    const vacateNetHelper = toVacate.filter(
      (riderId) => !toDeleteSet.has(riderId) && desired.get(riderId) === "helper"
    ).length;
    return { toInsert, toDelete, toVacate, promotions, vacateNetHelper };
  }

  // #9504: per-enheds-vejens indsaetning under holdlaasen. RPC'en tjekker ryddet-maerket og
  // frysningen i samme transaktion som skrivningen. Kan RPC'en ikke bruges (findes ikke endnu,
  // eller #4163: constrainten er ikke deferrable), fejler indsaetningen: en direkte skrivning
  // kunne lande efter en rydning, der committede mellem et maerketjek og skrivningen.
  // Alle andre RPC-fejl returneres ogsaa til kalderen; intet omgaar laasen.
  // Returnerer { error } som en direkte skrivning; onCleared kaldes, naar loebet er ryddet.
  async function insertUnitUnderTeamLock({ raceId, teamId, payload, onCleared }) {
    if (typeof supabase.rpc !== "function") return { error: teamLockUnavailableError(null) };
    let res;
    try {
      res = await supabase.rpc("apply_race_entry_unit_batch", {
        p_team_id: teamId,
        p_units: [{
          race_id: raceId, vacate: [], deletes: [], promotions: [],
          inserts: payload.map((r) => ({
            rider_id: r.rider_id, race_role: r.race_role,
            ...(r.auto_filled_source !== undefined ? { auto_filled_source: r.auto_filled_source } : {}),
          })),
        }],
      });
    } catch (thrown) {
      return { error: thrown }; // best-effort: behandles som en {error}-afvisning af kalderen.
    }
    const error = res?.error ?? null;
    if (isMissingUnitBatchRpc(error) || isConstraintNotDeferrable(error)) return { error: teamLockUnavailableError(error) };
    if (error) return { error };
    const skippedCleared = res?.data?.skipped_cleared;
    if (Array.isArray(skippedCleared) && skippedCleared.includes(raceId)) onCleared();
    return { error: null };
  }

  // Anvend diff'et (vacate → insert → delete → promote) for ÉN (race,team)-enhed mod
  // det givne desired/existing-rollekort. Ekstraheret (#2436) så retry'en efter en
  // uq_race_entries_*-kollision kan kalde PRÆCIS samme skrivelogik igen med et frisk
  // billede, uden kodeduplikering. Fra #3934 er dette FALLBACK-vejen (batch-RPC'en
  // nedenfor er primær) — men stadig eneste vej for retry-grenene #2436/#3482.
  async function applyUnitDiff({ raceId, teamId, desired, existing }) {
    const { toInsert: diffInsert, toDelete, toVacate, promotions } =
      computeUnitDiff({ desired, existing });
    const toDeleteSet = new Set(toDelete);
    const toInsert = diffInsert.map(({ rider_id, race_role }) => ({
      race_id: raceId, rider_id, team_id: teamId, race_role, is_auto_filled: true,
      auto_filled_source: sourceForTeam(teamId), // #5246
    }));

    let unitInserted = 0;
    let unitRemoved = 0;
    let unitRoleUpdated = 0;

    if (toVacate.length) {
      const { error: vacErr } = await supabase
        .from("race_entries").update({ race_role: "helper" })
        .eq("race_id", raceId).eq("team_id", teamId).eq("is_auto_filled", true)
        .in("rider_id", toVacate);
      if (vacErr) throw new Error(`race_entries role vacate: ${vacErr.message}`);
      // Net-rolle-ændringer for blivende ryttere hvis endelige rolle ER helper
      // (promotions dækker resten; stale rækker tælles som removed, ikke role_updated).
      unitRoleUpdated += toVacate.filter(
        (riderId) => !toDeleteSet.has(riderId) && desired.get(riderId) === "helper"
      ).length;
    }

    // Insert før delete (aldrig-tommere-garantien): fejler noget herefter, står løbet
    // aldrig med færre entries end før enheden startede. ignoreDuplicates: en
    // residual (race,rytter)-række under et andet hold (ghost) springes stille over
    // i stedet for at vælte kørslen — næste tick samler den op, når det andet holds
    // stale-delete har fjernet den.
    if (toInsert.length) {
      // #5246: tolerant hvis auto_filled_source ikke findes endnu (deploy-vinduet).
      // #9231 fund 3: dropRejectedRiders — en rytter afregnet efter sweepens laesning tages ud.
      // #9504: indsaetningen gaar gennem apply_race_entry_unit_batch (kun denne enheds inserts),
      // saa ryddet-tjekket sker under holdlaasen, som replace_manager_race_selections ogsaa tager.
      // Et direkte insert kunne lande, efter at manageren havde ryddet og gemt.
      let clearedNow = false;
      const { error: rawInsErr, writtenRows } = await writeRaceEntriesWithSource({
        supabase, rows: toInsert, upsertOptions: { onConflict: "race_id,rider_id", ignoreDuplicates: true },
        dropRejectedRiders: true,
        writeRows: (payload) => insertUnitUnderTeamLock({ raceId, teamId, payload, onCleared: () => { clearedNow = true; } }),
      });
      if (clearedNow) {
        const clearedErr = new Error(`race ${raceId}/team ${teamId} was cleared by the manager during the sweep (#9504)`);
        clearedErr.clearedByManager = true; // applyUnitWithRecovery springer enheden over
        throw clearedErr;
      }
      const insErr = rawInsErr && /sweep_rider_bound/.test(String(rawInsErr.message || ""))
        ? { ...rawInsErr, message: `no_rider_double_booking (sweep_rider_bound): ${rawInsErr.message}` }
        : rawInsErr;
      if (insErr) {
        // #3420: DB-backstoppet (no_rider_double_booking) er den sidste linje hvis
        // sweepets egen kronologiske binding-tildeling (findManualOverlapConflicts/
        // windowsOverlap ovenfor) alligevel skulle overse en konflikt — det ville
        // afsløre en bug i SELVE sweepet, ikke bare en enkelt spillerhandling, så
        // fejlen skal være tydelig i loggen (ikke tavs) uden at maskeres som en
        // generisk Postgres-tekst.
        if (isRiderDayInvariantViolation(insErr)) {
          const dayErr = new Error(
            `race_entries upsert: rider-day invariant (#3420) rejected this unit's insert for race ${raceId}/team ${teamId} — ` +
            `the sweep's own binding assignment missed a double-booking (${insErr.message})`
          );
          dayErr.riderDayInvariant = true; // CYCLINGZONE-32: applyUnitWithRecovery planlaegger enheden om
          throw dayErr;
        }
        throw new Error(`race_entries upsert: ${insErr.message}`);
      }
      unitInserted += writtenRows.length;
    }
    if (toDelete.length) {
      const { error: delErr } = await supabase
        .from("race_entries").delete()
        .eq("race_id", raceId).eq("team_id", teamId).eq("is_auto_filled", true)
        .in("rider_id", toDelete);
      if (delErr) throw new Error(`race_entries delete: ${delErr.message}`);
      unitRemoved += toDelete.length;
    }
    if (promotions.length) {
      // Grupperet pr. mål-rolle → maks få updates pr. enhed. Kører SIDST: alle gamle
      // special-holdere er vacatet og stale rækker slettet, så slottene er frie.
      const byRole = new Map();
      for (const { rider_id: riderId, race_role: role } of promotions) {
        if (!byRole.has(role)) byRole.set(role, []);
        byRole.get(role).push(riderId);
      }
      for (const [role, riderIds] of byRole) {
        const { error: updErr } = await supabase
          .from("race_entries").update({ race_role: role, start_rescue_role: null })
          .eq("race_id", raceId).eq("team_id", teamId).eq("is_auto_filled", true)
          .in("rider_id", riderIds);
        if (updErr) throw new Error(`race_entries role update: ${updErr.message}`);
        unitRoleUpdated += riderIds.length;
      }
    }
    return { inserted: unitInserted, removed: unitRemoved, roleUpdated: unitRoleUpdated };
  }

  // #3482 (CYCLINGZONE-32): en samtidig rytter-sletning gjorde insert-batchen ugyldig.
  // Kun de NYE rækker (desired \ existing) kan bryde rider-FK'en — rækker der allerede
  // STÅR i race_entries har pr. definition en levende rytter (FK'en er ON DELETE CASCADE,
  // så en slettet rytters entries forsvinder med ham). Derfor filtreres UDELUKKENDE
  // insert-siden: hver existing-rytter beholdes i `desired`, så `toDelete` strukturelt
  // ikke kan vokse ift. originalkørslen. Aldrig-tommere-garantien holder — et fejlramt
  // eller tomt eksistens-opslag kan ikke rive en trup ned, kun undlade at fylde den op.
  // Kaldes PRÆCIS ÉN gang pr. enhed, som #2436's retry.
  async function regenerateUnitAfterRiderDeletion({ raceId, teamId, desired, existing }) {
    const candidates = [...desired.keys()].filter((riderId) => !existing.has(riderId));
    if (!candidates.length) {
      // FK-brud uden nye rækker giver ingen mening — ægte bug, bevar signalet.
      throw new Error("race_entries_rider_id_fkey with no new rows to filter");
    }
    const { data: aliveRows, error: aliveErr } = await selectInChunks({
      supabase, table: "riders", columns: "id", inColumn: "id", ids: candidates, orderBy: ["id"],
    });
    if (aliveErr) throw new Error(`riders (existence re-scan): ${aliveErr.message}`);
    const alive = new Set((aliveRows || []).map((r) => r.id));
    const survivors = new Map(
      [...desired].filter(([riderId]) => existing.has(riderId) || alive.has(riderId))
    );
    // Alle ønskede ryttere findes stadig → FK-bruddet skyldtes IKKE en sletning.
    // Så er det en ægte bug (fx et rider_id fra en fremmed sæson) og må ikke slugges.
    if (survivors.size === desired.size) {
      throw new Error("race_entries_rider_id_fkey but every desired rider still exists");
    }
    return applyUnitDiff({ raceId, teamId, desired: survivors, existing });
  }

  // #3906 (CYCLINGZONE-2D, prod 18/8 — Koben Racing): regenerateUnitAfterConcurrentManualSave
  // (nedenfor) kalder assignTeamAcrossRaces med KUN dette ene løb i `races` — den har derfor
  // INGEN hukommelse om holdets ANDRE løb i samme pulje/batch. Rammer uq-kollisionen ét af to
  // tidsoverlappende løb for SAMME hold (fx to instanser af "Famenne-Ardenne" + "Vuelta a
  // Cantabria" i samme pulje, begge Koben-tilmeldt), kan retry'en derfor uvidende vælge en
  // rytter der allerede kører søsterløbet — nøjagtig den dobbeltbooking no_rider_double_booking
  // (#3420) findes for at forhindre, nu fanget som et SENERE insert-forsøg der selv fejler.
  // Byg derfor et komplet locked-windows-billede for enhedens søsterløb, filtreret til dem
  // hvis vindue RENT FAKTISK overlapper dette løbs: (a) holdets allerede COMMITTEDE entries i
  // andre løb (frisk DB-scan, mirror loadTeamBindingContext/raceBinding.js), og (b) holdets
  // andre STAGEDE (beregnet denne kørsel, men endnu ikke skrevet — staged processeres i
  // vindue-rækkefølge, så et senere søsterløb kan mangle fra (a) på retry-tidspunktet)
  // enheder for SAMME hold. Ryttere i disse vinduer EKSKLUDERES fra kandidatlisten, så
  // assignTeamAcrossRaces/autopick SPLITTER truppen over de overlappende løb i stedet for at
  // gense samme rytter; er roster for lille til at dække begge, giver autopick naturligt
  // færre picks (partiel fyldning, se autopickTeamSelection — aldrig en crash).
  async function siblingLockedWindows({ raceId, teamId, window }) {
    if (!window) return [];
    const locked = generatorBindingLocks({
      bindings: canonicalBindings, riderIds: ridersFor(teamId, raceSquadOf(raceById.get(raceId))).map((r) => r.rider_id),
      // All this team's mutable units may already have released their old rows
      // through #5693's pre-delete. Fresh entries + staged picks below bind them.
      // CYCLINGZONE-32: et loeb der er frosset siden planlaegningen skrives ikke; dets
      // raekker i DB binder (ikke de planlagte picks, som aldrig lander).
      teamId, regeneratingRaceIds: new Set(staged
        .filter((unit) => unit.team_id === teamId && !frozenRaceIds.has(unit.race_id)).map((unit) => unit.race_id)),
    });
    // pagination-safe: bounded by ÉT holds SAMLEDE sæson-entries (typisk et par
    // hundrede rækker — antal-løb × trupstørrelse), langt under PostgREST's 1000-cap.
    const { data: otherRows, error: oErr } = await supabase
      .from("race_entries").select("race_id, rider_id")
      .eq("team_id", teamId).neq("race_id", raceId);
    if (oErr) throw new Error(`race_entries (sibling binding re-scan): ${oErr.message}`);
    const otherRidersByRace = new Map();
    for (const e of otherRows || []) {
      if (!otherRidersByRace.has(e.race_id)) otherRidersByRace.set(e.race_id, []);
      otherRidersByRace.get(e.race_id).push(e.rider_id);
    }
    let committedLockedRiders = 0;
    for (const [otherRaceId, riderIds] of otherRidersByRace) {
      if (releasedRaceIds.has(otherRaceId)) continue; // #9283: afsluttet løb binder ikke
      const otherWindow = windowByRace.get(otherRaceId);
      if (!otherWindow || !windowsOverlap(window, otherWindow)) continue;
      locked.push({ window: otherWindow, riderIds });
      committedLockedRiders += riderIds.length;
    }
    let stagedLockedRiders = 0;
    for (const unit of staged) {
      if (unit.team_id !== teamId || unit.race_id === raceId || frozenRaceIds.has(unit.race_id)) continue;
      const otherWindow = windowByRace.get(unit.race_id);
      if (!otherWindow || !windowsOverlap(window, otherWindow)) continue;
      const riderIds = (unit.picks || []).map((p) => p.rider_id);
      if (!riderIds.length) continue;
      locked.push({ window: otherWindow, riderIds });
      stagedLockedRiders += riderIds.length;
    }
    if (committedLockedRiders || stagedLockedRiders) {
      console.warn(
        `⚠️  Entry-generator ${raceId}/${teamId}: søsterløb-binding fundet under retry — ` +
        `${committedLockedRiders} committede + ${stagedLockedRiders} stagede rytter(e) ekskluderet fra kandidatlisten (#3906)`
      );
    }
    return locked;
  }

  // #2436 (CYCLINGZONE-32): genlæs ENHEDENS manuelle + eksisterende auto-rækker friskt
  // fra DB (den oprindelige manual-scan i trin 6 var team/sæson-bred og kan være
  // forældet af en manager-gem der landede undervejs) og kør enheden om — samme kerne
  // (assignTeamAcrossRaces) som originalkørslen, PRÆCIS ÉN gang. Kaldes KUN når skriv-
  // forsøget ovenfor rammer uq_race_entries_captain/_sprint_captain/_hunter.
  async function regenerateUnitAfterConcurrentManualSave({ raceId, teamId }) {
    const race = raceById.get(raceId);
    const window = windowByRace.get(raceId);
    const { data: freshManualRows, error: fmErr } = await supabase
      .from("race_entries").select("rider_id, race_role")
      .eq("race_id", raceId).eq("team_id", teamId).eq("is_auto_filled", false);
    if (fmErr) throw new Error(`race_entries (manual re-scan): ${fmErr.message}`);
    const manualRiders = (freshManualRows || []).map((e) => e.rider_id);
    const manualSpecial = new Set(
      (freshManualRows || []).filter((e) => SPECIAL_ROLES.has(e.race_role)).map((e) => e.race_role)
    );
    const sizeRule = selectionSizeForRace(race);

    const { data: freshExistingRows, error: feErr } = await supabase
      .from("race_entries").select("rider_id, race_role")
      .eq("race_id", raceId).eq("team_id", teamId).eq("is_auto_filled", true);
    if (feErr) throw new Error(`race_entries (auto re-scan): ${feErr.message}`);
    const existing = new Map((freshExistingRows || []).map((e) => [e.rider_id, e.race_role]));

    // Manageren fyldte truppen HELT undervejs (mirror hovedløbets fullManual-gren):
    // ingen auto-picks tilbage → PRUNE enhedens forældede auto-rækker med et tomt
    // `desired`, præcis som step 9 nu gør. Tidligere efterlod vi dem urørt, hvilket
    // over-fyldte truppen forbi selection-cap'en OG lod rytteren stå fri til et
    // tidsoverlappende søsterløb (CYCLINGZONE-44, prod 5/8 — se step 9's kommentar).
    // Manuelle rækker kan strukturelt ikke røres: applyUnitDiff filtrerer på is_auto_filled=true.
    if (manualRiders.length >= sizeRule.max) {
      return applyUnitDiff({ raceId, teamId, desired: new Map(), existing });
    }

    const adjSizeRule = { min: Math.max(0, sizeRule.min - manualRiders.length), max: sizeRule.max - manualRiders.length };
    const lockedWindows = manualRiders.length ? [{ window, riderIds: manualRiders }] : [];
    // #3906: ekskludér ryttere bundet i et overlappende søsterløb FØR autopick vælger,
    // så truppen splittes i stedet for at gense en allerede-bundet rytter.
    lockedWindows.push(...(await siblingLockedWindows({ raceId, teamId, window })));
    const teamRaces = [{
      race_id: raceId, window, stages: stagesByRace.get(raceId) || [], sizeRule: adjSizeRule,
      floor: Math.max(0, MIN_RACE_ENTRIES - manualRiders.length), // #7339 B: manuelle ryttere tæller mod gulvet
      manualRiderIds: manualRiders, // #7339 (12/11): løbets egne manuelle ryttere er ikke overlap
      excludedRiderIds: excludedByRace.get(raceId), // #6139 + #9231
    }];
    const assignment = assignTeamAcrossRaces({
      riders: ridersFor(teamId, raceSquadOf(race)), races: teamRaces, lockedWindows,
      strategy: strategyByTeam.get(teamId) ?? null, dropBelowFloor: true, // #7339 B
    });
    let picks = assignment[raceId] || [];
    // Top-up (delvis manuel trup): den manuelle trup ejer special-rollerne → auto-picks
    // neutraliseres til helper (mirror topUpKeys-logikken i step 9).
    if (manualRiders.length) picks = picks.map((p) => ({ ...p, race_role: "helper" }));
    // #3906: partiel fyldning er en gyldig, forventet udfald (ikke en fejl) — log det
    // korrekte resultat i stedet for at lade enheden stå tavst underbemandet.
    if (picks.length < adjSizeRule.max) {
      console.warn(
        `⚠️  Entry-generator ${raceId}/${teamId}: partiel fyldning efter binding-splitting — ${picks.length}/${adjSizeRule.max} auto-pladser (#3906)`
      );
    }

    const desired = new Map();
    for (const p of picks) if (!desired.has(p.rider_id)) desired.set(p.rider_id, p.race_role);
    if (manualSpecial.size) {
      for (const [riderId, role] of desired) {
        if (SPECIAL_ROLES.has(role) && manualSpecial.has(role)) desired.set(riderId, "helper");
      }
    }
    return applyUnitDiff({ raceId, teamId, desired, existing });
  }

  // Per-enheds skrivning med recovery-grene (#2436/#3482) — før #3934 den ENESTE
  // skrivevej, nu FALLBACK når holdets batch-RPC afvises. Muterer tællerne/errors.
  // #4759: returnerer true/false (enhedens skrivning lykkedes eller ej) — kalderen
  // bruger det til at afgøre om assistantNotifyCandidates for denne enhed rent
  // faktisk blev skrevet (draining-skip og en fejlet retry er IKKE en skrivning).
  async function applyUnitWithRecovery({ race_id, team_id, desired, existing }) {
    const countWritten = (result) => { if ((result?.inserted ?? 0) > 0) teamsWrittenIds.add(team_id); };
    try {
      const result = await applyUnitDiff({ raceId: race_id, teamId: team_id, desired, existing });
      inserted += result.inserted;
      removed += result.removed;
      roleUpdated += result.roleUpdated;
      countWritten(result);
      return true;
    } catch (err) {
      // best-effort: fejl her aggregeres i failedUnits/errors og captures samlet
      // opstrøms i cron.js (én Sentry-capture pr. tick, #2375-hotfix) — ikke tavst.
      // #4959: holdet blev markeret til nedlæggelse i vinduet mellem trin 5's
      // hold-læsning og denne skrivning, og DB-guarden (#4753, trg_ai_drain_entries)
      // afviste rækkerne. Udfaldet ER det ønskede — et drænende hold skal ikke have
      // flere tilmeldinger — så enheden springes over som enhver anden ikke-egnet
      // enhed i stedet for at tælle som en fejlet enhed og fyre en Sentry-alarm.
      // #9504: manageren ryddede løbet efter vores læsning (tjekket under holdlåsen) —
      // intet er indsat, og løbet skal stå tomt. Sprunget over, ikke en fejl.
      if (err?.clearedByManager) {
        skipped += 1;
        return false;
      }
      // #9504: insert-RPC'en afviser et løb, der er frosset siden genlæsningen (som #7445).
      if (/sweep_race_lineup_frozen/.test(String(err?.message || ""))) {
        skipped += 1;
        return false;
      }
      if (isDrainingAiObligation(err)) {
        skipped += 1;
        console.warn(
          `⚠️  Entry-generator ${race_id}/${team_id}: holdet blev markeret til nedlæggelse under kørslen — enheden springes over (#4959)`
        );
        return false;
      }
      // #7445: DB-vagten (race_entries_a_inflight_guard) afviste, fordi løbet gik i gang
      // efter genlæsningen (#7436-vinduet). Det er den ønskede frysning, ikke en fejl.
      if (isRaceEntriesInflightRejection(err)) {
        skipped += 1;
        console.warn(`⚠️  Entry-generator ${race_id}/${team_id}: løbet er gået i gang — DB-vagten afviste skrivningen, enheden springes over (#7445)`);
        return false;
      }
      // #2436: manual-scannet (trin 6) blev forældet af en manager-gem der landede
      // i vinduet inden denne skrivning — genlæs enhedens manuelle rækker friskt og
      // kør enheden om PRÆCIS ÉN gang. Lykkes retry'en (var en samtidig manager-gem):
      // ingen capture. Fejler den igen: en ægte bug — signalet skal bevares.
      if (isUqRaceEntriesViolation(err)) {
        try {
          const retryResult = await regenerateUnitAfterConcurrentManualSave({ raceId: race_id, teamId: team_id });
          inserted += retryResult.inserted;
          removed += retryResult.removed;
          roleUpdated += retryResult.roleUpdated;
          countWritten(retryResult);
          return true;
        } catch (retryErr) {
          // best-effort: samme opstrøms-capture som ydre catch — retry-fejl tæller
          // som failed unit og rammer cron.js-Sentry-capturen (signalet bevares).
          failedUnits += 1;
          if (errors.length < 5) errors.push(`${race_id}/${team_id}: ${retryErr.message}`);
          return false;
        }
      }
      // #3482: en samtidig rytter-sletning ramte insert-batchen. Filtrér de forsvundne
      // ryttere fra insert-siden og kør enheden om PRÆCIS ÉN gang. Lykkes det, var det en
      // forventet-og-håndteret race (holdet er væk — der er intet at udtage) og skal ikke
      // fyre en Sentry-alarm; men den logges, så oprydningen stadig kan ses i Railway.
      // Fejler retry'en: signalet bevares som en fejlet enhed, præcis som #2436.
      if (isRiderFkViolation(err)) {
        try {
          const retryResult = await regenerateUnitAfterRiderDeletion({
            raceId: race_id, teamId: team_id, desired, existing,
          });
          inserted += retryResult.inserted;
          removed += retryResult.removed;
          roleUpdated += retryResult.roleUpdated;
          countWritten(retryResult);
          console.warn(
            `⚠️  Entry-generator ${race_id}/${team_id}: rytter(e) slettet under kørslen — enheden kørt om uden dem`
          );
          return true;
        } catch (retryErr) {
          // best-effort: samme opstrøms-capture som ydre catch — retry-fejl tæller
          // som failed unit og rammer cron.js-Sentry-capturen (signalet bevares).
          failedUnits += 1;
          if (errors.length < 5) errors.push(`${race_id}/${team_id}: ${retryErr.message}`);
          return false;
        }
      }
      // CYCLINGZONE-32: DB'en afviste en rytter der allerede er optaget den loebsdag. Sweepets
      // billede var foraeldet (typisk: et soesterloeb froes mellem laesning og skrivning, saa
      // dets ryttere alligevel ikke blev frigivet). DB'en er sandheden: genlaes holdets
      // raekker friskt og planlaeg enheden om PRAECIS EEN gang med de optagne ryttere laast.
      // Lykkes det, er enheden rigtig (fyldt med frie ryttere eller tom under gulvet) og
      // taelles i replanned_units, saa det kan ses i loggen. Fejler det igen, er det en aegte
      // fejl i tildelingen, og signalet bevares som en fejlet enhed.
      if (err?.riderDayInvariant) {
        try {
          const retryResult = await regenerateUnitAfterConcurrentManualSave({ raceId: race_id, teamId: team_id });
          inserted += retryResult.inserted;
          removed += retryResult.removed;
          roleUpdated += retryResult.roleUpdated;
          countWritten(retryResult);
          replannedUnits += 1;
          console.warn(
            `⚠️  Entry-generator ${race_id}/${team_id}: rytter optaget samme loebsdag — enheden planlagt om uden de optagne ryttere (${retryResult.inserted} indsat)`
          );
          return true;
        } catch (retryErr) {
          // best-effort: samme opstroems-capture som ydre catch — retry-fejl taeller
          // som failed unit og rammer cron.js-Sentry-capturen (signalet bevares).
          failedUnits += 1;
          if (errors.length < 5) errors.push(`${race_id}/${team_id}: ${err.message}; replan: ${retryErr.message}`);
          return false;
        }
      }
      failedUnits += 1;
      if (errors.length < 5) errors.push(`${race_id}/${team_id}: ${err.message}`);
      return false;
    }
  }

  // Trin 10a (#3934): forbered enhederne (dedup, frozen-guard, manuel-special-demote)
  // og gruppér pr. hold — skrivningen sker pr. hold nedenfor.
  const preparedByTeam = new Map(); // team_id → [{ race_id, team_id, desired, existing }]
  for (const { race_id, team_id, picks } of staged) {
    // Intra-batch-dedup på rider_id (defense-in-depth, #2375): skulle en rytter trods
    // stabil paginering optræde to gange i picks, må batchen ALDRIG indeholde dubletten.
    // Første forekomst vinder (autopick-rækkefølgen bestemmer rollen).
    const desired = new Map(); // rider_id → race_role
    for (const p of picks) if (!desired.has(p.rider_id)) desired.set(p.rider_id, p.race_role);
    generated += desired.size;
    if (dryRun) continue;

    // Forward-guard (#2074): et frosset løb må ALDRIG røres. staged
    // indeholder aldrig frosne løb (skip-grenen ovenfor), men invarianten holdes lokal
    // til skrivningen så en fremtidig refaktor ikke kan nulstille et aktivt startfelt.
    // (RPC'en håndhæver samme guard DB-side: sweep_race_lineup_frozen.)
    if (frozenRaceIds.has(race_id)) {
      skipped += 1;
      continue;
    }

    const unitKey = `${race_id}|${team_id}`;
    const existing = existingByUnit.get(unitKey) || new Map();

    // #4759: kandidat til "assistenten udtog dit hold"-notifikationen hvis
    // holdet har en bruger, enheden var HELT tom (hverken manuel ELLER en
    // tidligere auto-række) FØR denne kørsel, og der rent faktisk kommer
    // picks ind. "Aldrig når manageren selv havde en udtagelse" (issue #4759
    // punkt 2): manualByRaceTeam.has(unitKey) dækker den halvdel;
    // existing.size===0 dækker "ingen tidligere auto-fyldning heller" (fx en
    // enhed en tidligere opt_in-/late_fill-kørsel allerede har fyldt).
    if (ownerTeamIds.has(team_id) && desired.size > 0 && existing.size === 0 && !manualByRaceTeam.has(unitKey)) {
      assistantNotifyCandidates.set(unitKey, { raceId: race_id, teamId: team_id });
    }

    // Rolle-bevidst supplement (#2375 hotfix 2, CYCLINGZONE-2D): har MANAGEREN allerede
    // sat en special-rolle blandt sine (bevarede, manuelle) entries, må ingen auto-række
    // få samme rolle — uq_race_entries_* er pr. (race, hold) på tværs af manuel/auto.
    // Manager-valget vinder ALTID; den nye rytter bliver helper i stedet. Manuelle
    // rækkers roller røres aldrig (alle updates herunder filtrerer is_auto_filled=true).
    const manualSpecial = manualSpecialByRaceTeam.get(unitKey) || new Set();
    if (manualSpecial.size) {
      for (const [riderId, role] of desired) {
        if (SPECIAL_ROLES.has(role) && manualSpecial.has(role)) desired.set(riderId, "helper");
      }
    }

    if (!preparedByTeam.has(team_id)) preparedByTeam.set(team_id, []);
    preparedByTeam.get(team_id).push({ race_id, team_id, desired, existing });
  }

  // Trin 10b (#3934): pr. hold — ÉN RPC-transaktion (apply_race_entry_unit_batch) for
  // alle enheder med ændringer. Inde i transaktionen er no_rider_double_booking
  // DEFERRED, så en rytter-swap mellem to overlappende løb (insert i det ene + delete
  // i det andet = TO enheder) er lovlig som helhed — præcis den klasse der under
  // insert-før-delete pr. enhed var et deterministisk dødvande (prod 18/8, ~350
  // enheder/tick, CYCLINGZONE-32/-2D). Atomicitet overtager aldrig-tommere-garantien
  // (crash = rollback). Afvises batchen (samtidig manager-gem, ÆGTE dobbeltbooking i
  // tildelingen, eller RPC'en findes endnu ikke fordi migrationen ikke er applied),
  // falder holdet tilbage til per-enheds-vejen med de eksisterende recovery-grene —
  // én enheds fejl koster så aldrig hele holdets tick.
  let unitBatchProbe; // #9504 (kontrol 6): undefined = ikke tjekket endnu, null = ny RPC, Error = maa ikke skrive
  for (const [team_id, units] of preparedByTeam) {
    const changed = [];
    let batchVacateNetHelper = 0;
    for (const unit of units) {
      const diff = computeUnitDiff({ desired: unit.desired, existing: unit.existing });
      if (!diff.toInsert.length && !diff.toDelete.length && !diff.toVacate.length && !diff.promotions.length) continue;
      batchVacateNetHelper += diff.vacateNetHelper;
      changed.push({ unit, diff });
    }
    if (!changed.length) continue;
    // Enhedens del af apply_race_entry_unit_batch-payloaden (hele holdets batch og #5693's flytninger).
    const unitBatchPayload = ({ unit, diff }) => ({
      race_id: unit.race_id,
      vacate: diff.toVacate,
      deletes: diff.toDelete,
      // #5246: kilden pr. ny raekke. RPC'en fra foer migrationen ignorerer noeglen,
      // saa payloaden er sikker i deploy-vinduet (apply_race_entry_unit_batch).
      inserts: diff.toInsert.map((i) => ({ ...i, auto_filled_source: sourceForTeam(team_id) })),
      promotions: diff.promotions,
    });

    let batchResult = null;
    let batchErr = null;
    // #9504 (kontrol 6): kun den nye RPC (med ryddet-tjek under holdlaasen) maa skrive. Tjekkes
    // EEN gang pr. koersel; ellers gaar holdet direkte til fallbacken som "laasen kan ikke bruges".
    if (unitBatchProbe === undefined) unitBatchProbe = await probeUnitBatchRpc(supabase);
    if (unitBatchProbe) batchErr = unitBatchProbe;
    else try {
      const rpcRes = await supabase.rpc("apply_race_entry_unit_batch", {
        p_team_id: team_id,
        p_units: changed.map(unitBatchPayload),
      });
      batchResult = rpcRes?.data ?? null;
      batchErr = rpcRes?.error ?? null;
    } catch (err) {
      // best-effort: klient uden .rpc (fx ældre mock/script) eller kastet transportfejl
      // må aldrig vælte hele ticket — fejlen bæres i batchErr, logges nedenfor og
      // fallback-vejen (per-enhed, med fuld fejlhåndtering) tager over.
      batchErr = err;
    }
    if (!batchErr) {
      inserted += batchResult?.inserted ?? 0;
      if ((batchResult?.inserted ?? 0) > 0) teamsWrittenIds.add(team_id); // #5246
      removed += batchResult?.removed ?? 0;
      roleUpdated += (batchResult?.role_updated ?? 0) + batchVacateNetHelper;
      // #4759: batchen er ÉN transaktion — lykkedes den, blev ALLE dens enheder
      // skrevet, inkl. eventuelle assistantNotifyCandidates iblandt dem.
      // #9504: RPC'en springer enheder over, som manageren har ryddet efter vores læsning
      // (tjekket under holdlåsen). De er ikke skrevet og skal ikke give en assistent-besked.
      // skipped_moves: enheder, der ville have flyttet en rytter til et ryddet loeb (hele flytningen afvist).
      const skippedCleared = new Set([
        ...(Array.isArray(batchResult?.skipped_cleared) ? batchResult.skipped_cleared : []),
        ...(Array.isArray(batchResult?.skipped_moves) ? batchResult.skipped_moves : []),
      ]);
      skipped += skippedCleared.size;
      for (const { unit } of changed) {
        if (skippedCleared.has(unit.race_id)) continue;
        const unitKey = `${unit.race_id}|${unit.team_id}`;
        if (assistantNotifyCandidates.has(unitKey)) writtenNotifyUnitKeys.add(unitKey);
      }
      continue;
    }
    if ((isConstraintNotDeferrable(batchErr) || isConstraintNotDeferrable(batchErr?.cause)) && !constraintNotDeferrable) {
      constraintNotDeferrable = true;
      console.error(
        "🚨 Entry-generator: no_rider_double_booking er IKKE deferrable i DB — batch-RPC'en (#3934) " +
        "kan ikke køre, og ALLE rytter-swaps mellem overlappende løb falder tilbage i insert-før-delete-" +
        "dødvandet. Kør database/2026-08-24-4163-restore-deferrable-double-booking.sql (#4163)."
      );
    }
    // #4959: et drænende AI-hold afvises af DB-guarden (#4753) på batch-niveau for
    // HVER tick indtil app-laget selv opdager markeringen (trin 5) — uden dette tjek
    // logges "batch-RPC afvist" som en advarsel pr. tick for en helt forventet
    // afvisning. Per-enheds-fallbacken nedenfor rammer allerede sin egen
    // isDrainingAiObligation-gren (linje ~937) og springer enheden stille over.
    // #9283: advarslen venter til genlæsningen nedenfor. Afviste databasen på grund af
    // frysning, og er ALLE holdets enheder frosne, er afvisningen forventet. En anden
    // fejl (fx transport) logges altid, også hvis løbene tilfældigvis er frosset imens.
    const warnBatchRejected = () => {
      if (isDrainingAiObligation(batchErr)) return;
      console.warn(
        `⚠️  Entry-generator ${team_id}: batch-RPC afvist (${batchErr?.message ?? "ingen rpc"}) — falder tilbage til per-enheds-skrivning (#3934)`
      );
    };
    // #9504: uden RPC'en (mangler, eller #4163) findes ingen skrivning under holdlaasen. Enheder
    // med nye ryttere fejler her, foer nogen skrivning (ogsaa foer #5693's forudgaaende sletning),
    // og det samme goer enheder, der flytter en rytter til dem, saa rytteren bliver, hvor han er.
    // Enheder, der kun sletter eller skifter roller, skrives stadig: de kan ikke fylde et ryddet loeb.
    if (typeof supabase.rpc !== "function" || isTeamLockUnavailable(batchErr)) {
      const unitIds = (list) => list.map(({ unit, diff }) => ({
        race_id: unit.race_id, toInsert: diff.toInsert.map((i) => i.rider_id), toDelete: diff.toDelete,
      }));
      const withInserts = changed.filter(({ diff }) => diff.toInsert.length).map(({ unit }) => unit.race_id);
      const blocked = new Set([...withInserts, ...unitsFeedingDroppedUnits(unitIds(changed), withInserts)]);
      if (blocked.size) {
        for (let i = changed.length - 1; i >= 0; i--) if (blocked.has(changed[i].unit.race_id)) changed.splice(i, 1);
        failedUnits += blocked.size;
        if (errors.length < 5) {
          errors.push(`${team_id}: ${blocked.size} enhed(er) ikke skrevet - apply_race_entry_unit_batch kan ikke bruges, ingen skrivning uden holdlaasen (#9504): ${batchErr?.message ?? "ingen rpc"}`);
        }
      }
      if (!changed.length) {
        warnBatchRejected(); // #9283: ikke en frysning, så advarslen gives stadig.
        continue;
      }
    }
    // #7389: per-enheds-fallbacken skriver direkte i race_entries uden RPC'ens
    // frysnings-guard, og frozenRaceIds er læst ved tick-start. Et løb kan være gået
    // i gang siden (Volta Algarvia 30/10: batchen afvist med sweep_race_lineup_frozen,
    // fallbacken udskiftede 102 ryttere). Genlæs derfor ALTID løbene ved en afvist
    // batch, uanset årsagen, og fjern de frosne enheder før nogen fallback-skrivning.
    // Reglen er den samme som planlæggerens (isFrozenForSweep). Kan genlæsningen ikke
    // gennemføres, springes hele holdet over i dette tick (næste tick prøver igen).
    {
      let frozenErr = null;
      let frozenRows = null;
      try {
        const res = await supabase
          .from("races").select("id, stages_completed, status")
          .in("id", changed.map(({ unit }) => unit.race_id));
        frozenErr = res?.error ?? null;
        frozenRows = res?.data ?? null;
      } catch (thrown) {
        // best-effort: en kastet transportfejl behandles som en {error}-afvisning;
        // grenen nedenfor springer holdet over og registrerer det i errors.
        frozenErr = thrown;
      }
      if (frozenErr || !Array.isArray(frozenRows)) {
        warnBatchRejected();
        failedUnits += changed.length;
        if (errors.length < 5) errors.push(`${team_id}: kunne ikke genlaese loebene efter afvist batch - holdet springes over (#7389)`);
        continue;
      }
      const nowFrozen = new Set(frozenRows.filter(isFrozenForSweep).map((r) => r.id));
      // #9504 (kontrol 6): en enhed, der flytter en rytter til et loeb, der er frosset siden
      // tick-start, springes ogsaa over: ellers mistede kilden rytteren uden at han landede.
      const feedingFrozen = unitsFeedingDroppedUnits(
        changed.map(({ unit, diff }) => ({
          race_id: unit.race_id, toInsert: diff.toInsert.map((i) => i.rider_id), toDelete: diff.toDelete,
        })),
        [...nowFrozen],
      );
      for (let i = changed.length - 1; i >= 0; i--) {
        const raceId = changed[i].unit.race_id;
        if (!nowFrozen.has(raceId) && !feedingFrozen.has(raceId)) continue;
        if (nowFrozen.has(raceId)) frozenRaceIds.add(raceId);
        changed.splice(i, 1);
        skipped += 1;
      }
      const isFreezeRejection = String(batchErr?.message || "").includes("sweep_race_lineup_frozen");
      if (changed.length || !isFreezeRejection) warnBatchRejected();
      if (!changed.length) continue; // alt frosset → intet at skrive.
    }
    // #9504: fallbacken skriver uden RPC'ens holdlås og dens tjek af ryddet-mærket. Genlæs
    // mærkerne, og fjern de løb, manageren har ryddet siden tick-start. Samme regel som 7b
    // (#2599): et mærke tæller kun, når holdet ingen manuelle ryttere har i løbet. Kan det ikke
    // læses, springes holdet over i dette tick (som frysnings-genlæsningen ovenfor).
    {
      let clearsErr = null;
      let clearRows = null;
      try {
        const raceIds = changed.map(({ unit }) => unit.race_id);
        // Manuelle ryttere hentes i sider (flere pr. loeb). En laesefejl kaster og rammer clearsErr nedenfor.
        const [marks, manualRows] = await Promise.all([
          // pagination-safe: hoejst en raekke pr. raceId (team_id+race_id er unik i race_entry_clears).
          supabase.from("race_entry_clears").select("race_id").eq("team_id", team_id).in("race_id", raceIds),
          fetchAllRowsChunkedIn(raceIds, (ids) => supabase.from("race_entries").select("race_id")
            .eq("team_id", team_id).eq("is_auto_filled", false).in("race_id", ids).order("race_id").order("rider_id")),
        ]);
        clearsErr = marks?.error ?? null;
        const manualRaces = new Set((manualRows || []).map((r) => r.race_id));
        clearRows = Array.isArray(marks?.data) && Array.isArray(manualRows)
          ? marks.data.filter((r) => !manualRaces.has(r.race_id)) : null;
      } catch (thrown) {
        clearsErr = thrown; // best-effort: behandles som en {error}-afvisning nedenfor.
      }
      if (clearsErr || !Array.isArray(clearRows)) {
        failedUnits += changed.length;
        if (errors.length < 5) errors.push(`${team_id}: kunne ikke genlaese ryddet-maerker efter afvist batch - holdet springes over (#9504)`);
        continue;
      }
      const nowCleared = new Set(clearRows.map((r) => r.race_id));
      // En enhed, der flytter en rytter til et ryddet loeb, springes ogsaa over: ellers ville
      // rytteren forsvinde fra kildeloebet uden at lande nogen steder (samme regel som RPC'en).
      const feeding = unitsFeedingDroppedUnits(
        changed.map(({ unit, diff }) => ({
          race_id: unit.race_id, toInsert: diff.toInsert.map((i) => i.rider_id), toDelete: diff.toDelete,
        })),
        [...nowCleared],
      );
      for (let i = changed.length - 1; i >= 0; i--) {
        const raceId = changed[i].unit.race_id;
        if (!nowCleared.has(raceId) && !feeding.has(raceId)) continue;
        changed.splice(i, 1);
        skipped += 1;
      }
      if (!changed.length) continue;
    }
    // #5693 (CYCLINGZONE-32, Sentry-regression 24/9): fallback-loopet nedenfor skriver EEN enhed ad
    // gangen med insert-FOER-delete (#3934's "aldrig-tommere"-garanti). En rytter, der skal FLYTTES
    // mellem to af DETTE holds enheder i SAMME batch (fx to same-day-loeb i samme pulje, #3420),
    // rammer saa det dødvande, batch-RPC'en normalt goer lovligt via det udskudte check: maalets
    // insert kolliderer med kildens endnu-ikke-slettede raekke.
    // #9504 (kontrol 5): enhederne, der er bundet sammen af saadanne flytninger, skrives derfor
    // samlet i EEN apply_race_entry_unit_batch-transaktion pr. gruppe (under holdlaasen, med
    // ryddet-tjek og skipped_moves). Kilden roeres aldrig, foer maalets insert er lykkedes: afvises
    // gruppen, er intet skrevet, og rytteren staar, hvor han stod. Den tidligere forudgaaende
    // sletning + genskabelse kunne efterlade rytteren uden startplads (fx naar kildens kaptajn var
    // erstattet, og kaptajnindekset blokerede genskabelsen).
    // #5789: samme flytningsbegreb som findCrossUnitMoves (Race Hubs "Auto-udfyld igen").
    // #9504 (kontrol 6): ALLE kilder og ALLE maal pr. rytter bindes sammen (en rytter kan flyttes
    // mellem flere enheder paa forskellige loebsdage), saa ingen kilde skrives uden sine maal.
    const sourcesByRider = new Map();
    const targetsByRider = new Map();
    for (const { unit, diff } of changed) {
      for (const riderId of diff.toDelete) {
        if (!sourcesByRider.has(riderId)) sourcesByRider.set(riderId, new Set());
        sourcesByRider.get(riderId).add(unit.race_id);
      }
      for (const { rider_id: riderId } of diff.toInsert) {
        if (!targetsByRider.has(riderId)) targetsByRider.set(riderId, new Set());
        targetsByRider.get(riderId).add(unit.race_id);
      }
    }
    const groupOf = new Map(changed.map(({ unit }) => [unit.race_id, unit.race_id]));
    const root = (raceId) => {
      let r = raceId;
      while (groupOf.get(r) !== r) r = groupOf.get(r);
      return r;
    };
    for (const [riderId, sourceRaceIds] of sourcesByRider) {
      for (const sourceRaceId of sourceRaceIds) {
        for (const targetRaceId of targetsByRider.get(riderId) || []) {
          if (targetRaceId === sourceRaceId) continue;
          const a = root(sourceRaceId);
          const b = root(targetRaceId);
          if (a !== b) groupOf.set(a, b);
        }
      }
    }
    const groups = new Map();
    for (const entry of changed) {
      const key = root(entry.unit.race_id);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(entry);
    }
    const moveGroups = [...groups.values()].filter((group) => group.length > 1);
    const inMoveGroup = new Set(moveGroups.flat().map(({ unit }) => unit.race_id));
    for (const group of moveGroups) {
      let groupResult = null;
      let groupErr = null;
      try {
        const rpcRes = await supabase.rpc("apply_race_entry_unit_batch", { p_team_id: team_id, p_units: group.map(unitBatchPayload) });
        groupResult = rpcRes?.data ?? null;
        groupErr = rpcRes?.error ?? null;
      } catch (thrown) {
        groupErr = thrown; // best-effort: en kastet transportfejl behandles som en afvisning.
      }
      if (groupErr) {
        if (isDrainingAiObligation(groupErr)) {
          skipped += group.length;
          continue;
        }
        failedUnits += group.length;
        const groupErrMsg = groupErr.message || String(groupErr);
        if (errors.length < 5) {
          errors.push(`${team_id}: rytterflytning mellem ${group.length} loeb afvist (${groupErrMsg}) - intet skrevet (#5693/#9504)`);
        }
        continue;
      }
      inserted += groupResult?.inserted ?? 0;
      if ((groupResult?.inserted ?? 0) > 0) teamsWrittenIds.add(team_id); // #5246
      removed += groupResult?.removed ?? 0;
      const groupSkipped = new Set([
        ...(Array.isArray(groupResult?.skipped_cleared) ? groupResult.skipped_cleared : []),
        ...(Array.isArray(groupResult?.skipped_moves) ? groupResult.skipped_moves : []),
      ]);
      skipped += groupSkipped.size;
      roleUpdated += (groupResult?.role_updated ?? 0) + group
        .filter(({ unit }) => !groupSkipped.has(unit.race_id))
        .reduce((n, { diff }) => n + diff.vacateNetHelper, 0);
      for (const { unit } of group) {
        if (groupSkipped.has(unit.race_id)) continue;
        const unitKey = `${unit.race_id}|${unit.team_id}`;
        if (assistantNotifyCandidates.has(unitKey)) writtenNotifyUnitKeys.add(unitKey);
      }
    }
    for (const { unit } of changed) {
      if (inMoveGroup.has(unit.race_id)) continue;
      const ok = await applyUnitWithRecovery(unit);
      if (ok) {
        const unitKey = `${unit.race_id}|${unit.team_id}`;
        if (assistantNotifyCandidates.has(unitKey)) writtenNotifyUnitKeys.add(unitKey);
      }
    }
  }

  // #4759 (CodeRabbit-fund): applyUnitDiff's upsert bruger ignoreDuplicates
  // (ON CONFLICT (race_id, rider_id) DO NOTHING) — en GHOST-residual under et
  // ANDET hold (samme rytter, samme løb, se computeUnitDiff/applyUnitDiff-
  // kommentarerne ovenfor) kan derfor stille springe ét eller flere af de
  // ønskede picks over. Både batch-RPC'en og applyUnitWithRecovery tæller kun
  // "forsøgt" som "skrevet" — uden dette genlæs kunne "assistenten udtog dit
  // hold" fyres for en enhed der reelt endte tom eller ufuldstændig. Genlæs
  // derfor de BERØRTE enheders FAKTISKE race_entries lige før vi notificerer —
  // billigt (kun de få enheder der rent faktisk blev skrevet i denne kørsel).
  const verifiedNotifyUnitKeys = new Set();
  if (writtenNotifyUnitKeys.size) {
    const candidateRaceIds = [...new Set(
      [...writtenNotifyUnitKeys].map((k) => assistantNotifyCandidates.get(k)?.raceId).filter(Boolean)
    )];
    const { data: verifyRows, error: verifyErr } = await selectInChunks({
      supabase, table: "race_entries", columns: "race_id, team_id, rider_id",
      inColumn: "race_id", ids: candidateRaceIds, orderBy: ["race_id", "rider_id"],
    });
    if (verifyErr) {
      // Defensivt: kan vi ikke verificere, sender vi ALDRIG en muligvis forkert
      // "din trup er fyldt"-besked. Fejlen logges/captures, sweepet fortsætter.
      console.error(`  ⚠️  assistant-filled-squad verify fejlede (#4759, ikke-fatal): ${verifyErr.message}`);
      captureException(new Error(`assistant-filled-squad verify: ${verifyErr.message}`), {
        tags: { flow: "notifications", stage: "assistant-filled-squad-verify" },
      });
    } else {
      const actualCountByUnit = new Map();
      for (const row of verifyRows || []) {
        const key = `${row.race_id}|${row.team_id}`;
        actualCountByUnit.set(key, (actualCountByUnit.get(key) || 0) + 1);
      }
      for (const unitKey of writtenNotifyUnitKeys) {
        if ((actualCountByUnit.get(unitKey) || 0) > 0) verifiedNotifyUnitKeys.add(unitKey);
      }
    }
  }

  // #4759: notificér de menneske-hold hvis enhed rent faktisk blev fyldt fra
  // helt tom denne kørsel (late_fill eller opt_in — proactive når aldrig
  // hertil, trin 5's eligibleTeams-filter udelukker dem allerede). Best-effort:
  // en notifikationsfejl må ALDRIG vælte selve sweepet (samme A2-mønster som
  // resten af notifikations-kaldene i notificationService.js).
  for (const unitKey of verifiedNotifyUnitKeys) {
    const candidate = assistantNotifyCandidates.get(unitKey);
    if (!candidate) continue;
    const race = raceById.get(candidate.raceId);
    try {
      await notify({ supabase, teamId: candidate.teamId, raceId: candidate.raceId, raceName: race?.name ?? null });
    } catch (err) {
      console.error(
        `  ⚠️  assistant-filled-squad-notifikation fejlede (race ${candidate.raceId}, team ${candidate.teamId}, #4759, ikke-fatal):`,
        err?.message || err,
      );
      captureException(err, {
        tags: { flow: "notifications", stage: "assistant-filled-squad" },
        raceId: candidate.raceId,
        teamId: candidate.teamId,
      });
    }
  }

  // Codex P2 (#6680): kalenderens 60 s-cache udleder "mangler/udtaget" af
  // tilmeldingerne. Baade timesweepet og admin-generate skriver her, saa en
  // live-koersel rydder cachen (billigt; dry-run roerer den aldrig).
  if (!dryRun) invalidateNamespace("calendar");

  // 11. Antal hold der reelt blev behandlet i mindst én pulje.
  const processedTeamIds = new Set();
  for (const [poolKey] of racesByPool) {
    for (const team of teamsByPool.get(poolKey) || []) processedTeamIds.add(team.id);
  }

  return {
    dryRun,
    mode, // #4201: den EFFEKTIVE tilstand (fail-safe kan have sat den til proactive).
    races: usableRaces.length,
    teams: processedTeamIds.size,
    // #5246: hold med mindst een NY raekke skrevet i denne koersel (ikke blot behandlet).
    teams_written: teamsWrittenIds.size,
    generated,
    skipped,
    inserted,
    removed,
    role_updated: roleUpdated,
    failed_units: failedUnits,
    replanned_units: replannedUnits,
    // #4163: den systemiske diagnose først — enheds-fejlene nedenfor er dens SYMPTOM.
    errors: constraintNotDeferrable
      ? [
          "no_rider_double_booking er ikke deferrable i DB (#4163) — batch-RPC'en #3934 er ude af drift " +
          "og hver rytter-swap mellem overlappende løb fejler i fallback-vejen",
          ...errors,
        ]
      : errors,
    constraint_not_deferrable: constraintNotDeferrable,
    ...(includeStaged ? { staged } : {}),
  };
}
