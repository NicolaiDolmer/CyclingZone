// #9173 (AGENTS regel 43): et tryk på I dag, fra ruten til kvitteringen, mod en rigtig Postgres
// (PGlite = PostgreSQL 17) bygget af de indtjekkede migrationer. Trykket går gennem den rigtige rute,
// Træn nu og den automatiske træning gennem den rigtige motor og de rigtige databasefunktioner.
// Scenarier: docs/audits/9173-i-dag-vinder-i-dag-dommer-scenarier.md. Opdigtede ryttere, ingen prod-data.
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createDayOverrideRouter } from "./trainingDayOverride8592.js";
import { createTrainNowPlanLock } from "./trainNow.js";
import { openPglite, source, transport } from "./__fixtures__/trainingRaceSlot9248Schema.js";
import { BUYER, FREE, RACER, S6, S7, TEAM, createWorld, dateOf } from "./__fixtures__/trainingRaceSlot9248World.js";

const NOW = "2026-12-27T22:00:00Z"; // triggernes "i dag" er frosset til efter alle prøvens datoer
const MIGRATIONS = ["2026-11-26-8592-training-day-overrides.sql", "2026-12-22-9173-day-override-effort.sql"];
const DAY = dateOf("2026-12-05"), NEXT = dateOf("2026-12-06", S6, 46), THIRD = dateOf("2026-12-07", S6, 51);
const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const five = (session, intensity) => Array(5).fill(`${session} ${intensity}`);

// Motorens oversætter læser og opdaterer. Ruten skriver også (upsert, delete), som PostgREST gør det,
// og filtrerer på et felt i kvitteringens JSON; koden selv springer kvitteringer uden valg over.
function routeClient(db) {
  const base = transport(db);
  const run = async (text, values) => {
    try { await db.query(text, values); return { data: null, error: null }; } catch (error) { return { data: null, error }; }
  };
  return {
    rpc: base.rpc,
    from(table) {
      const query = base.from(table);
      const { not } = query;
      query.not = (col, ...rest) => (col === "report->date_override" ? query : not(col, ...rest));
      query.upsert = (rows, { onConflict }) => {
        const cols = Object.keys(rows[0]).join(", ");
        const set = Object.keys(rows[0]).map((col) => `${col} = EXCLUDED.${col}`).join(", ");
        return run(`INSERT INTO public.${table} (${cols}) SELECT ${cols} FROM jsonb_populate_recordset(NULL::public.${table}, $1)
          ON CONFLICT (${onConflict}) DO UPDATE SET ${set}`, [JSON.stringify(rows)]);
      };
      query.delete = () => {
        const where = [], values = [];
        const add = (text, value) => { values.push(value); where.push(text.replace("?", `$${values.length}`)); return remove; };
        const remove = {
          eq: (col, value) => add(`${col} = ?`, value),
          in: (col, value) => add(`${col} = ANY(?)`, value),
          then: (done, failed) => run(`DELETE FROM public.${table} WHERE ${where.join(" AND ")}`, values).then(done, failed),
        };
        return remove;
      };
      return query;
    },
  };
}

/** Holdet: RACER følger sit eget ugeprogram (tempo alle dage), FREE har kun sit faste valg (tempo). */
async function world(t, { days = { session: "tempo", intensity: "normal" }, migrations = MIGRATIONS, midnightFrom = "off" } = {}) {
  const db = await openPglite(t, { now: NOW, guard: false });
  for (const name of migrations) { const sql = await source(name); await db.exec(sql); await db.exec(sql); } // idempotent
  const w = await createWorld(db, { guard: "off" });
  await db.exec(`INSERT INTO public.app_config(key,value) VALUES ('training_program_cells','"on"'),('training_effort_levels','"on"'),
    ('training_day_override_8592','"on"'), ('training_midnight_from','"${midnightFrom}"') ON CONFLICT(key) DO UPDATE SET value=excluded.value;`);
  await w.one("INSERT INTO public.training_week_plans(team_id,rider_id,days) VALUES ($1,$2,$3)",
    [TEAM, RACER, JSON.stringify(Object.fromEntries(WEEKDAYS.map((day) => [day, days])))]);

  let now = DAY.at("10:00");
  const supabase = routeClient(db);
  const app = express();
  app.use(express.json());
  app.use("/o", createDayOverrideRouter({
    supabase, requireAuth: (req, _res, next) => { req.team = { id: TEAM }; next(); }, isViewerBetaTester: async () => false,
    clock: () => now, planLock: createTrainNowPlanLock({ supabase, now: () => now }),
  }));
  const server = app.listen(0);
  t.after(() => server.close());
  const tap = async (method, body, at) => {
    if (at) now = at;
    const res = await fetch(`http://127.0.0.1:${server.address().port}/o`, {
      method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json() };
  };
  /** De fem kvitteringer: "træning indsats" pr. felt. */
  const trained = async (rider, date) => (await w.one(
    "SELECT report->>'focus' AS focus, report->>'intensity' AS intensity FROM public.training_rider_ticks WHERE rider_id=$1 AND season_id=$2 AND tick_date=$3 ORDER BY game_day",
    [rider, date.season.id, date.tickDate])).map((row) => `${row.focus} ${row.intensity}`);
  const rows = () => w.one("SELECT rider_id, override_date::text AS date, session, effort, training_before_rest FROM public.training_day_overrides ORDER BY override_date, rider_id");
  const plans = () => w.one("SELECT to_jsonb(p) AS row FROM public.training_week_plans p UNION ALL SELECT to_jsonb(p) FROM public.training_plans p ORDER BY 1");
  return { ...w, tap, trained, rows, plans };
}

test("#9173 PGlite: ID-1, ID-9 og ID-24: trykket træner i dag, løbet står, og i morgen kører programmet; intet andet er ændret", async (t) => {
  const w = await world(t);
  const race = await w.addRace(21, DAY, [{ day: 43, at: "13:00" }]);
  await w.enter(race);
  const before = await w.plans();
  await w.open(DAY);
  await w.runStage(race, 1, [RACER]);
  await w.session(DAY, 43, [RACER], DAY.at("13:05"));
  // Etapen er afregnet. Kl. 14 vælger spilleren Sprint på Let.
  const put = await w.tap("PUT", { riderIds: [RACER], date: DAY.tickDate, session: "sprint", effort: "easy" }, DAY.at("14:00"));
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.deepEqual(put.body.overrides, [{ riderId: RACER, date: DAY.tickDate, session: "sprint", effort: "easy" }]);
  assert.deepEqual((await w.tap("GET")).body.overrides, put.body.overrides, "efter genindlæsning");
  await w.evening(DAY, DAY.at("19:00"));
  assert.deepEqual(Object.values(await w.ticks(RACER)), ["easy", "easy", "race", "easy", "easy"]);
  assert.deepEqual((await w.trained(RACER, DAY)).filter((_, i) => i !== 2), five("sprint", "easy").slice(1));
  assert.deepEqual(await w.trained(FREE, DAY), five("tempo", "normal"), "den anden rytter er urørt");
  await w.open(NEXT);
  await w.evening(NEXT, NEXT.at("19:00"));
  assert.deepEqual(await w.trained(RACER, NEXT), five("tempo", "normal"));
  assert.deepEqual(await w.plans(), before, "ugeprogram og fast valg er ens før og efter");
  // Dagen efter siger skærmen, hvad der skete, og det gjorte valg er ryddet. Etapen var kørt og gjort
  // op, før valget blev truffet, så den tog intet fra valget: de fire andre pas er trænet som valgt.
  const later = (await w.tap("GET", null, NEXT.at("20:00"))).body;
  assert.deepEqual(later.recent, [{ date: DAY.tickDate, riderId: RACER, session: "sprint", effort: "easy", beatsRule: false, outcome: "trained", some: false }]);
  assert.deepEqual(await w.rows(), []);
});

test("#9173 PGlite: ID-3 og ID-6: kun indsats kører programmets egne pas, og træningen huskes hen over Hvile", async (t) => {
  const w = await world(t, { days: { session: "sprint", intensity: "hard", slots: ["sprint", "rest", "tempo", "sprint", "tempo"] } });
  assert.equal((await w.tap("PUT", { riderIds: [RACER], date: DAY.tickDate, levelOnly: true, effort: "easy" }, DAY.at("10:00"))).status, 200);
  await w.open(DAY);
  await w.evening(DAY, DAY.at("19:00"));
  assert.deepEqual(Object.values(await w.ticks(RACER)), ["easy", "rest", "easy", "easy", "easy"]);
  assert.deepEqual((await w.trained(RACER, DAY)).filter((_, i) => i !== 1), ["sprint easy", "tempo easy", "sprint easy", "tempo easy"]);
  // Næste dag: Sprint, Hvile, Hård.
  for (const body of [{ session: "sprint", effort: null }, { session: "rest" }, { levelOnly: true, effort: "hard" }]) {
    assert.equal((await w.tap("PUT", { riderIds: [RACER], date: NEXT.tickDate, ...body }, NEXT.at("10:00"))).status, 200);
  }
  await w.open(NEXT);
  await w.evening(NEXT, NEXT.at("19:00"));
  assert.deepEqual(await w.trained(RACER, NEXT), five("sprint", "hard"));
});

test("#9173 PGlite: ID-2, ID-7, ID-10 og ID-14: ét tryk dækker alle fem pas for den ene rytter, og et program, der rettes bagefter, gælder først fra i morgen", async (t) => {
  const w = await world(t, { days: { session: "sprint", intensity: "hard", slots: ["sprint", "rest", "tempo", "endurance", "threshold"] } });
  // En gruppe: hver rytter har sin egen kopi af gruppens program.
  await w.one("INSERT INTO public.training_week_plans(team_id,rider_id,days) SELECT team_id, $1, days FROM public.training_week_plans WHERE rider_id = $2", [FREE, RACER]);
  const program = ["hard", "rest", "normal", "easy", "hard"];
  const intensities = async (rider, date) => (await w.trained(rider, date)).map((row) => row.split(" ")[1]);
  await w.tap("PUT", { riderIds: [RACER], date: DAY.tickDate, session: "vo2max" }, DAY.at("10:00"));
  await w.open(DAY);
  await w.evening(DAY, DAY.at("19:00"));
  assert.deepEqual(await w.trained(RACER, DAY), five("vo2max", "hard"));
  assert.deepEqual(await intensities(FREE, DAY), program, "resten af gruppen følger programmet");
  await w.open(NEXT);
  await w.evening(NEXT, NEXT.at("19:00"));
  assert.deepEqual(await intensities(RACER, NEXT), program, "og det gør han selv i morgen");
  // Begge vælger for i dag, og programmet rettes bagefter. Den ene fortryder sit valg.
  await w.tap("PUT", { riderIds: [RACER, FREE], date: THIRD.tickDate, session: "vo2max" }, THIRD.at("10:00"));
  await w.one("UPDATE public.training_week_plans SET days = $1", [JSON.stringify(Object.fromEntries(WEEKDAYS.map((day) => [day, { session: "endurance", intensity: "easy" }])))]);
  await w.tap("DELETE", { riderIds: [FREE], date: THIRD.tickDate }, THIRD.at("11:00"));
  await w.open(THIRD);
  await w.evening(THIRD, THIRD.at("19:00"));
  assert.deepEqual(await w.trained(RACER, THIRD), five("vo2max", "hard"), "dagens valg står");
  assert.deepEqual(await w.trained(FREE, THIRD), five("endurance", "easy"), "tilbage til det nye program");
});

test("#9173 PGlite: ID-23 og ID-26: et løb, der kommer til efter valget, tager kun sit eget pas; kører han det ikke, trænes valget også dér", async (t) => {
  const w = await world(t);
  await w.tap("PUT", { riderIds: [RACER], date: DAY.tickDate, session: "sprint", effort: "easy" }, DAY.at("10:00"));
  const race = await w.addRace(21, DAY, [{ day: 44, at: "16:00" }]);
  await w.enter(race);
  await w.open(DAY);
  await w.runStage(race, 1, [RACER]);
  await w.session(DAY, 44, [RACER], DAY.at("16:05"));
  await w.evening(DAY, DAY.at("19:00"));
  assert.deepEqual(Object.values(await w.ticks(RACER)), ["easy", "easy", "easy", "race", "easy"]);
  assert.deepEqual((await w.trained(RACER, DAY)).filter((_, i) => i !== 3), five("sprint", "easy").slice(1));

  const left = await w.addRace(22, NEXT, [{ day: 48, at: "16:00" }]);
  await w.enter(left);
  await w.tap("PUT", { riderIds: [RACER], date: NEXT.tickDate, session: "sprint", effort: "easy" }, NEXT.at("10:00"));
  await w.one("DELETE FROM public.race_entries WHERE race_id = $1", [left]);
  await w.open(NEXT);
  await w.evening(NEXT, NEXT.at("19:00"));
  assert.deepEqual(await w.trained(RACER, NEXT), five("sprint", "easy"));
});

test("#9173 PGlite: ID-46: skifter rytteren hold efter valget, følger det gamle holds valg ikke med", async (t) => {
  const w = await world(t);
  await w.tap("PUT", { riderIds: [RACER], date: DAY.tickDate, session: "sprint", effort: "easy" }, DAY.at("10:00"));
  await w.one("UPDATE public.riders SET team_id = $1 WHERE id = $2", [BUYER, RACER]);
  await w.open(DAY, BUYER, [RACER]);
  for (const day of DAY.gameDays) await w.runDay(DAY, day, DAY.at("19:00"), { teamId: BUYER, eligibleRiderIds: [RACER] });
  const rows = await w.trained(RACER, DAY);
  assert.equal(rows.length, 5);
  assert.deepEqual(rows.filter((row) => row.startsWith("sprint")), [], rows.join(", "));
});

test("#9173 PGlite: ID-33 til ID-35: Træn nu kører valget straks, og derefter afvises et nyt valg for i dag", async (t) => {
  const w = await world(t);
  await w.tap("PUT", { riderIds: [RACER], date: DAY.tickDate, session: "sprint", effort: "hard" }, DAY.at("10:00"));
  await w.open(DAY);
  assert.equal((await w.press(DAY, DAY.at("11:00"))).status, 200);
  assert.deepEqual(await w.trained(RACER, DAY), five("sprint", "hard"));
  const saved = await w.rows();
  for (const [method, extra] of [["PUT", { session: "rest" }], ["DELETE", {}]]) {
    const refused = await w.tap(method, { riderIds: [RACER], date: DAY.tickDate, ...extra }, DAY.at("11:05"));
    assert.deepEqual([refused.status, refused.body.error], [409, "train_now_locked"], method);
  }
  assert.deepEqual(await w.rows(), saved);
  assert.equal((await w.tap("PUT", { riderIds: [RACER], date: NEXT.tickDate, session: "rest" })).status, 200, "i morgen kan stadig gemmes");
  await w.evening(DAY, DAY.at("19:00"));
  assert.deepEqual(await w.trained(RACER, DAY), five("sprint", "hard"), "den automatiske træning træner ham ikke igen");
});

test("#9173 PGlite: ID-34 og ID-46 mens et løb venter: dagen er trykket, men ikke gjort op, og valget afvises for hele holdet, også en rytter uden for trykket", async (t) => {
  const w = await world(t);
  const race = await w.addRace(21, DAY, [{ day: 43, at: "13:00" }]);
  await w.enter(race);
  await w.open(DAY);
  await w.press(DAY, DAY.at("09:00"), { available: [RACER] });
  assert.equal(await w.status(DAY), "partial");
  for (const rider of [RACER, FREE]) {
    const refused = await w.tap("PUT", { riderIds: [rider], date: DAY.tickDate, session: "sprint" }, DAY.at("10:00"));
    assert.deepEqual([refused.status, refused.body.error], [409, "train_now_locked"]);
  }
  assert.deepEqual(await w.rows(), []);
});

test("#9173 PGlite: ID-36 til ID-38: et valg kl. 23.59 bruges, når dagen gøres op efter midnat, og den nye dag er programmets", async (t) => {
  const w = await world(t, { midnightFrom: DAY.tickDate });
  // 22.59Z = 23.59 dansk tid.
  assert.equal((await w.tap("PUT", { riderIds: [RACER], date: DAY.tickDate, session: "sprint", effort: "easy" }, DAY.at("22:59"))).status, 200);
  await w.open(DAY);
  // 00.10 dansk tid: en side, der stadig viser gårsdagen, kan ikke gemme på den.
  const late = await w.tap("PUT", { riderIds: [RACER], date: DAY.tickDate, session: "rest" }, DAY.at("23:10"));
  assert.deepEqual([late.status, late.body.error], [400, "invalid_date"]);
  assert.equal((await w.rows()).length, 1, "gårsdagens valg venter på, at dagen gøres op (DO-9)");
  await w.evening(DAY, DAY.at("23:15"));
  assert.deepEqual(await w.trained(RACER, DAY), five("sprint", "easy"));
  await w.open(NEXT);
  await w.evening(NEXT, NEXT.at("23:15"));
  assert.deepEqual(await w.trained(RACER, NEXT), five("tempo", "normal"));
});

test("#9173 PGlite: ID-40 til ID-42: lørdagens valg gælder lørdag, også når sæsonen skifter imens, og søndag kører programmet", async (t) => {
  const last = dateOf("2026-12-26", S6, 141), first = dateOf("2026-12-27", S7, 1);
  const w = await world(t, { midnightFrom: last.tickDate });
  assert.equal((await w.tap("PUT", { riderIds: [RACER], date: last.tickDate, session: "rest" }, last.at("13:00"))).status, 200);
  await w.open(last);
  // Midt i skiftet, hvor ingen sæson er i gang: svaret og databasen siger det samme.
  await w.one("UPDATE public.seasons SET status = 'completed' WHERE number = 6");
  assert.equal((await w.tap("PUT", { riderIds: [RACER], date: last.tickDate, session: "recovery" }, last.at("17:05"))).status, 200);
  assert.deepEqual((await w.rows()).map((row) => row.session), ["recovery"]);
  await w.one("UPDATE public.seasons SET status = 'active' WHERE number = 7");
  // Efter åbningen, før lørdagen er trænet: et nyt valg for lørdag.
  assert.equal((await w.tap("PUT", { riderIds: [RACER], date: last.tickDate, session: "sprint", effort: "easy" }, last.at("17:30"))).status, 200);
  await w.evening(last, last.at("23:15"));
  assert.deepEqual(await w.trained(RACER, last), five("sprint", "easy"));
  await w.open(first);
  await w.evening(first, first.at("23:15"));
  assert.deepEqual(await w.trained(RACER, first), five("tempo", "normal"));
});

test("#9173 PGlite: databasen afviser et ukendt niveau, og kun serveren kan skrive", async (t) => {
  const w = await world(t);
  const insert = "INSERT INTO public.training_day_overrides(team_id,rider_id,override_date,session,effort) VALUES ($1,$2,'2026-12-05','sprint',$3)";
  await assert.rejects(() => w.one(insert, [TEAM, RACER, "extreme"]), { code: "23514" });
  for (const role of ["anon", "authenticated"]) {
    await w.db.exec(`SET ROLE ${role}`);
    try {
      await assert.rejects(() => w.one(insert, [TEAM, RACER, "easy"]), { code: "42501" }, role);
      await assert.rejects(() => w.one("UPDATE public.training_day_overrides SET effort = 'hard'"), { code: "42501" }, role);
    } finally { await w.db.exec("RESET ROLE"); }
  }
  await w.db.exec("SET ROLE service_role");
  await w.one(insert, [TEAM, RACER, "easy"]);
  await w.db.exec("RESET ROLE");
  assert.deepEqual((await w.rows()).map((row) => row.effort), ["easy"]);
});

test("#9173 PGlite: udgivelsen: før kolonnerne findes, gemmes og trænes et valg uden indsats; med indsats afvises det", async (t) => {
  const w = await world(t, { migrations: MIGRATIONS.slice(0, 1) });
  const refused = await w.tap("PUT", { riderIds: [RACER], date: DAY.tickDate, session: "sprint", effort: "easy" }, DAY.at("10:00"));
  assert.equal(refused.status, 500);
  assert.equal((await w.tap("PUT", { riderIds: [RACER], date: DAY.tickDate, session: "sprint" })).status, 200);
  await w.open(DAY);
  await w.evening(DAY, DAY.at("19:00"));
  assert.deepEqual((await w.trained(RACER, DAY)).map((row) => row.split(" ")[0]), Array(5).fill("sprint"));
});
