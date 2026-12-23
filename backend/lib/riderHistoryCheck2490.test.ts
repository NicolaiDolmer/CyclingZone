// #2490: den daglige kontrol, som serveren kører den, mod den rigtige databasefunktion (PGlite).
import test from "node:test";
import assert from "node:assert/strict";
import { runRiderHistoryCheck } from "./riderHistoryCheck2490.ts";
import { transport } from "./__fixtures__/trainingRaceSlot9248Schema.js";
import {
  ANNA, HISTORY_FLAG, S6, S7, at, chooseFixed, choiceStory, openHistoryPglite, seedWorld, setHistory, type Db,
} from "./__fixtures__/riderHistory2490World.ts";

/** Serverens klient. `calls` viser, hvad databasen blev spurgt om. */
function server(db: Db) {
  const client: any = transport(db), calls: string[] = [];
  return {
    calls,
    from: (table: string) => { calls.push(table); return client.from(table); },
    rpc: (name: string, args = {}) => { calls.push(name); return client.rpc(name, args); },
  };
}
async function world(t: any, { active = 7 } = {}) {
  const db = await openHistoryPglite(t);
  await seedWorld(db, { active });
  const alerts: { message: string; context: any }[] = [];
  const supabase = server(db);
  const run = () => runRiderHistoryCheck({ supabase, captureException: (error, context) => alerts.push({ message: error.message, context }) });
  return { db, supabase, alerts, run };
}

test("#2490 slukket: kun kontakten læses, også før migrationen er kørt", async (t) => {
  const { db, supabase, alerts, run } = await world(t);
  assert.equal(await run(), null);
  await db.exec("DROP FUNCTION public.check_rider_history_2490() CASCADE");
  await db.query("DELETE FROM public.app_config WHERE key = $1", [HISTORY_FLAG]);
  assert.equal(await run(), null);
  assert.deepEqual(supabase.calls, ["app_config", "app_config"]);
  assert.deepEqual(alerts, []);
});

test("#2490 tændt uden huller: ingen besked", async (t) => {
  const { db, alerts, run } = await world(t);
  await setHistory(db, "on");
  await chooseFixed(db, [ANNA], "sprint", "hard");
  assert.deepEqual(await run(), { on: true, potential: 0, prognosis: 0, choices: 0, ended: 0 });
  assert.deepEqual(alerts, []);
});

test("#2490 et hul rettes og giver én besked med antal, aldrig hvem eller hvad", async (t) => {
  const { db, alerts, run } = await world(t);
  await setHistory(db, "on");
  await db.exec("ALTER TABLE public.training_choice_history RENAME TO vaek");
  await chooseFixed(db, [ANNA], "sprint", "hard");
  await db.exec("ALTER TABLE public.vaek RENAME TO training_choice_history");
  assert.deepEqual(await run(), { on: true, potential: 0, prognosis: 0, choices: 1, ended: 0 });
  assert.equal((await choiceStory(db, ANNA)).length, 1);
  assert.equal(alerts.length, 1);
  assert.deepEqual(alerts[0].context.extra, { on: true, potential: 0, prognosis: 0, choices: 1, ended: 0 });
  assert.doesNotMatch(JSON.stringify(alerts), new RegExp(`${ANNA}|sprint`));
  await run();
  assert.equal(alerts.length, 1, "næste dag er der intet at melde");
});

test("#2490 valg, der ikke fulgte med ind i en ny sæson, ophører uden besked", async (t) => {
  const { db, alerts, run } = await world(t, { active: 6 });
  await setHistory(db, "on");
  await at(db, "2026-12-20T10:00:00Z");
  await chooseFixed(db, [ANNA], "sprint", "hard", { season: S6 });
  await db.exec(`UPDATE public.seasons SET status = 'completed' WHERE id = '${S6}'; UPDATE public.seasons SET status = 'active' WHERE id = '${S7}';
    INSERT INTO public.training_plans(team_id, rider_id, season_id, focus, intensity) SELECT team_id, id, '${S7}', 'tempo', 'easy' FROM public.riders WHERE id <> '${ANNA}'`);
  assert.deepEqual(await run(), { on: true, potential: 0, prognosis: 0, choices: 0, ended: 1 });
  assert.deepEqual(alerts, []);
});

test("#2490 en fejl i databasen kastes, så jobbet melder den", async (t) => {
  const { db, run } = await world(t);
  await setHistory(db, "on");
  await db.exec("ALTER TABLE public.training_choice_history RENAME TO vaek");
  await assert.rejects(run(), /check_rider_history_2490: .*training_choice_history/);
  await db.exec("ALTER TABLE public.app_config RENAME TO app_config_vaek");
  await assert.rejects(run(), /rider_history_2490/);
});
