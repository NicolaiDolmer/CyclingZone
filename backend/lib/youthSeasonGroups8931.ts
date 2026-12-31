// #8931: ungdomsgrupperne til en ny sæson. Ren beregning, ingen læsning eller skrivning.
//
// Ejerens krav (16/12, 21/12 og 22/12): et fast antal grupper, 24 startklare hold i hver,
// omtrent lige stærke grupper efter truppens egne resultater, managerhold først og
// computerhold valgt efter startklar trup, aldrig efter id. Kun hold, der stiller op, har plads
// (ejer 22/12): et managerhold uden nok ryttere eller med "Train only" kommer ind igen via "Deltag".
//
// Hvem der FÅR en plads (selectYouthSeats) og hvor holdene kommer hen (balanceYouthGroups) er
// to trin, så ejerens regel om managerhold uden startklar trup kun står ét sted.

import { applySeasonRollover, computeGlobalPoints } from "./globalRankFormula.js";

export type YouthSquad = "u23" | "junior";

export interface YouthTeam {
  id: string;
  isAi: boolean;
  /** Gruppen holdet sidder i nu, eller null. */
  poolId: number | null;
  /** Manageren har valgt "Train only" for truppen. */
  trainOnly: boolean;
  /** Ryttere der må køre truppens løb i den nye sæson. */
  riders: number;
  /** Ungdomsryttere der kan skaffes til et computerhold (0 for managerhold). */
  fillable: number;
}

/** Truppens egne resultater. `null` = holdet har aldrig kørt, og det er ikke det samme som 0 point. */
export type YouthStrength = ReadonlyMap<string, number | null>;

export interface StandingRow { team_id: string; squad: string; season_id: string; total_points: number | null; races: number | null }

export interface SeatSelection {
  teams: YouthTeam[];
  managersKept: string[];
  /** Mister pladsen, fordi truppen har for få ryttere. */
  managersWithoutSeat: string[];
  /** Mister pladsen, fordi truppen står på "Train only", selv om den har ryttere nok. */
  managersTrainOnly: string[];
  aiSeated: string[];
  /** Ryttere hvert computerhold mangler for at nå målet. */
  ridersNeeded: Map<string, number>;
  openSeats: number;
}

export interface YouthGroup { index: number; teamIds: string[]; strength: number; managers: number; unknown: number;
  /** Hold med ryttere nok til at starte. */
  starters: number;
}

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Samme regel som ranglisten (globalRankFormula.js), regnet på truppens egne ungdomsresultater.
 * Et hold uden et eneste kørt løb får null og aldrig 0.
 */
export function youthStrengths({ rows, seasonNumberById, squad, latestSeason }: {
  rows: readonly StandingRow[]; seasonNumberById: ReadonlyMap<string, number>; squad: YouthSquad; latestSeason: number;
}): Map<string, number | null> {
  const points = new Map<string, Map<number, number> | null>();
  for (const row of rows) {
    if (row.squad !== squad) continue;
    const season = seasonNumberById.get(row.season_id);
    if (season === undefined || season > latestSeason) continue;
    const known = points.get(row.team_id) ?? null;
    if (!(Number(row.races) > 0)) { points.set(row.team_id, known); continue; }
    const seasons = known ?? new Map<number, number>();
    points.set(row.team_id, seasons.set(season, (seasons.get(season) ?? 0) + Number(row.total_points ?? 0)));
  }
  return new Map([...points].map(([teamId, seasons]) => {
    if (seasons === null) return [teamId, null];
    let banked = 0;
    for (let s = Math.min(...seasons.keys()); s < latestSeason; s += 1) banked = applySeasonRollover(banked, seasons.get(s) ?? 0);
    return [teamId, computeGlobalPoints(banked, seasons.get(latestSeason) ?? 0)];
  }));
}

/**
 * Hvem får plads. Alle startklare managerhold først, derefter computerhold: dem der allerede kan
 * starte, så dem der mangler færrest ryttere, så de stærkeste. En trup på "Train only" stiller aldrig
 * op, så den har ingen plads (ejer 22/12).
 */
export function selectYouthSeats({ teams, strengths, seats, minStarters, aiTarget }: {
  teams: readonly YouthTeam[]; strengths: YouthStrength; seats: number; minStarters: number; aiTarget: number;
}): SeatSelection {
  const starts = (t: YouthTeam) => t.riders >= minStarters;
  const strength = (t: YouthTeam) => strengths.get(t.id) ?? -1;
  const managers = teams.filter((t) => !t.isAi);
  const keeps = (t: YouthTeam) => starts(t) && !t.trainOnly;
  const kept = managers.filter(keeps).sort(byId);
  if (kept.length > seats) throw new Error(`${kept.length} startklare managerhold, men kun ${seats} pladser`);

  const ai = teams.filter((t) => t.isAi && t.riders + t.fillable >= minStarters)
    .sort((a, b) => Number(starts(b)) - Number(starts(a)) || (starts(a) ? 0 : b.riders - a.riders) || strength(b) - strength(a) || byId(a, b))
    .slice(0, seats - kept.length);
  const ridersNeeded = new Map<string, number>();
  for (const t of ai) {
    const missing = Math.min(t.fillable, Math.max(0, aiTarget - t.riders));
    if (missing > 0) ridersNeeded.set(t.id, missing);
  }
  return {
    teams: [...kept, ...ai], managersKept: kept.map((t) => t.id), aiSeated: ai.map((t) => t.id), ridersNeeded,
    managersWithoutSeat: managers.filter((t) => t.poolId !== null && !starts(t)).sort(byId).map((t) => t.id),
    managersTrainOnly: managers.filter((t) => t.poolId !== null && starts(t) && t.trainOnly).sort(byId).map((t) => t.id),
    openSeats: seats - kept.length - ai.length,
  };
}

/** Største forskel mellem to gruppers samlede styrke, i procent af gennemsnittet. */
export function strengthSpreadPct(groups: readonly { strength: number }[]): number {
  if (!groups.length) return 0;
  const values = groups.map((g) => g.strength);
  const mean = values.reduce((n, v) => n + v, 0) / values.length;
  return mean > 0 ? ((Math.max(...values) - Math.min(...values)) / mean) * 100 : 0;
}

/**
 * Fordel holdene, så grupperne er lige store og omtrent lige stærke. Hver slags hold spredes
 * for sig med højst ét holds forskel mellem grupperne, og det samme gælder managerhold
 * og ukendte hold talt samlet, så ingen gruppe samler én slags.
 * Derefter byttes hold af SAMME slags, så længe det gør forskellen mindre. Deterministisk.
 */
export function balanceYouthGroups({ teams, strengths, groupCount, minStarters, startsAfterFill = () => false }: {
  teams: readonly YouthTeam[]; strengths: YouthStrength; groupCount: number; minStarters: number;
  startsAfterFill?: (teamId: string) => boolean;
}): YouthGroup[] {
  if (!Number.isInteger(groupCount) || groupCount < 1) throw new Error(`ugyldigt antal grupper: ${groupCount}`);
  const value = (t: YouthTeam) => strengths.get(t.id) ?? 0;
  const starts = (t: YouthTeam) => t.riders >= minStarters || startsAfterFill(t.id);
  // Rækkefølgen er valgt, så både managerhold og ukendte hold står i ét samlet stykke:
  // da spreder én omgang ad gangen dem også samlet, ikke kun inden for hver slags.
  const kind = (t: YouthTeam) => {
    const unknown = strengths.get(t.id) == null;
    const place = t.isAi ? (unknown ? 2 : 3) : unknown ? 1 : 0;
    return starts(t) ? place : place + 4;
  };
  const members: YouthTeam[][] = Array.from({ length: groupCount }, () => []);
  const ordered = [...teams].sort((a, b) => kind(a) - kind(b) || value(b) - value(a) || byId(a, b));
  // Rundt i samme retning (0 1 2 3 0 1 2 3 ...): så får to grupper aldrig mere end ét holds forskel
  // af samme slags. Styrken udlignes bagefter ved bytte.
  ordered.forEach((team, i) => members[i % groupCount].push(team));

  const sum = (list: YouthTeam[]) => list.reduce((n, t) => n + value(t), 0);
  for (let round = 0; round < 1000; round += 1) {
    const sums = members.map(sum);
    let best: { gain: number; a: number; b: number; i: number; j: number } | null = null;
    for (let a = 0; a < groupCount; a += 1) for (let b = a + 1; b < groupCount; b += 1) {
      const gap = sums[a] - sums[b];
      members[a].forEach((x, i) => members[b].forEach((y, j) => {
        if (kind(x) !== kind(y)) return;
        const moved = value(x) - value(y);
        // Kvadratsummen af de to grupper falder præcis, når byttet mindsker deres forskel.
        const gain = gap * gap - (gap - 2 * moved) ** 2;
        if (gain > 1e-6 && (!best || gain > best.gain + 1e-9)) best = { gain, a, b, i, j };
      }));
    }
    if (!best) break;
    const { a, b, i, j } = best as { a: number; b: number; i: number; j: number };
    [members[a][i], members[b][j]] = [members[b][j], members[a][i]];
  }
  return members.map((list, index) => ({
    index, teamIds: list.map((t) => t.id).sort(), strength: sum(list), managers: list.filter((t) => !t.isAi).length,
    starters: list.filter(starts).length, unknown: list.filter((t) => strengths.get(t.id) == null).length,
  }));
}

export interface YouthPool { id: number; index: number; squad: YouthSquad }
export interface SeatUpdate { teamId: string; from: number | null; to: number | null }

export interface YouthSeasonPlan {
  squad: YouthSquad;
  groups: (YouthGroup & { poolId: number })[];
  closedPoolIds: number[];
  updates: SeatUpdate[];
  ridersNeeded: { teamId: string; count: number }[];
  managersWithoutSeat: string[];
  managersTrainOnly: string[];
  spreadPct: number;
  /** Planen må ikke skrives, så længe listen ikke er tom. */
  violations: string[];
}

/** Giv hver ny gruppe den eksisterende gruppe, der flytter færrest hold. */
function matchPools(groups: readonly YouthGroup[], pools: readonly YouthPool[], currentPool: ReadonlyMap<string, number | null>): Map<number, number> {
  const stays = groups.map((g) => pools.map((p) => g.teamIds.filter((id) => currentPool.get(id) === p.id).length));
  let best: { score: number; pick: number[] } = { score: -1, pick: [] };
  const walk = (pick: number[], score: number) => {
    if (pick.length === groups.length) { if (score > best.score) best = { score, pick }; return; }
    pools.forEach((_, i) => { if (!pick.includes(i)) walk([...pick, i], score + stays[pick.length][i]); });
  };
  walk([], 0);
  return new Map(groups.map((g, i) => [g.index, pools[best.pick[i]].id]));
}

/**
 * Den samlede plan for én trup. Grupperne genbruger de laveste eksisterende gruppenumre, så
 * kalenderen (som kun kan skrives før sæsonskiftet) altid findes for dem. Alt der afviger fra
 * ejerens krav, bliver et brud og aldrig en stille tilpasning.
 */
export function buildYouthSeasonPlan({ squad, pools, teams, ineligibleSeats = [], strengths, groupCount, groupSize, minStarters, aiTarget }: {
  squad: YouthSquad; pools: readonly YouthPool[]; teams: readonly YouthTeam[]; strengths: YouthStrength;
  /** Hold der har en plads, men ikke længere må (parkeret, pensioneret, testhold). De giver den altid fra sig. */
  ineligibleSeats?: readonly { id: string; poolId: number }[];
  groupCount: number; groupSize: number; minStarters: number; aiTarget: number;
}): YouthSeasonPlan {
  const own = pools.filter((p) => p.squad === squad).sort((a, b) => a.index - b.index);
  if (own.length < groupCount) throw new Error(`${squad}: ${groupCount} grupper kræves, men kun ${own.length} er aktive og kan have en kalender`);
  const used = own.slice(0, groupCount);
  const seats = selectYouthSeats({ teams, strengths, seats: groupCount * groupSize, minStarters, aiTarget });
  const riders = new Map(teams.map((t) => [t.id, t.riders]));
  const afterFill = (id: string) => (riders.get(id) ?? 0) + (seats.ridersNeeded.get(id) ?? 0) >= minStarters;
  const balanced = balanceYouthGroups({ teams: seats.teams, strengths, groupCount, minStarters, startsAfterFill: afterFill });
  const currentPool = new Map(teams.map((t) => [t.id, t.poolId]));
  const poolOf = matchPools(balanced, used, currentPool);
  const groups = balanced.map((g) => ({ ...g, poolId: poolOf.get(g.index) as number })).sort((a, b) => a.poolId - b.poolId);

  const target = new Map(groups.flatMap((g) => g.teamIds.map((id) => [id, g.poolId] as const)));
  const updates = [...teams, ...ineligibleSeats].sort(byId)
    .map((t) => ({ teamId: t.id, from: t.poolId, to: target.get(t.id) ?? null }))
    .filter((u) => u.from !== u.to);

  const violations: string[] = [];
  for (const g of groups) {
    if (g.teamIds.length !== groupSize) violations.push(`${squad}: gruppe ${g.poolId} har ${g.teamIds.length} hold, skal have ${groupSize}`);
    if (g.starters !== g.teamIds.length) violations.push(`${squad}: gruppe ${g.poolId} har ${g.teamIds.length - g.starters} hold, der ikke kan starte`);
  }
  return {
    squad, groups, closedPoolIds: own.slice(groupCount).map((p) => p.id), updates,
    ridersNeeded: [...seats.ridersNeeded].map(([teamId, count]) => ({ teamId, count })).sort((a, b) => (a.teamId < b.teamId ? -1 : 1)),
    managersWithoutSeat: seats.managersWithoutSeat, managersTrainOnly: seats.managersTrainOnly, spreadPct: strengthSpreadPct(groups), violations,
  };
}
