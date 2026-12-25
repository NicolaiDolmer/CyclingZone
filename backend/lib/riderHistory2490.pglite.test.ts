// #2490 punkt 3 (ejer 22/12) og lagerdelen af #9664: potentialets vej, prognosen dag for dag og
// træningsvalg med dato. Prøvet på de rigtige migrationer med de skrivninger, appen selv laver.
// To samtidige gemninger kræver to forbindelser og står i riderHistory2490.pg17.test.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { supabaseTrendIo } from "./prognosisTrendSweep.js";
import * as training from "./__fixtures__/trainingRaceSlot9248World.js";
import {
  ANNA, AWAY, BO, CARL, HIDDEN, HISTORY_FLAG, HISTORY_TABLES, HOME, MANAGER, NOTHING, S5, S6, S7, type Db, type Row,
  appClient, at, carryFixed, changeSeason, check, chooseDay, chooseFixed, choiceStory, clearDays, clearFixed, clearWeek, createPotential, historyCounts, historyDdl,
  openHistoryPglite, potential, potentialStory, prognosis, prognosisStory, raisePotential, saveWeek, seedWorld, setHistory, startSeason, updatePotential, weekOf,
} from "./__fixtures__/riderHistory2490World.ts";

const DAY1 = "2026-12-28T04:10:00Z", DAY2 = "2026-12-29T04:10:00Z", DAY3 = "2026-12-30T04:10:00Z", DAY4 = "2026-12-31T04:10:00Z", DAY5 = "2027-01-01T04:10:00Z";

/** Kontrollens svar, når historikken allerede er, hvor spillet er. */
const NO_GAPS = { on: true, potential: 0, prognosis: 0, choices: 0, ended: 0 };

/** En tændt verden uden noget i de levende tabeller. */
async function world(t: any, { on = true } = {}): Promise<Db> {
  const db = await openHistoryPglite(t);
  await seedWorld(db);
  if (on) await setHistory(db, "on");
  return db;
}
const publish = (db: Db, rows: Row[]) => supabaseTrendIo(appClient(db) as any).upsert(rows);
const leaveTeam = (db: Db, team: string, riders: string[]) => supabaseTrendIo(appClient(db) as any).remove(team, riders);
const values = (story: Row[]) => story.map((row) => [row.valid_from, row.value]);
const choices = (story: Row[]) => story.map((row) => [row.valid_from, row.choice]);

// ── Kontakten ────────────────────────────────────────────────────

test("#2490 slukket: intet gemmes, og alle gemninger virker som før", async (t) => {
  const db = await world(t, { on: false });
  for (const value of ["off", "beta", true, null]) {
    if (value === null) await db.query("DELETE FROM public.app_config WHERE key = $1", [HISTORY_FLAG]);
    else await setHistory(db, value);
    await chooseFixed(db, [ANNA, BO], "sprint", "hard");
    await chooseFixed(db, [ANNA], "endurance", "easy");
    await clearFixed(db, ANNA);
    await saveWeek(db, ANNA, { days: weekOf("hard") });
    await saveWeek(db, null, { days: weekOf("easy") });
    await clearWeek(db, ANNA);
    await clearWeek(db, null);
    await chooseDay(db, ANNA, "2026-12-29", "rest");
    await clearDays(db, ["2026-12-29"]);
    await publish(db, [prognosis(ANNA, 60, DAY1)]);
    await publish(db, [prognosis(ANNA, 61, DAY2)]);
    await leaveTeam(db, HOME, [ANNA]);
    await createPotential(db, [potential(ANNA, 60, DAY1)]);
    await updatePotential(db, potential(ANNA, 62, DAY2));
    await db.query("DELETE FROM public.rider_potential_estimates");
    assert.deepEqual(await check(db), { on: false, potential: 0, prognosis: 0, choices: 0, ended: 0 });
    assert.deepEqual(await historyCounts(db), NOTHING, `kontakten = ${JSON.stringify(value)}`);
    const { rows } = await db.query("SELECT focus, intensity FROM public.training_plans WHERE rider_id = $1", [BO]);
    assert.deepEqual(rows, [{ focus: "sprint", intensity: "hard" }], "gemningen selv er uændret");
  }
});

test("#2490 tændes: alt det, der gælder nu, tages i samme øjeblik med den dato, det selv har", async (t) => {
  const db = await world(t, { on: false });
  await chooseFixed(db, [ANNA], "sprint", "hard", { savedAt: "2026-12-27T09:00:00Z" });
  await saveWeek(db, BO, { days: weekOf("hard"), program_key: "sprint_block" }, { savedAt: "2026-12-26T10:00:00Z" });
  await saveWeek(db, null, { days: weekOf("easy") }, { savedAt: "2026-12-25T10:00:00Z" });
  await chooseDay(db, BO, "2026-12-29", "rest", { savedAt: "2026-12-27T20:00:00Z" });
  await publish(db, [prognosis(ANNA, 60, DAY1)]);
  await createPotential(db, [potential(ANNA, 62, DAY1, { created_at: "2026-11-15T14:00:00Z" })]);
  await createPotential(db, [potential(BO, 71, DAY1, { created_at: "2026-11-15T14:00:00Z", changed_at: "2026-12-20T14:00:00Z", previous_value: 70, previous_certainty: "fair" })]);

  await at(db, "2026-12-28T08:00:00Z");
  await setHistory(db, "on");

  assert.deepEqual(choices(await choiceStory(db, ANNA)), [["12-27 09:00", { focus: "sprint", intensity: "hard" }]]);
  const bo = await choiceStory(db, BO);
  assert.deepEqual(bo.map((row) => [row.valid_from, row.kind, row.for_date]), [["12-26 10:00", "week", null], ["12-27 20:00", "day", "2026-12-29"]]);
  assert.deepEqual(bo[0].choice, { plan_kind: null, program_key: "sprint_block", days: weekOf("hard"), passes: null });
  assert.deepEqual(bo[1].choice, { session: "rest", effort: null, beats_fatigue_rule: false });
  assert.deepEqual((await choiceStory(db, null)).map((row) => [row.valid_from, row.kind, row.choice.days.mon]), [["12-25 10:00", "week", { intensity: "easy" }]]);
  assert.deepEqual(values(await prognosisStory(db, ANNA)), [["12-28 04:10", 60]]);
  assert.deepEqual(values(await potentialStory(db, ANNA)), [["11-15 14:00", 62]], "aldrig ændret: datoen er oprettelsen");
  assert.deepEqual(values(await potentialStory(db, BO)), [["12-20 14:00", 71]], "ellers den seneste ændring");
  for (const table of HISTORY_TABLES) {
    const { rows } = await db.query(`SELECT bool_and(found) AS found, bool_and(season_number IS NULL) AS no_season FROM public.${table}`);
    assert.deepEqual(rows[0], { found: true, no_season: true }, `${table}: startbilledet er mærket som fundet og gætter ikke på en sæson`);
  }

  const before = await historyCounts(db);
  await setHistory(db, "on");
  assert.deepEqual(await historyCounts(db), before, "tændt igen: intet nyt");
});

test("#2490 et fast valg, der fulgte med over sæsonskiftet, har den dato, spilleren sidst gemte det", async (t) => {
  const db = await openHistoryPglite(t);
  await seedWorld(db, { active: 5 });
  const sprint = { focus: "sprint", intensity: "hard" };
  await chooseFixed(db, [ANNA, BO], sprint.focus, sprint.intensity, { season: S5, savedAt: "2026-11-10T18:00:00Z" });
  await chooseFixed(db, [CARL], sprint.focus, sprint.intensity, { team: AWAY, season: S5, savedAt: "2026-11-10T18:00:00Z" });
  await changeSeason(db, S5, S6);
  await chooseFixed(db, [CARL], "tempo", "easy", { team: AWAY, season: S6, savedAt: "2026-12-02T18:00:00Z" });
  await changeSeason(db, S6, S7);
  await chooseFixed(db, [BO], sprint.focus, sprint.intensity, { savedAt: "2026-12-27T12:00:00Z" }); // gemt igen efter skiftet
  await setHistory(db, "on");
  assert.deepEqual(choices(await choiceStory(db, ANNA)), [["11-10 18:00", sprint]], "to skift i træk gør ikke valget nyere");
  assert.deepEqual(choices(await choiceStory(db, CARL, AWAY)), [["12-02 18:00", { focus: "tempo", intensity: "easy" }]], "kun ét skift tilbage: der var et andet valg før");
  assert.deepEqual(choices(await choiceStory(db, BO)), [["12-27 12:00", sprint]], "en gemning efter skiftet er det, der kan bevises");
});

test("#2490 en gemning, der nåede frem efter sæsonskiftet, giver ikke det nye valg sin dato", async (t) => {
  const db = await openHistoryPglite(t);
  await seedWorld(db, { active: 6 });
  await chooseFixed(db, [ANNA], "sprint", "hard", { season: S6, savedAt: "2026-12-20T10:00:00Z" });
  await changeSeason(db, S6, S7);
  await db.query("UPDATE public.training_plans SET created_at = $1, updated_at = $1 WHERE season_id = $2", ["2026-12-26T16:00:00Z", S7]);
  await chooseFixed(db, [ANNA], "tempo", "easy", { season: S6, savedAt: "2026-12-26T16:05:00Z" });
  await setHistory(db, "on");
  assert.deepEqual(choices(await choiceStory(db, ANNA)), [["12-26 16:00", { focus: "sprint", intensity: "hard" }]]);
});

test("#2490 en rytter, der er solgt, har ikke længere holdets gamle valg", async (t) => {
  const db = await world(t, { on: false });
  await chooseFixed(db, [ANNA, BO], "sprint", "hard", { savedAt: "2026-12-27T09:00:00Z" });
  await saveWeek(db, ANNA, { days: weekOf("hard") }, { savedAt: "2026-12-27T10:00:00Z" });
  await chooseDay(db, ANNA, "2026-12-31", "rest", { savedAt: "2026-12-27T11:00:00Z" });
  await db.query("UPDATE public.riders SET team_id = $1 WHERE id = $2", [AWAY, ANNA]);
  await setHistory(db, "on");
  assert.deepEqual(await choiceStory(db, ANNA), []);
  assert.equal((await choiceStory(db, BO)).length, 1);
  await db.query("UPDATE public.riders SET team_id = $1 WHERE id = $2", [HOME, ANNA]); // købt tilbage: rækkerne gælder igen
  assert.deepEqual(await check(db), { on: true, potential: 0, prognosis: 0, choices: 3, ended: 0 });
  await db.query("UPDATE public.riders SET team_id = $1 WHERE id = $2", [AWAY, ANNA]);
  assert.deepEqual(await check(db), NO_GAPS, "et salg er ikke at fjerne et valg");
});

test("#2490 kan startbilledet ikke tages, forbliver kontakten slukket", async (t) => {
  const db = await world(t, { on: false });
  await chooseFixed(db, [ANNA], "sprint", "hard");
  await db.exec("ALTER TABLE public.training_choice_history RENAME TO vaek");
  await assert.rejects(async () => { await setHistory(db, "on"); }, /training_choice_history/);
  const { rows } = await db.query("SELECT value FROM public.app_config WHERE key = $1", [HISTORY_FLAG]);
  assert.equal(rows[0].value, "off");
});

test("#2490 er kontrollen i stykker, kan lageret stadig slukkes, og andre kontakter er urørte", async (t) => {
  const db = await world(t);
  await db.exec("CREATE OR REPLACE FUNCTION public.check_rider_history_2490() RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'i stykker'; END $$;");
  await appClient(db).from("app_config").upsert({ key: "en_anden_kontakt", value: "on" }, { onConflict: "key" });
  await setHistory(db, "off");
  await chooseFixed(db, [ANNA], "sprint", "hard");
  assert.deepEqual(await historyCounts(db), NOTHING);
});

test("#2490 slukket og tændt igen: det, der skete imens, findes med sin egen dato", async (t) => {
  const db = await world(t);
  await at(db, DAY1);
  await chooseFixed(db, [ANNA], "sprint", "hard");
  await setHistory(db, "off");
  await chooseFixed(db, [ANNA], "climbing", "hard", { savedAt: "2026-12-29T19:00:00Z" });
  await at(db, DAY3);
  await setHistory(db, "on");
  const story = await choiceStory(db, ANNA);
  assert.deepEqual(choices(story), [["12-28 04:10", { focus: "sprint", intensity: "hard" }], ["12-29 19:00", { focus: "climbing", intensity: "hard" }]]);
  assert.deepEqual(story.map((row) => row.found), [false, true]);
});

// ── Prognosen dag for dag (#9664) ────────────────────────────────

test("#9664 stabil, ændret, stabil: det seneste par står med de rigtige datoer, også dage senere", async (t) => {
  const db = await world(t);
  for (const [time, value] of [[DAY1, 60], [DAY2, 60], [DAY3, 62], [DAY4, 62]] as const) {
    await at(db, time);
    await publish(db, [prognosis(ANNA, value, time)]);
  }
  const story = await prognosisStory(db, ANNA);
  assert.deepEqual(story.map((row) => [row.valid_from, row.previous_measured_at, row.value]), [
    ["12-28 04:10", null, 60],
    ["12-30 04:10", "12-29 04:10", 62], // 60 blev sidst målt dagen før
  ]);
  assert.equal(story[1].types.sprinter, 62);
  assert.deepEqual([story[1].season_number, story[1].method, story[1].horizon, story[1].learning, story[1].found], [7, "test-v1", "top", false, false]);
});

test("#9664 to ændringer og tilbage til det gamle tal er tre skridt", async (t) => {
  const db = await world(t);
  for (const [time, value] of [[DAY1, 60], [DAY2, 61], [DAY3, 60]] as const) {
    await at(db, time);
    await publish(db, [prognosis(ANNA, value, time)]);
  }
  assert.deepEqual(values(await prognosisStory(db, ANNA)), [["12-28 04:10", 60], ["12-29 04:10", 61], ["12-30 04:10", 60]]);
});

test("#9664 samme dato igen giver ingen dobbelt række, og kun de ryttere, der ændrede sig, skrives", async (t) => {
  const db = await world(t);
  await at(db, DAY1);
  const rows = [prognosis(ANNA, 60, DAY1), prognosis(BO, 70, DAY1)];
  await publish(db, rows);
  await publish(db, rows);
  await at(db, DAY2);
  await publish(db, [prognosis(ANNA, 60, DAY2), prognosis(BO, 71, DAY2), prognosis(CARL, 55, DAY2, { team: AWAY })]);
  assert.equal((await prognosisStory(db, ANNA)).length, 1);
  assert.deepEqual(values(await prognosisStory(db, BO)), [["12-28 04:10", 70], ["12-29 04:10", 71]]);
  assert.deepEqual(values(await prognosisStory(db, CARL, AWAY)), [["12-29 04:10", 55]]);
});

test("#9664 afbrudt og genoptaget: det, der blev rullet tilbage, står ikke i historien", async (t) => {
  const db = await world(t);
  await at(db, DAY1);
  await db.query("BEGIN");
  await publish(db, [prognosis(ANNA, 60, DAY1)]);
  await db.query("ROLLBACK");
  assert.deepEqual(await prognosisStory(db, ANNA), []);
  await publish(db, [prognosis(ANNA, 60, DAY1)]);
  assert.equal((await prognosisStory(db, ANNA)).length, 1);
});

test("#9664 en anden type, et sikrere skøn, en ny horisont og en ny metode er hver sin række; bruddet har en dato", async (t) => {
  const db = await world(t);
  await at(db, DAY1);
  await publish(db, [prognosis(ANNA, 60, DAY1)]);
  await at(db, DAY2);
  await publish(db, [prognosis(ANNA, 60, DAY2, { types: { climber: 41 } })]);
  await at(db, DAY3);
  await publish(db, [prognosis(ANNA, 60, DAY3, { types: { climber: 41 }, horizon: "year" })]);
  await at(db, DAY4);
  await publish(db, [prognosis(ANNA, 60, DAY4, { types: { climber: 41 }, horizon: "year", model: "test-v2" })]);
  await at(db, DAY5);
  await publish(db, [prognosis(ANNA, 60, DAY5, { types: { climber: 41 }, horizon: "year", model: "test-v2", learning: true })]);
  assert.deepEqual((await prognosisStory(db, ANNA)).map((row) => [row.valid_from, row.value, row.types.climber, row.horizon, row.method, row.learning]), [
    ["12-28 04:10", 60, 48, "top", "test-v1", false],
    ["12-29 04:10", 60, 41, "top", "test-v1", false],
    ["12-30 04:10", 60, 41, "year", "test-v1", false],
    ["12-31 04:10", 60, 41, "year", "test-v2", false],
    ["01-01 04:10", 60, 41, "year", "test-v2", true],
  ]);
});

test("#9664 salg og tilbagekøb: perioden slutter, en ny begynder, og det nye hold får kun sin egen", async (t) => {
  const db = await world(t);
  await at(db, DAY1);
  await publish(db, [prognosis(ANNA, 60, DAY1), prognosis(BO, 70, DAY1)]);
  await at(db, DAY2);
  await leaveTeam(db, HOME, [ANNA]);
  await publish(db, [prognosis(ANNA, 60, DAY2, { team: AWAY })]);
  await at(db, DAY3);
  await leaveTeam(db, AWAY, [ANNA]);
  await publish(db, [prognosis(ANNA, 60, DAY3)]);
  assert.deepEqual((await prognosisStory(db, ANNA, HOME)).map((row) => [row.valid_from, row.previous_measured_at, row.value, row.types === null]), [
    ["12-28 04:10", null, 60, false],
    ["12-29 04:10", "12-28 04:10", null, true], // ophør
    ["12-30 04:10", null, 60, false], // ny periode, også med samme tal
  ]);
  assert.deepEqual(values(await prognosisStory(db, ANNA, AWAY)), [["12-29 04:10", 60], ["12-30 04:10", null]]);
  assert.equal((await prognosisStory(db, BO)).length, 1, "holdkammeraten er urørt");
});

// ── Potentialets vej ─────────────────────────────────────────────

test("#2490 potentialet: hver ændring af tal eller ord med tidspunkt og grund; samme tal igen er intet", async (t) => {
  const db = await world(t);
  await at(db, DAY1);
  await createPotential(db, [potential(ANNA, 50, DAY1, { certainty: "unsure", reason: "new_knowledge" })]);
  await at(db, DAY2);
  await updatePotential(db, potential(ANNA, 50, DAY2, { certainty: "unsure" })); // samme tal, ny beregning
  await at(db, "2026-12-29T19:00:00Z");
  await updatePotential(db, potential(ANNA, 50, "2026-12-29T19:00:00Z", { certainty: "fair", reason: "new_knowledge" })); // kun ordet
  await at(db, DAY3);
  assert.deepEqual(await raisePotential(db, DAY3), { checked: 1, raised: 1 }); // tallet løftes uden en ny beregning
  await appClient(db).from("rider_potential_estimates").update({ acquired_basis: "bought_scouted" }).eq("rider_id", ANNA).eq("team_id", HOME);
  await at(db, DAY4);
  await updatePotential(db, potential(ANNA, 55, DAY4, { method: "test-p2" }));
  await at(db, DAY5);
  await updatePotential(db, potential(ANNA, 58, DAY5, { method: "test-p2", changed_at: DAY5 }));
  assert.deepEqual((await potentialStory(db, ANNA)).map((row) => [row.valid_from, row.previous_measured_at, row.value, row.certainty, row.reason, row.method]), [
    ["12-28 04:10", null, 50, "unsure", "new_knowledge", "test-p1"],
    ["12-29 19:00", "12-29 04:10", 50, "fair", "new_knowledge", "test-p1"],
    ["12-30 04:10", "12-29 19:00", 55, "fair", "raised", "test-p1"],
    ["12-31 04:10", "12-30 04:10", 55, "fair", "sunday", "test-p2"], // ny metode, samme tal; 55 gjaldt fra løftet den 30., ikke den 29.
    ["01-01 04:10", "12-31 04:10", 58, "fair", "sunday", "test-p2"], // 55 blev regnet igen den 31.
  ]);
});

test("#2490 to holds potentiale om samme rytter er to historier", async (t) => {
  const db = await world(t);
  await at(db, DAY1);
  await createPotential(db, [potential(CARL, 55, DAY1, { team: AWAY }), potential(CARL, 49, DAY1, { team: HOME, certainty: "unsure" })]);
  assert.deepEqual(values(await potentialStory(db, CARL, AWAY)), [["12-28 04:10", 55]]);
  assert.deepEqual(values(await potentialStory(db, CARL, HOME)), [["12-28 04:10", 49]]);
});

// ── Træningsvalg med dato ────────────────────────────────────────

test("#2490 fast valg: sat, ændret, det samme igen, fjernet og sat igen", async (t) => {
  const db = await world(t);
  await at(db, DAY1);
  await chooseFixed(db, [ANNA, BO], "sprint", "hard");
  await at(db, DAY2);
  await chooseFixed(db, [ANNA, BO], "sprint", "hard"); // gemt igen uden ændring
  await chooseFixed(db, [ANNA], "endurance", "easy");
  await at(db, DAY3);
  await clearFixed(db, ANNA);
  await at(db, DAY4);
  await chooseFixed(db, [ANNA], "endurance", "easy");
  const story = await choiceStory(db, ANNA);
  assert.deepEqual(choices(story), [
    ["12-28 04:10", { focus: "sprint", intensity: "hard" }],
    ["12-29 04:10", { focus: "endurance", intensity: "easy" }],
    ["12-30 04:10", null],
    ["12-31 04:10", { focus: "endurance", intensity: "easy" }],
  ]);
  assert.ok(story.every((row) => row.kind === "fixed" && row.season_number === 7 && row.for_date === null && row.found === false));
  assert.equal((await choiceStory(db, BO)).length, 1);
});

test("#2490 sæsonskiftets kopi er ikke et nyt valg; det første valg i den nye sæson er", async (t) => {
  const db = await openHistoryPglite(t);
  await seedWorld(db, { active: 6 });
  await setHistory(db, "on");
  await at(db, "2026-12-20T10:00:00Z");
  await chooseFixed(db, [ANNA, BO], "sprint", "hard", { season: S6 });

  await at(db, "2026-12-26T16:00:00Z");
  await changeSeason(db, S6, S7);
  const { rows } = await db.query("SELECT count(*)::int AS n FROM public.training_plans WHERE season_id = $1", [S7]);
  assert.equal(rows[0].n, 2, "kopien blev lavet");
  assert.deepEqual(await check(db), NO_GAPS);
  assert.equal((await choiceStory(db, ANNA)).length, 1);

  await at(db, DAY1);
  await chooseFixed(db, [ANNA], "climbing", "hard");
  assert.deepEqual((await choiceStory(db, ANNA)).map((row) => [row.valid_from, row.season_number, row.choice.focus]), [["12-20 10:00", 6, "sprint"], ["12-28 04:10", 7, "climbing"]]);

  // En sen gemning i en afsluttet sæson er ikke et valg, der gælder, hverken som rettelse eller ny række.
  await db.query("UPDATE public.training_plans SET focus = 'tempo' WHERE season_id = $1", [S6]);
  await chooseFixed(db, [ANNA], "tempo", "easy", { season: S5 });
  await clearFixed(db, ANNA, { season: S6 });
  assert.equal((await choiceStory(db, ANNA)).length, 2);
});

test("#2490 gik et valg tabt lige før sæsonskiftet, finder kontrollen det bag kopien med spillerens egen dato", async (t) => {
  const db = await openHistoryPglite(t);
  await seedWorld(db, { active: 6 });
  await setHistory(db, "on");
  await at(db, "2026-12-20T10:00:00Z");
  await chooseFixed(db, [ANNA], "sprint", "hard", { season: S6 });
  await db.exec("ALTER TABLE public.training_choice_history RENAME TO vaek");
  await chooseFixed(db, [ANNA], "climbing", "hard", { season: S6, savedAt: "2026-12-26T09:00:00Z" });
  await db.exec("ALTER TABLE public.vaek RENAME TO training_choice_history");
  await at(db, "2026-12-26T16:00:00Z");
  await startSeason(db, S6, S7);
  await carryFixed(db, S6, S7);
  assert.equal((await choiceStory(db, ANNA)).length, 1, "kopien selv er ikke et valg truffet i skiftet");
  assert.deepEqual(await check(db), { ...NO_GAPS, choices: 1 });
  assert.deepEqual((await choiceStory(db, ANNA)).map((row) => [row.valid_from, row.choice.focus, row.found]), [["12-20 10:00", "sprint", false], ["12-26 09:00", "climbing", true]]);
});

test("#2490 købt tilbage efter et sæsonskifte: det samme valg igen er spillerens, med sin egen dato", async (t) => {
  const db = await openHistoryPglite(t);
  await seedWorld(db, { active: 6 });
  await setHistory(db, "on");
  await at(db, "2026-12-20T10:00:00Z");
  await chooseFixed(db, [ANNA], "sprint", "hard", { season: S6 });
  await db.query("UPDATE public.riders SET team_id = $1 WHERE id = $2", [AWAY, ANNA]);
  await changeSeason(db, S6, S7);
  await db.query("UPDATE public.riders SET team_id = $1 WHERE id = $2", [HOME, ANNA]);
  await at(db, DAY1);
  await chooseFixed(db, [ANNA], "sprint", "hard");
  assert.deepEqual((await choiceStory(db, ANNA)).map((row) => [row.valid_from, row.season_number, row.choice.focus]), [["12-20 10:00", 6, "sprint"], ["12-28 04:10", 7, "sprint"]]);
});

test("#2490 kopien er heller ikke et nyt valg, når den nye sæson allerede er begyndt", async (t) => {
  const db = await openHistoryPglite(t);
  await seedWorld(db, { active: 6 });
  await setHistory(db, "on");
  await at(db, "2026-12-20T10:00:00Z");
  await chooseFixed(db, [ANNA, BO], "sprint", "hard", { season: S6 });
  await at(db, "2026-12-26T16:00:00Z");
  await startSeason(db, S6, S7);
  assert.deepEqual(await check(db), NO_GAPS, "ingen har fjernet deres valg, de er bare ikke kopieret endnu");
  assert.equal((await carryFixed(db, S6, S7)).carried, 2, "kopien blev lavet");
  assert.deepEqual(await check(db), NO_GAPS);
  for (const rider of [ANNA, BO]) assert.deepEqual((await choiceStory(db, rider)).map((row) => row.valid_from), ["12-20 10:00"]);
});

test("#2490 ugeprogram: program, egen rettelse, plantype og fjernet; rotationens plads er ikke et valg", async (t) => {
  const db = await world(t);
  await at(db, DAY1);
  await saveWeek(db, ANNA, { days: weekOf("hard"), program_key: "sprint_block", plan_kind: "week" });
  await saveWeek(db, ANNA, { days: weekOf("hard"), program_key: "sprint_block", plan_kind: "week" }); // gemt igen
  await at(db, DAY2);
  await saveWeek(db, ANNA, { plan_kind: "rotation", rotation: { v: 1, passes: ["sprint_short", "rest"], rev: 1, anchor: { index: 0 } } });
  await saveWeek(db, ANNA, { rotation: { v: 1, passes: ["sprint_short", "rest"], rev: 2, anchor: { index: 1 } } }); // kun pladsen flyttede sig
  await at(db, DAY3);
  await clearWeek(db, ANNA);
  assert.deepEqual((await choiceStory(db, ANNA)).map((row) => [row.valid_from, row.kind, row.choice && [row.choice.plan_kind, row.choice.program_key, row.choice.passes]]), [
    ["12-28 04:10", "week", ["week", "sprint_block", null]],
    ["12-29 04:10", "week", ["rotation", "sprint_block", ["sprint_short", "rest"]]],
    ["12-30 04:10", "week", null],
  ]);
});

test("#2490 holdets uge hører til holdet, ikke til en rytter", async (t) => {
  const db = await world(t);
  await at(db, DAY1);
  await saveWeek(db, null, { days: weekOf("easy") });
  await at(db, DAY2);
  await saveWeek(db, null, { days: weekOf("hard") });
  await at(db, DAY3);
  await clearWeek(db, null);
  assert.deepEqual((await choiceStory(db, null)).map((row) => [row.valid_from, row.kind, row.choice?.days.sun.intensity ?? null]), [["12-28 04:10", "week", "easy"], ["12-29 04:10", "week", "hard"], ["12-30 04:10", "week", null]]);
  assert.deepEqual(await choiceStory(db, ANNA), []);
});

test("#2490 dagens valg: sat, ændret og fortrudt; oprydningen efter dagen er ikke at fortryde", async (t) => {
  const db = await world(t);
  await at(db, "2026-12-28T09:00:00Z");
  await chooseDay(db, ANNA, "2026-12-28", "rest");
  await chooseDay(db, ANNA, "2026-12-29", "sprint_short");
  await chooseDay(db, ANNA, "2026-12-29", "endurance_easy");
  await clearDays(db, ["2026-12-29"]);
  await at(db, "2026-12-28T22:59:00Z"); // 23.59 dansk tid: dagen er ikke gået
  await clearDays(db, ["2026-12-28"]);
  await chooseDay(db, ANNA, "2026-12-28", "rest");
  await at(db, "2026-12-28T23:01:00Z"); // 00.01 dansk tid: dagen er gået
  assert.deepEqual(await check(db), NO_GAPS, "gårsdagens valg ligger der stadig, men er ikke et hul");
  await clearDays(db, ["2026-12-28"]);
  assert.deepEqual((await choiceStory(db, ANNA)).map((row) => [row.kind, row.for_date, row.choice?.session ?? null]), [
    ["day", "2026-12-28", "rest"],
    ["day", "2026-12-29", "sprint_short"],
    ["day", "2026-12-29", "endurance_easy"],
    ["day", "2026-12-29", null],
    ["day", "2026-12-28", null],
    ["day", "2026-12-28", "rest"],
  ]);
  assert.deepEqual(await check(db), NO_GAPS, "en ryddet dato er heller ikke et hul");
});

test("#9173 dagens indsats er en del af dagens valg, så snart kolonnen findes", async (t) => {
  const db = await world(t);
  await at(db, "2026-12-28T09:00:00Z");
  await chooseDay(db, ANNA, "2026-12-28", "program");
  await db.exec("ALTER TABLE public.training_day_overrides ADD COLUMN IF NOT EXISTS effort text");
  assert.deepEqual(await check(db), NO_GAPS, "en ny, tom kolonne er ikke et nyt valg");
  for (const effort of ["easy", "hard"]) await db.query("UPDATE public.training_day_overrides SET effort = $1 WHERE rider_id = $2", [effort, ANNA]);
  assert.deepEqual((await choiceStory(db, ANNA)).map((row) => [row.choice.session, row.choice.effort]), [["program", null], ["program", "easy"], ["program", "hard"]]);
});

// ── Når noget går galt ───────────────────────────────────────────

test("#2490 fejler historikken, går hver gemning igennem, og den daglige kontrol retter hullet", async (t) => {
  const db = await world(t);
  await at(db, DAY1);
  await chooseFixed(db, [ANNA], "sprint", "hard");
  await saveWeek(db, BO, { days: weekOf("hard") });
  await saveWeek(db, null, { days: weekOf("easy") });
  await chooseDay(db, BO, "2026-12-31", "rest");
  await publish(db, [prognosis(ANNA, 60, DAY1), prognosis(BO, 70, DAY1)]);
  await createPotential(db, [potential(ANNA, 62, DAY1)]);

  await db.exec("ALTER TABLE public.training_choice_history RENAME TO a; ALTER TABLE public.rider_prognosis_history RENAME TO b; ALTER TABLE public.rider_potential_history RENAME TO c;");
  await at(db, DAY2);
  await chooseFixed(db, [ANNA], "climbing", "hard", { savedAt: "2026-12-29T09:00:00Z" });
  await clearWeek(db, BO);
  await clearWeek(db, null);
  await clearDays(db, ["2026-12-31"]);
  await publish(db, [prognosis(ANNA, 64, DAY2)]);
  await leaveTeam(db, HOME, [BO]);
  await updatePotential(db, potential(ANNA, 65, DAY2, { changed_at: DAY2 }));
  await db.exec("ALTER TABLE a RENAME TO training_choice_history; ALTER TABLE b RENAME TO rider_prognosis_history; ALTER TABLE c RENAME TO rider_potential_history;");
  assert.equal((await db.query("SELECT focus FROM public.training_plans WHERE rider_id = $1", [ANNA])).rows[0].focus, "climbing", "spillerens gemning står");
  assert.equal((await db.query("SELECT value FROM public.rider_prognosis_trend WHERE rider_id = $1", [ANNA])).rows[0].value, 64);

  await at(db, DAY3);
  assert.deepEqual(await check(db), { on: true, potential: 1, prognosis: 1, choices: 1, ended: 4 });
  assert.deepEqual((await choiceStory(db, ANNA)).map((row) => [row.valid_from, row.choice.focus, row.found]), [["12-28 04:10", "sprint", false], ["12-29 09:00", "climbing", true]]);
  assert.deepEqual((await choiceStory(db, BO)).filter((row) => row.choice === null).map((row) => [row.valid_from, row.kind, row.for_date, row.found]).sort((a, b) => a[1].localeCompare(b[1])),
    [["12-30 04:10", "day", "2026-12-31", true], ["12-30 04:10", "week", null, true]]);
  assert.deepEqual((await choiceStory(db, null)).at(-1), { valid_from: "12-30 04:10", season_number: null, kind: "week", for_date: null, choice: null, found: true });
  assert.deepEqual(values(await prognosisStory(db, ANNA)), [["12-28 04:10", 60], ["12-29 04:10", 64]]);
  assert.deepEqual(values(await prognosisStory(db, BO)), [["12-28 04:10", 70], ["12-30 04:10", null]]);
  assert.deepEqual(values(await potentialStory(db, ANNA)), [["12-28 04:10", 62], ["12-29 04:10", 65]]);
  assert.deepEqual(await check(db), NO_GAPS, "anden gang er der intet at rette");
});

test("#2490 en funden række lægges efter den seneste, også når den selv bærer en ældre dato", async (t) => {
  const db = await world(t);
  await at(db, DAY2);
  await chooseFixed(db, [ANNA], "sprint", "hard");
  await publish(db, [prognosis(ANNA, 60, DAY2)]);
  await createPotential(db, [potential(ANNA, 62, DAY2)]);
  await setHistory(db, "off");
  await chooseFixed(db, [ANNA], "climbing", "hard", { savedAt: DAY1 });
  await publish(db, [prognosis(ANNA, 64, DAY1)]);
  await updatePotential(db, potential(ANNA, 65, DAY1, { changed_at: DAY1 }));
  await at(db, DAY3);
  await setHistory(db, "on");
  assert.deepEqual(await check(db), NO_GAPS, "ellers ville hullet blive fundet igen hver dag");
  assert.equal((await choiceStory(db, ANNA)).at(-1)!.choice.focus, "climbing");
  assert.deepEqual([(await prognosisStory(db, ANNA)).at(-1)!.value, (await potentialStory(db, ANNA)).at(-1)!.value], [64, 65]);

  // Et ophør, der findes, lige efter at en gemning nåede at få en senere tid end kontrollens.
  await at(db, DAY4);
  await publish(db, [prognosis(BO, 70, DAY4)]);
  await setHistory(db, "off");
  await leaveTeam(db, HOME, [BO]);
  await at(db, DAY3);
  await setHistory(db, "on");
  assert.deepEqual((await prognosisStory(db, BO)).map((row) => row.value), [70, null]);
});

test("#2490 det, der ændrede sig, mens lageret var slukket, får sin egen dato, også når tallet er det samme", async (t) => {
  const db = await world(t);
  await at(db, DAY1);
  await createPotential(db, [potential(ANNA, 60, DAY1)]);
  await publish(db, [prognosis(ANNA, 60, DAY1)]);
  const missed = async (time: string, estimate: Row, forecast: Row) => {
    await setHistory(db, "off");
    await updatePotential(db, potential(ANNA, 60, time, estimate));
    await publish(db, [prognosis(ANNA, 60, time, forecast)]);
    await at(db, time);
    await setHistory(db, "on");
  };
  const types = { climber: 41 };
  await missed(DAY2, { method: "test-p2" }, { types });
  await missed(DAY3, { method: "test-p2" }, { types, learning: true });
  await missed(DAY4, { method: "test-p2", certainty: "sure", changed_at: DAY4 }, { types, learning: true, horizon: "year" });
  await missed(DAY5, { method: "test-p2", certainty: "sure", changed_at: DAY4 }, { types, learning: true, horizon: "year", model: "test-v2" });
  assert.deepEqual((await potentialStory(db, ANNA)).map((row) => [row.valid_from, row.certainty, row.method]), [
    ["12-28 04:10", "fair", "test-p1"], ["12-29 04:10", "fair", "test-p2"], ["12-31 04:10", "sure", "test-p2"]]);
  assert.deepEqual((await prognosisStory(db, ANNA)).map((row) => [row.valid_from, row.types.climber, row.learning, row.horizon, row.method]), [
    ["12-28 04:10", 48, false, "top", "test-v1"], ["12-29 04:10", 41, false, "top", "test-v1"], ["12-30 04:10", 41, true, "top", "test-v1"],
    ["12-31 04:10", 41, true, "year", "test-v1"], ["01-01 04:10", 41, true, "year", "test-v2"]]);
});

test("#2490 en funden række får aldrig en dato i fremtiden", async (t) => {
  const db = await world(t, { on: false });
  await createPotential(db, [potential(ANNA, 62, DAY4, { changed_at: DAY4 })]);
  await publish(db, [prognosis(ANNA, 60, DAY4)]);
  await chooseFixed(db, [ANNA], "sprint", "hard", { savedAt: DAY4 });
  await at(db, DAY2);
  await setHistory(db, "on");
  for (const story of [potentialStory, prognosisStory, choiceStory]) assert.deepEqual((await story(db, ANNA)).map((row) => row.valid_from), ["12-29 04:10"]);
});

test("#2490 et fast valg, der ikke fulgte med ind i den nye sæson, er ophørt", async (t) => {
  const db = await openHistoryPglite(t);
  await seedWorld(db, { active: 6 });
  await setHistory(db, "on");
  await at(db, "2026-12-20T10:00:00Z");
  await chooseFixed(db, [ANNA], "sprint", "hard", { season: S6 });
  await startSeason(db, S6, S7);
  await chooseFixed(db, [BO], "tempo", "easy");
  await at(db, DAY1);
  assert.deepEqual(await check(db), { on: true, potential: 0, prognosis: 0, choices: 0, ended: 1 });
  assert.deepEqual(choices(await choiceStory(db, ANNA)), [["12-20 10:00", { focus: "sprint", intensity: "hard" }], ["12-28 04:10", null]]);
});

test("#2490 en slettet rytter eller et nedlagt hold kan stadig slettes, og historikken fylder ikke mere af det", async (t) => {
  const db = await world(t);
  await at(db, DAY1);
  await chooseFixed(db, [ANNA, BO], "sprint", "hard");
  await saveWeek(db, ANNA, { days: weekOf("hard") });
  await chooseDay(db, ANNA, "2026-12-31", "rest");
  await publish(db, [prognosis(ANNA, 60, DAY1), prognosis(CARL, 60, DAY1, { team: AWAY })]);
  await saveWeek(db, null, { days: weekOf("easy") }, { team: AWAY });
  const before = await historyCounts(db);
  await db.query("DELETE FROM public.riders WHERE id = $1", [ANNA]);
  await db.query("DELETE FROM public.teams WHERE id = $1", [AWAY]);
  assert.deepEqual(await historyCounts(db), before);
  assert.deepEqual(await check(db), NO_GAPS);
});

// ── Træningen ─────────────────────────────────────────────────────

test("#2490 aftenens træning giver præcis det samme med og uden lageret og skriver intet i det", async (t) => {
  const { FREE, RACER, S7: season, TEAM } = training;
  const day = training.dateOf("2026-12-28", season, 1);
  async function evening(history: boolean) {
    const db = await openHistoryPglite(t, { history });
    const w = await training.createWorld(db);
    await db.exec("UPDATE public.seasons SET status = 'completed' WHERE number = 6; UPDATE public.seasons SET status = 'active' WHERE number = 7;");
    if (history) await setHistory(db, "on");
    await chooseFixed(db, [RACER], "sprint", "hard", { team: TEAM, season: season.id });
    await chooseFixed(db, [FREE], "endurance", "easy", { team: TEAM, season: season.id });
    await w.open(day);
    const saved = history ? await historyCounts(db) : null;
    await w.evening(day, new Date("2026-12-28T23:05:00Z"));
    assert.equal(await w.status(day), "complete");
    if (history) {
      assert.deepEqual(saved, { ...NOTHING, training_choice_history: 2 });
      assert.deepEqual(await historyCounts(db), saved);
    }
    return w.outcome() as Promise<Record<string, Row[]>>;
  }
  const without = await evening(false);
  assert.deepEqual(new Set(without.ticks.map((tick) => tick.intensity)), new Set(["hard", "easy"]), "valgene styrer træningen");
  assert.deepEqual(await evening(true), without);
});

// ── Adgang ───────────────────────────────────────────────────────

test("#2490 kun serveren kan læse, og ingen kan rette eller slette en gemt række", async (t) => {
  const db = await world(t);
  await at(db, DAY1);
  await chooseFixed(db, [ANNA], "sprint", "hard");
  await publish(db, [prognosis(ANNA, 60, DAY1)]);
  await createPotential(db, [potential(ANNA, 62, DAY1)]);
  for (const table of HISTORY_TABLES) {
    for (const role of ["anon", "authenticated"]) {
      const { rows } = await db.query(`SELECT bool_or(has_table_privilege($1, $2, privilege)) AS any
        FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS privilege`, [role, `public.${table}`]);
      assert.equal(rows[0].any, false, `${role} på ${table}`);
      await db.query(`SET ROLE ${role}`);
      await assert.rejects(db.query(`SELECT 1 FROM public.${table}`), /permission denied/);
      await db.query("RESET ROLE");
    }
    const { rows: ids } = await db.query(`SELECT bool_or(has_sequence_privilege(role, pg_get_serial_sequence($1, 'id'), privilege)) AS any
      FROM unnest(ARRAY['anon','authenticated','service_role']) AS role, unnest(ARRAY['USAGE','SELECT','UPDATE']) AS privilege`, [`public.${table}`]);
    assert.equal(ids[0].any, false, `nummerserien for ${table}`);
    await db.query("SET ROLE service_role");
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.${table}`)).rows[0].n, 1);
    await assert.rejects(db.query(`INSERT INTO public.${table}(team_id, rider_id, valid_from) VALUES ('${HOME}', '${ANNA}', now())`), /permission denied/);
    await db.query("RESET ROLE");
    // Heller ikke ejeren af tabellen: rækkerne er bevis.
    for (const sql of [`UPDATE public.${table} SET found = true`, `DELETE FROM public.${table}`, `TRUNCATE public.${table}`]) {
      await assert.rejects(db.query(sql), /kan ikke rettes eller slettes/);
    }
    const { rows } = await db.query("SELECT relrowsecurity AS rls FROM pg_class WHERE oid = $1::regclass", [`public.${table}`]);
    assert.equal(rows[0].rls, true);
  }
});

test("#2490 ingen spiller kan kalde funktionerne", async (t) => {
  const db = await world(t);
  const { rows } = await db.query(`SELECT p.proname AS name, p.prosecdef AS definer, has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
      has_function_privilege('authenticated', p.oid, 'EXECUTE') AS player, has_function_privilege('service_role', p.oid, 'EXECUTE') AS server
    FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE '%\\_2490' ORDER BY 1`);
  assert.ok(rows.length >= 5, `fandt ${rows.length} funktioner`);
  for (const row of rows) {
    assert.deepEqual([row.anon, row.player], [false, false], row.name);
    assert.equal(row.server, row.name === "check_rider_history_2490", `${row.name}: serveren kalder kun kontrollen`);
  }
});

test("#2490 skjulte tal kommer aldrig med", async (t) => {
  const db = await world(t);
  await at(db, DAY1);
  await publish(db, [prognosis(ANNA, 60, DAY1)]);
  await createPotential(db, [potential(ANNA, 62, DAY1)]);
  await at(db, DAY2);
  await publish(db, [prognosis(ANNA, 61, DAY2)]);
  await updatePotential(db, potential(ANNA, 64, DAY2));
  await setHistory(db, "off");
  await setHistory(db, "on");
  const columns = await db.query("SELECT table_name, column_name FROM information_schema.columns WHERE table_name = ANY($1)", [[...HISTORY_TABLES]]);
  for (const { column_name: column } of columns.rows) {
    assert.doesNotMatch(column, /uncertainty|knowledge|ceiling|hash|potentiale|cap|own_dates|career_dates/, column);
  }
  for (const table of HISTORY_TABLES) {
    const { rows } = await db.query(`SELECT COALESCE(string_agg(h::text, ' '), '') AS alt FROM public.${table} h`);
    for (const hidden of [String(HIDDEN.uncertainty), HIDDEN.knowledge_key, "h-6"]) assert.ok(!rows[0].alt.includes(hidden), `${hidden} i ${table}`);
    assert.doesNotMatch(rows[0].alt, /(^|[^0-9])97([^0-9]|$)/, `loftet i ${table}`);
  }
});

test("#2490 en spiller, der skriver uden om spillet, kan ikke fylde historikken", async (t) => {
  const db = await world(t);
  await at(db, DAY1);
  await chooseFixed(db, [ANNA], "sprint", "hard");
  await saveWeek(db, ANNA, { days: weekOf("hard") });
  await db.exec(`CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT '${MANAGER}'::uuid $$;
    GRANT USAGE ON SCHEMA public, auth TO authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public.training_plans, public.training_week_plans TO authenticated; GRANT SELECT ON public.teams TO authenticated;`);
  await db.query("SET ROLE authenticated");
  for (let i = 0; i < 20; i += 1) {
    await db.query("UPDATE public.training_plans SET focus = $1, updated_at = '2027-06-01' WHERE rider_id = $2", [`x${i}`.repeat(9000), ANNA]);
    await db.query("UPDATE public.training_week_plans SET days = $1 WHERE rider_id = $2", [JSON.stringify({ mon: "x".repeat(20_000 + i) }), ANNA]);
  }
  await db.query("RESET ROLE");
  assert.equal((await choiceStory(db, ANNA)).length, 2, "intet skrevet i øjeblikket");

  await at(db, DAY2);
  assert.deepEqual(await check(db), { on: true, potential: 0, prognosis: 0, choices: 2, ended: 0 });
  const found = (await choiceStory(db, ANNA)).filter((row) => row.found);
  assert.deepEqual(found.map((row) => row.choice), [{ too_big: true }, { too_big: true }]);
  assert.ok(found.every((row) => row.valid_from <= "12-29 04:10"), "en dato i fremtiden tages ikke for gode varer");
  const { rows } = await db.query("SELECT max(pg_column_size(h.*)) AS bytes FROM public.training_choice_history h");
  assert.ok(rows[0].bytes < 9_000);
});

// ── Migrationen ──────────────────────────────────────────────────

test("#2490 migrationen kan køres igen uden at røre kontakten eller rækkerne", async (t) => {
  const db = await world(t);
  await at(db, DAY1);
  await chooseFixed(db, [ANNA], "sprint", "hard");
  const before = await choiceStory(db, ANNA);
  await db.exec(await historyDdl());
  assert.equal((await db.query("SELECT value FROM public.app_config WHERE key = $1", [HISTORY_FLAG])).rows[0].value, "on");
  assert.deepEqual(await choiceStory(db, ANNA), before);
  await at(db, DAY2);
  await chooseFixed(db, [ANNA], "tempo", "easy");
  assert.equal((await choiceStory(db, ANNA)).length, 2, "triggerne står der stadig, og kun én gang");
});

test("#2490 migrationen seeder kontakten slukket", async (t) => {
  const db = await openHistoryPglite(t);
  assert.equal((await db.query("SELECT value FROM public.app_config WHERE key = $1", [HISTORY_FLAG])).rows[0].value, "off");
});
