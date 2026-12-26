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
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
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
    seasons, app_config: [{ key: "youth_join", value: "on" }],
    team_youth_race_opt_outs: [{ team_id: "a", squad: "junior" }, { team_id: "a", squad: "u23" }, { team_id: "b", squad: "junior" }],
    youth_seat_requests: [{ id: "q1", team_id: "a", squad: "junior", status: "waiting" }, { id: "q2", team_id: "b", squad: "junior", status: "withdrawn" }],
  }), targetSeason: 7, now });
  assert.deepEqual([...state.trainOnly].sort(), ["a|u23", "b|junior"]);
});

// Køen findes, men må ikke røres: tabellen kan mangle, og et opslag kan fejle.
const trainOnlyRows = [{ team_id: "a", squad: "junior" }];
const waiting = [{ id: "q1", team_id: "a", squad: "junior", status: "waiting" }];
function guarded(tables: Record<string, Row[]>, flagError = false) {
  const base = fake(tables), read: string[] = [];
  return { read, supabase: { from(table: string) {
    read.push(table);
    if (table === "youth_seat_requests") throw new Error("relation does not exist");
    const query = base.from(table);
    return table === "app_config" && flagError ? { ...query, select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: "nede" } }) }) }) } : query;
  } } };
}

test("er Kun træning valgt efter tilmeldingen, er det et nej, når næste sæsons grupper lægges", async () => {
  const before = "2027-01-01T10:00:00+00:00", after = "2027-01-02T10:00:00+00:00";
  const state = await loadYouthSeasonState({ supabase: fake({
    seasons: [{ id: "s7", number: 7, status: "active" }],
    team_youth_race_opt_outs: [{ team_id: "a", squad: "junior", created_at: before }, { team_id: "b", squad: "junior", created_at: after }, { team_id: "c", squad: "junior", created_at: after }],
    youth_seat_requests: [
      { id: "q1", team_id: "a", squad: "junior", status: "waiting", train_only_since: before },
      { id: "q2", team_id: "b", squad: "junior", status: "waiting", train_only_since: before },
      { id: "q3", team_id: "c", squad: "junior", status: "waiting", train_only_since: null }],
  }), targetSeason: 8, now });
  assert.deepEqual([...state.trainOnly].sort(), ["b|junior", "c|junior"]);
});

test("sæson 7 med Deltag slukket: køen læses slet ikke, heller ikke når kontakten mangler eller ikke kan læses", async () => {
  const base = { seasons, team_youth_race_opt_outs: trainOnlyRows, youth_seat_requests: waiting };
  for (const [name, db] of Object.entries({
    slukket: guarded({ ...base, app_config: [{ key: "youth_join", value: "off" }] }),
    mangler: guarded(base),
    fejler: guarded({ ...base, app_config: [{ key: "youth_join", value: "on" }] }, true),
  })) {
    const state = await loadYouthSeasonState({ supabase: db.supabase, targetSeason: 7, now });
    assert.deepEqual([...state.trainOnly], ["a|junior"], name);
    assert.ok(!db.read.includes("youth_seat_requests"), name);
  }
});

test("fra sæson 8 tæller køen med, selv om Deltag er slukket under omlægningen, og en læsefejl stopper planen", async () => {
  const tables = { seasons: [{ id: "s7", number: 7, status: "active" }], app_config: [{ key: "youth_join", value: "off" }], team_youth_race_opt_outs: trainOnlyRows, youth_seat_requests: waiting };
  const state = await loadYouthSeasonState({ supabase: fake(tables), targetSeason: 8, now });
  assert.deepEqual([...state.trainOnly], []);
  await assert.rejects(loadYouthSeasonState({ supabase: guarded(tables).supabase, targetSeason: 8, now }), /relation does not exist/);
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
