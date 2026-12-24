import assert from "node:assert/strict";
import test from "node:test";
import { auctionArrival, classifyAll, classifyExit, DEFAULT_LEVELS, exitRow, findGaps, parseTransitions, run, RUN_5864_AT } from "./backfill-9634-ownership-exits.mjs";

const T = [
  { from_season: 1, to_season: 2, started_at: "2026-07-26T19:26:44Z", finished_at: "2026-07-26T19:32:43Z" },
  { from_season: 2, to_season: 3, started_at: "2026-08-23T18:21:45Z", finished_at: "2026-08-23T18:34:55Z" },
  { from_season: 3, to_season: 4, started_at: "2026-09-27T20:36:04Z", finished_at: "2026-09-27T20:47:06Z" },
];
const rider = (extra = {}) => ({ id: "r1", firstname: "A", lastname: "B", team_id: null, pending_team_id: null, is_retired: false, ...extra });
const arrival = (extra = {}) => ({ rider_id: "r1", team_id: "old", at: "2026-06-30T10:00:00Z", source: "auction", ...extra });

test("#9634 gaps: only riders who left their last team without an exit event", () => {
  const riders = [
    rider({ id: "gone" }),
    rider({ id: "still", team_id: "old" }),
    rider({ id: "logged" }),
    rider({ id: "pending", pending_team_id: "buyer" }),
    rider({ id: "old-exit" }),
  ];
  const arrivals = ["gone", "still", "logged", "pending", "old-exit"].map((id) => arrival({ rider_id: id }));
  const events = [
    { rider_id: "logged", from_team_id: "old", occurred_at: "2026-10-25T20:30:00Z" },
    // An exit BEFORE the last arrival does not close the gap.
    { rider_id: "old-exit", from_team_id: "old", occurred_at: "2026-06-01T00:00:00Z" },
  ];
  assert.deepEqual(findGaps({ riders, arrivals, events }).map((g) => g.rider.id), ["gone", "old-exit"]);
});

test("#9634 gaps: an earlier stay is found when a new team bought him after an unlogged exit", () => {
  // old (auction 30/6) -> left without a row -> new team bought him on the free market 1/9.
  const riders = [rider({ team_id: "new", acquired_at: "2026-09-01T12:00:00Z" })];
  const arrivals = [
    arrival({ team_id: "old", at: "2026-06-30T10:00:00Z" }),
    arrival({ team_id: "new", at: "2026-09-01T12:00:00Z", seller_team_id: null }),
  ];
  const gaps = findGaps({ riders, arrivals, events: [] });
  assert.deepEqual(gaps.map((g) => [g.arrival.team_id, g.kind]), [["old", "gap"]]);
  assert.equal(gaps[0].arrival.next_at, "2026-09-01T12:00:00Z");
  const exit = classifyExit({ rider: riders[0], arrival: gaps[0].arrival, transitions: T, list5864: new Map(),
    snapshot: null, results: [] });
  assert.ok(Date.parse(exit.window.to) <= Date.parse("2026-09-01T12:00:00Z"), "the next arrival bounds the window");
});

test("#9634 gaps: back on the same team later; the stays before are found, the current one is not", () => {
  // old -> (unlogged) -> mid -> (unlogged) -> old again (current team).
  const riders = [rider({ team_id: "old", acquired_at: "2026-10-01T00:00:00Z" })];
  const arrivals = [
    arrival({ team_id: "old", at: "2026-06-30T10:00:00Z" }),
    arrival({ team_id: "mid", at: "2026-08-01T10:00:00Z" }),
    arrival({ team_id: "old", at: "2026-10-01T00:00:00Z" }),
  ];
  const gaps = findGaps({ riders, arrivals, events: [] });
  assert.deepEqual(gaps.map((g) => [g.arrival.team_id, g.arrival.at, g.kind]),
    [["old", "2026-06-30T10:00:00Z", "gap"], ["mid", "2026-08-01T10:00:00Z", "gap"]]);
  // A later race for the old team (on the return) must not move the first stay's start.
  const exit = classifyExit({ rider: riders[0], arrival: gaps[0].arrival, transitions: T, list5864: new Map(),
    snapshot: { team_id: "old", contract_end_season: "2", is_retired: false, is_academy: "false" },
    results: [{ team_id: "old", imported_at: "2026-10-05T00:00:00Z" }] });
  assert.ok(Date.parse(exit.window.to) <= Date.parse("2026-08-01T10:00:00Z"));
  assert.ok(Date.parse(exit.window.from) < Date.parse("2026-08-01T10:00:00Z"));
});

test("#9634 gaps: a direct sale by the old team is counted on its own and never written", () => {
  const riders = [rider({ team_id: "buyer", acquired_at: "2026-09-01T12:00:00Z" })];
  const arrivals = [
    arrival({ team_id: "old", at: "2026-06-30T10:00:00Z" }),
    arrival({ team_id: "buyer", at: "2026-09-01T12:00:00Z", source: "transfer", seller_team_id: "old" }),
  ];
  const gaps = findGaps({ riders, arrivals, events: [] });
  assert.deepEqual(gaps.map((g) => g.kind), ["direct_trade"]);
  const classified = classifyAll({ gaps, snapshot: new Map(), results: new Map(), transitions: T, list5864: new Map() });
  assert.equal(classified[0].exit.level, "direct_trade");
  assert.equal(classified[0].exit.occurred_at, undefined);
});

test("#9634 gaps: a logged move out of the old team closes the earlier stay", () => {
  const riders = [rider({ team_id: "new" })];
  const arrivals = [arrival({ team_id: "old" }), arrival({ team_id: "new", at: "2026-09-01T12:00:00Z" })];
  const events = [{ rider_id: "r1", from_team_id: "old", occurred_at: "2026-08-15T00:00:00Z" }];
  assert.deepEqual(findGaps({ riders, arrivals, events }), []);
});

test("#9634 rule: on the team an hour before S2->S3 with contract ending season 2 -> released at that change", () => {
  const exit = classifyExit({ rider: rider(), arrival: arrival(), transitions: T, list5864: new Map(),
    snapshot: { team_id: "old", contract_end_season: "2", is_retired: false } });
  assert.equal(exit.level, "rule");
  assert.equal(exit.reason, "release");
  assert.equal(exit.occurred_at, T[1].started_at);
});

test("#9634 rule: a retirement notice for season 2 -> retirement at S2->S3", () => {
  const exit = classifyExit({ rider: rider({ is_retired: true }), arrival: arrival(), transitions: T, list5864: new Map(),
    snapshot: { team_id: "old", contract_end_season: "4", retirement_notice_after_season: "2", is_retired: false } });
  assert.equal(exit.level, "rule");
  assert.equal(exit.reason, "retirement");
});

test("#9634 documented: the #5864 list releases him on 6/10", () => {
  const exit = classifyExit({ rider: rider(), arrival: arrival({ at: "2026-09-01T00:00:00Z" }), transitions: T,
    list5864: new Map([["r1", "old"]]), snapshot: null, results: [] });
  assert.equal(exit.level, "documented");
  assert.equal(exit.occurred_at, RUN_5864_AT);
});

test("#9634 season: one season change in the window and the contract ends there", () => {
  const exit = classifyExit({ rider: rider(), arrival: arrival(), transitions: T, list5864: new Map(),
    snapshot: { team_id: "old", contract_end_season: "3", is_retired: false },
    results: [{ team_id: "old", imported_at: "2026-09-20T12:00:00Z" }] });
  assert.equal(exit.level, "season");
  assert.equal(exit.occurred_at, T[2].started_at);
  assert.equal(exit.window.from, "2026-09-20T12:00:00.000Z");
});

test("#9634 season: contract ending season 3 points at S3->S4 even with S2->S3 also in the window", () => {
  const exit = classifyExit({ rider: rider(), arrival: arrival(), transitions: T, list5864: new Map(),
    snapshot: { team_id: "old", contract_end_season: "3", is_retired: false }, results: [] });
  assert.equal(exit.level, "season");
  assert.equal(exit.occurred_at, T[2].started_at);
});

test("#9634 documented: an academy decision 'released' gives team and moment", () => {
  const exit = classifyExit({ rider: rider(), arrival: arrival(), transitions: T, list5864: new Map(),
    snapshot: null, results: [],
    graduationReleases: [{ id: "g1", team_id: "old", resolved_at: "2026-08-30T10:00:00Z" }] });
  assert.equal(exit.level, "documented");
  assert.equal(exit.occurred_at, "2026-08-30T10:00:00Z");
});

test("#9634 academy: the 23/08 change did not release academy riders, so no 'rule'", () => {
  const exit = classifyExit({ rider: rider(), arrival: arrival(), transitions: T, list5864: new Map(),
    snapshot: { team_id: "old", contract_end_season: "2", is_retired: false, is_academy: "true" } });
  assert.notEqual(exit.level, "rule");
  assert.equal(exit.occurred_at, undefined);
});

test("#9634 AI team: contracts are renewed automatically, so no 'rule' or 'season' from a season change", () => {
  const rule = classifyExit({ rider: rider(), arrival: arrival(), transitions: T, list5864: new Map(), oldTeamIsAi: true,
    snapshot: { team_id: "old", contract_end_season: "2", is_retired: false, is_academy: "false" } });
  assert.notEqual(rule.level, "rule");
  const season = classifyExit({ rider: rider(), arrival: arrival(), transitions: T, list5864: new Map(), oldTeamIsAi: true,
    snapshot: { team_id: "old", contract_end_season: "3", is_retired: false, is_academy: "false" }, results: [] });
  assert.notEqual(season.level, "season");
});

test("#9634 youth before #5864: a season change before 25/10 did not release academy riders, so no 'season'", () => {
  const withSnap = classifyExit({ rider: rider(), arrival: arrival(), transitions: T, list5864: new Map(),
    snapshot: { team_id: "old", contract_end_season: "3", is_retired: false, is_academy: "true" }, results: [] });
  assert.notEqual(withSnap.level, "season");
  const fromIntake = classifyExit({ rider: rider(), arrival: arrival({ source: "academy", at: "2026-09-01T00:00:00Z" }),
    transitions: T, list5864: new Map(), snapshot: null, results: [] });
  assert.notEqual(fromIntake.level, "season");
});

test("#9634 #5864 list: never 'rule' for a rider on the list", () => {
  const exit = classifyExit({ rider: rider(), arrival: arrival(), transitions: T, list5864: new Map([["r1", "old"]]),
    snapshot: { team_id: "old", contract_end_season: "2", is_retired: false, is_academy: "false" } });
  assert.notEqual(exit.level, "rule");
});

test("#9634 conflict: an academy release date before a later race for the old team is rejected", () => {
  const exit = classifyExit({ rider: rider(), arrival: arrival(), transitions: T, list5864: new Map(),
    snapshot: null,
    results: [{ team_id: "old", imported_at: "2026-09-05T12:00:00Z" }],
    graduationReleases: [{ id: "g1", team_id: "old", resolved_at: "2026-08-30T10:00:00Z" }] });
  assert.notEqual(exit.level, "documented");
  assert.equal(exit.level, "unknown");
  assert.equal(exit.why, "conflicting_dates");
  assert.equal(exit.occurred_at, undefined);
});

test("#9634 conflict: a #5864 date contradicted by a later race for the old team is rejected", () => {
  const exit = classifyExit({ rider: rider(), arrival: arrival({ at: "2026-09-01T00:00:00Z" }), transitions: T,
    list5864: new Map([["r1", "old"]]), snapshot: null,
    results: [{ team_id: "old", imported_at: "2026-10-10T12:00:00Z" }] });
  assert.equal(exit.level, "unknown");
  assert.equal(exit.why, "conflicting_dates");
});

test("#9634 unknown: several release points and no contract evidence -> nothing proposed", () => {
  const exit = classifyExit({ rider: rider({ is_retired: true }), arrival: arrival(), transitions: T, list5864: new Map(),
    snapshot: null, results: [] });
  assert.equal(exit.level, "unknown");
  assert.equal(exit.occurred_at, undefined);
});

test("#9634 unknown: retired now, left before the snapshot, reason not provable", () => {
  const exit = classifyExit({ rider: rider({ is_retired: true }), arrival: arrival(), transitions: T, list5864: new Map(),
    snapshot: { team_id: null, is_retired: true } });
  assert.equal(exit.level, "unknown");
  assert.equal(exit.why, "reason_unknown");
});

test("#9634 a result for another team closes the window", () => {
  const exit = classifyExit({ rider: rider({ team_id: "ai" }), arrival: arrival(), transitions: T, list5864: new Map(),
    snapshot: null, results: [{ team_id: "ai", imported_at: "2026-07-01T00:00:00Z" }] });
  assert.equal(exit.window.to, "2026-07-01T00:00:00.000Z");
  assert.equal(exit.level, "unknown");
  assert.equal(exit.why, "no_release_point");
});

test("#9634 row: always marked reconstructed, idempotent key, no destination team", () => {
  const exit = classifyExit({ rider: rider(), arrival: arrival(), transitions: T, list5864: new Map(),
    snapshot: { team_id: "old", contract_end_season: "2", is_retired: false } });
  const row = exitRow(exit, rider());
  assert.equal(row.meta.reconstructed, true);
  assert.equal(row.meta.level, "rule");
  assert.equal(row.to_team_id, null);
  assert.equal(row.idempotency_key, "9634:exit:r1:old:2026-06-30T10:00:00Z");
  assert.equal(row.meta.contract_end_season, 2);
});

test("#9634 season changes are read from the phase log", () => {
  const out = parseTransitions([
    { created_at: "2026-08-23T18:21:45Z", meta: { source: "season_transition_phase", status: "started", from_season_number: 2, to_season_number: 3, transition_at: "2026-08-23T18:21:45Z" } },
    { created_at: "2026-08-23T18:34:55Z", meta: { source: "season_transition_phase", status: "completed", from_season_number: 2, to_season_number: 3 } },
    // The one-line log of the same change does not replace the phase log.
    { created_at: "2026-08-23T18:21:45Z", meta: { from_season_number: 2, to_season_number: 3, transition_at: "2026-08-23T18:21:40Z" } },
    // Before the relaunch: the old world, left out.
    { created_at: "2026-06-08T21:24:51Z", meta: { from_season_number: 1, to_season_number: 2, transition_at: "2026-06-08T21:24:51Z" } },
    // Only the one-line log: start only.
    { created_at: "2026-09-27T20:36:04Z", meta: { from_season_number: 3, to_season_number: 4, transition_at: "2026-09-27T20:36:04Z" } },
  ]);
  assert.deepEqual(out, [
    { from_season: 2, to_season: 3, started_at: "2026-08-23T18:21:45Z", finished_at: "2026-08-23T18:34:55Z" },
    { from_season: 3, to_season: 4, started_at: "2026-09-27T20:36:04Z" },
  ]);
});

function fakeSupabase(tables) {
  const inserts = [];
  return {
    inserts,
    from(table) {
      let rows = tables[table] ?? [];
      const q = {
        select() { return q; }, order() { return q; }, not() { return q; }, lt() { return q; }, gt() { return q; }, lte() { return q; },
        eq(col, v) { rows = rows.filter((r) => r[col] === undefined || r[col] === v); return q; },
        in(col, vals) { rows = rows.filter((r) => r[col] === undefined || vals.includes(r[col])); return q; },
        range() { return q; },
        insert(part) { inserts.push(...part); return { select: () => Promise.resolve({ data: part, error: null }) }; },
        upsert() { throw new Error("upsert must not be used: the idempotency index is partial (42P10)"); },
        then(resolve) { return resolve({ data: rows, error: null }); },
      };
      return q;
    },
  };
}

test("#9634 dry-run writes nothing; apply refuses without an archive and never overwrites one", async () => {
  const supabase = fakeSupabase({
    riders: [rider()],
    rider_ownership_events: [],
    finance_transactions: [{ related_entity_id: "a1", team_id: "old", amount: -5 }],
    auctions: [{ id: "a1", rider_id: "r1", current_bidder_id: "old", actual_end: "2026-06-30T10:00:00Z" }],
    transfer_offers: [], swap_offers: [], academy_intake: [],
    cutover_3645_backup_20260823: [{ row_id: "r1", team_id: "old", contract_end_season: "2", is_retired: "false" }],
    race_results: [], academy_graduation: [], rider_training_scores: [],
    teams: [{ id: "old", user_id: "u1", is_ai: false }],
    notifications: [{ id: "n1", user_id: "u1", related_id: "r1", type: "contract_expired_release", created_at: "2026-08-23T18:25:00Z" }],
    admin_log: [
      { created_at: "2026-08-23T18:21:45Z", meta: { source: "season_transition_phase", status: "started", from_season_number: 2, to_season_number: 3, transition_at: "2026-08-23T18:21:45Z" } },
    ],
  });
  const dry = await run({ supabase, log: () => {} });
  assert.equal(dry.chosen.length, 1);
  assert.equal(supabase.inserts.length, 0);
  await assert.rejects(run({ supabase, apply: true, log: () => {} }), /--archive/);
  const writes = [];
  const bodies = [];
  const NOW = new Date("2026-12-22T09:00:00.000Z");
  await run({ supabase, apply: true, archivePath: "a.json", log: () => {}, now: NOW,
    write: async (p, body, opts) => { writes.push(opts); bodies.push(JSON.parse(body)); } });
  assert.deepEqual(writes, [{ flag: "wx" }]);
  assert.equal(bodies[0].taken_at, "2026-12-22T09:00:00.000Z", "the archive time comes from the caller, not the clock");
  assert.equal(supabase.inserts.length, 1);
  assert.equal(supabase.inserts[0].meta.reconstructed, true);
});

// ---- #9634 review 87952c5: the training log (rider_training_scores, from 15/9) ----

test("#9634 training: a #5864 date before the last training day for the old team is conflicting_dates", () => {
  const exit = classifyExit({ rider: rider(), arrival: arrival({ at: "2026-09-01T00:00:00Z" }), transitions: T,
    list5864: new Map([["r1", "old"]]), snapshot: null, results: [],
    training: [{ team_id: "old", tick_date: "2026-10-09" }] });
  assert.equal(exit.level, "unknown");
  assert.equal(exit.why, "conflicting_dates");
});

test("#9634 training: training for the old team after a season change moves the window past it", () => {
  // Contract ends season 3 -> the 27/9 change would be proposed, but he trained there until 11/10.
  const exit = classifyExit({ rider: rider(), arrival: arrival(), transitions: T, list5864: new Map(),
    snapshot: { team_id: "old", contract_end_season: "3", is_retired: false, is_academy: "false" }, results: [],
    training: [{ team_id: "old", tick_date: "2026-10-11" }] });
  assert.notEqual(exit.level, "season");
  assert.equal(exit.occurred_at, undefined);
  assert.equal(exit.window.from, "2026-10-10T22:00:00.000Z"); // the Copenhagen day starts 22:00 UTC
});

test("#9634 training: an unknown exit with a training trail gets its own level, a date and a window, no reason", () => {
  const exit = classifyExit({ rider: rider(), arrival: arrival({ at: "2026-09-01T00:00:00Z" }), transitions: T,
    list5864: new Map(), snapshot: null, results: [],
    training: [{ team_id: "old", tick_date: "2026-09-20" }, { team_id: "old", tick_date: "2026-10-02" }] });
  assert.equal(exit.level, "training_trail");
  assert.equal(exit.last_training_on_team, "2026-10-02");
  assert.equal(exit.window.from, "2026-10-01T22:00:00.000Z");
  assert.equal(exit.reason, undefined);
  assert.equal(exit.occurred_at, undefined, "never written until a reason is decided");
});

test("#9634 training: training for another team ends the old stay by the end of that day", () => {
  const exit = classifyExit({ rider: rider(), arrival: arrival({ at: "2026-09-01T00:00:00Z" }), transitions: T,
    list5864: new Map(), snapshot: null, results: [],
    training: [{ team_id: "old", tick_date: "2026-09-20" }, { team_id: "other", tick_date: "2026-09-25" }] });
  assert.equal(exit.window.to, "2026-09-25T23:59:59.999Z");
});

test("#9634 training: no training is not evidence on its own", () => {
  const exit = classifyExit({ rider: rider(), arrival: arrival(), transitions: T, list5864: new Map(),
    snapshot: { team_id: "old", contract_end_season: "3", is_retired: false, is_academy: "false" },
    results: [{ team_id: "old", imported_at: "2026-09-20T12:00:00Z" }], training: [] });
  assert.equal(exit.level, "season");
});

test("#9634 direct sale: an auction counts as a sale by its seller only if that seller was paid", () => {
  const paid = new Set(["a1|old"]);
  assert.equal(auctionArrival({ id: "a1", rider_id: "r1", seller_team_id: "old", current_bidder_id: "b", actual_end: "x" }, paid).seller_team_id, "old");
  // A team that started an auction on a free rider is the initiator, not the owner.
  assert.equal(auctionArrival({ id: "a2", rider_id: "r1", seller_team_id: "old", current_bidder_id: "b", actual_end: "x" }, paid).seller_team_id, null);
  assert.equal(auctionArrival({ id: "a1", rider_id: "r1", seller_team_id: "old", current_bidder_id: "old", actual_end: "x" }, paid).seller_team_id, null);
});

// ---- #9634 review da695ce: contract_expired_release messages as evidence ----
const msg = (extra = {}) => ({ id: "n1", user_id: "u1", created_at: "2026-09-27T20:38:00Z", ...extra });

test("#9634 message: a release message to the old team's user about this rider gives 'messaged' with reason and time", () => {
  // Retired today, no snapshot: without the message the reason is unknown.
  const exit = classifyExit({ rider: rider({ is_retired: true }), arrival: arrival({ at: "2026-09-01T00:00:00Z" }), transitions: T,
    list5864: new Map(), snapshot: null, results: [], training: [], messages: [msg()], oldTeamUserId: "u1" });
  assert.equal(exit.level, "messaged");
  assert.equal(exit.reason, "release");
  assert.equal(exit.occurred_at, T[2].started_at, "the release is the season change the message belongs to");
  assert.ok(exit.evidence.includes("contract_expired_release:n1"));
});

test("#9634 message: a message to another user does not count", () => {
  const exit = classifyExit({ rider: rider({ is_retired: true }), arrival: arrival({ at: "2026-09-01T00:00:00Z" }), transitions: T,
    list5864: new Map(), snapshot: null, results: [], training: [], messages: [msg({ user_id: "u2" })], oldTeamUserId: "u1" });
  assert.notEqual(exit.level, "messaged");
});

test("#9634 message: training for the old team after the message is conflicting_dates", () => {
  const exit = classifyExit({ rider: rider(), arrival: arrival({ at: "2026-09-01T00:00:00Z" }), transitions: T,
    list5864: new Map(), snapshot: null, results: [], training: [{ team_id: "old", tick_date: "2026-10-05" }],
    messages: [msg()], oldTeamUserId: "u1" });
  assert.equal(exit.level, "unknown");
  assert.equal(exit.why, "conflicting_dates");
});

test("#9634 message: rule with a message stays rule and carries the message; without one it is not written by default", () => {
  const snap = { team_id: "old", contract_end_season: "2", is_retired: false, is_academy: "false" };
  const withMsg = classifyExit({ rider: rider(), arrival: arrival(), transitions: T, list5864: new Map(), snapshot: snap,
    messages: [msg({ created_at: "2026-08-23T18:25:00Z" })], oldTeamUserId: "u1" });
  assert.equal(withMsg.level, "rule");
  assert.ok(withMsg.evidence.includes("contract_expired_release:n1"));
  const without = classifyExit({ rider: rider(), arrival: arrival(), transitions: T, list5864: new Map(), snapshot: snap,
    messages: [], oldTeamUserId: "u1" });
  assert.equal(without.level, "rule_unconfirmed");
  assert.ok(!DEFAULT_LEVELS.includes("rule_unconfirmed"));
});

test("#9634 frozen team: the contract release skipped frozen teams, so no rule or season from that change", () => {
  const exit = classifyExit({ rider: rider(), arrival: arrival(), transitions: T, list5864: new Map(),
    snapshot: { team_id: "old", contract_end_season: "2", is_retired: false, is_academy: "false" },
    messages: [], oldTeamUserId: "u1", frozenEvents: [{ at: "2026-08-01T00:00:00Z", frozen: true }] });
  assert.notEqual(exit.level, "rule");
  assert.notEqual(exit.level, "rule_unconfirmed");
  assert.ok(exit.evidence.some((e) => e.startsWith("team_frozen_at_change")));
});

test("#9634 message: no message never moves a date on its own", () => {
  const snap = { team_id: "old", contract_end_season: "3", is_retired: false, is_academy: "false" };
  const exit = classifyExit({ rider: rider(), arrival: arrival(), transitions: T, list5864: new Map(), snapshot: snap,
    results: [{ team_id: "old", imported_at: "2026-09-20T12:00:00Z" }], messages: [], oldTeamUserId: "u1" });
  assert.equal(exit.level, "season");
  assert.equal(exit.occurred_at, T[2].started_at);
  assert.equal(exit.no_message, true);
});
