import assert from "node:assert/strict";
import test from "node:test";
import { XP_TEST_PARAMS } from "./__fixtures__/developmentXpOffScenarios.js";
import { openPglite, openPgliteDump, source, transport } from "./__fixtures__/trainingRaceSlot9248Schema.js";
import { createWorld, dateOf, RACER, S6 } from "./__fixtures__/trainingRaceSlot9248World.js";
import { readDevelopmentXpParams } from "./developmentXpFlag.ts";
import { trainingProgressView } from "./trainingProgressView.js";

const first = dateOf("2026-12-22", S6, 21);
const second = dateOf("2026-12-23", S6, 26);
const raceDay = second.gameDays[1];
const old = XP_TEST_PARAMS;
const revised = {
  ...old,
  potentialPrice: old.price,
  price: { ...old.price, knee: { level: 23, extraGrowth: 0.6, power: 3 } },
};
const savePrice = (db, params) => db.query(
  "INSERT INTO private_config(key,value) VALUES ('development_xp_params',$1::jsonb) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
  [JSON.stringify(params)],
);
const riderState = async (world) => (await world.one(
  "SELECT * FROM rider_derived_abilities WHERE rider_id=$1", [RACER],
))[0];
const readBar = async (world, date) => {
  const params = await readDevelopmentXpParams({ supabase: transport(world.db), strict: true, now: () => +date.at("19:00") });
  return trainingProgressView([await riderState(world)], params).xpBar[RACER].climbing;
};
const filled = ({ fill, xp, price }) => fill ?? xp / price;
const climbing = (rider) => rider.climbing + Number(rider.ability_progress.climbing ?? 0);
const xpTotal = (report) => Object.values(report.xp ?? {}).reduce((sum, value) => sum + value, 0);
const runDate = async (world, date) => {
  const supabase = transport(world.db);
  for (const day of date.gameDays) await world.runDay(date, day, date.at("19:00"), { supabase });
  assert.equal(await world.status(date), "complete");
};

test("#9322 two training dates, live repricing, interruption and rollback on PostgreSQL", async (t) => {
  const db = await openPglite(t, { now: second.at("19:00").toISOString() });
  const [{ server_version: version }] = (await db.query("SHOW server_version")).rows;
  await db.exec(await source("2026-10-30-7390-private-config.sql"));
  const schema = await db.dump();

  async function play(params, { interrupt = false } = {}) {
    const world = await createWorld(await openPgliteDump(t, schema), { riders: [RACER] });
    await world.db.exec(`INSERT INTO app_config(key,value) VALUES
      ('development_xp_model','"on"'),('development_xp_from_date','"2026-12-01"')`);
    await world.db.query("UPDATE rider_derived_abilities SET ability_progress=$1 WHERE rider_id=$2", [
      JSON.stringify({ climbing: 0.63 }), RACER,
    ]);
    await savePrice(world.db, old);
    await world.open(first);
    await runDate(world, first);
    const before = await riderState(world);
    const oldBar = await readBar(world, first);
    await savePrice(world.db, params);
    const newBar = await readBar(world, second);
    assert.deepEqual(await riderState(world), before, "activation leaves all abilities and stored progress alone");
    if (params.price.knee) assert.ok(newBar.price > oldBar.price && newBar.xp > oldBar.xp);
    assert.equal(filled(newBar), filled(oldBar));
    const race = await world.addRace(101, second, [{ day: raceDay, at: "12:00" }]);
    await world.enter(race);
    await world.open(second);
    await world.runStage(race, 1, [RACER]);

    if (interrupt) {
      await world.runDay(second, second.gameDays[0], second.at("19:00"));
      const saved = await riderState(world);
      const client = transport(world.db);
      const failBeforeCommit = {
        ...client,
        rpc(name, args) {
          if (name === "commit_training_date_tick") throw new Error("training worker interrupted");
          return client.rpc(name, args);
        },
      };
      await assert.rejects(world.runDay(second, second.gameDays[1], second.at("19:00"), { supabase: failBeforeCommit }),
        /training worker interrupted/);
      assert.deepEqual(await riderState(world), saved);
      assert.equal(Object.keys(await world.ticks(RACER)).length, first.gameDays.length + 1);
    }

    await runDate(world, second);
    assert.equal(Object.keys(await world.ticks(RACER)).length, first.gameDays.length + second.gameDays.length);
    const outcome = await world.outcome();
    const receipts = await world.one("SELECT game_day,report FROM training_rider_ticks ORDER BY game_day");
    const earned = receipts.filter(({ game_day }) => second.gameDays.includes(game_day))
      .map(({ game_day, report }) => ({ game_day, xp: report.xp, total: xpTotal(report) }));
    assert.ok(receipts.some(({ report }) => Object.keys(report.xp ?? {}).length > 0), "the XP engine actually ran");
    assert.equal((await world.ticks(RACER))[raceDay], "race", "the fixture must run a real race development slot");
    await runDate(world, second);
    assert.deepEqual(await world.outcome(), outcome, "replaying a settled date does not award XP again");

    const beforeRollback = await riderState(world);
    const beforeRollbackBar = await readBar(world, second);
    await savePrice(world.db, old);
    assert.deepEqual(await riderState(world), beforeRollback, "rollback leaves all abilities and stored progress alone");
    const rollbackBar = await readBar(world, second);
    if (params.price.knee) assert.ok(rollbackBar.price < beforeRollbackBar.price);
    assert.equal(filled(rollbackBar), filled(beforeRollbackBar));
    const [potential] = await world.one("SELECT potentiale, talent_ceiling FROM riders WHERE id=$1", [RACER]);
    return { outcome, receipts, earned, potential, progress: climbing(beforeRollback) - climbing(before) };
  }

  const legacy = await play(old);
  const repriced = await play(revised);
  assert.deepEqual(repriced.earned, legacy.earned, "same date and same earned XP at both prices");
  assert.ok(repriced.progress > 0 && repriced.progress < legacy.progress, "same date must buy less climbing progress after repricing");
  assert.deepEqual(repriced.potential, legacy.potential);
  assert.deepEqual(await play({ ...revised, raceDayXpMultiplier: 1 }), repriced, "omitting the race factor is neutral");

  const factor = 1.25;
  const boosted = await play({ ...revised, raceDayXpMultiplier: factor });
  assert.deepEqual(await play({ ...revised, raceDayXpMultiplier: factor }, { interrupt: true }), boosted);
  assert.deepEqual(boosted.potential, repriced.potential);
  const race = repriced.earned.find(({ game_day }) => game_day === raceDay);
  const boostedRace = boosted.earned.find(({ game_day }) => game_day === raceDay);
  const raceXp = race.total;
  const boostedRaceXp = boostedRace.total;
  assert.ok(raceXp > 0 && boostedRaceXp > raceXp);
  for (const ability of new Set([...Object.keys(race.xp), ...Object.keys(boostedRace.xp)])) {
    const difference = Math.abs((boostedRace.xp[ability] ?? 0) - (race.xp[ability] ?? 0) * factor);
    assert.ok(difference <= (1 + factor) / 2, `${ability}: receipt XP scales within whole-XP rounding`);
  }
  assert.deepEqual(boosted.earned.filter(({ game_day }) => game_day !== raceDay),
    repriced.earned.filter(({ game_day }) => game_day !== raceDay), "ordinary slots still earn the same XP");
  t.diagnostic(`PostgreSQL ${version}, ${boosted.receipts.length} receipts: climbing progress ${legacy.progress.toFixed(6)} → ${repriced.progress.toFixed(6)}; race receipt XP ${raceXp} → ${boostedRaceXp}, identical after resume`);
});
