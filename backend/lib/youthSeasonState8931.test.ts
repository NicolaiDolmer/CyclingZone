// #8931: læsningen bag ungdomsplanen. Et hold med "Train only" for begge trupper må ikke tabe den ene.
import test from "node:test";
import assert from "node:assert/strict";
import { loadYouthSeasonState, youthTeamsForSeason } from "./youthSeasonState8931.ts";
import { extensionForecastLines } from "../scripts/planYouthSeason8931.mjs";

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
    pending_rider_releases: [{ id: "p1", rider_id: "r3", status: "pending" }, { id: "p2", rider_id: "r4", status: "executed" }],
  }), targetSeason: 7, now });
  assert.deepEqual([...state.trainOnly].sort(), ["a|junior", "a|u23", "b|u23"]);
  assert.deepEqual(state.pools, [{ id: 1, index: 0, squad: "junior" }]);
  assert.deepEqual([...state.injuredIds], ["r1"]);
  assert.deepEqual([...state.leavingIds], ["r3"]);
  assert.equal(state.activeSeason, 6);
});

test("en ventende tilmelding tæller som Kør løb, når pladserne lægges; en lukket gør ikke", async () => {
  const state = await loadYouthSeasonState({ supabase: fake({
    seasons,
    team_youth_race_opt_outs: [{ team_id: "a", squad: "junior" }, { team_id: "a", squad: "u23" }, { team_id: "b", squad: "junior" }],
    youth_seat_requests: [{ id: "q1", team_id: "a", squad: "junior", status: "waiting" }, { id: "q2", team_id: "b", squad: "junior", status: "withdrawn" }],
  }), targetSeason: 7, now });
  assert.deepEqual([...state.trainOnly].sort(), ["a|u23", "b|junior"]);
});

test("planen kan kun regnes lige før eller efter skiftet", async () => {
  await assert.rejects(loadYouthSeasonState({ supabase: fake({ seasons }), targetSeason: 8, now }), /kun planlægges lige før eller efter/);
});

test("prognosen før skiftet viser holdet både uden og med forlængede kontrakter", async () => {
  const rider = (i: number, end: number) => ({ id: `r${i}`, team_id: "m", squad: "junior", birthdate: "2015-05-05", is_retired: false, pending_team_id: null, contract_end_season: end });
  const team = { id: "m", is_ai: false, is_bank: false, is_frozen: false, is_test_account: false, parked_at: null, retired_at: null, pending_removal_at: null, junior_league_division_id: 1, u23_league_division_id: null };
  const state = await loadYouthSeasonState({ supabase: fake({
    seasons, teams: [team], riders: [1, 2, 3, 4, 5, 6].map((i) => rider(i, i > 4 ? 6 : 7)),
    league_divisions: [{ id: 1, squad: "junior", pool_index: 0, retired_at: null }],
  }), targetSeason: 7, now });
  const riders = (over = {}) => youthTeamsForSeason({ ...state, ...over }, "junior")[0].riders;
  assert.equal(riders(), 4);
  assert.equal(riders({ allExtended: true }), 6);
  assert.deepEqual(extensionForecastLines({ ...state, activeSeason: 7 }), []);
});
