import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, test, mock } from "node:test";
import { startPagePostgres } from "./__fixtures__/pageReads8389Pg.js";
import { startFakePostgrest } from "./__fixtures__/pageReads8389Server.js";
import { buildWorld, DIVISION, OLD_SEASON, SEASON, TEAM, USER } from "./__fixtures__/pageReads8389World.js";
import { MAX_CONCURRENT_READS } from "./pageReads8389.js";
import { forSwitch9006, ON_9006 } from "./__fixtures__/gcRatingOn9006.ts";

const NOW = new Date("2026-12-15T13:10:00+01:00");
const SEASON_PATH = "/races/selection/season";
const DAY_PATH = "/races/distribution";
const PEAK_PATH = "/peak-plans/board";
let pg, server, router, clearFlags, world;

before(async () => {
  world = buildWorld({ seed: 20, now: NOW, kind: "train_now", riders: 8, extraFlags: { peak_planner_enabled: "on" } });
  const { tables, riderIds } = world;
  const [target] = tables.races.filter((race) => race.season_id === SEASON && race.league_division_id === DIVISION && race.status === "scheduled");
  const firstStage = tables.race_stage_schedule.find((stage) => stage.race_id === target.id);
  const firstProfile = tables.race_stage_profiles.find((stage) => stage.race_id === target.id);
  for (const n of [1, 2, 3]) {
    const id = `00000000-0000-4000-8000-0000000000e${n}`;
    tables.races.push({ ...target, id, name: `Prøveløb ${n}`, race_type: "single", stages: 1 });
    tables.race_stage_schedule.push({ ...firstStage, race_id: id });
    tables.race_stage_profiles.push({ ...firstProfile, id: null, race_id: id });
  }
  tables.league_divisions = [{ id: DIVISION, tier: 3, pool_index: 1, label: "3.1", squad: "senior" }];
  tables.season_standings = [{ season_id: OLD_SEASON, team_id: TEAM, league_division_id: DIVISION }];
  tables.race_withdrawals.push({ race_id: world.raceIds[0], team_id: TEAM, withdrawn_reason: "did_not_start" });
  tables.rider_peak_plans = [{
    id: "00000000-0000-4000-8000-0000000000d1",
    rider_id: riderIds[0], season_id: SEASON, target_race_id: target.id,
    window_start: "2026-12-15", window_end: "2026-12-18", created_at: "2026-12-01T10:00:00Z",
  }];
  pg = await startPagePostgres();
  await pg.load(world);
  server = await startFakePostgrest({ ...world, engine: pg, delayMs: 35 });
  process.env.SUPABASE_URL = server.url;
  process.env.SUPABASE_SERVICE_KEY = "test-service-key";
  mock.timers.enable({ apis: ["Date"], now: NOW });
  ({ default: router } = await import("../routes/api.js"));
  ({ clearFlagStageCache: clearFlags } = await import("./featureStage.js"));
});

after(async () => {
  mock.timers.reset();
  await server?.close();
  await pg?.close();
});

async function view(path, { query = {}, fail = null, team = world.team } = {}) {
  const handle = router.stack.find((layer) => layer.route?.path === path && layer.route.methods.get).route.stack.at(-1).handle;
  const res = { code: 200, body: null, status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
  clearFlags();
  server.reset();
  server.failWhen(fail);
  await handle({ team, user: { id: USER }, query, headers: {} }, res);
  await server.idle();
  const log = [...server.log];
  assert.ok(log.every((entry) => !entry.error), JSON.stringify(log.filter((entry) => entry.error)));
  return { code: res.code, body: res.body, chain: server.rounds(), peak: server.peak(), log };
}

// Baseline: hele det serialiserede svar fra ffddf6b358 på samme PGlite-fixture.
// #9006: er klassementskontakten tændt, har GC-rytteren på boardet en anden rating.
for (const [path, query, baseline, budget, expectedDigest] of [
  [SEASON_PATH, {}, [14, 18], [10, 17], "be00790b726e31f7efe4a7b31bb96ecef1443572f5f00cce0510666e8af1693a"],
  [DAY_PATH, {}, [72, 98], [37, 80], "6beabec99c7dbf7319c791e263c9cf94b486899d71d88a4a6c51d4e5f3239bef"],
  [PEAK_PATH, {}, [36, 49], [29, 42], forSwitch9006("412916eb21cc821b0710c8b0669937208532623d3ce7669438b4e8cee10f333a", ON_9006.peakBoard)],
  [SEASON_PATH, { season_number: "5" }, [10, 13], [8, 13], "75af4214580fbca7a8dfd8bd6cccd45d2c1b1d50e5fe4fe1852ae027c4055cf1"],
  [PEAK_PATH, { season_number: "5" }, [34, 45], [29, 40], forSwitch9006("9d2aedb2ad59a61eb4bf08e085dc89baff2ff0ee674e5f20c171189466b12b7d", ON_9006.peakBoardSeason5)],
]) {
  test(`${path} ${query.season_number ?? "active"}: full response and read budget`, async (t) => {
    const { code, body, chain, peak, log } = await view(path, { query });
    assert.equal(code, 200, JSON.stringify(body));
    assert.equal(body.enabled, true);
    if (path === DAY_PATH) assert.ok(body.columns.length > 1, "the day board exercises several columns");
    if (path === PEAK_PATH && !query.season_number) assert.ok(body.riders.some((rider) => rider.peaks.length));
    assert.equal(createHash("sha256").update(JSON.stringify(body)).digest("hex"), expectedDigest);
    t.diagnostic(`chain ${baseline[0]} → ${chain}; reads ${baseline[1]} → ${log.length}; peak ${peak}`);
    // Transport timing can add a round on a busy machine. The query count is exact.
    assert.ok(chain <= budget[0], `observed ${chain} rounds, budget ${budget[0]}`);
    assert.equal(log.length, budget[1]);
    assert.ok(peak <= MAX_CONCURRENT_READS);
    if (path === SEASON_PATH && !query.season_number) assert.equal(log.filter(({ name }) => name === "seasons").length, 1);
    if (path === DAY_PATH) assert.equal(log.filter(({ name, query }) => name === "riders" && query.includes("firstname")).length, 1);
    if (path === PEAK_PATH) assert.equal(log.filter(({ name, query }) => name === "rider_peak_plans" && query.includes("rider_id=in.")).length, 1);
  });
}

for (const [path, fail, message, query] of [
  [SEASON_PATH, ({ name }) => name === "race_stage_schedule" || name === "riders", "race_stage_schedule (calendar): boom race_stage_schedule"],
  [SEASON_PATH, ({ name, query }) => name === "seasons" && query.includes("select=number&"), "seasons (active check, selection/season): boom seasons", { season_number: "5" }],
  [DAY_PATH, ({ name }) => name === "riders", "riders (peak overlay): boom riders"],
  [PEAK_PATH, ({ name }) => name === "rider_peak_plans", "rider_peak_plans (planner board): boom rider_peak_plans"],
  [PEAK_PATH, ({ name, query }) => name === "seasons" && query.includes("number=gt.0"), "seasons (available list): boom seasons"],
]) {
  test(`${path}: 500 — ${message}`, async () => {
    const { code, body } = await view(path, { query, fail });
    assert.deepEqual({ code, body }, { code: 500, body: { error: message } });
  });
}
