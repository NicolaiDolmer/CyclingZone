// #2490 på en rigtig PostgreSQL 17-server: gemninger, kontrol og kontakt på samme tid. PGlite har kun én
// forbindelse og kan ikke vise det. Køres i CI (ci.yml) på en tom engangsserver. Uden RIDER_HISTORY_PG_PORT
// springes prøverne over. Prøverne aflæser rækkefølge og indhold, aldrig serverens dato.
import test from "node:test";
import assert from "node:assert/strict";
import {
  ANNA, BO, HOME, type Db, type Row, check, chooseFixed, choiceStory, openHistoryServer, potential, createPotential, potentialStory, prognosis,
  prognosisStory, saveWeek, seedWorld, setHistory, updatePotential, weekOf, appClient,
} from "./__fixtures__/riderHistory2490World.ts";
import { supabaseTrendIo } from "./prognosisTrendSweep.js";

const port = process.env.RIDER_HISTORY_PG_PORT ?? "";
const options = { skip: port ? false : "RIDER_HISTORY_PG_PORT is not set", timeout: 60_000 };
test("CI runs these tests", { skip: !process.env.RIDER_HISTORY_REQUIRE_NATIVE }, () => assert.ok(port));

const CLEAN = { on: true, potential: 0, prognosis: 0, choices: 0, ended: 0 };
const T1 = "2026-12-20T04:10:00Z", T2 = "2026-12-21T04:10:00Z";

async function world(t: any, { on = true } = {}) {
  const clients: any[] = [];
  t.after(() => clients.forEach((client) => client.release(true))); // før serveren lukker, og den venter på dem
  const db = await openHistoryServer(t, port);
  await seedWorld(db);
  if (on) await setHistory(db, "on");
  /** En selvstændig forbindelse. */
  const session = async (): Promise<Db> => {
    clients.push(await db.connect());
    return clients.at(-1);
  };
  return { db, session };
}
/** Venter, til en anden forbindelse står i kø på en lås. */
async function untilBlocked(db: Db) {
  for (let i = 0; i < 400; i += 1) {
    const { rows } = await db.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'");
    if (rows[0].n > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail("no connection ever waited for a lock");
}
const focusOf = (story: Row[]) => story.map((row) => row.choice?.focus ?? null);

test("#2490 to gemmer samme valg på samme tid: begge står i den rækkefølge, de gjaldt", options, async (t) => {
  const { db, session } = await world(t);
  await chooseFixed(db, [ANNA], "tempo", "easy");
  const [first, second] = [await session(), await session()];
  await first.query("BEGIN");
  await chooseFixed(first, [ANNA], "sprint", "hard");
  const later = chooseFixed(second, [ANNA], "climbing", "hard").then(() => "saved");
  await untilBlocked(db);
  await first.query("COMMIT");
  assert.equal(await later, "saved");
  const story = await choiceStory(db, ANNA);
  assert.deepEqual(focusOf(story), ["tempo", "sprint", "climbing"]);
  assert.deepEqual([...new Set(story.map((row) => row.valid_from))], ["12-28 04:00"], "prøvens eget ur, ikke serverens dato");
  assert.deepEqual(await check(db), CLEAN);
});

test("#2490 er historikken låst, venter en spiller højst et øjeblik, og gemningen går igennem", options, async (t) => {
  const { db, session } = await world(t);
  await chooseFixed(db, [ANNA], "tempo", "easy");
  const blocker = await session();
  await blocker.query("BEGIN");
  await blocker.query("LOCK TABLE public.training_choice_history, public.rider_prognosis_history, public.rider_potential_history IN ACCESS EXCLUSIVE MODE");
  const started = performance.now();
  await chooseFixed(db, [ANNA], "sprint", "hard");
  await supabaseTrendIo(appClient(db) as any).upsert([prognosis(ANNA, 60, T1)]);
  await createPotential(db, [potential(ANNA, 62, T1)]);
  const waited = performance.now() - started;
  assert.ok(waited < 5_000, `tre gemninger tog ${Math.round(waited)} ms`);
  await blocker.query("COMMIT");
  assert.equal((await db.query("SELECT focus FROM public.training_plans WHERE rider_id = $1", [ANNA])).rows[0].focus, "sprint");
  assert.deepEqual(focusOf(await choiceStory(db, ANNA)), ["tempo"]);
  assert.deepEqual(await check(db), { ...CLEAN, potential: 1, prognosis: 1, choices: 1 });
  assert.deepEqual(focusOf(await choiceStory(db, ANNA)), ["tempo", "sprint"]);
});

test("#2490 kontrollen midt i en gemning skriver intet dobbelt", options, async (t) => {
  const { db, session } = await world(t);
  await supabaseTrendIo(appClient(db) as any).upsert([prognosis(ANNA, 60, T1)]);
  await createPotential(db, [potential(ANNA, 62, T1)]);
  const saver = await session();
  await saver.query("BEGIN");
  await chooseFixed(saver, [ANNA, BO], "sprint", "hard");
  await saveWeek(saver, ANNA, { days: weekOf("hard") });
  await supabaseTrendIo(appClient(saver) as any).upsert([prognosis(ANNA, 61, T2)]);
  await updatePotential(saver, potential(ANNA, 63, T2));
  assert.deepEqual(await check(db), CLEAN, "det, der ikke er gemt endnu, er ikke et hul");
  await saver.query("COMMIT");
  assert.deepEqual(await check(db), CLEAN);
  assert.equal((await choiceStory(db, ANNA)).length, 2);
  assert.deepEqual((await prognosisStory(db, ANNA)).map((row) => row.value), [60, 61]);
  assert.deepEqual((await potentialStory(db, ANNA)).map((row) => row.value), [62, 63]);
});

test("#2490 to kontroller på samme tid finder hvert hul én gang", options, async (t) => {
  const { db, session } = await world(t);
  await setHistory(db, "off");
  await chooseFixed(db, [ANNA, BO], "sprint", "hard");
  await supabaseTrendIo(appClient(db) as any).upsert([prognosis(ANNA, 60, T1)]);
  await db.query("ALTER TABLE public.app_config DISABLE TRIGGER start_rider_history_2490"); // så hullet står åbent
  await setHistory(db, "on");
  const [one, two] = [await session(), await session()];
  await one.query("BEGIN");
  assert.deepEqual(await check(one), { ...CLEAN, prognosis: 1, choices: 2 });
  const waiting = check(two);
  await untilBlocked(db);
  await one.query("COMMIT");
  assert.deepEqual(await waiting, CLEAN);
  assert.equal((await choiceStory(db, ANNA)).length, 1);
  assert.equal((await prognosisStory(db, ANNA)).length, 1);
});

test("#2490 kontakten tændes midt i en gemning: gemningen findes ved den næste kontrol", options, async (t) => {
  const { db, session } = await world(t, { on: false });
  const saver = await session();
  await saver.query("BEGIN");
  await chooseFixed(saver, [ANNA], "sprint", "hard");
  await setHistory(db, "on");
  await saver.query("COMMIT");
  assert.deepEqual(await choiceStory(db, ANNA), []);
  assert.deepEqual(await check(db), { ...CLEAN, choices: 1 });
  assert.deepEqual((await choiceStory(db, ANNA)).map((row) => [row.choice.focus, row.found]), [["sprint", true]]);
});

test("#2490 sæsonens første faste valg gemmes midt i en kontrol: det er ikke et hul og skrives kun én gang", options, async (t) => {
  const { db, session } = await world(t);
  const [blocker, checker] = [await session(), await session()];
  await blocker.query("BEGIN");
  await blocker.query("LOCK TABLE public.training_week_plans IN ACCESS EXCLUSIVE MODE"); // kontrollen er begyndt, men når ikke valgene
  const waiting = check(checker);
  await untilBlocked(db);
  await chooseFixed(db, [ANNA, BO], "sprint", "hard");
  await blocker.query("COMMIT");
  assert.deepEqual(await waiting, CLEAN);
  assert.deepEqual(focusOf(await choiceStory(db, ANNA)), ["sprint"]);
});

test("#2490 mange gemmer, mens kontrollen kører: ingen fastlåsning, og historien ender, hvor spillet er", options, async (t) => {
  const { db, session } = await world(t);
  // Kendt hul (#2490): gemmes sæsonens allerførste faste valg midt i en kontrol, melder kontrollen et hul, der ikke er
  // der. Det rettes i en ny migration med sin egen prøve og skal være inde, før rider_history_2490 tændes. Her er
  // sæsonen i gang, og begge ryttere har et valg.
  await chooseFixed(db, [ANNA, BO], "start", "hard");
  const writers = await Promise.all(Array.from({ length: 6 }, session));
  const checker = await session();
  let saving = true;
  const checks = (async () => {
    let runs = 0;
    while (saving) { assert.deepEqual(await check(checker), CLEAN); runs += 1; }
    return runs;
  })();
  await Promise.all(writers.map(async (writer, w) => {
    for (let i = 0; i < 25; i += 1) {
      await chooseFixed(writer, [ANNA, BO], `focus-${w}-${i}`, "hard");
      await supabaseTrendIo(appClient(writer) as any).upsert([prognosis(ANNA, 40 + ((w * 7 + i) % 50), T1)]);
    }
  })).finally(() => { saving = false; });
  assert.ok(await checks > 0);
  const story = await choiceStory(db, ANNA);
  assert.equal(story.length, 1 + 6 * 25, "hvert skift står én gang");
  const live = (await db.query("SELECT focus FROM public.training_plans WHERE rider_id = $1 AND team_id = $2", [ANNA, HOME])).rows[0].focus;
  assert.equal(story.at(-1)?.choice.focus, live);
  assert.deepEqual(await check(db), CLEAN);
});
