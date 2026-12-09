import { POOL_TARGET_SIZE } from "./economyConstants.js";

/**
 * Compute a whole season-switch membership plan before changing any team.
 * Sport determines the destination division. The destination pool is selected
 * among its ordinary pools, keeping existing seats where they still fit.
 */
export function planOverflowConsolidation({ pools, teams, sportsDestinations, poolSize = POOL_TARGET_SIZE }) {
  const active = pools.filter((pool) => pool.retired_at == null);
  const poolById = new Map(active.map((pool) => [pool.id, pool]));
  const ordinaryByTier = new Map();
  for (const pool of active.filter((pool) => pool.overflow_season_id == null)) {
    const group = ordinaryByTier.get(pool.tier) ?? [];
    group.push({ id: pool.id, poolIndex: pool.pool_index, seats: 0 });
    ordinaryByTier.set(pool.tier, group);
  }
  for (const group of ordinaryByTier.values()) {
    group.sort((a, b) => a.poolIndex - b.poolIndex || a.id - b.id);
  }

  const destinationByTeam = new Map(sportsDestinations.map(({ teamId, toPoolId }) => [teamId, toPoolId]));
  const underConsideration = teams.filter((team) => !team.is_ai && !team.is_bank
    && team.retired_at == null && poolById.has(team.league_division_id));
  const destinationCounts = new Map();
  const movers = [];
  for (const team of underConsideration.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const source = poolById.get(team.league_division_id);
    const target = poolById.get(destinationByTeam.get(team.id)) ?? source;
    const group = ordinaryByTier.get(target.tier) ?? [];
    const count = (destinationCounts.get(target.tier) ?? 0) + 1;
    if (count > group.length * poolSize) return { blockedTier: target.tier, moves: [], extraPoolIds: [] };
    destinationCounts.set(target.tier, count);
    const keep = source.id === target.id ? group.find((pool) => pool.id === source.id) : null;
    if (keep && keep.seats < poolSize) keep.seats++;
    else movers.push({ team, target, group });
  }

  const moves = movers.map(({ team, target, group }) => {
    const preferred = group.find((pool) => pool.id === target.id && pool.seats < poolSize);
    const alternate = group.reduce((best, pool) =>
      pool.seats < best.seats ? pool : best);
    const chosen = preferred ?? alternate;
    chosen.seats++;
    return { teamId: team.id, fromPoolId: team.league_division_id, toPoolId: chosen.id, division: target.tier };
  });
  return { blockedTier: null, moves, extraPoolIds: active.filter((pool) => pool.overflow_season_id != null).map((pool) => pool.id) };
}
