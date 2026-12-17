// backend/lib/tierTerrainPlan.js
// #9431: hvilket terræn KAN et løbsudvalg køre, og kan det nå divisionens mål?
//
// Terræntrinnet (tierRaceSelection.rebalanceTierTerrain) vælger løb, FØR etaperne er trukket. Det
// skal derfor kende et løbs faktiske terræn uden at kende trækket. Det kan det: et løbs garantier
// (type, signatur, fast rute) er de samme i hver sæson, og de frie etaper fordeles bagefter efter
// kvote (s5TierTerrainQuota). Her bruges generatorens egne pladser og den samme kvote-fordeling, så
// trinnet regner på præcis de regler der senere bygger etaperne, og dommen er kalenderens egne
// porte (§5, §6 pr. division, §6b) — ikke en kopi af dem.
//
// Seedet er løbets identitet UDEN sæson: samme katalog giver samme udvalg i hver sæson, og en
// pulje der vågner midt i sæsonen, får samme udvalg som sine søsterpuljer.
//
// Ren: ingen DB. Deterministisk.

import { generateRaceStageProfiles, s5StageRaceFillerSlots } from "./raceStageProfileGenerator.js";
import { allocateS5TierFillers, tierTerrainLoss } from "./s5TierTerrainQuota.js";
import {
  TIER_UNIFORM_TARGET_FRACTIONS, TIER_UNIFORM_TOLERANCE_PP,
  computeCompositionStats, computeUniformTierStats, detectCompositionViolations, detectUniformTierViolations,
  tierCompositionTolerancePp,
} from "./calendarCompositionTargets.js";
import {
  CLASS_STAGE_LENGTH_BAND, TIER_MOUNTAIN_FREE_STAGE_RACE_MIN, TIER_ONE_DAY_SHARE_MIN, TIER_TERRAIN_FAMILY_MIN,
  computeTierCoverageStats, detectCoverageViolations, detectTerrainBandViolations,
} from "./tierCalendarGuarantees.js";

// De frie etaper er et træk, og et enkelt træk kan ligge uheldigt. Gen-trækket prøver flere, så et
// udvalg er først brudt, når ingen af disse træk når målene. Ellers byttes der løb uden grund.
export const TERRAIN_PLAN_DRAWS = 12;

const DIRT_TYPES = new Set(["cobbles", "gravel"]);
const HIGH_MOUNTAIN = "high_mountain";
/** @param {string[]} types @param {(t: string) => boolean} match */
const countOf = (types, match) => types.filter(match).length;

/**
 * Kalenderens terræn-porte for én division: §5 (gulve og bånd), §6 pr. division og §6b. Delt af
 * terræntrinnet (kan målene nås?) og gen-trækket (blev de nået?), så de to aldrig dømmer forskelligt.
 * @param {{ tier: number, seasonNumber: number, rows: Array<{ id: string, race_type: string, race_class: string|null, stages: number, race_identity_type?: string|null }>,
 *   profiles: any[][], classStageLengthBand?: any, oneDayShareMin?: any, terrainFamilyMin?: any, mountainFreeMin?: any }} args
 *   profiles  etaperne pr. løb, i samme rækkefølge som rows
 * @returns {string[]}
 */
export function tierTerrainViolations({
  tier, seasonNumber, rows, profiles, classStageLengthBand = CLASS_STAGE_LENGTH_BAND, oneDayShareMin = TIER_ONE_DAY_SHARE_MIN,
  terrainFamilyMin = TIER_TERRAIN_FAMILY_MIN, mountainFreeMin = TIER_MOUNTAIN_FREE_STAGE_RACE_MIN,
}) {
  const coverage = computeTierCoverageStats(/** @type {any} */ ({
    raceRows: rows.map((r) => ({ pool_race_id: r.id, race_type: r.race_type, stages: r.stages, race_class: r.race_class })),
    profilesByPoolRaceId: new Map(rows.map((r, i) => [r.id, profiles[i]])), classStageLengthBand,
    identityTypeByPoolRaceId: new Map(rows.map((r) => [r.id, r.race_identity_type ?? null])),
  }));
  const races = profiles.map((stages) => ({ stages }));
  const label = `tier ${tier}`;
  return [
    ...detectCoverageViolations(/** @type {any} */ ({ tier, stats: coverage, oneDayShareMin, terrainFamilyMin, mountainFreeMin })),
    ...detectTerrainBandViolations({ tier, stats: coverage }),
    ...detectCompositionViolations({
      stats: computeCompositionStats(races), label, applyMinRaceDayTolerance: true,
      tolerancePp: tierCompositionTolerancePp(tier, seasonNumber),
    }).violations,
    ...detectUniformTierViolations({ stats: computeUniformTierStats(races), label }).violations,
  ];
}

/**
 * @param {{ tier: number, seasonNumber: number, classStageLengthBand?: any, oneDayShareMin?: any,
 *   terrainFamilyMin?: any, mountainFreeMin?: any }} args
 *   gulvene er kalderens egne (samme overrides som dæknings-verifikationen)
 */
export function makeTierTerrainPlanner({
  tier, seasonNumber, classStageLengthBand, oneDayShareMin, terrainFamilyMin, mountainFreeMin,
}) {
  /** @type {Map<string, any>} */
  const cache = new Map();

  /** Løbets garanterede etaper + de frie pladser (kun etapeløb). @param {any} row */
  const terrainOf = (row) => {
    const hit = cache.get(row.id);
    if (hit) return hit;
    const race = { ...row, season_id: null, season_variant: 0, season_number: seasonNumber };
    const slots = row.race_type === "stage_race" ? s5StageRaceFillerSlots(race) : null;
    let fixed = slots?.guaranteed;
    if (!fixed) {
      fixed = generateRaceStageProfiles(race, /** @type {any} */ ({ profileModel: "s5" })).map((/** @type {any} */ s) => s.profile_type);
      // En bjergklassiker uden fast rute er bjerg eller højbjerg efter trækket. Gen-trækket kan nå
      // begge, så i spørgsmålet "kan målet nås" tæller den som højbjerg.
      if (row.terrain_archetype === "mountain_classic" && !row.authored_route) fixed = [HIGH_MOUNTAIN];
    }
    const free = slots?.natural.length ?? 0;
    const optional = slots?.options.includes(HIGH_MOUNTAIN) ? free : 0;
    const terrain = {
      fixed, slots: free ? { id: row.id, ...slots } : null, natural: slots?.natural ?? [],
      dirt: countOf(fixed, (t) => DIRT_TYPES.has(t)),
      highMountain: countOf(fixed, (t) => t === HIGH_MOUNTAIN),
      highMountainMax: countOf(fixed, (t) => t === HIGH_MOUNTAIN) + optional,
      flat: fixed.length === 1 && fixed[0] === "flat",
      fixedRoute: row.authored_route != null,
      type: row.race_identity_type ?? null,
      key: [row.race_identity_type ?? "", row.stages, [...fixed].sort(), free, [...(slots?.options ?? [])].sort()].join("|"),
    };
    cache.set(row.id, terrain);
    return terrain;
  };

  /** @type {Map<string, any>} */
  const slotCache = new Map();
  /** Løbets frie pladser i ét bestemt træk; garantierne er de samme i alle. @param {any} row @param {number} draw */
  const slotsOf = (row, draw) => {
    const terrain = terrainOf(row);
    if (!terrain.slots || draw === 0) return terrain.slots;
    const key = `${row.id}:${draw}`;
    if (!slotCache.has(key)) {
      slotCache.set(key, { id: row.id, ...s5StageRaceFillerSlots({ ...row, season_id: null, season_variant: draw, season_number: seasonNumber }) });
    }
    return slotCache.get(key);
  };

  /** Udvalgets terræn i ét træk efter kvote-fordelingen, dømt af kalenderens egne porte. @param {any[]} rows @param {number} draw */
  const evaluateDraw = (rows, draw) => {
    const terrains = rows.map((row) => {
      const slots = slotsOf(row, draw);
      return { ...terrainOf(row), slots, natural: slots?.natural ?? [] };
    });
    /** @type {Record<string, number>} */
    const counts = {};
    for (const t of terrains) for (const type of [...t.fixed, ...t.natural]) counts[type] = (counts[type] ?? 0) + 1;
    const { fillerById } = allocateS5TierFillers({ tier, counts, slots: terrains.map((t) => t.slots).filter(Boolean), s6: true, s7: true });
    const profiles = rows.map((row, i) => [...terrains[i].fixed, ...(fillerById.get(row.id) ?? terrains[i].natural)].map((profile_type) => ({ profile_type })));
    /** @type {Record<string, number>} */
    const planned = {};
    for (const s of profiles.flat()) planned[s.profile_type] = (planned[s.profile_type] ?? 0) + 1;
    const violations = tierTerrainViolations({ tier, seasonNumber, rows, profiles, classStageLengthBand, oneDayShareMin, terrainFamilyMin, mountainFreeMin });
    const stages = rows.reduce((s, r) => s + r.stages, 0);
    const share = (/** @type {"cobbles"|"high_mountain"} */ axis, /** @type {number} */ side) => stages * (TIER_UNIFORM_TARGET_FRACTIONS[axis] + (side * TIER_UNIFORM_TOLERANCE_PP) / 100);
    const sum = (/** @type {string} */ field) => terrains.reduce((s, t) => s + t[field], 0);
    return {
      violations, loss: tierTerrainLoss(planned, tier, { s6: true, s7: true }), counts: planned,
      // Garanterede brosten-/grusetaper over loftet, og højbjergetaper der mangler, selv om hver fri plads blev brugt.
      dirtOver: Math.max(0, sum("dirt") - Math.floor(share("cobbles", 1) + 1e-9)),
      highMountainShort: Math.max(0, Math.ceil(share(HIGH_MOUNTAIN, -1) - 1e-9) - sum("highMountainMax")),
    };
  };

  /** Kan udvalget nå målene? Det første træk uden brud vinder; ellers det med færrest. @param {any[]} rows */
  const evaluate = (rows) => {
    let best = evaluateDraw(rows, 0);
    for (let draw = 1; best.violations.length && draw < TERRAIN_PLAN_DRAWS; draw++) {
      const next = evaluateDraw(rows, draw);
      if (next.violations.length < best.violations.length || (next.violations.length === best.violations.length && next.loss < best.loss)) best = next;
    }
    return best;
  };

  return { describe: terrainOf, evaluate };
}
