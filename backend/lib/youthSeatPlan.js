// #8931 · Fulde ungdomsfelter: hvem sidder på en ungdomsplads, og hvem kan starte.
//
// Ejer-beslutninger 30/11 (issue #8931, inkl. runde 2):
//   - 24 hold i hver gruppe. Mennesker først; AI med startbar trup fylder resten.
//   - Ingen aktive managerhold flyttes eller smides ud. Kun parkerede holds pladser
//     frigives og byttes, plads for plads i samme gruppe, til startbare AI-hold.
//   - Et AI-hold der kun sidder i den ene trup tager også den anden; dernæst
//     gruppeløse AI-hold (til junior: flest egne juniorer først).
//   - AI-hold i juniorgrupper fyldes op til AI_JUNIOR_TARGET juniorer fra de ledige
//     ryttere på juniorernes aldersloft. Aldrig yngre ledige, aldrig de mest
//     værdifulde ledige (de bliver på markedet); deterministisk rækkefølge,
//     først op til gulvet for alle, så round-robin efter størst mangel.
//   - Et nyt hold får først en ungdomsplads, når truppen er startbar.
//
// "Startbar" er ÉN regel, delt med raceEntryGenerator og raceRunner: mindst
// MIN_RACE_ENTRIES ryttere i truppen, som er løbsberettigede (riderEligibility:
// trup, ikke pensioneret, inden for løbets aldersgrænse i sæsonen), ikke venter på
// et holdskifte og ikke er skadet på dagen.
//
// Plan-funktionerne er RENE (ingen I/O), så engangsscriptet
// (backend/scripts/repairYouthSeats8931.mjs) kan prøvekøres og testes. Nederst
// ligger én lille læse-adapter, som nye hold og comebacks bruger til gaten.
import { createHash } from "node:crypto";
import { MIN_RACE_ENTRIES } from "./raceAutopick.js";
import {
  YOUTH_GROUP_SIZE, YOUTH_GROUP_TIER, YOUTH_POOL_SQUADS, isEligibleAiTeam,
} from "./youthPoolAssignment.js";
import { isEligibleRider, isRiderInjured, applyRiderEligibilityFilter } from "./riderEligibility.js";
import { SQUAD_CAPS, CLUB_RIDER_CAP, SQUAD_MAX_AGE } from "./squads.js";
import { ageForSeason } from "./riderSeasonAge.js";
import { copenhagenDateString } from "./copenhagenTime.js";
import { resolveContractSeasonNumber } from "./contractSeed.js";
import { fetchAllRowsChunkedIn } from "./supabasePagination.js";

/** Ejer 30/11 runde 2: juniorer pr. AI-hold i en juniorgruppe (én over gulvet mod skader). */
export const AI_JUNIOR_TARGET = 7;

/** Ejer 30/11 runde 2: den øverste andel af de ledige juniorer på markedsværdi bliver på markedet. */
export const FREE_JUNIOR_TOP_VALUE_SHARE_KEPT = 0.1;

export const YOUTH_SEAT_SQUADS = YOUTH_POOL_SQUADS;

/** Holdets FK-kolonne for en ungdomstrup. */
export function youthSeatColumn(squad) {
  if (squad === "u23") return "u23_league_division_id";
  if (squad === "junior") return "junior_league_division_id";
  throw new Error(`youthSeatColumn: ukendt ungdomstrup '${squad}'`);
}

/** Kan holdet stille op med `count` løbsberettigede ryttere i truppen? */
export function isStartableCount(count) {
  return Number(count) >= MIN_RACE_ENTRIES;
}

/**
 * Er rytteren løbsberettiget i truppens ungdomsløb på dagen? Samme led som
 * generatoren: trup + ikke pensioneret + aldersgrænse (isEligibleRider med
 * sæsonnummer), ingen afventende holdskifte, ikke skadet.
 */
export function isRaceEligibleYouthRider(rider, { squad, seasonNumber, todayStr, injuredUntil = null }) {
  if (!rider || rider.pending_team_id != null) return false;
  // isEligibleRider's JSDoc mangler seasonNumber (aldersgaten, #6964); argumentet er gyldigt.
  if (!isEligibleRider(rider, /** @type {any} */ ({ squad, seasonNumber }))) return false;
  return !isRiderInjured(injuredUntil, todayStr);
}

/**
 * Antal løbsberettigede ryttere pr. hold og ungdomstrup.
 * @returns {Map<string, {u23:number, junior:number}>}
 */
export function countStartableBySquad(riders, { seasonNumber, todayStr, injuredUntilByRider = new Map() }) {
  const out = new Map();
  for (const r of riders || []) {
    if (!r?.team_id || !YOUTH_SEAT_SQUADS.includes(r.squad)) continue;
    const ok = isRaceEligibleYouthRider(r, {
      squad: r.squad, seasonNumber, todayStr, injuredUntil: injuredUntilByRider.get(r.id) ?? null,
    });
    if (!ok) continue;
    if (!out.has(r.team_id)) out.set(r.team_id, { u23: 0, junior: 0 });
    out.get(r.team_id)[r.squad] += 1;
  }
  return out;
}

/**
 * Gaten for et NYT hold (eller et comeback): plads kun ved startbar trup.
 * Et ikke-startbart hold får ingen plads, og intet AI-hold viger for det.
 */
export function newTeamSeatDecision(startableCount) {
  const count = Number(startableCount) || 0;
  if (isStartableCount(count)) return { allowed: true, missing: 0 };
  return { allowed: false, missing: MIN_RACE_ENTRIES - count, reason: "not_startable" };
}

/** Et parkeret (ikke pensioneret) managerhold frigiver sine ungdomspladser. */
export function isReleasableSeatHolder(team) {
  return !!team && team.is_ai !== true && team.parked_at != null && team.retired_at == null;
}

/** Deterministisk rækkefølge for ledige ryttere (spreder kvaliteten, uafhængig af indsættelse). */
export function stableRiderOrderKey(riderId) {
  return createHash("md5").update(String(riderId)).digest("hex");
}

const byId = (a, b) => String(a).localeCompare(String(b), "en");

/**
 * De ledige juniorer AI-holdene må få. Puljen er ledige, ikke-pensionerede ryttere
 * på præcis juniorernes aldersloft i sæsonen, uden afventende holdskifte og ikke
 * spærret (aktiv auktion, åbent intake-tilbud). Den øverste andel på markedsværdi
 * bliver på markedet (ved lighed på grænsen bliver alle med samme værdi). Skadede
 * tildeles ikke. Rækkefølgen er stableRiderOrderKey.
 */
export function selectFreeJuniorCandidates({
  riders, seasonNumber, todayStr, injuredUntilByRider = new Map(), blockedRiderIds = new Set(),
  keptTopShare = FREE_JUNIOR_TOP_VALUE_SHARE_KEPT,
}) {
  const ageCap = SQUAD_MAX_AGE.junior;
  const pool = (riders || []).filter((r) => r
    && r.team_id == null
    && r.is_retired !== true
    && r.pending_team_id == null
    && !blockedRiderIds.has(r.id)
    && ageForSeason(r.birthdate ?? null, seasonNumber) === ageCap);
  const value = (r) => Number(r.market_value) || 0;
  const keptCount = Math.ceil(pool.length * keptTopShare);
  const byValueDesc = [...pool].sort((a, b) => value(b) - value(a) || byId(a.id, b.id));
  const threshold = keptCount > 0 ? value(byValueDesc[keptCount - 1]) : Infinity;
  const kept = pool.filter((r) => keptCount > 0 && value(r) >= threshold);
  const keptIds = new Set(kept.map((r) => r.id));
  const injured = pool.filter((r) => !keptIds.has(r.id) && isRiderInjured(injuredUntilByRider.get(r.id) ?? null, todayStr));
  const injuredIds = new Set(injured.map((r) => r.id));
  const candidates = pool
    .filter((r) => !keptIds.has(r.id) && !injuredIds.has(r.id))
    .sort((a, b) => stableRiderOrderKey(a.id).localeCompare(stableRiderOrderKey(b.id)) || byId(a.id, b.id));
  return {
    poolSize: pool.length,
    keptOnMarket: kept.length,
    injured: injured.length,
    candidates: candidates.map((r) => r.id),
  };
}

function seatOf(team, squad, activePoolIds) {
  const poolId = team?.[youthSeatColumn(squad)] ?? null;
  return poolId != null && activePoolIds.has(poolId) ? poolId : null;
}

/**
 * Engangsplanen for S6 (#8931). Ren og deterministisk.
 *
 * @param {object} [p]
 * @param {Array<any>} [p.pools]  ungdomsgrupper ({ id, squad, pool_index, tier?, retired_at? })
 * @param {Array<any>} [p.teams]  alle hold (is_ai, parked_at, retired_at, ... + begge FK'er)
 * @param {Map<string,{u23:number,junior:number}>} [p.startable]  løbsberettigede pr. hold og trup
 * @param {(teamId:string, squad:string)=>boolean} [p.isTrainOnly]  managerens "Train only"
 * @param {Set<string>} [p.raceBoundTeamIds]  hold i et startet, uafsluttet ungdomsløb (vælges ikke)
 * @param {Map<string,{total:number,junior:number}>} [p.rosterCounts]  hele truppen (til lofterne)
 * @param {string[]} [p.freeJuniorCandidates]  ordnede rytter-id'er fra selectFreeJuniorCandidates
 * @param {number} [p.groupSize]
 * @param {number} [p.juniorTarget]
 * @returns plan med releases, fills, riderAssignments, groups og shortfalls
 */
export function planYouthSeatRepair({
  pools = [], teams = [], startable = new Map(), isTrainOnly = () => false,
  raceBoundTeamIds = new Set(), rosterCounts = new Map(), freeJuniorCandidates = [],
  groupSize = YOUTH_GROUP_SIZE, juniorTarget = AI_JUNIOR_TARGET,
} = {}) {
  const teamById = new Map(teams.filter(Boolean).map((t) => [t.id, t]));
  const countOf = (id, squad) => startable.get(id)?.[squad] ?? 0;
  const activePools = pools.filter((p) => p && YOUTH_SEAT_SQUADS.includes(p.squad)
    && (p.tier == null || p.tier === YOUTH_GROUP_TIER) && p.retired_at == null);
  const activePoolIds = new Set(activePools.map((p) => p.id));

  // Startende i dag: startbar trup og (for managere) ikke "Train only".
  const startsNow = (team, squad, extra = 0) => !!team
    && isStartableCount(countOf(team.id, squad) + extra)
    && !(team.is_ai !== true && isTrainOnly(team.id, squad));
  // Til fordelingen: juniorgruppernes AI-hold fyldes op, så de tælles som startende.
  const isStarter = (team, squad) => !!team
    && ((team.is_ai === true && squad === "junior") || startsNow(team, squad));

  const releases = [];
  const otherInvalidHolders = [];
  const groupsBySquad = new Map();
  for (const squad of YOUTH_SEAT_SQUADS) {
    const groups = activePools.filter((p) => p.squad === squad)
      .sort((a, b) => a.pool_index - b.pool_index)
      .map((p) => ({
        poolId: p.id, poolIndex: p.pool_index, squad, members: /** @type {string[]} */ ([]),
        sizeBefore: 0, startersBefore: 0, starters: 0, filled: 0,
      }));
    const byPool = new Map(groups.map((g) => [g.poolId, g]));
    for (const t of [...teamById.values()].sort((a, b) => byId(a.id, b.id))) {
      const g = byPool.get(seatOf(t, squad, activePoolIds));
      if (!g) continue;
      g.sizeBefore += 1;
      if (startsNow(t, squad) && !isReleasableSeatHolder(t)) g.startersBefore += 1;
      if (isReleasableSeatHolder(t)) {
        releases.push({ teamId: t.id, squad, poolId: g.poolId });
        continue;
      }
      const invalid = t.is_ai === true ? !isEligibleAiTeam(t)
        : (t.is_bank === true || t.is_frozen === true || t.is_test_account === true || t.retired_at != null);
      if (invalid) otherInvalidHolders.push({ teamId: t.id, squad, poolId: g.poolId });
      g.members.push(t.id);
    }
    for (const g of groups) g.starters = g.members.filter((id) => isStarter(teamById.get(id), squad)).length;
    groupsBySquad.set(squad, groups);
  }

  const seatAfter = new Map(); // `${teamId}|${squad}` → poolId
  for (const [squad, groups] of groupsBySquad) {
    for (const g of groups) for (const id of g.members) seatAfter.set(`${id}|${squad}`, g.poolId);
  }
  const hasSeat = (id, squad) => seatAfter.has(`${id}|${squad}`);

  const candidateAi = [...teamById.values()]
    .filter((t) => isEligibleAiTeam(t) && !raceBoundTeamIds.has(t.id))
    .sort((a, b) => byId(a.id, b.id));

  // Plads til flere juniorer under trup- og klubloftet.
  const juniorRoom = (id) => {
    const rc = rosterCounts.get(id) || { total: 0, junior: 0 };
    return Math.max(0, Math.min(SQUAD_CAPS.junior - rc.junior, CLUB_RIDER_CAP - rc.total));
  };

  const fills = [];
  const fillSquad = (squad, ordered, canSeat = (/** @type {any} */ _team) => true) => {
    const groups = groupsBySquad.get(squad) || [];
    const queue = [...ordered];
    for (;;) {
      const open = groups.filter((g) => g.members.length < groupSize);
      if (!open.length || !queue.length) break;
      open.sort((a, b) => a.starters - b.starters || a.poolIndex - b.poolIndex);
      const g = open[0];
      const team = queue.shift();
      if (!canSeat(team)) continue;
      g.members.push(team.id);
      g.filled += 1;
      if (isStarter(team, squad)) g.starters += 1;
      seatAfter.set(`${team.id}|${squad}`, g.poolId);
      fills.push({ teamId: team.id, squad, poolId: g.poolId });
    }
    return groups.reduce((n, g) => n + Math.max(0, groupSize - g.members.length), 0);
  };

  // #8931 ejer 30/11 (Codex P1 på #8935): et AI-hold i en juniorgruppe skal have
  // mindst MIN_RACE_ENTRIES startbare juniorer. Pladsen gives kun, hvis de manglende
  // kan RESERVERES blandt de konkrete ledige juniorer, ikke alene ud fra trupplads.
  // AI-hold der allerede sidder i en juniorgruppe reserverer først.
  const toFloor = (t) => Math.max(0, MIN_RACE_ENTRIES - countOf(t.id, "junior"));
  let juniorSupplyLeft = freeJuniorCandidates.length;
  for (const k of seatAfter.keys()) {
    if (!k.endsWith("|junior")) continue;
    const t = teamById.get(k.slice(0, -"|junior".length));
    if (t && t.is_ai === true && isEligibleAiTeam(t)) juniorSupplyLeft -= Math.min(toFloor(t), juniorRoom(t.id));
  }
  const juniorFeasible = (t) => toFloor(t) <= juniorRoom(t.id);
  const reserveJuniors = (t) => {
    const needed = toFloor(t);
    if (needed > juniorSupplyLeft || needed > juniorRoom(t.id)) return false;
    juniorSupplyLeft -= needed;
    return true;
  };
  const juniorCandidates = candidateAi.filter((t) => !hasSeat(t.id, "junior") && juniorFeasible(t));
  const juniorOrdered = [
    ...juniorCandidates.filter((t) => hasSeat(t.id, "u23")),
    ...juniorCandidates.filter((t) => !hasSeat(t.id, "u23")).sort((a, b) => (
      countOf(b.id, "junior") - countOf(a.id, "junior")
    ) || (
      Number(isStartableCount(countOf(b.id, "u23"))) - Number(isStartableCount(countOf(a.id, "u23")))
    ) || byId(a.id, b.id)),
  ];
  const juniorSeatsOpen = fillSquad("junior", juniorOrdered, reserveJuniors);

  // U23: først de AI-hold der allerede sad i en juniorgruppe, så dem der lige har
  // fået en juniorplads (samme klubber i begge trupper), så de øvrige.
  const newJunior = new Set(fills.filter((f) => f.squad === "junior").map((f) => f.teamId));
  const u23Candidates = candidateAi.filter((t) => !hasSeat(t.id, "u23") && isStartableCount(countOf(t.id, "u23")));
  const u23Ordered = [
    ...u23Candidates.filter((t) => hasSeat(t.id, "junior") && !newJunior.has(t.id)),
    ...u23Candidates.filter((t) => newJunior.has(t.id)),
    ...u23Candidates.filter((t) => !hasSeat(t.id, "junior")),
  ];
  const u23SeatsOpen = fillSquad("u23", u23Ordered);

  // Juniorer til AI-holdene i juniorgrupperne: round-robin efter størst mangel.
  const juniorAi = [...seatAfter.keys()]
    .filter((k) => k.endsWith("|junior"))
    .map((k) => teamById.get(k.slice(0, -"|junior".length)))
    .filter((t) => t && t.is_ai === true && isEligibleAiTeam(t))
    .sort((a, b) => byId(a.id, b.id));
  const need = new Map(juniorAi.map((t) => [
    t.id, Math.max(0, Math.min(juniorTarget - countOf(t.id, "junior"), juniorRoom(t.id))),
  ]));
  /** @type {Map<string, number>} */
  const given = new Map(juniorAi.map((t) => [t.id, 0]));
  const givenTo = (id) => given.get(id) ?? 0;
  const riderAssignments = [];
  // To runder (ejer 30/11): først op til gulvet for alle, derefter mod målet.
  // Inden for en runde går rytteren til holdet med størst mangel.
  const floorNeed = (t) => Math.min(toFloor(t), need.get(t.id) ?? 0);
  const queue = [...freeJuniorCandidates];
  for (const capOf of [floorNeed, (t) => need.get(t.id) ?? 0]) {
    while (queue.length) {
      /** @type {{ id: string, left: number } | null} */
      let best = null;
      for (const t of juniorAi) {
        const left = capOf(t) - givenTo(t.id);
        if (left <= 0) continue;
        if (!best || left > best.left) best = { id: t.id, left };
      }
      if (!best) break;
      const riderId = /** @type {string} */ (queue.shift());
      given.set(best.id, givenTo(best.id) + 1);
      riderAssignments.push({ riderId, teamId: best.id });
    }
  }
  const juniorAiAfter = juniorAi.map((t) => ({ teamId: t.id, before: countOf(t.id, "junior"), after: countOf(t.id, "junior") + givenTo(t.id) }));

  const groups = [];
  for (const [squad, gs] of groupsBySquad) {
    for (const g of gs) {
      const extraFor = (id) => (squad === "junior" ? (given.get(id) ?? 0) : 0);
      groups.push({
        squad, poolId: g.poolId, poolIndex: g.poolIndex,
        sizeBefore: g.sizeBefore, sizeAfter: g.members.length,
        startersBefore: g.startersBefore,
        startersAfter: g.members.filter((id) => startsNow(teamById.get(id), squad, extraFor(id))).length,
        released: releases.filter((r) => r.poolId === g.poolId).length, filled: g.filled,
      });
    }
  }

  return {
    releases,
    fills,
    riderAssignments,
    groups,
    otherInvalidHolders,
    juniorAi: juniorAiAfter,
    shortfalls: {
      seatsOpen: { u23: u23SeatsOpen, junior: juniorSeatsOpen },
      juniorAiBelowMin: juniorAiAfter.filter((r) => !isStartableCount(r.after)).map((r) => r.teamId),
      juniorAiBelowTarget: juniorAiAfter.filter((r) => r.after < juniorTarget).map((r) => r.teamId),
    },
    writeCount: releases.length + fills.length + riderAssignments.length,
  };
}

/**
 * Parkerede holds AUTO-udfyldte rækker i ikke-startede ungdomsløb (slettes). De
 * manuelle rækker røres ikke; de tælles, så ejeren ser dem i prøvekørslen.
 */
export function selectStaleYouthEntries({ entries = [], races = [], releasedTeamIds = new Set() }) {
  const notStarted = new Set(races
    .filter((r) => YOUTH_SEAT_SQUADS.includes(r.squad) && (r.status ?? "scheduled") === "scheduled" && Number(r.stages_completed ?? 0) === 0)
    .map((r) => r.id));
  const stale = entries.filter((e) => releasedTeamIds.has(e.team_id) && notStarted.has(e.race_id));
  return {
    toDelete: stale.filter((e) => e.is_auto_filled === true),
    manualKept: stale.filter((e) => e.is_auto_filled !== true),
  };
}

// ── Læse-adapter (I/O) ───────────────────────────────────────────────────────

/**
 * Løbsberettigede ungdomsryttere pr. hold for de givne hold (gaten for nye hold
 * og comebacks). Sæsonen er den, hvis løb kommer næste gang (aktiv, ellers den
 * kommende); dagen er dansk dato.
 * @param {{ supabase?: any, teamIds?: string[], seasonNumber?: number, todayStr?: string }} [args]
 * @returns {Promise<Map<string,{u23:number,junior:number}>>}
 */
export async function loadStartableYouthCounts({ supabase, teamIds, seasonNumber, todayStr } = {}) {
  const ids = [...new Set((teamIds || []).filter(Boolean))];
  if (!ids.length) return new Map();
  const season = seasonNumber ?? await resolveContractSeasonNumber(supabase);
  const today = todayStr ?? copenhagenDateString(new Date());
  const riders = [];
  for (const squad of YOUTH_SEAT_SQUADS) {
    const rows = await fetchAllRowsChunkedIn(ids, (chunk) => applyRiderEligibilityFilter(
      supabase.from("riders").select("id, team_id, squad, is_academy, is_retired, birthdate, pending_team_id").in("team_id", chunk),
      /** @type {any} */ ({ squad, seasonNumber: season }),
    ).order("id"));
    riders.push(...rows);
  }
  const injured = riders.length
    ? await fetchAllRowsChunkedIn(riders.map((r) => r.id), (chunk) => supabase.from("rider_condition")
      .select("rider_id, injured_until").in("rider_id", chunk).gte("injured_until", today).order("rider_id"))
    : [];
  const injuredUntilByRider = new Map(injured.map((c) => [c.rider_id, c.injured_until]));
  return countStartableBySquad(riders, { seasonNumber: season, todayStr: today, injuredUntilByRider });
}

/** Ét holds tal (bekvemt for gaten). */
export async function loadStartableYouthCountsForTeam({ supabase, teamId }) {
  const map = await loadStartableYouthCounts({ supabase, teamIds: [teamId] });
  return map.get(teamId) || { u23: 0, junior: 0 };
}
