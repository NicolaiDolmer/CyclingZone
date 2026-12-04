// #8967 (ejer-design 1/12) · Hvor lander et nyt eller hjemvendt menneskehold i
// seniorpyramiden? Afløser placering efter Global Rank ved comeback (#5643) og
// "nye kun i Division 4" (#6650).
//
// HJEMVENDTE HOLD (straks-comeback og genindplacering ved sæsonskiftet)
//   1. Start i den bedste division holdet har kørt mindst ét løb i, dog mindst
//      Division 3. Uden historik: Division 3.
//   2. Under 6 egne seniorryttere (talt FØR opfyldningen med starterryttere):
//      aldrig Division 1, så Division 2.
//   3. Målgruppen er gruppen med færrest menneskehold i divisionen. Har den 16 eller
//      flere menneskehold, går holdet én division lavere, aldrig under Division 3.
//      Gælder ALLE hjemvendte. Højst ét trin ned af denne regel.
//   4. Er der ingen plads i en division (ingen fri computerplads og ingen tom plads),
//      går holdet én division ned, helt til bunden (som før #8967).
//
// NYE MANAGERS
//   Kun Division 3 og 4. Gruppen med færrest menneskehold vinder; står Division 3 og 4
//   lige, vælges Division 3; derefter laveste pool_index.
//
// "Menneskehold" tælles som choosePoolForNewTeam altid har gjort (#4183): ikke AI,
// ikke test, ikke frossen, ikke banken, ikke markeret til fjernelse.
//
// REN: ingen DB, ingen I/O. comebackService.js, managerParking.js og
// teamProfileEngine.js henter data og kalder herind.

import { isSeniorSquadRow } from "./squads.js";
import { POOL_TARGET_SIZE, MIN_DIVISION, MAX_DIVISION } from "./economyConstants.js";

// Bunden af pyramiden. Et comeback falder aldrig længere ned end hertil.
export const COMEBACK_BOTTOM_TIER = MAX_DIVISION;
// Et hjemvendt hold starter aldrig lavere end hertil, og 16-reglen skubber aldrig
// længere ned end hertil.
export const RETURNING_FLOOR_TIER = 3;
// Under så mange egne seniorryttere lander et hjemvendt hold aldrig i Division 1.
export const RETURNING_D1_MIN_OWN_RIDERS = 6;
// Har målgruppen så mange menneskehold, går et hjemvendt hold én division lavere.
export const RETURNING_HUMAN_STEP_DOWN = 16;
// Nye managers lander kun her. Rækkefølgen er tie-break: Division 3 før 4.
export const NEW_MANAGER_TIERS = Object.freeze([3, 4]);

// En pulje der er pensioneret (league_divisions.retired_at, #5642) tager ingen nye
// hold; en ungdomspulje (#5517) heller ikke.
function isActivePool(pool) {
  return pool != null && pool.retired_at == null && isSeniorSquadRow(pool);
}

// Et hold der optager en plads (#4183): alt der ikke er banken og ikke er markeret
// til fjernelse. Et frossent hold står stadig i puljen.
function occupiesSlot(team) {
  return team?.is_bank !== true && team?.pending_removal_at == null;
}

// En fri computerplads: et AI-hold, der ikke er banken, ikke er pensioneret og ikke
// allerede er lovet væk til en tidligere placering (pending_removal_at).
function isFreeAiSlot(team) {
  return team?.is_ai === true
    && team.is_bank !== true
    && team.retired_at == null
    && team.pending_removal_at == null;
}

function isHumanTeam(team) {
  return occupiesSlot(team)
    && team.is_ai !== true
    && team.is_test_account !== true
    && team.is_frozen !== true;
}

function byPoolIndex(a, b) {
  return (Number(a.pool_index) || 0) - (Number(b.pool_index) || 0);
}

/**
 * Tal pr. aktiv seniorpulje: menneskehold, optagne pladser, frie computerpladser.
 * En pulje har plads, når den har en fri computerplads (holdet overtager den) eller
 * står under POOL_TARGET_SIZE (fx en Division 3-gruppe uden mennesker og uden AI).
 *
 * @param {{ pools?: any[], teams?: any[] }} args
 * @returns {Array<{ pool: object, tier: number, humans: number, occupancy: number,
 *                   aiSlots: number, hasRoom: boolean }>}
 */
export function summarizePools({ pools = [], teams = [] } = {}) {
  const stats = new Map();
  for (const pool of (pools || []).filter(isActivePool)) {
    stats.set(String(pool.id), { pool, tier: Number(pool.tier), humans: 0, occupancy: 0, aiSlots: 0, hasRoom: false });
  }
  for (const team of teams || []) {
    if (team?.league_division_id == null) continue;
    const s = stats.get(String(team.league_division_id));
    if (!s) continue;
    if (occupiesSlot(team)) s.occupancy += 1;
    if (isFreeAiSlot(team)) s.aiSlots += 1;
    if (isHumanTeam(team)) s.humans += 1;
  }
  for (const s of stats.values()) s.hasRoom = s.aiSlots > 0 || s.occupancy < POOL_TARGET_SIZE;
  return [...stats.values()];
}

// Ved lige mange menneskehold: først gruppen med en tom plads (lavest optaget, så
// intet AI-hold skal vige), så flest frie computerpladser, så laveste pool_index.
function compareSameHumans(a, b) {
  return (a.occupancy - b.occupancy) || (b.aiSlots - a.aiSlots) || byPoolIndex(a.pool, b.pool);
}

// Gruppen med færrest menneskehold. Kun grupper med plads.
function compareTargetGroups(a, b) {
  return (a.humans - b.humans) || compareSameHumans(a, b);
}

// Målgruppen vælges blandt grupperne MED plads: en fuld gruppe kan ikke modtage holdet,
// så dens menneskehold er ikke relevante for 16-reglen (review-fund, tolkning af issuet).
// Pladsmangel og 16-reglen er to uafhængige trin og kan tilsammen give to trin ned
// (fx fuld Division 1 → Division 2 med 16+ → Division 3); vist for ejeren i PR'en.
function targetGroupInTier(summary, tier) {
  const candidates = summary.filter((s) => s.tier === tier && s.hasRoom).sort(compareTargetGroups);
  return candidates[0] ?? null;
}

function clampTier(value) {
  const t = Math.trunc(Number(value));
  if (!Number.isFinite(t)) return null;
  return Math.min(Math.max(t, MIN_DIVISION), MAX_DIVISION);
}

/**
 * Startdivisionen for et hjemvendt hold, før pladsreglerne.
 *
 * @param {{ bestDivision?: number|null, ownSeniorRiders?: number|null }} args
 *   bestDivision: den højeste (laveste tal) division holdet har kørt mindst ét løb i.
 *   ownSeniorRiders: egne seniorryttere FØR opfyldning med starterryttere.
 * @returns {{ tier: number, cappedFromD1: boolean }}
 */
export function returningStartTier({ bestDivision = null, ownSeniorRiders = 0 } = {}) {
  const best = bestDivision == null ? null : clampTier(bestDivision);
  let tier = best == null ? RETURNING_FLOOR_TIER : Math.min(best, RETURNING_FLOOR_TIER);
  let cappedFromD1 = false;
  const own = Number(ownSeniorRiders);
  if (tier === MIN_DIVISION && !(Number.isFinite(own) && own >= RETURNING_D1_MIN_OWN_RIDERS)) {
    tier = MIN_DIVISION + 1;
    cappedFromD1 = true;
  }
  return { tier, cappedFromD1 };
}

/**
 * Puljen et hjemvendt hold lander i.
 *
 * @param {{ bestDivision?: number|null, ownSeniorRiders?: number|null,
 *           pools?: any[], teams?: any[] }} args
 *   pools: league_divisions-rækker ({ id, tier, pool_index, label?, retired_at?, squad? })
 *   teams: holdrækker ({ league_division_id, is_ai, is_bank, is_test_account,
 *          is_frozen, retired_at, pending_removal_at })
 * @returns {{ poolId: any, tier: number, poolIndex: number|null, label: string|null,
 *             aiSlots: number, humans: number, startTier: number, cappedFromD1: boolean,
 *             steppedDownForHumans: boolean,
 *             reason: "target"|"human_step_down"|"no_room_step_down"|"bottom_fallback" }|null}
 */
export function pickReturningPool({ bestDivision = null, ownSeniorRiders = 0, pools = [], teams = [] } = {}) {
  const { tier: startTier, cappedFromD1 } = returningStartTier({ bestDivision, ownSeniorRiders });
  const summary = summarizePools({ pools, teams });
  let steppedDownForHumans = false;
  let droppedForRoom = false;

  for (let t = startTier; t <= COMEBACK_BOTTOM_TIER; t += 1) {
    const group = targetGroupInTier(summary, t);
    if (!group) {
      droppedForRoom = true;
      continue;
    }
    if (!steppedDownForHumans && group.humans >= RETURNING_HUMAN_STEP_DOWN && t < RETURNING_FLOOR_TIER) {
      steppedDownForHumans = true;
      continue;
    }
    const reason = droppedForRoom ? "no_room_step_down" : steppedDownForHumans ? "human_step_down" : "target";
    return toPlacement(group, { startTier, cappedFromD1, steppedDownForHumans, reason });
  }

  // Ingen plads nogen steder fra startdivisionen og ned (bør ikke ske: Division 4
  // fyldes altid med AI). Hellere den mindst fyldte bundgruppe end en afvisning.
  const bottom = summary
    .filter((s) => s.tier === COMEBACK_BOTTOM_TIER)
    .sort((a, b) => (a.occupancy - b.occupancy) || byPoolIndex(a.pool, b.pool));
  if (bottom.length === 0) return null;
  return toPlacement(bottom[0], { startTier, cappedFromD1, steppedDownForHumans, reason: "bottom_fallback" });
}

/**
 * Puljen en ny manager lander i: Division 3 eller 4, gruppen med færrest
 * menneskehold; Division 3 ved lighed. Uden plads nogen steder: den mindst fyldte
 * gruppe i Division 4. Uden puljer overhovedet: null.
 *
 * @param {{ pools?: any[], teams?: any[] }} args
 * @returns {{ poolId: any, tier: number, poolIndex: number|null, label: string|null,
 *             aiSlots: number, humans: number, reason: "fewest_humans"|"bottom_fallback" }|null}
 */
export function pickNewManagerPool({ pools = [], teams = [] } = {}) {
  const summary = summarizePools({ pools, teams }).filter((s) => NEW_MANAGER_TIERS.includes(s.tier));
  const tierOrder = (s) => NEW_MANAGER_TIERS.indexOf(s.tier);
  const withRoom = summary
    .filter((s) => s.hasRoom)
    .sort((a, b) => (a.humans - b.humans) || (tierOrder(a) - tierOrder(b)) || compareSameHumans(a, b));
  if (withRoom.length > 0) return toPlacement(withRoom[0], { reason: "fewest_humans" });

  const bottom = summary
    .filter((s) => s.tier === COMEBACK_BOTTOM_TIER)
    .sort((a, b) => (a.occupancy - b.occupancy) || byPoolIndex(a.pool, b.pool));
  if (bottom.length === 0) return null;
  return toPlacement(bottom[0], { reason: "bottom_fallback" });
}

function toPlacement(group, extra) {
  const { pool } = group;
  return {
    poolId: pool.id,
    tier: Number(pool.tier),
    poolIndex: pool.pool_index == null ? null : Number(pool.pool_index),
    label: pool.label ?? null,
    aiSlots: group.aiSlots,
    humans: group.humans,
    ...extra,
  };
}
