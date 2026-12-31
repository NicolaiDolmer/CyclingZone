import test from "node:test";
import assert from "node:assert/strict";
import { sortScoutedRiderPage } from "./potentialEstimateRead.js";

test("orders the filtered roster globally by the viewer's displayed estimate", async () => {
  const riders = [
    { id: "a", best_role_rating: 86 },
    { id: "b", best_role_rating: 50 },
    { id: "c", best_role_rating: 50 },
    { id: "d", best_role_rating: 90 },
    { id: "excluded", best_role_rating: 98 },
  ];
  const estimate = (rider_id, team_id, value, certainty = "fair") => ({ rider_id, team_id, value, certainty });
  const tables = {
    riders,
    rider_potential_estimates: [
      estimate("a", "mine", 60),
      estimate("b", "mine", 72),
      estimate("c", "mine", 72),
      estimate("a", "theirs", 99),
      estimate("d", "theirs", 99),
      estimate("excluded", "mine", 98),
      estimate("d", "mine", null),
    ],
  };
  const supabase = {
    async rpc(name, { p_ids }) {
      assert.equal(name, "rider_database_visible_ids");
      const visibleIds = new Set(riders.filter(({ id }) => id !== "excluded").map(({ id }) => id));
      return { data: p_ids.filter((id) => visibleIds.has(id)), error: null };
    },
    from(table) {
      const filters = [];
      const q = {
        select() { return q; },
        eq(key, value) { filters.push((row) => row[key] === value); return q; },
        in(key, values) { filters.push((row) => values.includes(row[key])); return q; },
        order() { return q; },
        async range(from, to) {
          const rows = (tables[table] ?? []).filter((row) => filters.every((f) => f(row)));
          return { data: rows.slice(from, to + 1), error: null };
        },
      };
      return q;
    },
  };
  const options = { riderIds: ["d", "c", "a", "b", "b", "excluded", "unknown"], teamId: "mine", pageSize: 2 };
  const page = (ascending, index, teamId = options.teamId) =>
    sortScoutedRiderPage(supabase, { ...options, ascending, page: index, teamId });
  assert.deepEqual(await page(false, 1), { ids: ["a", "b"], count: 4 });
  assert.deepEqual(await page(false, 2), { ids: ["c", "d"], count: 4 });
  assert.deepEqual(await page(true, 1), { ids: ["b", "c"], count: 4 });
  assert.deepEqual(await page(true, 2), { ids: ["a", "d"], count: 4 });
  assert.deepEqual(await page(true, 3), { ids: [], count: 4 });
  assert.deepEqual(await page(false, 1, "theirs"), { ids: ["a", "d"], count: 4 });
  assert.deepEqual(await page(true, 4), { ids: [], count: 4 });
});

test("#9006 the sort uses the same floor as the card: the current GC rating without descending", async () => {
  const gc = { climbing: 70, time_trial: 70, recovery: 70, endurance: 70, tempo: 70, durability: 70, descending: 1 };
  const tables = {
    riders: [{ id: "gc", best_role_rating: 60 }, { id: "other", best_role_rating: 50 }],
    rider_derived_abilities: [{ rider_id: "gc", ...gc }],
    rider_potential_estimates: [
      { rider_id: "gc", team_id: "mine", value: 60, certainty: "fair" },
      { rider_id: "other", team_id: "mine", value: 69, certainty: "fair" },
    ],
  };
  const supabase = {
    async rpc(_name, { p_ids }) { return { data: p_ids, error: null }; },
    from(table) {
      const q = { select: () => q, eq: () => q, in: () => q, order: () => q,
        async range(from, to) { return { data: tables[table].slice(from, to + 1), error: null }; } };
      return q;
    },
  };
  const sorted = (ascending) => sortScoutedRiderPage(supabase, { teamId: "mine", riderIds: ["other", "gc"], pageSize: 2, page: 1, ascending });
  assert.deepEqual((await sorted(false)).ids, ["gc", "other"], "70 now beats an estimate of 69");
  assert.deepEqual((await sorted(true)).ids, ["other", "gc"]);
});

test("rejects a missing visibility RPC instead of returning an empty sort result", async () => {
  const error = Object.assign(new Error("rider_database_visible_ids is missing from the schema cache"), { code: "PGRST202" });
  const supabase = { async rpc() { return { data: null, error }; } };
  await assert.rejects(sortScoutedRiderPage(supabase, {
    teamId: "mine", riderIds: ["a"], pageSize: 2, page: 1, ascending: true,
  }), error);
});
