// #8875: who must end before the season change, what the change waits for, and the marker around a bid
// and a settlement. The database side is tested in auctionPause8875.pglite.test.js.
import assert from "node:assert/strict";
import test from "node:test";
import {
  AUCTIONS_PAUSED_CODE, auctionContractPatch, isAuctionsCrossSeasonOn, outsideSeasonChange,
  seasonChangeLimit, seasonChangeLimitBody, settleOutsideSeasonChange,
} from "./auctionSeasonChange8875.ts";
import { countAuctionsBlockingSeasonChange } from "./auctionSeasonBlockers8875.ts";
import { applyLeaderShiftExtension, DEFAULT_AUCTION_CONFIG } from "./auctionEngine.js";
import { readFileSync } from "node:fs";
import { listSeasonCutoverBlockers } from "./seasonCutoverStart9435.js";
import { LAUNCH_REFERENCE_YEAR } from "./riderSeasonAge.js";

const CHANGE = "2026-12-26T16:00:00.000Z"; // Saturday 17:00 in Copenhagen
const born = (ageInSeason7) => `${LAUNCH_REFERENCE_YEAR + 6 - ageInSeason7}-05-05`;
const rider = (id, age, extra = {}) => ({ id, birthdate: born(age), primary_type: "climber", potentiale: 4, is_retired: false, team_id: null,
  retirement_notice_season: null, retirement_notice_after_season: null, retirement_notice_given_at: null, ...extra });
// The notice a player already sees on the rider's page: this is his last season.
const lastSeason = { retirement_notice_season: 6, retirement_notice_after_season: 6, retirement_notice_given_at: "2026-12-01T10:00:00Z" };

const RIDERS = [
  rider("free", 27), rider("own", 30, { team_id: "t1" }), rider("youth", 18), rider("old", 41), rider("notice", 37, lastSeason),
];

function fakeDb({ on = true, auctions = [], marks = [], riders = RIDERS, fail = {}, rpc = {} } = {}) {
  const tables = {
    app_config: [{ key: "season_transition_planned_at", value: CHANGE }, ...(on ? [{ key: "auctions_cross_season_8875", value: "on" }] : [])],
    seasons: [{ id: "s6", number: 6, status: "active", start_date: "2026-11-29" }, { id: "s7", number: 7, status: "upcoming", start_date: "2026-12-27" }],
    riders, auctions, auction_settlement_marks_8875: marks, admin_log: [], auction_bids: [],
    races: [{ id: "r", season_id: "s6", status: "completed", league_division_id: "d" }],
    race_stage_schedule: [{ id: "st", race_id: "r", scheduled_at: "2026-12-26T13:00:00Z", stage_number: 1, races: { season_id: "s6" } }],
    race_results: [], sale_escrows: [], pending_rider_releases: [], league_divisions: [{ id: "d" }], teams: [],
  };
  const calls = [];
  return { calls, tables,
    async rpc(name, args) {
      calls.push([name, args]);
      if (name === "training_cutover_state") return { data: { supported: true }, error: null };
      return rpc[name] ? rpc[name](args) : { data: null, error: { code: "PGRST202", message: "function not found" } };
    },
    from(table) {
      if (fail[table]) { const no = { data: null, error: { message: fail[table] } }; const q = new Proxy({}, { get: (_, key) => (key === "then" ? (done) => done(no) : key === "maybeSingle" ? async () => no : () => q) }); return q; }
      let rows = [...(tables[table] ?? [])]; let patch = null; let head = false;
      const get = (row, column) => column.split(".").reduce((value, key) => value?.[key], row);
      const done = () => { if (patch) rows.forEach((row) => Object.assign(row, patch)); return head ? { count: rows.length, error: null } : { data: rows, error: null }; };
      const q = {
        select(_c, options) { head = options?.head === true; return q; },
        update(values) { patch = values; return q; },
        eq(c, v) { rows = rows.filter((row) => get(row, c) === undefined || get(row, c) === v); return q; },
        in(c, v) { rows = rows.filter((row) => v.includes(row[c])); return q; },
        neq(c, v) { rows = rows.filter((row) => row[c] !== v); return q; },
        is(c, v) { rows = rows.filter((row) => (row[c] ?? null) === v); return q; },
        not(c) { rows = rows.filter((row) => row[c] != null); return q; },
        order() { return q; }, limit(n) { rows = rows.slice(0, n); return q; }, range(a, b) { rows = rows.slice(a, b + 1); return q; },
        async maybeSingle() { const { data } = done(); return { data: data[0] ?? null, error: null }; },
        async single() { return q.maybeSingle(); },
        then(resolve, reject) { return Promise.resolve(done()).then(resolve, reject); },
      };
      return q;
    },
  };
}
const quiet = async (work) => { const log = console.error; const seen = []; console.error = (...args) => seen.push(args.join(" ")); try { return [await work(), seen]; } finally { console.error = log; } };

test("#8875 (1): a free, an own and a youth rider may be auctioned past the change", async () => {
  for (const id of ["free", "own", "youth"]) assert.equal(await seasonChangeLimit(fakeDb(), id), null, id);
});

test("#8875 (2): only a rider who retires must end before it: 40 or older, also without a stored notice, or with the notice", async () => {
  for (const id of ["old", "notice"]) assert.equal(await seasonChangeLimit(fakeDb(), id), "rider_retires", id);
  assert.equal(seasonChangeLimitBody("rider_retires", "26/12 17:00").errorCode, "auction_rider_retires_at_season_change");
});

test("#8875 (19): switched off, or when the rule cannot be read, the old limit holds for everyone", async () => {
  assert.equal(await seasonChangeLimit(fakeDb({ on: false }), "free"), "season_change");
  assert.equal(seasonChangeLimitBody("season_change", "26/12 17:00").errorCode, "auction_end_crosses_season_transition");
  for (const options of [{ fail: { app_config: "timeout" } }, { fail: { riders: "timeout" } }, { fail: { seasons: "timeout" } }, { riders: [] }]) {
    const [limit, logged] = await quiet(() => seasonChangeLimit(fakeDb(options), "free"));
    assert.equal(limit, "season_change", JSON.stringify(options));
    assert.equal(logged.length, 1);
  }
  await assert.rejects(isAuctionsCrossSeasonOn(fakeDb({ fail: { app_config: "timeout" } })), /timeout/);
});

test("#8875 (3): a late bid extends as usual past the change, except on a rider who retires", async () => {
  const extend = async (riderId, on = true) => {
    const supabase = fakeDb({ on, auctions: [{ id: "a", rider_id: riderId, status: "active", current_bidder_id: "new", calculated_end: "2026-12-26T15:58:00.000Z", extension_count: 0 }] });
    await applyLeaderShiftExtension({ supabase, auctionId: "a", previousLeader: "old", bidTime: new Date("2026-12-26T15:57:00Z"), bidCfg: { ...DEFAULT_AUCTION_CONFIG, weekend_open_hour: 8, weekend_close_hour: 24 } });
    return supabase.tables.auctions[0].calculated_end;
  };
  assert.ok(await extend("free") > CHANGE);
  assert.ok(await extend("old") < CHANGE);
  assert.ok(await extend("free", false) < CHANGE, "switched off: as today");
});

const open = (id, riderId, calculated_end = "2026-12-26T20:00:00Z", status = "active") => ({ id, rider_id: riderId, calculated_end, status });
const blockers = async (options) => (await listSeasonCutoverBlockers({ supabase: fakeDb(options), fromSeason: { id: "s6", number: 6 }, now: new Date(CHANGE) })).map(({ detail }) => detail);

test("#8875 (4): the change starts with 20 open auctions, but not with one on a rider who retires", async () => {
  const twenty = Array.from({ length: 20 }, (_, n) => open(`a${n}`, "free"));
  assert.deepEqual(await blockers({ auctions: twenty }), []);
  assert.deepEqual(await blockers({ auctions: [...twenty, open("x", "old")] }), ["Åbne auktioner: 1"]);
  assert.deepEqual(await blockers({ auctions: twenty, on: false }), ["Åbne auktioner: 20"], "switched off: as today");
});

test("#8875: the change waits for an auction that ended before it, and for a settlement half done", async () => {
  assert.equal(await countAuctionsBlockingSeasonChange({ supabase: fakeDb({ auctions: [open("a", "free", "2026-12-26T15:59:30Z")] }), seasonId: "s6" }), 1);
  assert.equal(await countAuctionsBlockingSeasonChange({ supabase: fakeDb({ auctions: [open("a", "free", CHANGE)] }), seasonId: "s6" }), 0);
  assert.equal(await countAuctionsBlockingSeasonChange({ supabase: fakeDb({ auctions: [open("a", "free")], marks: [{ auction_id: "a" }] }), seasonId: "s6" }), 1);
  await assert.rejects(countAuctionsBlockingSeasonChange({ supabase: fakeDb({ auctions: [open("a", "free")], fail: { riders: "timeout" } }), seasonId: "s6" }), "an unread rule never opens the change");
});

test("#8875 (16): nothing is settled in the pause, and a settlement that fails keeps its marker", async () => {
  const run = async (state, settle = async () => ({ ok: true }), error = null) => {
    const supabase = fakeDb({ rpc: { begin_auction_settlement_8875: () => ({ data: state, error }), end_auction_settlement_8875: () => ({ data: null, error: null }) } });
    const result = await settleOutsideSeasonChange(supabase, "a", settle).catch((thrown) => thrown);
    return { result, ended: supabase.calls.filter(([name]) => name.startsWith("end_")).map(([, args]) => args.p_failed) };
  };
  const never = async () => assert.fail("must not settle");
  assert.deepEqual((await run("paused", never)).result, { ok: false, code: AUCTIONS_PAUSED_CODE, auction_id: "a" });
  assert.equal((await run("busy", never)).result.code, "auction_settlement_busy");
  assert.deepEqual(await run("claimed"), { result: { ok: true }, ended: [false] });
  const failed = await run("claimed", async () => { throw new Error("half way"); });
  assert.match(failed.result.message, /half way/);
  assert.deepEqual(failed.ended, [true]);
  for (const state of ["off", "closed"]) assert.deepEqual(await run(state), { result: { ok: true }, ended: [] });
  assert.deepEqual((await run(null, undefined, { code: "PGRST202", message: "not found" })).result, { ok: true }, "before the migration: as today");
  assert.match((await run(null, never, { code: "57014", message: "timeout" })).result.message, /timeout/);
});

test("#8875: the auction engine pulls in no package; the frontend's type check follows it without the backend's packages", () => {
  const seen = new Set(), packages = new Set(), queue = [new URL("./auctionEngine.js", import.meta.url).href];
  while (queue.length > 0) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const [, from] of readFileSync(new URL(file), "utf8").matchAll(/(?:^import\s*|^(?:import|export)\s[^;"']*?\sfrom\s*|\bimport\()["']([^"']+)["']/gm)) {
      if (from.startsWith(".")) queue.push(new URL(from, file).href);
      else if (!from.startsWith("node:")) packages.add(`${file.split("/").at(-1)}: ${from}`);
    }
  }
  assert.ok(seen.size > 5, "the walk follows the imports");
  assert.deepEqual([...packages], []);
});

test("#8875: an auction that got more time after the run read its list is left open; an admin may still settle early", async () => {
  const ENDED_BY = new Date("2026-12-26T16:20:00Z");
  const run = async ({ state = "claimed", end = "2026-12-26T16:30:00Z", options = { endedBy: ENDED_BY }, fail } = {}) => {
    let settled = 0;
    const supabase = fakeDb({ fail, auctions: [open("a", "free", end)], rpc: { begin_auction_settlement_8875: () => ({ data: state, error: null }), end_auction_settlement_8875: () => ({ data: null, error: null }) } });
    const result = await settleOutsideSeasonChange(supabase, "a", async () => { settled += 1; return { ok: true }; }, options).catch((thrown) => thrown);
    return { result, settled, ended: supabase.calls.filter(([name]) => name.startsWith("end_")).map(([, args]) => args.p_failed) };
  };
  assert.deepEqual(await run(), { result: { ok: false, code: "auction_end_moved", auction_id: "a" }, settled: 0, ended: [false] }, "not closed, and the marker is gone");
  assert.deepEqual(await run({ end: ENDED_BY.toISOString() }), { result: { ok: true }, settled: 1, ended: [false] }, "the same limit as the list");
  assert.equal((await run({ options: {} })).settled, 1, "an admin");
  assert.equal((await run({ state: "off", fail: { auctions: "not asked" } })).settled, 1, "switched off: as today, and nothing extra is read");
  const unread = await run({ fail: { auctions: "timeout" } });
  assert.match(unread.result.message, /timeout/);
  assert.deepEqual([unread.settled, unread.ended], [0, [true]], "an unread end settles nothing, and the next run tries again");
});

test("#8875 (13): during the change a bid gets one fixed answer; otherwise the marker is removed when the answer is sent", async () => {
  const request = async (gate) => {
    const answer = { status: 200, body: null, finish: null, went: false };
    const res = { status(code) { answer.status = code; return res; }, json(body) { answer.body = body; return res; }, once(event, fn) { assert.equal(event, "finish"); answer.finish = fn; } };
    await gate({}, res, () => { answer.went = true; });
    return answer;
  };
  const db = (data, error = null) => fakeDb({ rpc: { begin_auction_write_8875: () => ({ data, error }), end_auction_write_8875: () => ({ data: null, error: null }) } });
  const paused = await request(outsideSeasonChange(db("paused")));
  assert.deepEqual([paused.status, paused.body.errorCode, paused.went], [409, AUCTIONS_PAUSED_CODE, false]);
  const running = db("open");
  const bid = await request(outsideSeasonChange(running));
  assert.equal(bid.went, true);
  await bid.finish();
  assert.deepEqual(running.calls.map(([name]) => name), ["begin_auction_write_8875", "end_auction_write_8875"]);
  assert.equal(running.calls[0][1].p_token, running.calls[1][1].p_token);
  let now = 0;
  const off = db("off");
  const gate = outsideSeasonChange(off, { clock: () => now });
  for (now of [0, 29_999, 30_000]) assert.equal((await request(gate)).went, true);
  assert.equal(off.calls.length, 2, "switched off costs one question every 30 seconds");
  const failed = (options) => quiet(() => request(outsideSeasonChange(fakeDb({ ...options, rpc: { begin_auction_write_8875: () => ({ data: null, error: { code: "57014", message: "timeout" } }) } }))));
  for (const options of [{ on: true }, { fail: { app_config: "down" } }]) {
    const [refused] = await failed(options);
    assert.deepEqual([refused.status, refused.body?.errorCode, refused.went], [503, "team_lookup_failed", false], "no marker, no bid: the change could start between its writes");
  }
  const [asToday] = await failed({ on: false });
  assert.deepEqual([asToday.status, asToday.went], [200, true], "switched off: as today");
});

test("#8875 (5): the winner of a rider whose contract ran out gets a new contract; every other contract is inherited", () => {
  const sold = { salary: 900, contract_length: 2, contract_end_season: 6, current_production_value: 5000 };
  const fresh = auctionContractPatch(sold, 7);
  assert.ok(fresh.contract_end_season >= 7 && fresh.contract_length >= 1 && fresh.salary > 0);
  assert.deepEqual(fresh, auctionContractPatch({ ...sold, salary: null, contract_end_season: null }, 7), "as a free agent");
  assert.deepEqual(auctionContractPatch(sold, 6), {}, "still valid in season 6");
  assert.deepEqual(auctionContractPatch({ ...sold, contract_end_season: 7 }, 7), {});
  assert.throws(() => auctionContractPatch({ salary: 900 }, 7), /contract_end_season/, "a missing column is still an error");
});
