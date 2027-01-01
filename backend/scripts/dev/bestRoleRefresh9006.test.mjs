import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { assertReleased, assertSwitch, pageLeavesOutDescending, parseArgs, refreshBestRoles } from "./bestRoleRefresh9006.mjs";
import { GC_RATING_WITHOUT_DESCENDING } from "../../lib/weights/gcRatingSwitch9006.ts";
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
  assert.deepEqual(parseArgs(["--apply", "--backup=a.json"]), { apply: true, backup: "a.json", turnedOffAfter: null });
  assert.equal(parseArgs(["--turned-off-after=b.json"]).turnedOffAfter, "b.json");
  assert.throws(() => parseArgs(["--turned-off-after="]), /Unsupported/);
});

test("the script refuses while the switch is off, and the way back needs the backup from turning it on", () => {
  assert.throws(() => assertSwitch({ on: false, turnedOffAfter: null }), /switch is off/);
  assert.throws(() => assertSwitch({ on: true, turnedOffAfter: "b.json" }), /off again/);
  assertSwitch({ on: true, turnedOffAfter: null });
  assertSwitch({ on: false, turnedOffAfter: "b.json" });
});

test("run from the command line with the switch off, it stops before it needs a database", { skip: GC_RATING_WITHOUT_DESCENDING }, async () => {
  const script = fileURLToPath(new URL("./bestRoleRefresh9006.mjs", import.meta.url));
  const env = { ...process.env, SUPABASE_URL: "", SUPABASE_SERVICE_KEY: "" };
  const run = (args) => new Promise((done) => execFile(process.execPath, [script, ...args], { env }, (error, _out, err) => done({ code: error?.code ?? 0, err })));
  for (const args of [[], ["--apply", "--backup=never.json"]]) {
    const { code, err } = await run(args);
    assert.equal(code, 1);
    assert.match(err, /switch is off/);
  }
  const back = await run(["--apply", "--backup=never.json", "--turned-off-after=does-not-exist-9006.json"]);
  assert.equal(back.code, 1);
  assert.match(back.err, /was not found/);
});

const RELEASE = "a".repeat(40);
const page = (withDescending) => `export const DISPLAY_RECIPES = Object.freeze(${JSON.stringify([{ key: "gc", weights: { climbing: 3, ...(withDescending ? { descending: 1 } : {}) } }], null, 2)});\n`;
const world9006 = ({ server = [true], release = RELEASE, pageOn = true, status = 200 } = {}) => {
  let calls = 0;
  return {
    fetchFn: async (url) => {
      const body = url.endsWith("/health") ? { gcRatingWithoutDescending: server[calls++ % server.length] } : { release };
      return { ok: status === 200, status, json: async () => body };
    },
    readPageRecipes: (sha) => { assert.equal(sha, RELEASE); return page(!pageOn); },
  };
};

test("writing waits until both the server and the page use the switch", async () => {
  assert.deepEqual(await assertReleased({ on: true, ...world9006() }), { release: RELEASE });
  await assert.rejects(assertReleased({ on: true, ...world9006({ server: [false] }) }), /server/);
  await assert.rejects(assertReleased({ on: true, ...world9006({ server: [undefined] }) }), /server/, "an older server without the field");
  await assert.rejects(assertReleased({ on: true, ...world9006({ server: [true, true, false] }) }), /server/, "the old server still answers now and then");
  await assert.rejects(assertReleased({ on: true, ...world9006({ pageOn: false }) }), /page/);
  await assert.rejects(assertReleased({ on: true, ...world9006({ release: "" }) }), /release/);
  await assert.rejects(assertReleased({ on: true, ...world9006({ status: 502 }) }), /502/);
  assert.deepEqual(await assertReleased({ on: false, ...world9006({ server: [false], pageOn: false }) }), { release: RELEASE });
});

test("the page's own file is read the same way", () => {
  const source = readFileSync(new URL("../../../frontend/src/lib/generated/displayRecipes.js", import.meta.url), "utf8");
  assert.equal(pageLeavesOutDescending(source), GC_RATING_WITHOUT_DESCENDING);
  assert.throws(() => pageLeavesOutDescending("export const X = 1;"), /GC recipe/);
});
