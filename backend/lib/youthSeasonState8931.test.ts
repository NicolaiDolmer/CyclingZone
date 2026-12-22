// #8931: læsningen bag ungdomsplanen. Et hold med "Train only" for begge trupper må ikke tabe den ene.
import test from "node:test";
import assert from "node:assert/strict";
import { loadYouthSeasonState } from "./youthSeasonState8931.ts";

type Row = Record<string, unknown>;
function fake(tables: Record<string, Row[]>) {
  return { from(table: string) {
    let rows = [...(tables[table] ?? [])];
    const keep = (f: (r: Row) => boolean) => { rows = rows.filter(f); return query; };
    const query = {
      select: () => query,
      eq: (c: string, v: unknown) => keep((r) => r[c] === v),
      in: (c: string, v: readonly unknown[]) => keep((r) => v.includes(r[c])),
      is: (c: string, v: unknown) => keep((r) => (r[c] ?? null) === v),
      not: (c: string) => keep((r) => (r[c] ?? null) !== null),
      gt: (c: string, v: unknown) => keep((r) => String(r[c]) > String(v)),
      gte: (c: string, v: unknown) => keep((r) => String(r[c]) >= String(v)),
      order: () => query,
      limit: async (n: number) => ({ data: rows.slice(0, n), error: null }),
    };
    return query;
  } };
}
const seasons = [{ id: "s6", number: 6, status: "active" }, { id: "s7", number: 7, status: "upcoming" }];
const now = new Date("2026-12-22T12:00:00Z");

test("Train only læses for begge trupper, også når samme hold har valgt begge", async () => {
  const state = await loadYouthSeasonState({ supabase: fake({
    seasons,
    team_youth_race_opt_outs: [{ team_id: "a", squad: "junior" }, { team_id: "a", squad: "u23" }, { team_id: "b", squad: "u23" }],
    league_divisions: [{ id: 1, squad: "junior", pool_index: 0, retired_at: null }, { id: 2, squad: "u23", pool_index: 0, retired_at: "2026-01-01" }, { id: 3, squad: "senior", pool_index: 0, retired_at: null }],
    rider_condition: [{ rider_id: "r1", injured_until: "2026-12-22" }, { rider_id: "r2", injured_until: "2026-12-21" }],
  }), targetSeason: 7, now });
  assert.deepEqual([...state.trainOnly].sort(), ["a|junior", "a|u23", "b|u23"]);
  assert.deepEqual(state.pools, [{ id: 1, index: 0, squad: "junior" }]);
  assert.deepEqual([...state.injuredIds], ["r1"]);
  assert.equal(state.activeSeason, 6);
});

test("planen kan kun regnes lige før eller efter skiftet", async () => {
  await assert.rejects(loadYouthSeasonState({ supabase: fake({ seasons }), targetSeason: 8, now }), /kun planlægges lige før eller efter/);
});
