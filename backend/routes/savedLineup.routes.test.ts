// #7880/#6182 · /api/saved-lineup: slukket kontakt, svar og fejl. Rigtig express-app; Supabase er en fake.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import express from "express";
import type { AddressInfo } from "node:net";
import { createSavedLineupRouter } from "./savedLineup.ts";
import { MAX_LINEUP_SLOTS_7880 } from "../lib/savedLineup7880.ts";
import { SELECTION_SIZE } from "../lib/raceAutopick.js";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const rider = (n: number, extra = {}) => ({ id: id(n), firstname: "A", lastname: `R${n}`, team_id: "team-a", pending_team_id: null, is_retired: null, is_academy: false, squad: "senior", ...extra });
type State = { open?: boolean; never?: unknown[]; row?: unknown; readError?: unknown; rpc?: { data?: unknown; error?: unknown } };

async function fixture(t: TestContext, state: State, team: { id: string } | null = { id: "team-a" }) {
  const seen = { rpc: [] as Array<Record<string, unknown>>, filters: [] as unknown[][], errors: [] as unknown[] };
  const query = {
    select: () => query, eq: (...f: unknown[]) => { seen.filters.push(f); return query; },
    order: () => query, gt: () => query,
    limit: async () => ({ data: state.never ?? (state.row ? [state.row] : []), error: state.readError ?? null }),
  };
  const app = express();
  app.use(express.json());
  app.use("/", createSavedLineupRouter({
    supabase: { from: () => query, rpc: async (_n: string, args: Record<string, unknown>) => { seen.rpc.push(args); return { data: null, error: null, ...state.rpc }; } },
    requireAuth: (req: any, _res: unknown, next: () => void) => { req.team = team; next(); },
    isOpen: async () => state.open ?? true, captureExceptionFn: (e: unknown) => { seen.errors.push(e); },
  }));
  const server = app.listen(0);
  t.after(() => server.close());
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`,
      { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  return { call, seen };
}
const body = { version: 0, slots: [{ role: "captain", riderId: id(1) }, { role: "helper", riderId: null }] };

test("#7880: slukket kontakt svarer kun, at den ikke er der, og gemmer intet", async (t) => {
  const { call, seen } = await fixture(t, { open: false });
  assert.deepEqual((await call("GET", "/senior")).body, { available: false });
  assert.deepEqual(await call("PUT", "/senior", body), { status: 409, body: { error: "saved_lineup_closed" } });
  assert.deepEqual([seen.rpc, seen.filters], [[], []]);
});

test("#7880: ingen startopstilling er version 0 og ingen pladser", async (t) => {
  const { call, seen } = await fixture(t, {});
  assert.deepEqual((await call("GET", "/senior")).body, { available: true, squad: "senior", version: 0, slots: [] });
  assert.deepEqual(seen.filters, [["team_id", "team-a"], ["squad", "senior"]], "kun eget hold");
});

test("#7880: pladserne kommer i rækkefølge, og en rytter, der ikke kan køre, siger hvorfor", async (t) => {
  const riders = [rider(1), rider(2, { team_id: "team-b" }), rider(3, { pending_team_id: "team-b" }), rider(4, { is_retired: true }), rider(5, { squad: "u23", is_academy: true })];
  const slots = [...riders.map((r, i) => ({ slot: i + 1, race_role: "helper", rider_id: r.id, rider: r })), { slot: 6, race_role: "captain", rider_id: null, rider: null }];
  const { call } = await fixture(t, { row: { version: 3, slots: slots.toReversed() } });
  const res = (await call("GET", "/senior")).body;
  assert.equal(res.version, 3);
  assert.deepEqual(res.slots.map((s: any) => [s.slot, s.riderId, s.unavailable]),
    [[1, id(1), null], [2, id(2), "left_team"], [3, id(3), "sold"], [4, id(4), "retired"], [5, id(5), "other_squad"], [6, null, null]]);
  assert.equal(res.slots[1].name, "A R2");
});

test("#7880: gem sender holdets eget id og giver den nye version", async (t) => {
  const { call, seen } = await fixture(t, { rpc: { data: { version: 1 } } });
  assert.deepEqual(await call("PUT", "/senior", { ...body, team_id: "team-b" }), { status: 200, body: { version: 1 } });
  assert.deepEqual(seen.rpc, [{ p_team_id: "team-a", p_squad: "senior", p_expected_version: 0, p_slots: body.slots }]);
});

test("#7880: afvisninger får hver sin kode, og kun rigtige fejl meldes", async (t) => {
  for (const [message, status] of [["lineup_changed", 409], ["lineup_rider_unavailable", 409], ["lineup_invalid", 400]] as const) {
    const { call, seen } = await fixture(t, { rpc: { error: { code: "P0001", message } } });
    assert.deepEqual(await call("PUT", "/senior", body), { status, body: { error: message } });
    assert.equal(seen.errors.length, 0);
  }
  const broken = await fixture(t, { rpc: { error: { code: "57014", message: "timeout" } } });
  assert.deepEqual(await broken.call("PUT", "/senior", body), { status: 500, body: { error: "lineup_save_failed" } });
  assert.equal(broken.seen.errors.length, 1);
  const unread = await fixture(t, { readError: { message: "down" } });
  assert.deepEqual(await unread.call("GET", "/senior"), { status: 500, body: { error: "lineup_load_failed" } });
});

test("#7880: ugyldige kald når aldrig databasen", async (t) => {
  const { call, seen } = await fixture(t, {});
  assert.equal((await call("GET", "/veterans")).status, 400);
  assert.equal((await call("PUT", "/veterans", body)).status, 400);
  for (const bad of [{}, { ...body, version: -1 }, { ...body, version: "1" }, { ...body, slots: "x" }, { ...body, slots: [null] },
    { ...body, slots: [{ role: "captain" }] }, { ...body, slots: [body.slots[0], { role: "helper", riderId: id(1) }] }]) {
    assert.deepEqual(await call("PUT", "/senior", bad), { status: 400, body: { error: "lineup_invalid" } }, JSON.stringify(bad));
  }
  assert.equal(seen.rpc.length, 0);
  const noTeam = await fixture(t, {}, null);
  assert.equal((await noTeam.call("GET", "/senior")).status, 400);
});

test("#7880: pladserne rækker til det største løb", () => {
  assert.equal(MAX_LINEUP_SLOTS_7880, Math.max(...Object.values(SELECTION_SIZE).map((s) => s.max)));
});

test("#3374: udtag aldrig hentes og sættes for holdet fra login", async (t) => {
  const { call, seen } = await fixture(t, { never: [{ rider_id: id(1) }], rpc: { data: true } });
  assert.deepEqual((await call("GET", "/never-pick")).body, { available: true, riderIds: [id(1)] });
  assert.deepEqual(seen.filters, [["team_id", "team-a"]], "kun eget hold");
  assert.deepEqual(await call("PUT", `/never-pick/${id(2)}`, { never: true, team_id: "team-b" }), { status: 200, body: { never: true } });
  assert.deepEqual(seen.rpc, [{ p_team_id: "team-a", p_rider_id: id(2), p_never: true }]);
});

test("#3374: slukket, ugyldigt eller afvist: intet gemmes, og svaret siger hvorfor", async (t) => {
  const off = await fixture(t, { open: false });
  assert.deepEqual((await off.call("GET", "/never-pick")).body, { available: false });
  assert.deepEqual(await off.call("PUT", `/never-pick/${id(1)}`, { never: true }), { status: 409, body: { error: "saved_lineup_closed" } });
  assert.deepEqual([off.seen.rpc, off.seen.filters], [[], []]);
  const { call, seen } = await fixture(t, {});
  for (const [path, sent] of [["x", { never: true }], [id(1), {}], [id(1), { never: "true" }]] as const) {
    assert.deepEqual(await call("PUT", `/never-pick/${path}`, sent), { status: 400, body: { error: "never_pick_invalid" } });
  }
  assert.equal(seen.rpc.length, 0);
  for (const message of ["never_pick_rider_fixed", "never_pick_rider_unavailable"]) {
    const refused = await fixture(t, { rpc: { error: { code: "P0001", message } } });
    assert.deepEqual(await refused.call("PUT", `/never-pick/${id(1)}`, { never: true }), { status: 409, body: { error: message } });
    assert.equal(refused.seen.errors.length, 0);
  }
  const fixed = await fixture(t, { rpc: { error: { code: "P0001", message: "lineup_rider_never_picked" } } });
  assert.deepEqual(await fixed.call("PUT", "/senior", body), { status: 409, body: { error: "lineup_rider_never_picked" } });
  const unread = await fixture(t, { readError: { message: "down" } });
  assert.deepEqual(await unread.call("GET", "/never-pick"), { status: 500, body: { error: "never_pick_load_failed" } });
  const broken = await fixture(t, { rpc: { error: { code: "57014", message: "timeout" } } });
  assert.deepEqual(await broken.call("PUT", `/never-pick/${id(1)}`, { never: true }), { status: 500, body: { error: "never_pick_save_failed" } });
  assert.equal(broken.seen.errors.length, 1);
});
