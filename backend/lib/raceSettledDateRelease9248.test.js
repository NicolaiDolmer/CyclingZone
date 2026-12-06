// #9248 (ejer 6/12: "alarm + Claude frigiver"): frigivelse af et etapeløb, som datovagten holdt.
import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateSettledDateRelease, releaseSettledDateHold, isStageReleasedForDate, releasedStageMayRun,
  SETTLED_DATE_HOLD_REASON, SETTLED_DATE_RELEASE_KEY,
} from "./raceSettledDate9231.js";

const NOW = new Date("2026-12-06T10:00:00Z");
const HOLD = { reason: SETTLED_DATE_HOLD_REASON, requires_review: true, stage_number: 2, tick_date: "2026-12-04", settled_starters: 0, held_at: "2026-12-05T00:50:00Z" };
const heldState = (hold = HOLD, done = []) => ({ stage_index: 1, stage_number: 2, final: false, started_at: "2026-12-05T00:50:00Z", done, condition_recovery_hold: hold });
const RACE = { id: "race-1", name: "Junior Tour", season_id: "s1", status: "scheduled", stages: 3, stages_completed: 1, cancelled_at: null };
const OPEN = { tickDate: "2026-12-04", settled: 0, missing: 0, closing: true, overdue: true };

test("#9248 et datohold på en uskreven senere etape, hvor alle afventer afstemning, kan frigives", () => {
  const r = evaluateSettledDateRelease({ race: RACE, finalizeState: heldState(), stageRunExists: false, check: OPEN, now: NOW });
  assert.equal(r.canRelease, true);
  assert.deepEqual(r.blockers, []);
  assert.equal(r.nextState.condition_recovery_hold, undefined, "holdet fjernes");
  assert.deepEqual(r.nextState[SETTLED_DATE_RELEASE_KEY], { stage_number: 2, tick_date: "2026-12-04", released_at: NOW.toISOString(), held_at: HOLD.held_at });
  // Dommer fund 1+3: ingen trin-markering, så etapen køres ad due-stien og aldrig som genoptagelse.
  assert.deepEqual(Object.keys(r.nextState), [SETTLED_DATE_RELEASE_KEY]);
});

test("#9248 frigivelsen nægtes for alt andet end datovagtens hold før skrivning", () => {
  const cases = [
    [{ finalizeState: null }, "race_not_held"],
    [{ finalizeState: heldState({ ...HOLD, reason: "historical" }) }, "hold_reason_historical_not_settled_date"],
    [{ finalizeState: heldState({ ...HOLD, tick_date: null }) }, "hold_has_no_stage_date_use_recoverRecordedRaceLoads"],
    [{ finalizeState: heldState(HOLD, ["write"]) }, "held_stage_already_written_use_recoverRecordedRaceLoads"],
    [{ finalizeState: heldState({ ...HOLD, stage_number: 1 }) }, "held_stage_not_a_later_stage"],
    [{ race: { ...RACE, stages_completed: 2 } }, "stages_completed_does_not_match_held_stage"],
    [{ race: { ...RACE, cancelled_at: "2026-12-05T01:00:00Z" } }, "race_cancelled"],
    [{ race: { ...RACE, status: "completed" } }, "race_status_completed"],
    [{ stageRunExists: true }, "held_stage_already_simulated"],
    [{ check: { ...OPEN, settled: 2 } }, "starters_with_final_settlement_2_owner_decision_needed"],
    [{ check: { ...OPEN, missing: 1 } }, "starters_not_settled_yet_1_wait_for_date_close"],
    [{ check: { ...OPEN, tickDate: "2026-12-05" } }, "stage_date_changed_since_hold"],
    [{ check: null }, "stage_date_not_checked"],
    [{ race: null }, "race_not_found"],
  ];
  for (const [over, blocker] of cases) {
    const r = evaluateSettledDateRelease({ race: RACE, finalizeState: heldState(), stageRunExists: false, check: OPEN, now: NOW, ...over });
    assert.equal(r.canRelease, false, blocker);
    assert.ok(r.blockers.includes(blocker), `${blocker} mangler i ${r.blockers.join(",")}`);
    assert.equal(r.nextState, null);
  }
});

test("#9248 motorens tjek: kun netop etapen og datoen, og kun uden færdige eller manglende afregninger", () => {
  const state = { [SETTLED_DATE_RELEASE_KEY]: { stage_number: 2, tick_date: "2026-12-04" } };
  assert.equal(isStageReleasedForDate(state, 2, "2026-12-04"), true);
  assert.equal(isStageReleasedForDate(state, 3, "2026-12-04"), false);
  assert.equal(isStageReleasedForDate(state, 2, "2026-12-05"), false);
  assert.equal(isStageReleasedForDate(null, 2, "2026-12-04"), false);
  assert.equal(isStageReleasedForDate(state, 2, null), false);
  assert.equal(releasedStageMayRun({ released: true, settled: 0, missing: 0 }), true);
  assert.equal(releasedStageMayRun({ released: true, settled: 1, missing: 0 }), false);
  assert.equal(releasedStageMayRun({ released: true, settled: 0, missing: 1 }), false);
  assert.equal(releasedStageMayRun({ released: false, settled: 0, missing: 0 }), false);
});

function client({ race, runs = [], snapshot = null, entries = [], abandoned = [], settlements = [], written = [{ id: "race-1" }] }) {
  const updates = [];
  return {
    updates,
    from(table) {
      const filters = {};
      const b = {
        select() { return b; },
        eq(c, v) { filters[c] = v; return b; },
        in(c, v) { filters[c] = v; return b; },
        order() { return b; },
        limit() { return b; },
        maybeSingle: async () => ({ data: table === "races" ? race : null, error: null }),
        update(obj) {
          const u = { table, obj, filters: {} };
          updates.push(u);
          const w = { eq(c, v) { u.filters[c] = v; return w; }, select: async () => ({ data: written, error: null }) };
          return w;
        },
        then(res, rej) {
          let rows = [];
          if (table === "race_simulation_runs") rows = filters.stage_number != null ? runs : (snapshot ? [{ stage_number: 1, entrant_snapshot: snapshot }] : []);
          else if (table === "race_entries") rows = entries;
          else if (table === "race_incidents") rows = abandoned.map((rider_id) => ({ rider_id }));
          else if (table === "training_condition_settlements") rows = settlements.filter((r) => (filters.rider_id ?? []).includes(r.rider_id));
          return Promise.resolve({ data: rows, error: null }).then(res, rej);
        },
      };
      return b;
    },
  };
}

const HELD_ROW = { ...RACE, finalize_state: heldState(), finalize_updated_at: "2026-12-05T00:50:00Z" };
const ENTRIES = [{ rider_id: "r1", team_id: "A" }, { rider_id: "r2", team_id: "B" }];

test("#9248 dry-run skriver intet og viser tal og tidsstemplet, apply skal bekræfte", async () => {
  const sb = client({ race: HELD_ROW, entries: ENTRIES });
  const seen = [];
  const report = await releaseSettledDateHold({ supabase: sb, raceId: "race-1", now: NOW, check: async (args) => { seen.push(args); return OPEN; } });
  assert.equal(report.apply, false);
  assert.equal(report.canRelease, true);
  assert.equal(report.released, false);
  assert.equal(report.starters, 2);
  assert.equal(report.finalizeUpdatedAt, HELD_ROW.finalize_updated_at);
  assert.equal(sb.updates.length, 0, "dry-run skriver aldrig");
  assert.deepEqual(seen[0].riderIds, ["r1", "r2"]);
  assert.equal(seen[0].stageNumber, 2);
});

test("#9248 (dommer fund 2) startende som motoren: etape-1-feltet minus udgåede; blokerende ryttere vises", async () => {
  const entries = [...ENTRIES, { rider_id: "late", team_id: "A" }, { rider_id: "dnf", team_id: "B" }];
  const sb = client({ race: HELD_ROW, entries, snapshot: ["r1", "r2", "dnf"], abandoned: ["dnf"], settlements: [{ rider_id: "r2", status: "complete" }, { rider_id: "r1", status: "needs_reconciliation" }] });
  const seen = [];
  const report = await releaseSettledDateHold({ supabase: sb, raceId: "race-1", now: NOW, check: async (args) => { seen.push(args); return { ...OPEN, settled: 1 }; } });
  assert.deepEqual(seen[0].riderIds, ["r1", "r2"], "en rytter uden for etape-1-feltet og en udgået tæller ikke");
  assert.deepEqual(report.blockingRiderIds, ["r2"]);
  assert.equal(report.canRelease, false);
});

test("#9248 (dommer fund 4) apply kræver dry-runnets tidsstempel og skriver betinget af det", async () => {
  const sb = client({ race: HELD_ROW, entries: ENTRIES });
  await assert.rejects(releaseSettledDateHold({ supabase: sb, raceId: "race-1", apply: true, now: NOW, check: async () => OPEN }), /expect-updated-at/);
  const report = await releaseSettledDateHold({ supabase: sb, raceId: "race-1", apply: true, expectUpdatedAt: HELD_ROW.finalize_updated_at, now: NOW, check: async () => OPEN });
  assert.equal(report.released, true);
  assert.equal(sb.updates.length, 1);
  assert.deepEqual(sb.updates[0].filters, { id: "race-1", finalize_updated_at: HELD_ROW.finalize_updated_at });
  assert.equal(sb.updates[0].obj.finalize_state.condition_recovery_hold, undefined);
  const stale = client({ race: HELD_ROW, entries: ENTRIES });
  const changed = await releaseSettledDateHold({ supabase: stale, raceId: "race-1", apply: true, expectUpdatedAt: "2026-12-04T00:00:00Z", now: NOW, check: async () => OPEN });
  assert.equal(changed.released, false);
  assert.ok(changed.blockers.includes("race_changed_since_the_approved_dry_run"));
  assert.equal(stale.updates.length, 0);
  const raced = client({ race: HELD_ROW, entries: ENTRIES, written: [] });
  await assert.rejects(releaseSettledDateHold({ supabase: raced, raceId: "race-1", apply: true, expectUpdatedAt: HELD_ROW.finalize_updated_at, now: NOW, check: async () => OPEN }), /changed since the approved dry-run/);
});

test("#9248 apply med blokeringer skriver intet", async () => {
  const sb = client({ race: HELD_ROW, entries: ENTRIES });
  const report = await releaseSettledDateHold({ supabase: sb, raceId: "race-1", apply: true, expectUpdatedAt: HELD_ROW.finalize_updated_at, now: NOW, check: async () => ({ ...OPEN, settled: 1 }) });
  assert.equal(report.canRelease, false);
  assert.equal(report.released, false);
  assert.equal(sb.updates.length, 0);
});
