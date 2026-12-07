// #9081: kontrakt-tests for server-milepaelene first_auction_won og first_lineup_set
// (kun nye brugere, rigtige tidspunkter, de-dup via user_milestones, samtykke, fejl-sluk).
import test from "node:test";
import assert from "node:assert/strict";
import {
  FIRST_AUCTION_WON_EVENT,
  FIRST_LINEUP_SET_EVENT,
  earliestBy,
  recordFirstLineupSet,
  runJourneyMilestoneSweep,
  selectJourneyHits,
} from "./journeyMilestones.ts";

const NOW = new Date("2026-12-07T12:00:00Z");
const human = (id: string, user: string) => ({ id, user_id: user, is_ai: false, is_bank: false, is_test_account: false });

// Minimal fake af den del af supabase-js sweepen bruger.
function fakeSupabase(tables: Record<string, any[]>, opts: { insertError?: any; selectError?: any } = {}) {
  const inserts: any[] = [];
  function builder(table: string) {
    let rows = [...(tables[table] ?? [])];
    let upsertRows: any[] | null = null;
    const q: any = {
      select() {
        return q;
      },
      in(col: string, vals: string[]) {
        rows = rows.filter((r) => vals.includes(r[col]));
        return q;
      },
      eq(col: string, val: unknown) {
        rows = rows.filter((r) => r[col] === val);
        return q;
      },
      gte(col: string, val: string) {
        rows = rows.filter((r) => r[col] >= val);
        return q;
      },
      order() {
        return q;
      },
      range(from: number, to: number) {
        rows = rows.slice(from, to + 1);
        return q;
      },
      maybeSingle() {
        return Promise.resolve({ data: rows[0] ?? null, error: opts.selectError ?? null });
      },
      upsert(newRows: any[]) {
        upsertRows = newRows;
        return q;
      },
      then(resolve: (v: any) => void, reject: (e: any) => void) {
        if (upsertRows) {
          if (opts.insertError) return Promise.resolve({ data: null, error: opts.insertError }).then(resolve, reject);
          const store = (tables[table] ??= []);
          const fresh = upsertRows.filter((r) => !store.some((s) => s.user_id === r.user_id && s.milestone === r.milestone));
          store.push(...fresh);
          inserts.push(...fresh);
          return Promise.resolve({ data: fresh.map((r) => ({ user_id: r.user_id, milestone: r.milestone })), error: null }).then(resolve, reject);
        }
        return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
      },
    };
    return q;
  }
  return { client: { from: builder }, inserts };
}

function world() {
  return {
    users: [
      { id: "u-new", created_at: "2026-12-01T10:00:00Z", consent_preferences: null },
      { id: "u-declined", created_at: "2026-12-02T10:00:00Z", consent_preferences: { analytics: false } },
      { id: "u-old", created_at: "2025-01-01T10:00:00Z", consent_preferences: null },
      { id: "u-admin", created_at: "2026-12-03T10:00:00Z", consent_preferences: null, role: "admin" },
    ],
    teams: [human("t-new", "u-new"), human("t-declined", "u-declined"), human("t-old", "u-old"), human("t-admin", "u-admin"), { id: "t-ai", user_id: "u-new", is_ai: true }],
    user_milestones: [] as any[],
    auctions: [
      { id: "a2", current_bidder_id: "t-new", actual_end: "2026-12-04T09:00:00Z", status: "completed", current_price: 900 },
      { id: "a1", current_bidder_id: "t-new", actual_end: "2026-12-03T09:00:00Z", status: "completed", current_price: 500 },
      { id: "a-cancel", current_bidder_id: "t-new", actual_end: "2026-12-02T09:00:00Z", status: "cancelled" },
      { id: "a-ai", current_bidder_id: "t-ai", actual_end: "2026-12-01T12:00:00Z", status: "completed" },
      { id: "a-old", current_bidder_id: "t-old", actual_end: "2026-12-05T09:00:00Z", status: "completed" },
      { id: "a-dec", current_bidder_id: "t-declined", actual_end: "2026-12-05T09:00:00Z", status: "completed" },
      { id: "a-admin", current_bidder_id: "t-admin", actual_end: "2026-12-05T10:00:00Z", status: "completed" },
    ],
  };
}

function okFetch(calls: any[]) {
  return async (_url: string, init: { body: string }) => {
    calls.push(JSON.parse(init.body));
    return { ok: true, status: 200 };
  };
}

test("earliestBy picks the earliest valid time per key", () => {
  const rows = [
    { k: "a", t: "2026-01-02", id: "2" },
    { k: "a", t: "2026-01-01", id: "3" },
    { k: "a", t: "bad", id: "1" },
  ];
  assert.equal(earliestBy(rows, (r) => r.k, (r) => r.t, (r) => r.id).get("a")?.id, "3");
});

test("selectJourneyHits: first win, real timestamp, AI team ignored, no lineup from race_entries", () => {
  const w = world();
  const auctions = w.auctions.filter((a) => a.status === "completed") as any[];
  const hits = selectJourneyHits({
    teams: w.teams as any,
    existing: [],
    auctions,
    usersById: new Map(w.users.map((u) => [u.id, u])),
    now: NOW,
  });
  const win = hits.find((h) => h.userId === "u-new" && h.milestone === FIRST_AUCTION_WON_EVENT);
  assert.equal(win?.occurredAt, "2026-12-03T09:00:00.000Z");
  assert.equal(win?.data.auction_id, "a1");
  assert.equal(win?.data.days_since_signup, 1);
  assert.ok(!hits.some((h) => h.milestone === FIRST_LINEUP_SET_EVENT), "udtagelsen skrives i gemmet, ikke af sweepen (Codex P2)");
});

test("sweep: only new users, Postgres row written, PostHog gets real timestamp, declined user not sent", async () => {
  const w = world();
  const { client, inserts } = fakeSupabase(w);
  const calls: any[] = [];
  const res = await runJourneyMilestoneSweep({ supabase: client, now: NOW, apiKey: "phc_test", fetchImpl: okFetch(calls) as any, reportError: () => {} });
  assert.deepEqual(
    inserts.map((r) => `${r.user_id}|${r.milestone}`).sort(),
    ["u-admin|first_auction_won", "u-declined|first_auction_won", "u-new|first_auction_won"],
  );
  assert.ok(!inserts.some((r) => r.user_id === "u-old"), "veteraner uden for vinduet faar ingen milepael");
  assert.equal(res.recorded, 3);
  assert.equal(res.sent, 1);
  assert.ok(!calls.some((c) => c.distinct_id === "u-declined"), "aktiv afvisning sendes aldrig");
  assert.ok(!calls.some((c) => c.distinct_id === "u-admin"), "interne brugere (admin) sendes aldrig");
  const win = calls.find((c) => c.event === FIRST_AUCTION_WON_EVENT);
  assert.equal(win.timestamp, "2026-12-03T09:00:00.000Z");
  assert.equal(win.properties.$lib, "cyclingzone-backend");
});

test("sweep: second run is a no-op (de-dup via user_milestones)", async () => {
  const w = world();
  const { client } = fakeSupabase(w);
  const calls: any[] = [];
  await runJourneyMilestoneSweep({ supabase: client, now: NOW, apiKey: "phc_test", fetchImpl: okFetch(calls) as any, reportError: () => {} });
  const before = calls.length;
  const again = await runJourneyMilestoneSweep({ supabase: client, now: NOW, apiKey: "phc_test", fetchImpl: okFetch(calls) as any, reportError: () => {} });
  assert.equal(again.recorded, 0);
  assert.equal(calls.length, before);
});

test("sweep: without a PostHog key the Postgres row is still written", async () => {
  const w = world();
  const { client, inserts } = fakeSupabase(w);
  const res = await runJourneyMilestoneSweep({ supabase: client, now: NOW, apiKey: null, reportError: () => {} });
  assert.equal(res.skipped, "no_posthog_key");
  assert.equal(inserts.length, 3);
});

test("sweep: insert failure sends nothing and reports once; missing table is silent", async () => {
  const reports: unknown[] = [];
  const calls: any[] = [];
  const failing = fakeSupabase(world(), { insertError: { message: "boom", code: "XX000" } });
  const res = await runJourneyMilestoneSweep({ supabase: failing.client, now: NOW, apiKey: "phc_test", fetchImpl: okFetch(calls) as any, reportError: (e) => reports.push(e) });
  assert.equal(res.skipped, "insert_failed");
  assert.equal(calls.length, 0);
  assert.equal(reports.length, 1);

  const missing = fakeSupabase(world(), { insertError: { message: "no table", code: "42P01" } });
  const res2 = await runJourneyMilestoneSweep({ supabase: missing.client, now: NOW, apiKey: "phc_test", reportError: (e) => reports.push(e) });
  assert.equal(res2.skipped, "table_missing");
  assert.equal(reports.length, 1);
});

test("sweep: lookups paginate past PostgREST's 1000-row cap (#3331)", async () => {
  const w = world();
  // 1500 vundne auktioner for et andet nyt hold foer den rigtige foerste sejr.
  w.users.push({ id: "u-busy", created_at: "2026-12-01T10:00:00Z", consent_preferences: null });
  w.teams.push(human("t-busy", "u-busy"));
  for (let i = 0; i < 1500; i++) {
    w.auctions.push({ id: `a-${String(i).padStart(4, "0")}`, current_bidder_id: "t-busy", actual_end: "2026-12-06T08:00:00Z", status: "completed", current_price: 1 });
  }
  w.auctions.push({ id: "a-zzz-first", current_bidder_id: "t-busy", actual_end: "2026-12-02T07:00:00Z", status: "completed", current_price: 1 });
  const { client, inserts } = fakeSupabase(w);
  await runJourneyMilestoneSweep({ supabase: client, now: NOW, apiKey: null, reportError: () => {} });
  const busy = inserts.find((r) => r.user_id === "u-busy" && r.milestone === FIRST_AUCTION_WON_EVENT);
  assert.equal(busy?.data.auction_id, "a-zzz-first", "raekke nr. 1501 skal naas");
});

test("sweep never throws, even when the client itself throws", async () => {
  const reports: unknown[] = [];
  const res = await runJourneyMilestoneSweep({
    supabase: { from: () => { throw new Error("down"); } },
    now: NOW,
    reportError: (e) => reports.push(e),
  });
  assert.equal(res.skipped, "error");
  assert.equal(reports.length, 1);
});

// first_lineup_set i selve gemmet (Codex P2 paa #9273: race_entries er foranderlige).
const SAVE_AT = new Date("2026-12-05T08:00:00Z");
const lineup = (w: ReturnType<typeof world>, client: any, userId: string, teamId: string, extra: Record<string, unknown> = {}) =>
  recordFirstLineupSet({
    supabase: client,
    userId,
    team: w.teams.find((t) => t.id === teamId) as any,
    raceId: "r1",
    now: SAVE_AT,
    apiKey: "phc_test",
    reportError: () => {},
    ...extra,
  });

test("lineup: first save is recorded once with the save time; later saves are no-ops", async () => {
  const w = world();
  const { client, inserts } = fakeSupabase(w);
  const calls: any[] = [];
  const first = await lineup(w, client, "u-new", "t-new", { fetchImpl: okFetch(calls) });
  assert.equal(first.recorded, 1);
  assert.equal(first.sent, 1);
  assert.equal(calls[0].event, FIRST_LINEUP_SET_EVENT);
  assert.equal(calls[0].timestamp, "2026-12-05T08:00:00.000Z");
  assert.equal(calls[0].properties.race_id, "r1");
  assert.equal(calls[0].properties.days_since_signup, 3);
  // Spilleren rydder og gemmer igen senere: milepaelen flytter sig ikke.
  const again = await lineup(w, client, "u-new", "t-new", { now: NOW, fetchImpl: okFetch(calls) });
  assert.equal(again.recorded, 0);
  assert.equal(calls.length, 1);
  assert.equal(inserts.filter((r) => r.milestone === FIRST_LINEUP_SET_EVENT).length, 1);
  assert.equal(inserts[0].data.occurred_at, "2026-12-05T08:00:00.000Z");
});

test("lineup: veteran, AI team, wrong owner are skipped; declined/admin recorded but not sent", async () => {
  const w = world();
  const { client, inserts } = fakeSupabase(w);
  const calls: any[] = [];
  assert.equal((await lineup(w, client, "u-old", "t-old", { fetchImpl: okFetch(calls) })).skipped, "outside_window");
  assert.equal((await lineup(w, client, "u-new", "t-ai", { fetchImpl: okFetch(calls) })).skipped, "not_human_team");
  assert.equal((await lineup(w, client, "u-new", "t-declined", { fetchImpl: okFetch(calls) })).skipped, "not_human_team");
  const dec = await lineup(w, client, "u-declined", "t-declined", { fetchImpl: okFetch(calls) });
  const adm = await lineup(w, client, "u-admin", "t-admin", { fetchImpl: okFetch(calls) });
  assert.equal(dec.recorded + adm.recorded, 2);
  assert.equal(calls.length, 0, "afvisning og admin sendes aldrig");
  assert.deepEqual(inserts.map((r) => r.user_id).sort(), ["u-admin", "u-declined"]);
});

test("lineup never throws: lookup error and client crash are reported, not raised", async () => {
  const reports: unknown[] = [];
  const w = world();
  const broken = fakeSupabase(w, { selectError: { message: "down" } });
  const r1 = await lineup(w, broken.client, "u-new", "t-new", { reportError: (e: unknown) => reports.push(e) });
  assert.equal(r1.skipped, "user_lookup_failed");
  const r2 = await lineup(w, { from: () => { throw new Error("down"); } }, "u-new", "t-new", { reportError: (e: unknown) => reports.push(e) });
  assert.equal(r2.skipped, "error");
  assert.equal(reports.length, 2);
});
