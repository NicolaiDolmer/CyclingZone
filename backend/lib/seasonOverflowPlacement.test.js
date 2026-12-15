import assert from "node:assert/strict";
import { test } from "node:test";
import { planOverflowConsolidation } from "./seasonOverflowPlacement.js";

const ordinary = [
  { id: 8, tier: 3, pool_index: 0 },
  { id: 9, tier: 3, pool_index: 1 },
  { id: 12, tier: 4, pool_index: 0 },
];
const extra = { id: 21, tier: 3, pool_index: 4, overflow_season_id: "season" };

test("#9307 season switch keeps managers and applies sports destinations before allocating overflow", () => {
  const freeze = { id: "frozen", league_division_id: 8, is_frozen: true };
  const result = planOverflowConsolidation({
    pools: [...ordinary, extra], poolSize: 2,
    teams: [freeze, { id: "existing", league_division_id: 8 }, { id: "unchanged", league_division_id: 9 },
      { id: "extra-relegated", league_division_id: 21 }, { id: "extra-manager", league_division_id: 21 },
      { id: "extra-ai", league_division_id: 21, is_ai: true }],
    sportsDestinations: [{ teamId: "extra-relegated", toPoolId: 12 }],
  });
  assert.equal(result.blockedTier, null);
  assert.deepEqual(result.moves, [
    { teamId: "extra-manager", fromPoolId: 21, toPoolId: 9, division: 3 },
    { teamId: "extra-relegated", fromPoolId: 21, toPoolId: 12, division: 4 },
  ]);
  assert.deepEqual(result.extraPoolIds, [21]);
});

test("#9307 season switch refuses the whole plan before moves when a destination division has no capacity", () => {
  const result = planOverflowConsolidation({
    pools: [...ordinary, extra], poolSize: 1,
    teams: [{ id: "first", league_division_id: 8 }, { id: "second", league_division_id: 9 },
      { id: "extra", league_division_id: 21 }],
    sportsDestinations: [],
  });
  assert.equal(result.blockedTier, 3);
  assert.deepEqual(result.moves, []);
  assert.deepEqual(result.extraPoolIds, []);
});
