import test from "node:test";
import assert from "node:assert/strict";

import {
  buildBoardMeetingPayload,
  buildVisionSlotProposal,
  MandateSignConflictError,
  resolveMeetingRequestOutcome,
  signMandate,
  writeLegacyOneYearBoard,
} from "./boardMandateMeeting.js";
import { MandateAdjustmentBudgetError } from "./boardMandate.js";
import { buildGoalKey } from "./boardGoals.js";

// ── Fake-supabase: samme mønster som boardMandateEngine.test.js, udvidet med
// de tabeller boardMandateMeeting.js læser/skriver (teams, riders,
// season_standings, team_board_members, board_vision_milestones,
// board_satisfaction_events, board_profiles). ────────────────────────────────
function makeMeetingSupabase({
  flagValue = "on",
  mandates = [],
  relations = [],
  members = [],
  team = { id: "t1", balance: 0, sponsor_income: 100, team_dna_key: null },
  boardProfiles = [],
  milestones = [],
  seasons = [],
  activeSeason = null,
} = {}) {
  const state = { mandates: [...mandates], relations: [...relations], boardProfiles: [...boardProfiles], events: [], milestones: milestones.map((m) => ({ ...m })) };

  function matchAll(row, filters) {
    return Object.entries(filters).every(([k, v]) => row[k] === v);
  }
  function selectChain(rows) {
    const filters = {};
    const orders = [];
    // #6793 · Honorér .order(): ellers kan et sæson-/tidsstempel-valg ikke testes.
    // Uden order-kald er rækkefølgen uændret (stabil sortering). null sorterer sidst.
    const pick = () => {
      const list = rows.filter((r) => matchAll(r, filters));
      return list.sort((x, y) => {
        for (const { col, ascending } of orders) {
          const xv = x[col] ?? null;
          const yv = y[col] ?? null;
          if (xv === yv) continue;
          if (xv === null) return 1;
          if (yv === null) return -1;
          return (xv < yv ? -1 : 1) * (ascending ? 1 : -1);
        }
        return 0;
      });
    };
    const chain = {
      eq(col, value) { filters[col] = value; return chain; },
      order(col, opts = {}) { orders.push({ col, ascending: opts.ascending !== false }); return chain; },
      limit() { return chain; },
      maybeSingle: async () => ({ data: pick()[0] ?? null, error: null }),
      single: async () => ({ data: pick()[0] ?? null, error: null }),
    };
    return chain;
  }

  return {
    _state: state,
    from(table) {
      if (table === "app_config") {
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { value: flagValue }, error: null }) }) }) };
      }
      if (table === "teams") {
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: team, error: null }) }) }) };
      }
      if (table === "riders") {
        return { select: () => ({ eq: async () => ({ data: [], error: null }) }) };
      }
      if (table === "season_standings") {
        const chain = {
          eq: () => chain,
          order: () => chain,
          limit: () => chain,
          maybeSingle: async () => ({ data: null, error: null }),
        };
        return { select: () => chain };
      }
      if (table === "team_board_members") {
        return { select: () => ({ eq: async () => ({ data: members, error: null }) }) };
      }
      if (table === "seasons") {
        // buildBoardRoomPayload henter (a) den AKTIVE sæson og (b) hele
        // sæson-listen (til sinceSeason); #6793 · loadSingleActiveSeason henter
        // den aktive (order+limit+maybeSingle) og tæller aktive (awaitet direkte).
        // #6773 · signMandate slår mandatets sæson op på id (isMandateSeasonEnded)
        // mod `seasons`-fixturen. Default: ingen aktiv sæson, ingen sæsoner.
        const active = activeSeason ? [activeSeason] : [];
        const select = () => {
          let byId = null;
          const chain = {
            eq(col, value) { if (col === "id") byId = value; return chain; },
            // #9950 · sæsonen før planens: ingen i denne fixture (nyt hold).
            lt: () => ({ order: () => ({ limit: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
            order: () => chain,
            limit: () => chain,
            maybeSingle: async () => ({
              data: byId ? (seasons.find((x) => x.id === byId) ?? null) : (active[0] ?? null),
              error: null,
            }),
            then: (resolve) => resolve({ data: [], count: active.length, error: null }),
          };
          return chain;
        };
        return { select };
      }
      if (table === "loans") {
        // .select("id", { count: "exact", head: true }).eq(...).eq(...) — awaitet direkte.
        const chain = { eq: () => chain, then: (resolve) => resolve({ count: 0, error: null }) };
        return { select: () => chain };
      }
      if (table === "board_relations") {
        return { select: () => selectChain(state.relations) };
      }
      if (table === "board_mandates") {
        return {
          select: () => selectChain(state.mandates),
          update(payload) {
            const filters = {};
            const chain = {
              eq(col, value) { filters[col] = value; return chain; },
              then: undefined,
            };
            chain.__apply = () => {
              const matched = state.mandates.filter((m) => matchAll(m, filters));
              matched.forEach((m) => Object.assign(m, payload));
              return matched;
            };
            // signMandate awaiter direkte på .eq(...).eq(...) (ingen .select()) —
            // simulér ved at gøre chain "thenable".
            chain.then = (resolve) => resolve({ error: null, data: chain.__apply() });
            // #5840 · .update().eq().eq().select("id") → matchede rækker.
            chain.select = () => ({ then: (resolve) => resolve({ error: null, data: chain.__apply().map((m) => ({ id: m.id })) }) });
            return chain;
          },
        };
      }
      if (table === "board_vision_milestones") {
        const chain = {
          eq: () => chain,
          order: () => chain,
          limit: () => chain,
          maybeSingle: async () => ({ data: state.milestones.find((m) => m.slot_open) ?? null, error: null }),
          range: () => chain,
          then: (resolve) => resolve({ data: state.milestones, error: null }),
        };
        // #5840 · Spejler prod-indekset uq_board_vision_milestones_team_key
        // (team_id, milestone_key) — uden det gik en nøglekollision grønt her.
        const insert = async (payload) => {
          if (state.milestones.some((m) => m.team_id === payload.team_id && m.milestone_key === payload.milestone_key)) {
            return { error: { code: "23505", message: 'duplicate key value violates unique constraint "uq_board_vision_milestones_team_key"' } };
          }
          state.milestones.push({ id: `vm-${state.milestones.length + 1}`, slot_open: false, ...payload });
          return { error: null };
        };
        const update = (payload) => {
          const filters = {};
          const apply = () => {
            const matched = state.milestones.filter((m) => matchAll(m, filters));
            matched.forEach((m) => Object.assign(m, payload));
            return matched;
          };
          const upd = {
            eq(col, value) { filters[col] = value; return upd; },
            // #5840 · betinget slot-claim: .update().eq().eq().select("id")
            select: () => ({ then: (resolve) => resolve({ data: apply().map((m) => ({ id: m.id })), error: null }) }),
            then: (resolve) => { apply(); resolve({ error: null }); },
          };
          return upd;
        };
        // #6780 · rollback-sletning: .delete().eq().eq().eq() awaitet direkte.
        const del = () => {
          const filters = {};
          const d = {
            eq(col, value) { filters[col] = value; return d; },
            then: (resolve) => {
              state.milestones = state.milestones.filter((m) => !matchAll(m, filters));
              resolve({ error: null });
            },
          };
          return d;
        };
        return { select: () => chain, insert, update, delete: del };
      }
      if (table === "board_satisfaction_events") {
        const chain = {
          eq: () => chain,
          or: () => chain,
          order: () => chain,
          limit: () => chain,
          then: (resolve) => resolve({ data: state.events, error: null }),
        };
        return {
          select: () => chain,
          // #5359 · Spejler prod-skemaets `season_id uuid NOT NULL` — uden det
          // gik en kvittering uden season_id grønt igennem her og 500'ede i prod.
          insert: async (payload) => {
            if (payload.season_id == null) {
              return { error: { message: 'null value in column "season_id" of relation "board_satisfaction_events" violates not-null constraint' } };
            }
            state.events.push(payload);
            return { error: null };
          },
        };
      }
      if (table === "board_profiles") {
        return {
          select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: state.boardProfiles[0] ?? null, error: null }) }) }) }),
          upsert: (payload) => ({
            select: () => ({
              single: async () => {
                state.boardProfiles.push({ id: `bp-${state.boardProfiles.length + 1}`, ...payload });
                return { data: { id: `bp-${state.boardProfiles.length}` }, error: null };
              },
            }),
          }),
        };
      }
      // #4557 (overblik + faner) · boardRoom.js laeser nu ogsaa holdets lag
      // 6-raekker (bonustilbuddet) naar den bygger payloaden signMandate
      // returnerer. Ingen bonus-raekker i moede-fixturen: tom liste.
      if (table === "board_consequences") {
        const chain = {
          eq: () => chain,
          in: () => chain,
          order: () => chain,
          limit: () => chain,
          maybeSingle: async () => ({ data: null, error: null }),
          then: (resolve) => resolve({ data: [], error: null }),
        };
        return { select: () => chain };
      }
      throw new Error(`uventet tabel i test: ${table}`);
    },
  };
}

const sampleGoal = { type: "top_n_finish", target: 4, satisfaction_bonus: 10, satisfaction_penalty: 6, owner_archetype_key: null };

// ── buildBoardMeetingPayload ─────────────────────────────────────────────────

test("buildBoardMeetingPayload: intet mandat overhovedet → { available: false, reason: 'no_mandate' }", async () => {
  const supabase = makeMeetingSupabase({ mandates: [] });
  const payload = await buildBoardMeetingPayload({ supabase, teamId: "t1" });
  assert.deepEqual(payload, { available: false, reason: "no_mandate" });
});

// #5755 (reviewer-fund) · available:false dækkede tidligere BÅDE "aldrig
// proponeret" og "underskrevet" — season-start-guiden læste det som et falsk
// Done-flueben for de 13 menneskehold i prod uden mandat-række. reason skal
// skelne dem.
test("buildBoardMeetingPayload: seneste mandat er 'active' → reason 'signed'", async () => {
  const supabase = makeMeetingSupabase({
    mandates: [{ id: "m1", team_id: "t1", season_number: 4, status: "active", proposed_at: "2026-07-01T00:00:00Z" }],
  });
  const payload = await buildBoardMeetingPayload({ supabase, teamId: "t1" });
  assert.deepEqual(payload, { available: false, reason: "signed" });
});

test("buildBoardMeetingPayload: seneste mandat er 'completed' (mellem sæsoner) → reason 'no_proposal'", async () => {
  const supabase = makeMeetingSupabase({
    mandates: [{ id: "m1", team_id: "t1", season_number: 3, status: "completed", proposed_at: "2026-06-01T00:00:00Z" }],
  });
  const payload = await buildBoardMeetingPayload({ supabase, teamId: "t1" });
  assert.deepEqual(payload, { available: false, reason: "no_proposal" });
});

// #6793 · Læserne følger BOARD_RULES: den aktive sæsons mandat, fallback til
// nyeste KUN når ingen sæson er aktiv.
const OLD_PROPOSED = {
  id: "m-old", team_id: "t1", season_number: 3, focus: "balanced", status: "proposed", goals: [sampleGoal],
  adjustments_allowed: 2, adjustments_used: 0, request_used: false, auto_accept_deadline: "2026-09-08T00:00:00Z",
  proposed_at: "2026-09-01T00:00:00Z", source: {},
};
const NEW_PROPOSED = { ...OLD_PROPOSED, id: "m-new", season_number: 4, proposed_at: "2026-10-01T00:00:00Z" };

test("buildBoardMeetingPayload (#6793): gammelt proposed mandat i forrige sæson, intet i den aktive → intet møde", async () => {
  const supabase = makeMeetingSupabase({ mandates: [OLD_PROPOSED], activeSeason: { id: "s4", number: 4 } });
  const payload = await buildBoardMeetingPayload({ supabase, teamId: "t1" });
  assert.deepEqual(payload, { available: false, reason: "no_mandate" });
});

test("buildBoardMeetingPayload (#6793): gammelt active mandat i forrige sæson, intet i den aktive → ikke 'signed'", async () => {
  const supabase = makeMeetingSupabase({
    mandates: [{ id: "m-old", team_id: "t1", season_number: 3, status: "active", proposed_at: "2026-06-01T00:00:00Z" }],
    activeSeason: { id: "s4", number: 4 },
  });
  const payload = await buildBoardMeetingPayload({ supabase, teamId: "t1" });
  assert.equal(payload.available, false);
  assert.notEqual(payload.reason, "signed");
});

test("buildBoardMeetingPayload (#6793): den aktive sæsons forslag vælges frem for et gammelt", async () => {
  const supabase = makeMeetingSupabase({
    // Det gamle forslag er lagt først og er "nyere" ved proposed_at, så kun sæsonfilteret kan vælge rigtigt.
    mandates: [{ ...OLD_PROPOSED, proposed_at: "2026-10-05T00:00:00Z" }, NEW_PROPOSED],
    relations: [{ team_id: "t1", confidence: 60 }],
    activeSeason: { id: "s4", number: 4 },
  });
  const payload = await buildBoardMeetingPayload({ supabase, teamId: "t1" });
  assert.equal(payload.available, true);
  assert.equal(payload.mandate.id, "m-new");
  assert.equal(payload.mandate.seasonNumber, 4);
});

test("buildBoardMeetingPayload (#6793): aktiv sæson har et active mandat → 'signed' trods ældre rækker", async () => {
  const supabase = makeMeetingSupabase({
    mandates: [
      { id: "m-old", team_id: "t1", season_number: 3, status: "completed", proposed_at: "2026-10-05T00:00:00Z" },
      { id: "m-new", team_id: "t1", season_number: 4, status: "active", proposed_at: "2026-10-01T00:00:00Z" },
    ],
    activeSeason: { id: "s4", number: 4 },
  });
  const payload = await buildBoardMeetingPayload({ supabase, teamId: "t1" });
  assert.deepEqual(payload, { available: false, reason: "signed" });
});

test("buildBoardMeetingPayload (#6793): ingen aktiv sæson → nyeste sæsons forslag vælges (fallback)", async () => {
  const supabase = makeMeetingSupabase({
    mandates: [{ ...OLD_PROPOSED, proposed_at: "2026-10-05T00:00:00Z" }, NEW_PROPOSED],
    relations: [{ team_id: "t1", confidence: 60 }],
    activeSeason: null,
  });
  const payload = await buildBoardMeetingPayload({ supabase, teamId: "t1" });
  assert.equal(payload.available, true);
  assert.equal(payload.mandate.seasonNumber, 4);
});

test("buildBoardMeetingPayload: proposed mandat → goals bærer Easier/Keep/Stretch-options", async () => {
  const supabase = makeMeetingSupabase({
    mandates: [{
      id: "m1", team_id: "t1", season_number: 4, focus: "balanced",
      status: "proposed", goals: [sampleGoal],
      adjustments_allowed: 2, adjustments_used: 0, request_used: false,
      auto_accept_deadline: "2026-09-08T00:00:00Z",
      source: { negotiation_power: { trust_tier: "standard", counteroffer_generosity: 1.0 } },
    }],
    relations: [{ team_id: "t1", confidence: 60 }],
  });
  const payload = await buildBoardMeetingPayload({ supabase, teamId: "t1" });
  assert.equal(payload.available, true);
  assert.equal(payload.mandate.goals.length, 1);
  const [goal] = payload.mandate.goals;
  assert.equal(goal.goalKey, buildGoalKey(sampleGoal));
  assert.equal(goal.options.keep.target, 4);
  assert.ok(goal.options.easier);
  assert.ok(goal.options.stretch);
});

// ── resolveMeetingRequestOutcome (§4.3-garantien) ────────────────────────────

test("resolveMeetingRequestOutcome: en afvist anmodning bliver ALDRIG et rent 'rejected' — altid pakket som counter", () => {
  const mandate = { goals: [sampleGoal], focus: "balanced" };
  const relation = { confidence: 20 }; // under lower_results_pressure's tærskel (35) → afvises
  const outcome = resolveMeetingRequestOutcome({
    mandate, relation, requestType: "lower_results_pressure", team: {}, standing: null, context: {},
  });
  // `meeting_outcome` er kontrakten kaldere (routen, frontend) skal læse —
  // den er ALDRIG "rejected" (spec §4.3: et afslag er altid pakket som et
  // modtilbud). Det rå `outcome`-felt fra resolveBoardRequest bevares kun
  // som internt diagnostik-spor.
  assert.equal(outcome.meeting_outcome, "counter");
  assert.notEqual(outcome.meeting_outcome, "rejected");
  assert.equal(outcome.counter_kind, "tradeoff", "lower_results_pressure har en kendt TRADEOFF_PAYLOADS_BY_REQUEST-post");
});

// ── signMandate ───────────────────────────────────────────────────────────────

test("signMandate: kill-switch off → null", async () => {
  const supabase = makeMeetingSupabase({ flagValue: "off" });
  const result = await signMandate(supabase, { teamId: "t1", mandateId: "m1" });
  assert.equal(result, null);
});

test("signMandate: idempotent — allerede active → intet skrives igen, returnerer Boardroom-payload", async () => {
  const supabase = makeMeetingSupabase({
    mandates: [{ id: "m1", team_id: "t1", season_number: 4, status: "active", goals: [sampleGoal], focus: "balanced" }],
    relations: [{ id: "rel-1", team_id: "t1", confidence: 60, category_scores: {} }],
  });
  const before = JSON.stringify(supabase._state.mandates);
  const payload = await signMandate(supabase, { teamId: "t1", mandateId: "m1" });
  assert.equal(JSON.stringify(supabase._state.mandates), before, "ingen skrivning ved allerede-active");
  assert.ok(payload, "returnerer stadig en payload (Boardroom-shaped)");
});

test("signMandate: status hverken proposed eller active → MandateSignConflictError", async () => {
  const supabase = makeMeetingSupabase({
    mandates: [{ id: "m1", team_id: "t1", status: "completed" }],
  });
  await assert.rejects(
    () => signMandate(supabase, { teamId: "t1", mandateId: "m1" }),
    (err) => err instanceof MandateSignConflictError
  );
});

test("#6773 signMandate: forslag for en AFSLUTTET sæson kan ikke underskrives (forbliver proposed)", async () => {
  const supabase = makeMeetingSupabase({
    seasons: [{ id: "s3", number: 3, status: "completed" }],
    mandates: [{ id: "m1", team_id: "t1", season_id: "s3", season_number: 3, status: "proposed", focus: "balanced", goals: [] }],
  });
  await assert.rejects(
    () => signMandate(supabase, { teamId: "t1", mandateId: "m1" }),
    (err) => err instanceof MandateSignConflictError && err.errorCode === "board_mandate_season_ended"
  );
  assert.equal(supabase._state.mandates[0].status, "proposed");
  assert.equal(supabase._state.mandates[0].signed_at, undefined);
});

test("signMandate: budget-overskridelse propagerer MandateAdjustmentBudgetError", async () => {
  const goalA = { type: "top_n_finish", target: 4, satisfaction_bonus: 10, satisfaction_penalty: 6 };
  const goalB = { type: "stage_wins", target: 2, satisfaction_bonus: 10, satisfaction_penalty: 4 };
  const supabase = makeMeetingSupabase({
    mandates: [{
      id: "m1", team_id: "t1", season_number: 4, status: "proposed", focus: "balanced",
      goals: [goalA, goalB], adjustments_allowed: 1,
      source: { negotiation_power: { counteroffer_generosity: 1.0 } },
    }],
    relations: [{ id: "rel-1", team_id: "t1", confidence: 60 }],
  });
  await assert.rejects(
    () => signMandate(supabase, {
      teamId: "t1",
      mandateId: "m1",
      adjustments: [
        { goalKey: buildGoalKey(goalA), choice: "stretch" },
        { goalKey: buildGoalKey(goalB), choice: "easier" },
      ],
    }),
    (err) => err instanceof MandateAdjustmentBudgetError && err.used === 2 && err.allowed === 1
  );
});

test("signMandate: Keep-på-alt (auto-accept-formen) underskriver uden justeringer + dual-writer til board_profiles", async () => {
  const supabase = makeMeetingSupabase({
    mandates: [{
      id: "m1", team_id: "t1", season_number: 4, season_id: "s4", status: "proposed", focus: "balanced",
      goals: [sampleGoal], adjustments_allowed: 2,
      source: { negotiation_power: { counteroffer_generosity: 1.0 } },
    }],
    relations: [{ id: "rel-1", team_id: "t1", confidence: 55, category_scores: {} }],
    members: [{ team_id: "t1", archetype_key: "sponsoraten", is_chairman: true }],
  });
  const payload = await signMandate(supabase, {
    teamId: "t1", mandateId: "m1", adjustments: [], request: null, visionSlot: null, signedVia: "auto_accept",
  });
  assert.ok(payload);
  const mandate = supabase._state.mandates.find((m) => m.id === "m1");
  assert.equal(mandate.status, "active");
  assert.equal(mandate.adjustments_used, 0);
  assert.equal(mandate.request_used, false);
  assert.ok(mandate.signed_at);
  assert.equal(supabase._state.boardProfiles.length, 1, "dual-write til board_profiles (1yr) sket");
  assert.equal(supabase._state.boardProfiles[0].plan_type, "1yr");
  assert.ok(supabase._state.events.some((e) => e.reason_category === "mandate.auto_signed"));
});

// ── writeLegacyOneYearBoard (dual-write) ────────────────────────────────────

test("writeLegacyOneYearBoard: bevarer eksisterende satisfaction/budget_modifier ved fornyelse", async () => {
  const supabase = makeMeetingSupabase({
    boardProfiles: [{ id: "bp-existing", satisfaction: 72, budget_modifier: 1.1 }],
  });
  await writeLegacyOneYearBoard(supabase, {
    teamId: "t1", seasonId: "s4", seasonNumber: 4, focus: "balanced", goals: [sampleGoal], team: { balance: 1000, sponsor_income: 200 },
  });
  const written = supabase._state.boardProfiles[supabase._state.boardProfiles.length - 1];
  assert.equal(written.plan_type, "1yr");
  assert.equal(written.negotiation_status, "completed");
});

// #5103 · Samme skel som /board/sign + boardAutoAccept.js: onboarding-trin 4
// (board_plan_set) læser board_profiles.negotiated_at, ikke negotiation_status
// alene — signedVia skal derfor styre om dual-write'et sætter feltet.
test("#5103 writeLegacyOneYearBoard: signedVia='manager' (default) sætter negotiated_at", async () => {
  const supabase = makeMeetingSupabase({ boardProfiles: [] });
  await writeLegacyOneYearBoard(supabase, {
    teamId: "t1", seasonId: "s4", seasonNumber: 4, focus: "balanced", goals: [sampleGoal], team: { balance: 1000, sponsor_income: 200 },
  });
  const written = supabase._state.boardProfiles[supabase._state.boardProfiles.length - 1];
  assert.ok(written.negotiated_at, "manager-sign er en ægte spillerhandling — negotiated_at skal sættes");
});

test("#5103 writeLegacyOneYearBoard: signedVia='auto_accept' sætter IKKE negotiated_at", async () => {
  const supabase = makeMeetingSupabase({ boardProfiles: [] });
  await writeLegacyOneYearBoard(supabase, {
    teamId: "t1", seasonId: "s4", seasonNumber: 4, focus: "balanced", goals: [sampleGoal],
    team: { balance: 1000, sponsor_income: 200 }, signedVia: "auto_accept",
  });
  const written = supabase._state.boardProfiles[supabase._state.boardProfiles.length - 1];
  assert.equal(written.negotiated_at, null, "mandat-auto-accept er ikke en spillerhandling — negotiated_at skal forblive null");
});

test("#5103 signMandate: signedVia='auto_accept' propagerer til dual-write'ets negotiated_at=null", async () => {
  const supabase = makeMeetingSupabase({
    mandates: [{
      id: "m1", team_id: "t1", season_number: 4, season_id: "s4", status: "proposed", focus: "balanced",
      goals: [sampleGoal], adjustments_allowed: 2,
      source: { negotiation_power: { counteroffer_generosity: 1.0 } },
    }],
    relations: [{ id: "rel-1", team_id: "t1", confidence: 55, category_scores: {} }],
    members: [{ team_id: "t1", archetype_key: "sponsoraten", is_chairman: true }],
  });
  await signMandate(supabase, {
    teamId: "t1", mandateId: "m1", adjustments: [], request: null, visionSlot: null, signedVia: "auto_accept",
  });
  const written = supabase._state.boardProfiles[supabase._state.boardProfiles.length - 1];
  assert.equal(written.negotiated_at, null);
});

test("#5103 signMandate: default signedVia='manager' propagerer til dual-write'ets negotiated_at", async () => {
  const supabase = makeMeetingSupabase({
    mandates: [{
      id: "m1", team_id: "t1", season_number: 4, season_id: "s4", status: "proposed", focus: "balanced",
      goals: [sampleGoal], adjustments_allowed: 2,
      source: { negotiation_power: { counteroffer_generosity: 1.0 } },
    }],
    relations: [{ id: "rel-1", team_id: "t1", confidence: 55, category_scores: {} }],
    members: [{ team_id: "t1", archetype_key: "sponsoraten", is_chairman: true }],
  });
  await signMandate(supabase, { teamId: "t1", mandateId: "m1", adjustments: [], request: null, visionSlot: null });
  const written = supabase._state.boardProfiles[supabase._state.boardProfiles.length - 1];
  assert.ok(written.negotiated_at, "manager-sign (default) er en ægte spillerhandling");
});

test("#4865 writeLegacyOneYearBoard taber aldrig et bonus_offer-mål ved genopbygning", async () => {
  // #4865 · Årsmødets dual-write skrev current_goals som et FRISKT array fra
  // mandatets mål (`goals`), samme fejlklasse som /board/sign og auto-accept
  // havde: et accepteret bonustilbuds ekstra-mål (source: "bonus_offer"),
  // liggende på den eksisterende legacy-1yr-række, blev slettet stiltiende ved
  // næste årsmøde. Denne test fejler uden preserveExternalGoals i writeLegacyOneYearBoard.
  const bonusGoal = {
    type: "signature_rider", label: "Sign 1 star (popularity ≥75)",
    source: "bonus_offer", bonus_offer_id: "offer-1", target: 1, cumulative: false, season_number: 4,
  };
  const supabase = makeMeetingSupabase({
    boardProfiles: [{
      id: "bp-existing", satisfaction: 72, budget_modifier: 1.1,
      current_goals: [{ type: "top_n_finish", target: 6 }, bonusGoal],
    }],
  });

  await writeLegacyOneYearBoard(supabase, {
    teamId: "t1", seasonId: "s4", seasonNumber: 4, focus: "balanced",
    goals: [sampleGoal], team: { balance: 1000, sponsor_income: 200 },
  });

  const written = supabase._state.boardProfiles[supabase._state.boardProfiles.length - 1];
  const bonusGoals = (written.current_goals || []).filter((g) => g.source === "bonus_offer");
  assert.equal(bonusGoals.length, 1, "bonus-målet må ikke forsvinde med den nye mandat-plan");
  assert.deepEqual(bonusGoals[0], bonusGoal, "bonus-målet bæres ORDRET med over");
  assert.ok(
    (written.current_goals || []).some((g) => g.type === sampleGoal.type),
    "det nye mandat-mål skal stadig være skrevet"
  );
});

// ── buildVisionSlotProposal (A7) ────────────────────────────────────────────

test("buildVisionSlotProposal: intet åbent slot → null", () => {
  assert.equal(buildVisionSlotProposal({ openSlot: null }), null);
});

test("buildVisionSlotProposal: mål-sæson = slottets oprindelige sæson når den stadig ligger i fremtiden", () => {
  const proposal = buildVisionSlotProposal({
    openSlot: { id: "vm-1", origin: "3yr", target_season_number: 7 },
    focus: "balanced",
    team: null, riders: [], standing: null,
    currentSeasonNumber: 4,
  });
  assert.ok(proposal);
  assert.equal(proposal.target_season_number, 7);
  assert.equal(proposal.origin, "3yr");
});

test("buildVisionSlotProposal: sæsonen er allerede passeret → næste ledige (nu + plan-varighed)", () => {
  const proposal = buildVisionSlotProposal({
    openSlot: { id: "vm-1", origin: "3yr", target_season_number: 3 },
    focus: "balanced",
    team: null, riders: [], standing: null,
    currentSeasonNumber: 6,
  });
  assert.equal(proposal.target_season_number, 9, "6 (nu) + 3 (3yr-varighed)");
});

// ── #4839: signMandate — skrive-gate for cronen, læse-gate for manageren ─────

test("#4839 signMandate: beta + engineWrite (cron) → underskriver; beta uden viewer/engineWrite → null", async () => {
  const makeSupabase = () => makeMeetingSupabase({
    flagValue: "beta",
    mandates: [{
      id: "m1", team_id: "t1", season_number: 4, season_id: "s4", status: "proposed", focus: "balanced",
      goals: [sampleGoal], adjustments_allowed: 2,
      source: { negotiation_power: { counteroffer_generosity: 1.0 } },
    }],
    relations: [{ id: "rel-1", team_id: "t1", confidence: 55, category_scores: {} }],
    members: [{ team_id: "t1", archetype_key: "sponsoraten", is_chairman: true }],
  });

  const cronSupabase = makeSupabase();
  const payload = await signMandate(cronSupabase, {
    teamId: "t1", mandateId: "m1", adjustments: [], request: null, visionSlot: null,
    engineWrite: true, signedVia: "auto_accept",
  });
  assert.ok(payload);
  assert.equal(cronSupabase._state.mandates.find((m) => m.id === "m1").status, "active");

  const managerSupabase = makeSupabase();
  assert.equal(
    await signMandate(managerSupabase, { teamId: "t1", mandateId: "m1" }),
    null,
    "en spiller der ikke må se Boardroom i beta må heller ikke underskrive",
  );
  assert.equal(managerSupabase._state.mandates.find((m) => m.id === "m1").status, "proposed");
});

test("#4839 signMandate: off + engineWrite → stadig null (kill-switchen stopper alt)", async () => {
  const supabase = makeMeetingSupabase({ flagValue: "off" });
  assert.equal(await signMandate(supabase, { teamId: "t1", mandateId: "m1", engineWrite: true }), null);
});

// ── #5840: vision-slot-accept må aldrig kollidere med den milepæl det erstatter ──
// Prod 27/9: 5yr/S5-milepæl opnået før tid (tilsigtet, BOARD_RULES §0.1/A7) →
// slot åbent, mål-sæson S5 stadig i fremtiden → erstatningsforslaget gav præcis
// slottets egen nøgle → uq_board_vision_milestones_team_key → sign 500.

// Slottets række bygges med den gamle (kollisions-)logik: ingen kendte rækker.
function makeCollidingSlot() {
  const legacy = buildVisionSlotProposal({
    openSlot: { id: "vm-slot", origin: "5yr", target_season_number: 5 },
    focus: "balanced", team: null, riders: [], standing: null, currentSeasonNumber: 4,
  });
  return {
    id: "vm-slot", team_id: "t1", origin: "5yr", target_season_number: 5,
    milestone_key: legacy.milestone_key, goal: legacy.goal,
    status: "achieved", achieved_early: true, slot_open: true, evaluated_at: "2026-09-27T20:40:00Z",
  };
}

function makeCollisionSupabase(extra = {}) {
  return makeMeetingSupabase({
    mandates: [{
      id: "m1", team_id: "t1", season_number: 4, season_id: "s4", status: "proposed", focus: "balanced",
      goals: [sampleGoal], adjustments_allowed: 2,
      source: { negotiation_power: { counteroffer_generosity: 1.0 } },
    }],
    relations: [{ id: "rel-1", team_id: "t1", confidence: 55, category_scores: {} }],
    members: [{ team_id: "t1", archetype_key: "sponsoraten", is_chairman: true }],
    milestones: [makeCollidingSlot()],
    ...extra,
  });
}

test("#5840 buildVisionSlotProposal: genbruger aldrig slottets egen nøgle eller et allerede opnået mål", () => {
  const slot = makeCollidingSlot();
  const proposal = buildVisionSlotProposal({
    openSlot: slot, focus: "balanced", team: null, riders: [], standing: null,
    currentSeasonNumber: 4, existingMilestones: [slot],
  });
  assert.notEqual(proposal.milestone_key, slot.milestone_key);
  assert.equal(proposal.target_season_number, 5, "tidlig opfyldelse bevaret: slottets fremtidige mål-sæson genbruges");
  assert.notEqual(`${proposal.goal.type}:${proposal.goal.target}`, `${slot.goal.type}:${slot.goal.target}`,
    "foreslår ikke det mål holdet lige har opnået");
});

test("#5840 buildVisionSlotProposal: alle kandidat-mål brugt → ubrugt nøgle-indeks", () => {
  const slot = makeCollidingSlot();
  const candidates = [];
  let existing = [slot];
  // Brug alle kandidater op ved at lade hvert forslag blive en eksisterende række.
  for (let i = 0; i < 20; i += 1) {
    const p = buildVisionSlotProposal({
      openSlot: slot, focus: "balanced", team: null, riders: [], standing: null,
      currentSeasonNumber: 4, existingMilestones: existing,
    });
    candidates.push(p.milestone_key);
    existing = [...existing, { milestone_key: p.milestone_key, goal: p.goal, status: "pending" }];
  }
  assert.equal(new Set(candidates).size, candidates.length, "hvert forslag har en unik nøgle");
  assert.ok(!candidates.includes(slot.milestone_key));
});

test("#5840 signMandate (manager): accept af vision-slot med kolliderende nøgle → underskrift lykkes", async () => {
  const supabase = makeCollisionSupabase();
  const payload = await signMandate(supabase, {
    teamId: "t1", mandateId: "m1", adjustments: [], request: null, visionSlot: { accept: true },
  });
  assert.ok(payload);
  assert.equal(supabase._state.mandates[0].status, "active");
  assert.equal(payload.vision_slot_outcome.accepted, true);
  const slot = supabase._state.milestones.find((m) => m.id === "vm-slot");
  assert.equal(slot.slot_open, false, "slottet er lukket");
  assert.equal(slot.status, "achieved", "den opnåede milepæl er urørt");
  const added = supabase._state.milestones.filter((m) => m.id !== "vm-slot");
  assert.equal(added.length, 1);
  assert.equal(added[0].status, "pending");
  assert.equal(added[0].target_season_number, 5);
  assert.equal(added[0].milestone_key, payload.vision_slot_outcome.milestone_key);
  assert.notEqual(added[0].milestone_key, slot.milestone_key);
});

test("#5840 signMandate: GET-forslaget er det samme som sign skriver", async () => {
  const supabase = makeCollisionSupabase();
  const meeting = await buildBoardMeetingPayload({ supabase, teamId: "t1" });
  const signed = await signMandate(supabase, {
    teamId: "t1", mandateId: "m1", adjustments: [], request: null, visionSlot: { accept: true },
  });
  assert.equal(signed.vision_slot_outcome.milestone_key, meeting.visionSlot.milestone_key);
});

test("#5840 signMandate (auto-accept): åbent kolliderende slot vælter ikke cron-underskriften og forbliver åbent", async () => {
  const supabase = makeCollisionSupabase();
  const payload = await signMandate(supabase, {
    teamId: "t1", mandateId: "m1", adjustments: [], request: null, visionSlot: null,
    engineWrite: true, signedVia: "auto_accept",
  });
  assert.ok(payload);
  assert.equal(supabase._state.mandates[0].status, "active");
  assert.equal(supabase._state.milestones.length, 1);
  assert.equal(supabase._state.milestones[0].slot_open, true, "slottet venter på næste rigtige møde");
});

test("#5840 signMandate: genforsøg efter tidligere fejlet accept (prod-tilstanden) → lykkes uden oprydning", async () => {
  // Prod-tilstand efter en fejlet accept: insert kastede FØR slot-lukning og
  // mandat-opdatering, så mandatet er stadig 'proposed' og slottet åbent. Et
  // ældre forsøg kan desuden have efterladt en række på næste kandidat-nøgle.
  const slot = makeCollidingSlot();
  const next = buildVisionSlotProposal({
    openSlot: slot, focus: "balanced", team: null, riders: [], standing: null,
    currentSeasonNumber: 4, existingMilestones: [slot],
  });
  const leftover = { id: "vm-old", team_id: "t1", origin: "5yr", target_season_number: 5,
    milestone_key: next.milestone_key, goal: next.goal, status: "pending", slot_open: false };
  const supabase = makeCollisionSupabase({ milestones: [slot, leftover] });

  const payload = await signMandate(supabase, {
    teamId: "t1", mandateId: "m1", adjustments: [], request: null, visionSlot: { accept: true },
  });
  assert.equal(supabase._state.mandates[0].status, "active");
  const keys = supabase._state.milestones.map((m) => m.milestone_key);
  assert.equal(new Set(keys).size, keys.length, "ingen dublet-nøgler");
  assert.equal(supabase._state.milestones.length, 3);
  assert.ok(![slot.milestone_key, leftover.milestone_key].includes(payload.vision_slot_outcome.milestone_key));

  // Og et dobbelt-klik/genforsøg efter succes er en no-op.
  const again = await signMandate(supabase, {
    teamId: "t1", mandateId: "m1", adjustments: [], request: null, visionSlot: { accept: true },
  });
  assert.ok(again);
  assert.equal(supabase._state.milestones.length, 3, "intet skrevet igen");
});

test("#5840 signMandate: samtidigt identisk sign (23505 på insert) → 409, slot genåbnet, intet skrevet", async () => {
  const base = makeCollisionSupabase();
  // Simulér kapløbet: nøgle-opslaget ser kun slottet, men et parallelt kald
  // har allerede indsat erstatningen, så insert rammer det unikke indeks.
  const racingProposal = buildVisionSlotProposal({
    openSlot: makeCollidingSlot(), focus: "balanced", team: null, riders: [], standing: null,
    currentSeasonNumber: 4, existingMilestones: [makeCollidingSlot()],
  });
  const supabase = {
    _state: base._state,
    from(table) {
      const real = base.from(table);
      if (table !== "board_vision_milestones") return real;
      return {
        ...real,
        insert: async (payload) => {
          base._state.milestones.push({ id: "vm-race", team_id: "t1", milestone_key: racingProposal.milestone_key, status: "pending", slot_open: false });
          return real.insert(payload);
        },
      };
    },
  };
  await assert.rejects(
    signMandate(supabase, { teamId: "t1", mandateId: "m1", adjustments: [], request: null, visionSlot: { accept: true } }),
    (err) => err instanceof MandateSignConflictError && err.errorCode === "board_mandate_sign_conflict",
  );
  assert.equal(base._state.mandates[0].status, "proposed", "taberen skriver ikke mandatet");
  assert.equal(base._state.milestones.find((m) => m.id === "vm-slot").slot_open, true, "slottet er genåbnet");
  assert.equal(base._state.events.length, 0, "ingen kvitteringer fra taberen");
});

test("#5840 signMandate: slottet er allerede lukket af et samtidigt sign → 409 før insert", async () => {
  const base = makeCollisionSupabase();
  const supabase = {
    _state: base._state,
    from(table) {
      const real = base.from(table);
      if (table !== "board_vision_milestones") return real;
      return {
        ...real,
        update: (payload) => {
          // Vinderen lukker slottet lige før taberens betingede claim.
          base._state.milestones.find((m) => m.id === "vm-slot").slot_open = false;
          return real.update(payload);
        },
      };
    },
  };
  await assert.rejects(
    signMandate(supabase, { teamId: "t1", mandateId: "m1", adjustments: [], request: null, visionSlot: { accept: true } }),
    (err) => err instanceof MandateSignConflictError,
  );
  assert.equal(base._state.milestones.length, 1, "taberen indsætter ingen erstatning");
  assert.equal(base._state.mandates[0].status, "proposed");
});

test("#5840 signMandate: insert-fejl genåbner slottet, så et genforsøg lykkes uden dublet", async () => {
  const base = makeCollisionSupabase();
  let failNext = true;
  const supabase = {
    _state: base._state,
    from(table) {
      const real = base.from(table);
      if (table !== "board_vision_milestones") return real;
      return {
        ...real,
        insert: async (payload) => {
          if (failNext) { failNext = false; return { error: { code: "08006", message: "connection failure" } }; }
          return real.insert(payload);
        },
      };
    },
  };
  await assert.rejects(
    signMandate(supabase, { teamId: "t1", mandateId: "m1", adjustments: [], request: null, visionSlot: { accept: true } }),
    /board_vision_milestones insert failed/,
  );
  assert.equal(base._state.milestones.find((m) => m.id === "vm-slot").slot_open, true);
  assert.equal(base._state.mandates[0].status, "proposed");

  const payload = await signMandate(supabase, {
    teamId: "t1", mandateId: "m1", adjustments: [], request: null, visionSlot: { accept: true },
  });
  assert.equal(payload.vision_slot_outcome.accepted, true);
  assert.equal(base._state.milestones.filter((m) => m.status === "pending").length, 1, "præcis én erstatning");
  assert.equal(base._state.mandates[0].status, "active");
});

test("#5840 signMandate: afslag af kolliderende slot → slot lukket, intet indsat, underskrift lykkes", async () => {
  const supabase = makeCollisionSupabase();
  const payload = await signMandate(supabase, {
    teamId: "t1", mandateId: "m1", adjustments: [], request: null, visionSlot: { accept: false },
  });
  assert.equal(payload.vision_slot_outcome.accepted, false);
  assert.equal(supabase._state.milestones.length, 1);
  assert.equal(supabase._state.milestones[0].slot_open, false);
  assert.equal(supabase._state.mandates[0].status, "active");
});

test("#5840 signMandate: samtidigt sign vandt mandat-opdateringen → ingen dobbelte kvitteringer eller dual-write", async () => {
  const base = makeCollisionSupabase();
  const supabase = {
    _state: base._state,
    from(table) {
      const real = base.from(table);
      if (table !== "board_mandates") return real;
      return {
        ...real,
        update: (payload) => {
          // Vinderen sætter mandatet active lige før taberens betingede update.
          base._state.mandates[0].status = "active";
          return real.update(payload);
        },
      };
    },
  };
  const payload = await signMandate(supabase, {
    teamId: "t1", mandateId: "m1", adjustments: [], request: null, visionSlot: null,
  });
  assert.ok(payload, "taberen får den friske payload (idempotent svar)");
  assert.equal(base._state.events.length, 0, "ingen kvittering fra taberen");
  assert.equal(base._state.boardProfiles.length, 0, "ingen legacy dual-write fra taberen");
});

test("#6780 (Codex P1) signMandate: forslaget lukkes midt i underskriften → vision-slot rulles tilbage", async () => {
  const supabase = makeCollisionSupabase();
  // Efterlign saesonskiftet: lige efter at slottet er claimet og milepaelen
  // indsat, saettes forslaget til lapsed, saa den betingede sign-opdatering rammer 0 raekker.
  const origFrom = supabase.from.bind(supabase);
  supabase.from = (table) => {
    const api = origFrom(table);
    if (table !== "board_vision_milestones") return api;
    return {
      ...api,
      insert: async (payload) => {
        const res = await api.insert(payload);
        supabase._state.mandates[0].status = "lapsed";
        return res;
      },
    };
  };
  // Codex P2 (#6780): et forslag der blev lapsed, svarer konflikt, ikke succes.
  await assert.rejects(
    () => signMandate(supabase, {
      teamId: "t1", mandateId: "m1", adjustments: [], request: null, visionSlot: { accept: true },
    }),
    (err) => err.errorCode === "board_mandate_not_proposed",
  );
  assert.equal(supabase._state.mandates[0].status, "lapsed", "mandatet er ikke underskrevet");
  const slot = supabase._state.milestones.find((m) => m.id === "vm-slot");
  assert.equal(slot.slot_open, true, "slottet er genaabnet");
  assert.equal(supabase._state.milestones.filter((m) => m.id !== "vm-slot").length, 0, "den nye milepael er fjernet igen");
});

test("#6780 (Codex P1 runde 2) signMandate: fejler tilbagerulningen, svares der ikke succes", async () => {
  const supabase = makeCollisionSupabase();
  const origFrom = supabase.from.bind(supabase);
  let reopenCalls = 0;
  supabase.from = (table) => {
    const api = origFrom(table);
    if (table !== "board_vision_milestones") return api;
    return {
      ...api,
      insert: async (payload) => {
        const res = await api.insert(payload);
        supabase._state.mandates[0].status = "lapsed";
        return res;
      },
      update: (payload) => {
        if (payload.slot_open !== true) return api.update(payload);
        reopenCalls++;
        return { eq: () => ({ then: (resolve) => resolve({ error: { message: "connection reset" } }) }) };
      },
    };
  };
  await assert.rejects(
    signMandate(supabase, { teamId: "t1", mandateId: "m1", adjustments: [], request: null, visionSlot: { accept: true } }),
    (err) => /rollback incomplete/.test(err.message) && /reopen slot vm-slot/.test(err.message),
  );
  assert.equal(reopenCalls, 3, "genaabningen proeves 3 gange");
  assert.equal(supabase._state.milestones.filter((m) => m.id !== "vm-slot").length, 0, "milepaelen er stadig fjernet");
});
