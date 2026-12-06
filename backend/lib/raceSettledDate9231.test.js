// #9231: hjælperne bag vagten "en etape køres aldrig efter afregningen af dens dato".
import test from "node:test";
import assert from "node:assert/strict";
import {
  isSettledDateLoadError, isStageDateClosing, SETTLEMENT_DEADLINE_MARGIN_MS, countSettledStarters, checkStageDateOpen, buildSettledDateHold,
  holdRaceForSettledDate, cancelRaceMissedDate, cancelRaceMissedDateAtStart, buildRaceMissedDateNotification,
} from "./raceSettledDate9231.js";

function client(tables, { rpc } = {}) {
  const updates = [];
  return {
    updates,
    rpc: rpc ?? (async () => ({ data: null, error: null })),
    from(table) {
      const filters = {};
      const b = {
        select() { return b; },
        eq(c, v) { filters[c] = v; return b; },
        in(c, v) { filters[c] = v; return b; },
        order() { return b; },
        range: async (from, to) => ({ data: (tables[table] ?? []).slice(from, to + 1), error: null }),
        maybeSingle: async () => ({ data: (tables[table] ?? [])[0] ?? null, error: null }),
        update(obj) { updates.push({ table, obj }); return { eq: async () => ({ error: null }) }; },
        then(res, rej) {
          const rows = (tables[table] ?? []).filter((r) => !filters.rider_id || filters.rider_id.includes(r.rider_id));
          return Promise.resolve({ data: rows, error: null }).then(res, rej);
        },
      };
      return b;
    },
  };
}

test("ledgerens afvisning genkendes; andre fejl gør ikke", () => {
  assert.equal(isSettledDateLoadError(new Error("Race load arrived after date settlement")), true);
  assert.equal(isSettledDateLoadError(new Error("ledger offline")), false);
});

test("countSettledStarters tæller kun færdige afregninger for de startende", async () => {
  const sb = client({ training_condition_settlements: [
    { rider_id: "r1", status: "complete" }, { rider_id: "r2", status: "needs_reconciliation" }, { rider_id: "x", status: "complete" },
  ] });
  assert.equal(await countSettledStarters({ supabase: sb, seasonId: "s", tickDate: "2026-12-04", riderIds: ["r1", "r2", "r1"] }), 1);
});

test("checkStageDateOpen: dansk dato fra scheduled_at; ingen dato = fail-closed", async () => {
  const sb = client({ race_stage_schedule: [{ scheduled_at: "2026-12-04T23:30:00Z" }], training_condition_settlements: [] });
  assert.deepEqual(await checkStageDateOpen({ supabase: sb, race: { id: "r", season_id: "s" }, stageNumber: 1, riderIds: ["a"], now: new Date("2026-12-05T12:00:00Z") }), { tickDate: "2026-12-05", settled: 0, closing: false });
  await assert.rejects(checkStageDateOpen({ supabase: client({}), race: { id: "r", season_id: "s" }, stageNumber: 1, riderIds: [] }), /no canonical stage date/);
});

test("holdet bevarer trin-markeringen og alarmerer kun én gang", async () => {
  const state = { stage_index: 0, stage_number: 1, final: false, started_at: "t", done: ["write", "standings", "enrichment"] };
  const captures = [];
  const sb = client({ races: [{ finalize_state: state }] });
  const args = { supabase: sb, race: { id: "r" }, stageIndex: 0, stageNumber: 1, isFinalStage: false, tickDate: "2026-12-04", settled: 1, now: new Date("2026-12-06T10:00:00Z"), capture: (e, ctx) => captures.push(ctx) };
  assert.equal(await holdRaceForSettledDate(args), true);
  const written = sb.updates[0].obj.finalize_state;
  assert.deepEqual(written.done, state.done);
  assert.equal(written.condition_recovery_hold.reason, "stage_date_settled");
  assert.equal(written.condition_recovery_hold.requires_review, true);
  assert.deepEqual(captures[0].fingerprint, ["race-settled-date-hold", "r"]);
  const held = client({ races: [{ finalize_state: written }] });
  assert.equal(await holdRaceForSettledDate({ ...args, supabase: held }), false);
  assert.equal(held.updates.length, 0);
  assert.equal(captures.length, 1, "allerede holdt: ingen ny alarm");
});

test("et frisk hold uden markering får en fuld markering", () => {
  const s = buildSettledDateHold({ state: null, stageIndex: 1, stageNumber: 2, isFinalStage: false, tickDate: "d", settled: 2, now: new Date("2026-12-06T00:00:00Z") });
  assert.equal(s.stage_number, 2);
  assert.deepEqual(s.done, []);
  assert.ok(s.condition_recovery_hold);
});

// Codex P1 (#9243): testene læser aldrig vægur-tiden.
const FIXED_NOW = new Date("2026-12-05T09:00:00Z");

test("cancelRaceMissedDate: RPC-svar, manglende funktion og fejl", async () => {
  const ok = client({}, { rpc: async (name, args) => { assert.equal(name, "cancel_race_missed_date"); assert.equal(args.p_race_id, "r"); assert.equal(args.p_now, FIXED_NOW.toISOString()); return { data: "cancelled", error: null }; } });
  assert.equal(await cancelRaceMissedDate({ supabase: ok, race: { id: "r" }, now: FIXED_NOW }), "cancelled");
  assert.equal(await cancelRaceMissedDate({ supabase: client({}, { rpc: async () => ({ data: "already_cancelled", error: null }) }), race: { id: "r" }, now: FIXED_NOW }), "already_cancelled");
  assert.equal(await cancelRaceMissedDate({ supabase: client({}, { rpc: async () => ({ data: "refused", error: null }) }), race: { id: "r" }, now: FIXED_NOW }), null);
  assert.equal(await cancelRaceMissedDate({ supabase: client({}, { rpc: async () => ({ data: null, error: { code: "PGRST202", message: "x" } }) }), race: { id: "r" }, now: FIXED_NOW }), null);
  await assert.rejects(cancelRaceMissedDate({ supabase: client({}, { rpc: async () => ({ data: null, error: { code: "57014", message: "timeout" } }) }), race: { id: "r" }, now: FIXED_NOW }), /cancel_race_missed_date: timeout/);
});

test("aflysningen sender den sande besked; en beskedfejl vælter den ikke", async () => {
  const sent = [];
  const sb = client({ teams: [{ id: "t1", is_ai: false, junior_league_division_id: 7 }] });
  const race = { id: "r", name: "Junior GP", league_division_id: 7, squad: "junior" };
  assert.equal(await cancelRaceMissedDateAtStart({ supabase: sb, race, now: FIXED_NOW, cancel: async () => true, notify: async (n) => { sent.push(n); return { delivered: true }; } }), true);
  assert.equal(await cancelRaceMissedDateAtStart({ supabase: sb, race, now: FIXED_NOW, cancel: async () => true, notify: async () => { throw new Error("down"); } }), true);
  assert.equal(await cancelRaceMissedDateAtStart({ supabase: sb, race, now: FIXED_NOW, cancel: async () => null }), false);
  const cleared = [];
  assert.equal(await cancelRaceMissedDateAtStart({ supabase: sb, race, now: FIXED_NOW, cancel: async () => "already_cancelled", notify: async (n) => { sent.push(n); return { delivered: true }; }, invalidate: (ns) => cleared.push(ns) }), true);
  assert.deepEqual(cleared, ["calendar"], "kalender-cachen tømmes");
  const n = buildRaceMissedDateNotification({ raceId: "r", raceName: "Junior GP" });
  assert.equal(n.metadata.messageCode, "notif.raceCancelledMissedDate.message");
  assert.doesNotMatch(n.message, /no team/i, "aldrig 'intet hold kunne starte' for et sent felt");
  assert.equal(sent.length, 1, "én besked til holdet i puljen");
  assert.equal(sent[0].metadata.messageCode, "notif.raceCancelledMissedDate.message");
});

test("isStageDateClosing: 15 min før fristen 02:00 dansk tid, også over sommertid", () => {
  assert.equal(SETTLEMENT_DEADLINE_MARGIN_MS, 15 * 60 * 1000);
  // Vintertid: frist 5/12 02:00 CET = 01:00Z.
  assert.equal(isStageDateClosing("2026-12-04", new Date("2026-12-05T00:44:59Z")), false);
  assert.equal(isStageDateClosing("2026-12-04", new Date("2026-12-05T00:45:00Z")), true);
  assert.equal(isStageDateClosing("2026-12-04", new Date("2026-12-04T14:20:00Z")), false);
  // Sommertid: frist 2/7 02:00 CEST = 00:00Z.
  assert.equal(isStageDateClosing("2026-07-01", new Date("2026-07-01T23:44:00Z")), false);
  assert.equal(isStageDateClosing("2026-07-01", new Date("2026-07-01T23:46:00Z")), true);
});
