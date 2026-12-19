// #8024 · Købt rytter: kontakt, købsregel, viden ved købet og afvisning af egne ryttere.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseBoughtKnowledgeSwitch, latestPurchases, acquiredBasisFor, refuseOwnRiderScout,
  stampAcquiredBasis, loadBoughtOrigins, PURCHASE_REASONS, BOUGHT_KNOWLEDGE_FLAG_KEY,
} from "./boughtRiderKnowledge8024.js";

const TEAM = "team-a";
const OTHER = "team-b";
const FROM = "2026-12-01T00:00:00.000Z";

const arrival = (riderId, reason, occurred_at, o = {}) => ({ rider_id: riderId, from_team_id: OTHER, to_team_id: TEAM, reason, occurred_at, ...o });

test("kontakten: tændt kræver mode on og et gyldigt tidspunkt; alt andet er slukket", () => {
  assert.deepEqual(parseBoughtKnowledgeSwitch({ mode: "on", from: FROM }), { on: true, from: FROM });
  assert.deepEqual(parseBoughtKnowledgeSwitch({ mode: "on", from: "2026-12-01" }), { on: true, from: FROM });
  for (const value of [null, undefined, "on", [], { mode: "off", from: FROM }, { mode: "on", from: null }, { mode: "on", from: "" }, { mode: "on", from: "not a date" }, { mode: "on", from: 5 }]) {
    assert.equal(parseBoughtKnowledgeSwitch(value).on, false, JSON.stringify(value));
  }
});

test("købsreglen: alle fem købsveje tæller, inkl. kontraktfri", () => {
  assert.deepEqual([...PURCHASE_REASONS].sort(), ["auction_win", "free_agent_signing", "stage_race_deferred_flush", "swap", "trade"]);
  const events = PURCHASE_REASONS.map((reason, i) => arrival(`r${i}`, reason, "2026-12-05T10:00:00.000Z"));
  assert.equal(latestPurchases(events, TEAM, FROM).size, PURCHASE_REASONS.length);
});

test("købsreglen: admin, akademi, sæsonskifte og køb før tændingen tæller ikke", () => {
  const events = [
    arrival("admin", "admin", "2026-12-05T10:00:00.000Z"),
    arrival("academy", "academy_promotion", "2026-12-05T10:00:00.000Z"),
    arrival("season", "season_transition", "2026-12-05T10:00:00.000Z"),
    arrival("early", "auction_win", "2026-11-30T23:59:59.000Z"),
  ];
  assert.equal(latestPurchases(events, TEAM, FROM).size, 0);
});

test("købsreglen: kun den seneste ankomst udefra tæller; oprykning på holdet flytter intet", () => {
  const events = [
    arrival("r1", "auction_win", "2026-12-02T10:00:00.000Z"),
    arrival("r1", "admin", "2026-12-03T10:00:00.000Z"),
    arrival("r2", "trade", "2026-12-02T10:00:00.000Z"),
    arrival("r2", "academy_promotion", "2026-12-04T10:00:00.000Z", { from_team_id: TEAM }),
    arrival("r3", "trade", "2026-12-02T10:00:00.000Z", { to_team_id: OTHER, from_team_id: TEAM }),
  ];
  const out = latestPurchases(events, TEAM, FROM);
  assert.deepEqual([...out], [["r2", "2026-12-02T10:00:00.000Z"]]);
});

test("viden ved købet: et kig på eller før købet er scoutet; kun senere kig er uscoutet", () => {
  const bought = "2026-12-05T10:00:00.000Z";
  assert.equal(acquiredBasisFor(["2026-12-04T10:00:00.000Z"], bought), "bought_scouted");
  assert.equal(acquiredBasisFor([bought], bought), "bought_scouted");
  assert.equal(acquiredBasisFor(["2026-12-06T10:00:00.000Z"], bought), "bought_unscouted");
  assert.equal(acquiredBasisFor([], bought), "bought_unscouted");
  assert.equal(acquiredBasisFor(undefined, bought), "bought_unscouted");
});

// Lille kædebar fake: app_config (maybeSingle), riders og rider_ownership_events/scout_actions (range).
function fakeClient({ switchValue = null, riders = [], events = [], looks = [], update = null } = {}) {
  const reads = [];
  const updates = [];
  const tables = { riders, rider_ownership_events: events, scout_actions: looks };
  const from = (table) => {
    const filters = [];
    let op = "select";
    let patch = null;
    const q = {
      select() { return q; },
      update(p) { op = "update"; patch = p; return q; },
      eq(k, v) { filters.push((r) => r[k] === v); return q; },
      gte(k, v) { filters.push((r) => r[k] >= v); return q; },
      in(k, vs) { filters.push((r) => vs.includes(r[k])); return q; },
      is(k, v) { filters.push((r) => (r[k] ?? null) === v); return q; },
      order() { return q; },
      range() { return q; },
      maybeSingle() {
        reads.push(table);
        return Promise.resolve({ data: switchValue === null ? null : { value: switchValue }, error: null });
      },
      then(res, rej) {
        reads.push(table);
        if (op === "update") {
          updates.push({ table, patch });
          return Promise.resolve(update ?? { data: [{ rider_id: "x" }], error: null }).then(res, rej);
        }
        const data = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
        return Promise.resolve({ data, error: null }).then(res, rej);
      },
    };
    return q;
  };
  return { from, reads, updates };
}

test("egne ryttere: slukket kontakt slår aldrig rytteren op og afviser intet", async () => {
  const sb = fakeClient({ switchValue: { mode: "off", from: null }, riders: [{ id: "r1", team_id: TEAM }] });
  assert.equal(await refuseOwnRiderScout(sb, { teamId: TEAM, riderId: "r1" }), null);
  assert.deepEqual(sb.reads, ["app_config"]);
});

test("egne ryttere: tændt kontakt afviser en egen rytter med own_rider, ikke andres", async () => {
  const sb = fakeClient({ switchValue: { mode: "on", from: FROM }, riders: [{ id: "r1", team_id: TEAM }, { id: "r2", team_id: OTHER }] });
  assert.deepEqual(await refuseOwnRiderScout(sb, { teamId: TEAM, riderId: "r1" }), { ok: false, error: "own_rider" });
  assert.equal(await refuseOwnRiderScout(sb, { teamId: TEAM, riderId: "r2" }), null);
  assert.equal(await refuseOwnRiderScout(sb, { teamId: TEAM, riderId: "unknown" }), null);
});

test("loadBoughtOrigins: købt efter tændingen giver basis efter holdets kig før købet", async () => {
  const sb = fakeClient({
    events: [
      arrival("r1", "auction_win", "2026-12-05T10:00:00.000Z"),
      arrival("r2", "free_agent_signing", "2026-12-06T10:00:00.000Z"),
      arrival("r3", "admin", "2026-12-06T10:00:00.000Z"),
    ],
    looks: [
      { id: 1, team_id: TEAM, rider_id: "r1", created_at: "2026-12-04T10:00:00.000Z" },
      { id: 2, team_id: TEAM, rider_id: "r2", created_at: "2026-12-07T10:00:00.000Z" },
      { id: 3, team_id: OTHER, rider_id: "r2", created_at: "2026-12-05T10:00:00.000Z" },
    ],
  });
  const out = await loadBoughtOrigins(sb, { teamId: TEAM, riderIds: ["r1", "r2", "r3"], from: FROM });
  assert.deepEqual(Object.fromEntries([...out].map(([id, o]) => [id, o.basis])), { r1: "bought_scouted", r2: "bought_unscouted" });
  assert.equal(out.get("r1").origin, "bought");
});

test("loadBoughtOrigins: ingen id'er eller intet tidspunkt læser intet", async () => {
  const sb = fakeClient();
  assert.equal((await loadBoughtOrigins(sb, { teamId: TEAM, riderIds: [], from: FROM })).size, 0);
  assert.equal((await loadBoughtOrigins(sb, { teamId: TEAM, riderIds: ["r1"], from: null })).size, 0);
  assert.deepEqual(sb.reads, []);
});

test("stampAcquiredBasis: skriver kun rækker uden værdi, pr. basis, og kaster aldrig", async () => {
  const origins = new Map([["r1", { basis: "bought_scouted" }], ["r2", { basis: "bought_unscouted" }], ["r3", { basis: "bought_unscouted" }]]);
  const sb = fakeClient();
  assert.deepEqual(await stampAcquiredBasis(sb, { teamId: TEAM, origins, table: "rider_potential_estimates" }), { stamped: 2 });
  assert.deepEqual(sb.updates.map((u) => u.patch.acquired_basis), ["bought_scouted", "bought_unscouted"]);

  const warned = [];
  const broken = fakeClient({ update: { data: null, error: { message: "column does not exist", code: "PGRST204" } } });
  const result = await stampAcquiredBasis(broken, { teamId: TEAM, origins, table: "rider_potential_estimates", log: { warn: (m) => warned.push(m) } });
  assert.deepEqual(result, { failed: true });
  assert.equal(warned.length, 1);
  assert.match(warned[0], /team-a: column does not exist$/, "kun hold og fejl logges");
  assert.doesNotMatch(warned[0], /\br[123]\b/, "ingen ryttere i loggen");
});

test("kontaktnøglen matcher migrationen", async () => {
  const { readFileSync } = await import("node:fs");
  const sql = readFileSync(new URL("../../database/2026-12-17-8024-acquired-basis.sql", import.meta.url), "utf8");
  assert.match(sql, new RegExp(`'${BOUGHT_KNOWLEDGE_FLAG_KEY}'`));
  assert.match(sql, /"mode":\s*"off",\s*"from":\s*null/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS acquired_basis/);
});
