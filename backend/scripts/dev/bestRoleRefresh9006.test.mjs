import test from "node:test";
import assert from "node:assert/strict";
import { parseArgs, refreshBestRoles } from "./bestRoleRefresh9006.mjs";
import { createFakeSupabase } from "../../lib/testUtils/fakeSupabase.js";

const world = () => ({
  riders: [
    ...Array.from({ length: 450 }, (_, i) => ({
      id: `r-${String(i).padStart(4, "0")}`, primary_type: "sprinter", secondary_type: null,
      best_role: "gc", best_role_rating: 1, market_value: 500, salary: 20,
    })),
    { id: "uden-evner", primary_type: "gc", secondary_type: null, best_role: "gc", best_role_rating: 9, market_value: 7, salary: 1 },
  ],
  rider_derived_abilities: Array.from({ length: 450 }, (_, i) => ({ rider_id: `r-${String(i).padStart(4, "0")}`, sprint: 40 })),
});

test("dry run is the default and writes nothing", async () => {
  const state = world();
  const before = structuredClone(state);
  const result = await refreshBestRoles(createFakeSupabase(state));
  assert.equal(result.written, 0);
  assert.equal(result.planned, 451);
  assert.deepEqual(state, before);
});

test("apply saves the old fields first, touches only the two role fields, and is a no-op the second time", async () => {
  const state = world();
  const db = createFakeSupabase(state);
  let backup = null;
  const result = await refreshBestRoles(db, { apply: true, saveBackup: (rows) => {
    backup = structuredClone(rows);
    assert.ok(state.riders.every((r) => r.best_role === "gc"), "the backup is taken before any write");
  } });
  assert.equal(result.written, 450);
  assert.equal(backup.length, 450);
  assert.deepEqual(backup[0], { id: "r-0000", best_role: "gc", best_role_rating: 1 });
  assert.ok(state.riders.slice(0, 450).every((r) => r.best_role === "sprinter" && r.market_value === 500 && r.salary === 20));
  assert.deepEqual(state.riders[450], world().riders[450], "a rider without abilities keeps his fields");

  const again = await refreshBestRoles(db, { apply: true, saveBackup: () => assert.fail("nothing to back up") });
  assert.equal(again.written, 0);
});

test("a failed backup stops before the first write", async () => {
  const state = world();
  const before = structuredClone(state);
  await assert.rejects(refreshBestRoles(createFakeSupabase(state), { apply: true, saveBackup: () => { throw new Error("exists"); } }), /exists/);
  assert.deepEqual(state, before);
});

test("apply without a backup and unknown arguments are rejected", async () => {
  await assert.rejects(refreshBestRoles(createFakeSupabase(world()), { apply: true }), /backup/);
  assert.throws(() => parseArgs(["--apply"]), /backup/);
  assert.throws(() => parseArgs(["--typo"]), /Unsupported/);
  assert.deepEqual(parseArgs(["--apply", "--backup=a.json"]), { apply: true, backup: "a.json" });
});
