// #9950 · Placeringsmålet i årsmødet regnes ud fra den senest afsluttede sæson,
// også når fokus skiftes efter at den nye sæson er begyndt.
//
// Prøverne går gennem de offentlige indgange: sæsonskiftet foreslår planen, og
// årsmødet regner den om. Databasen er en lille kopi i hukommelsen, der filtrerer
// og sorterer som PostgREST. Uret er fast (AGENTS regel 16).

import test from "node:test";
import assert from "node:assert/strict";

import { ensureMandateForTeamFormation, proposeNextMandate } from "./boardMandateEngine.js";
import { regenerateMandateFocus, signMandate } from "./boardMandateMeeting.js";
import { loadFinishedSeasonStanding } from "./boardGoalBasis.js";

const NOW = new Date("2026-12-27T12:00:00Z");
const TEAM_ID = "t1";
const TEAM = {
  id: TEAM_ID, name: "Hold", user_id: null, division: 3, balance: 0, sponsor_income: 100,
  team_dna_key: null, season_1_identity_basis: null,
};
const FOCUSES = ["balanced", "youth_development", "star_signing"];

const standing = (seasonId, overrides = {}) => ({
  id: `st-${seasonId}`, team_id: TEAM_ID, season_id: seasonId, division: 3, rank_in_division: null,
  stage_wins: 0, gc_wins: 0, total_points: 0, races_completed: 0, league_division_id: null,
  updated_at: "2026-12-26T00:00:00Z", ...overrides,
});
const finishedAt = (rank, overrides = {}) => standing("s7", {
  rank_in_division: rank, races_completed: 20, total_points: 100, updated_at: "2026-12-25T00:00:00Z", ...overrides,
});

function makeClient({ standings = [], team = TEAM, mandates = [], failTable = null } = {}) {
  /** @type {Record<string, any[]>} */
  const tables = {
    app_config: [{ key: "board_mandate_model_enabled", value: "on" }],
    teams: [{ ...team }],
    riders: [],
    seasons: [
      { id: "s6", number: 6, status: "completed" },
      { id: "s7", number: 7, status: "completed" },
      { id: "s8", number: 8, status: "active" },
    ],
    season_standings: standings,
    board_relations: [{ id: "rel1", team_id: TEAM_ID, confidence: 60, category_scores: {} }],
    board_mandates: mandates,
  };
  let seq = 0;
  const builder = (table, { payload = null, insert = false } = {}) => {
    tables[table] ??= [];
    const filters = [];
    const orders = [];
    let max = Infinity;
    const error = table === failTable ? { message: "timeout" } : null;
    const run = () => {
      if (error) return [];
      if (insert) {
        const rows = [payload].flat().map((p) => ({ id: `${table}-${seq += 1}`, ...p }));
        tables[table].push(...rows);
        return rows;
      }
      const rows = tables[table].filter((r) => filters.every((f) => f(r)));
      if (payload) { rows.forEach((r) => Object.assign(r, payload)); return rows; }
      return rows.sort((a, b) => {
        for (const [col, asc] of orders) {
          if (a[col] === b[col]) continue;
          return (a[col] < b[col] ? -1 : 1) * (asc ? 1 : -1);
        }
        return 0;
      }).slice(0, max).map((r) => ({ ...r }));
    };
    const chain = {
      eq(col, v) { filters.push((r) => r[col] === v); return chain; },
      lt(col, v) { filters.push((r) => r[col] < v); return chain; },
      in(col, vs) { filters.push((r) => vs.includes(r[col])); return chain; },
      or() { return chain; }, is() { return chain; }, not() { return chain; }, gte() { return chain; },
      select() { return chain; },
      order(col, o = {}) { orders.push([col, o.ascending !== false]); return chain; },
      limit(n) { max = n; return chain; },
      range: async (from, to) => ({ data: run().slice(from, to + 1), error }),
      maybeSingle: async () => ({ data: run()[0] ?? null, error }),
      single: async () => ({ data: run()[0] ?? null, error }),
      then: (resolve) => { const data = run(); resolve({ data, count: data.length, error }); },
    };
    return chain;
  };
  return {
    tables,
    from: (table) => ({
      select: () => builder(table),
      insert: (payload) => builder(table, { payload, insert: true }),
      upsert: (payload) => builder(table, { payload, insert: true }),
      update: (payload) => builder(table, { payload }),
    }),
  };
}

const goalsOf = (client) => client.tables.board_mandates[0].goals.map((g) => [g.type, g.target]);
const rankTarget = (client) => client.tables.board_mandates[0].goals.find((g) => g.type === "top_n_finish").target;

/** Første forslag, som sæsonskiftet laver det: med slutstillingen og holdets gamle division. */
async function propose(client, focus, finalStanding, team = TEAM) {
  const result = await proposeNextMandate(client, {
    teamId: TEAM_ID, targetSeasonNumber: 8, confidence: 60, previousFocus: focus, team, riders: [],
    standing: finalStanding, now: NOW,
  });
  assert.ok(result.mandate_id);
}

/** En plan fra før rettelsen: den bærer ikke selv sit grundlag. */
const forgetBasis = (client) => { delete client.tables.board_mandates[0].source.goal_basis; };

/** Målene, sæsonskiftet selv ville have foreslået for et andet fokus. */
async function firstProposalGoals(focus, finalStanding, team = TEAM) {
  const client = makeClient();
  await propose(client, focus, finalStanding, team);
  return goalsOf(client);
}

const NEW_SEASON_ROWS = {
  "tom stilling": standing("s8"),
  "sæson midtvejs med placering": standing("s8", { rank_in_division: 4, races_completed: 9, total_points: 50 }),
};

for (const [name, current] of Object.entries(NEW_SEASON_ROWS)) {
  for (const oldPlan of [false, true]) {
    for (const rank of [1, 2, 3, 5, 6, 13]) {
      test(`${name}, ${oldPlan ? "plan fra før rettelsen" : "ny plan"}, nr. ${rank}: fokus frem og tilbage giver første forslags mål`, async () => {
        const final = finishedAt(rank);
        const client = makeClient({ standings: [final, current, standing("s6", { rank_in_division: rank === 1 ? 9 : 1 })] });
        await propose(client, "balanced", final);
        if (oldPlan) forgetBasis(client);
        const first = goalsOf(client);
        for (const focus of ["youth_development", "star_signing", "balanced"]) {
          await regenerateMandateFocus(client, { teamId: TEAM_ID, focus });
          assert.deepEqual(goalsOf(client), await firstProposalGoals(focus, final), focus);
        }
        assert.deepEqual(goalsOf(client), first);
      });
    }
  }

  test(`${name}: nyt fokus direkte i underskriften bruger den afsluttede sæson`, async () => {
    const final = finishedAt(13);
    const client = makeClient({ standings: [final, current] });
    await propose(client, "balanced", final);
    forgetBasis(client);
    await signMandate(client, { teamId: TEAM_ID, mandateId: client.tables.board_mandates[0].id, focus: "star_signing", now: NOW });
    assert.equal(client.tables.board_mandates[0].status, "active");
    assert.deepEqual(goalsOf(client), await firstProposalGoals("star_signing", final));
  });
}

test("placeringen ændrer målet (ellers beviser prøverne ovenfor intet)", async () => {
  const targets = [];
  for (const rank of [2, 4, 6]) {
    const client = makeClient();
    await propose(client, "youth_development", finishedAt(rank));
    targets.push(rankTarget(client));
  }
  assert.deepEqual(targets, [targets[1] - 1, targets[1], targets[1] + 1]);
});

for (const [name, oldDivision, newDivision] of [["oprykker", 2, 1], ["nedrykker", 1, 2]]) {
  for (const oldPlan of [false, true]) {
    test(`${name}, ${oldPlan ? "plan fra før rettelsen" : "ny plan"}: omregningen bruger divisionen fra den afsluttede sæson`, async () => {
      const final = finishedAt(4, { division: oldDivision });
      const before = { ...TEAM, division: oldDivision };
      const client = makeClient({
        team: { ...TEAM, division: newDivision },
        standings: [final, standing("s8", { division: newDivision })],
      });
      await propose(client, "balanced", final, before);
      if (oldPlan) forgetBasis(client);
      for (const focus of FOCUSES) {
        await regenerateMandateFocus(client, { teamId: TEAM_ID, focus });
        assert.deepEqual(goalsOf(client), await firstProposalGoals(focus, final, before), focus);
      }
    });
  }
}

for (const oldPlan of [false, true]) {
  test(`nyt hold uden tidligere sæson, ${oldPlan ? "plan fra før rettelsen" : "ny plan"}: målene er de samme efter fokusskift`, async () => {
    const team = { ...TEAM, division: 2 };
    // Holdet har kun den igangværende sæson, og dér er det allerede placeret.
    const client = makeClient({ team, standings: [standing("s8", { division: 2, rank_in_division: 9 })] });
    await ensureMandateForTeamFormation(client, { teamId: TEAM_ID, seasonNumber: 8, now: NOW });
    if (oldPlan) forgetBasis(client);
    const first = goalsOf(client);
    await regenerateMandateFocus(client, { teamId: TEAM_ID, focus: "star_signing" });
    assert.deepEqual(goalsOf(client), await firstProposalGoals("star_signing", null, team));
    await regenerateMandateFocus(client, { teamId: TEAM_ID, focus: "balanced" });
    assert.deepEqual(goalsOf(client), first);
  });
}

test("hjemvendt hold i en ny division: omregningen følger det gemte grundlag fra første forslag", async () => {
  const team = { ...TEAM, division: 3 };
  const client = makeClient({ team, standings: [finishedAt(12, { division: 1, races_completed: 0 }), standing("s8")] });
  await ensureMandateForTeamFormation(client, { teamId: TEAM_ID, seasonNumber: 8, now: NOW });
  const first = goalsOf(client);
  await regenerateMandateFocus(client, { teamId: TEAM_ID, focus: "star_signing" });
  await regenerateMandateFocus(client, { teamId: TEAM_ID, focus: "balanced" });
  assert.deepEqual(goalsOf(client), first);
});

test("anmodning om mere resultatfokus sætter placeringsmålet ud fra den afsluttede sæson", async () => {
  const final = finishedAt(13);
  const client = makeClient({ standings: [final, standing("s8")] });
  await propose(client, "balanced", final);
  forgetBasis(client);
  await signMandate(client, {
    teamId: TEAM_ID, mandateId: client.tables.board_mandates[0].id, request: { type: "more_results_focus" }, now: NOW,
  });
  assert.equal(client.tables.board_mandates[0].focus, "balanced");
  const star = await firstProposalGoals("star_signing", final);
  assert.equal(rankTarget(client), star.find(([type]) => type === "top_n_finish")[1]);
});

test("kan den afsluttede sæson ikke læses, gemmes intet nyt mål", async () => {
  const final = finishedAt(13);
  const client = makeClient({ standings: [final], failTable: "season_standings" });
  await propose(client, "balanced", final);
  forgetBasis(client);
  const before = goalsOf(client);
  await assert.rejects(regenerateMandateFocus(client, { teamId: TEAM_ID, focus: "star_signing" }), /season_standings lookup failed/);
  assert.equal(client.tables.board_mandates[0].focus, "balanced");
  assert.deepEqual(goalsOf(client), before);
});

test("en underskrevet plan ændres ikke af et senere fokusskift", async () => {
  const final = finishedAt(13);
  const client = makeClient({ standings: [final, standing("s8")] });
  await propose(client, "balanced", final);
  client.tables.board_mandates[0].status = "active";
  const before = structuredClone(client.tables.board_mandates);
  assert.deepEqual(await regenerateMandateFocus(client, { teamId: TEAM_ID, focus: "star_signing" }), { available: false });
  assert.deepEqual(client.tables.board_mandates, before);
});

test("opslaget tager sæsonen før planens, aldrig en ældre når holdet mangler i den seneste", async () => {
  const client = makeClient({ standings: [standing("s6", { rank_in_division: 1 }), standing("s8", { rank_in_division: 2 })] });
  assert.equal(await loadFinishedSeasonStanding(client, { teamId: TEAM_ID, seasonNumber: 8 }), null);
  client.tables.season_standings.push(finishedAt(7));
  assert.equal((await loadFinishedSeasonStanding(client, { teamId: TEAM_ID, seasonNumber: 8 })).rank_in_division, 7);
  // Uden sæsonnummer på planen: den senest afsluttede.
  assert.equal((await loadFinishedSeasonStanding(client, { teamId: TEAM_ID })).rank_in_division, 7);
});
