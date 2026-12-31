// #8531: gradvis aldring. Planen (ren regning) og hele vejen paa den aegte databasekaede i PGlite.
// To samtidige forbindelser proeves i gradualAging8531.pg17.test.js.
import test from "node:test";
import assert from "node:assert/strict";
import {
  AGING_ABILITIES, agingDates, buildAgingPlan, runGradualAgingCron, runGradualAgingTick, saveAbilityPatchOnObserved, withAgingFalls,
} from "./gradualAging8531.ts";
import {
  MADE_UP_PERCENT_AGING, abilitiesOf, addAgingRider, agingTransport, changeSeason, openAgingPglite, setAging, trainDay,
} from "./__fixtures__/gradualAging8531World.js";
import { BUYER, RACER, S6, S7, TEAM, createWorld, dateOf, id } from "./__fixtures__/trainingRaceSlot9248World.js";
import { DEFAULT_VALUATION_MODEL_ID, loadValuationModelById } from "./riderValuationModelSelect.js";
import { refreshChangedRiderValues } from "./riderValueRefresh.js";
import { loadDevelopmentReceiptHistory } from "./riderDevelopmentReceipt.js";
import { loadEmptyPoolFilter } from "./emptyPoolPolicy.js";

const DATES = agingDates({ seasonNumber: 7, seasonStartDate: "2026-12-27" });
const CHANGE = new Date("2026-12-26T16:00:00Z");
/** Kl. `time` dansk tid natten efter `date` (vintertid). */
const nightAfter = (date, time = "00:05") => {
  const next = new Date(Date.parse(`${date}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return new Date(`${next}T${time}:00+01:00`);
};
const rows = async (db, text, values) => (await db.query(text, values)).rows;
const levels = (row) => Object.fromEntries(AGING_ABILITIES.map((key) => [key, row[key]]));
const minus = (before, after) => Object.fromEntries(AGING_ABILITIES.map((key) => [key, before[key] - after[key]]));

test("#8531 dates: every race date of season 7 except the last, so the plan is empty before the next change", () => {
  assert.equal(DATES.length, 26);
  assert.equal(DATES[0], "2026-12-28");
  assert.equal(DATES.at(-1), "2027-01-22");
  assert.throws(() => agingDates({ seasonNumber: 7, seasonStartDate: "2026-12-26" }), "a start date that is not a Sunday must stop the change");
});

test("#8531 plan: exactly the same decline, one point at a time, evenly and the same every time", () => {
  const perDate = new Map(DATES.map((date) => [date, 0]));
  for (let n = 0; n < 400; n += 1) {
    const before = Object.fromEntries(AGING_ABILITIES.map((key, i) => [key, 40 + i]));
    const after = Object.fromEntries(AGING_ABILITIES.map((key, i) => [key, 40 + i - ((n + i * 3) % 7)]));
    const args = { riderId: `rider-${n}`, seasonNumber: 7, before, after, dates: DATES, addsWear: true };
    const plan = buildAgingPlan(args);
    assert.deepEqual(plan, buildAgingPlan(args), "repeatable");
    const sums = Object.fromEntries(AGING_ABILITIES.map((key) => [key, 0]));
    for (const point of plan) {
      sums[point.ability] += 1;
      assert.ok(DATES.includes(point.due_date));
      perDate.set(point.due_date, perDate.get(point.due_date) + 1);
    }
    assert.deepEqual(sums, minus(before, after));
    // Even over the season for the rider: no date holds more than one point above the average.
    const own = DATES.map((date) => plan.filter((point) => point.due_date === date).length);
    assert.ok(Math.max(...own) - Math.min(...own) <= 1, `rider ${n}: ${own}`);
  }
  const counts = [...perDate.values()];
  const mean = counts.reduce((a, b) => a + b, 0) / counts.length;
  assert.ok(counts.every((count) => Math.abs(count - mean) < mean * 0.15), `riders fall on different dates: ${counts}`);
});

test("#8531 plan: teamwork and leadership are never planned (#9681), and no decline gives no plan", () => {
  const before = { climbing: 60, teamwork: 60, leadership: 60 };
  const plan = (after) => buildAgingPlan({ riderId: "r", seasonNumber: 7, before, after, dates: DATES, addsWear: false });
  assert.deepEqual(plan({ climbing: 60, teamwork: 55, leadership: 55 }), []);
  assert.deepEqual(plan(before), []);
});

/** Hold, AI-hold, holdløse; alle aldre; alle typer; nogle evner nær gulvet. */
const TYPES = ["climber", "sprinter", "tt", "puncheur", "brostensrytter", "rouleur", "gc", "baroudeur"];
const AI = id(70);
async function peloton(db) {
  await db.query("INSERT INTO public.teams(id,name,is_ai,league_division_id) VALUES ($1,'Robots',true,10)", [AI]);
  const riders = [];
  for (let n = 0; n < 48; n += 1) {
    const rider = { id: id(1000 + n), teamId: [TEAM, BUYER, null, AI][n % 4], age: 19 + (n % 24), season: 7, type: TYPES[n % TYPES.length] };
    await addAgingRider(db, { ...rider, level: n % 11 === 0 ? (i) => i % 4 : 45 + n });
    riders.push(rider);
  }
  return riders;
}
const everyone = async (db) => new Map((await rows(db, "SELECT to_jsonb(a)-'generated_at' AS row FROM rider_derived_abilities a ORDER BY rider_id")).map(({ row }) => [row.rider_id, row]));
const wearOf = async (db) => new Map((await rows(db, "SELECT rider_id,wear FROM rider_wear")).map((row) => [row.rider_id, row.wear]));
const load = new Map(Array.from({ length: 48 }, (_, n) => [id(1000 + n), { raceDays: (n * 7) % 60, hardDays: n % 9 }]));

for (const [name, agingCfg] of [["steps", null], ["percent with wear", MADE_UP_PERCENT_AGING]]) {
  test(`#8531 a whole season (${name}): every rider loses exactly what he loses today, also after a sale`, async (t) => {
    const db = await openAgingPglite(t, { now: CHANGE.toISOString() });
    await createWorld(db, { riders: [] });
    const riders = await peloton(db);
    const supabase = agingTransport(db);
    const before = await everyone(db);

    // Today's change on the same riders, rolled back afterwards.
    await db.exec("BEGIN");
    await changeSeason(supabase, S7, { now: CHANGE, agingCfg, load });
    const today = await everyone(db), todayWear = await wearOf(db);
    const retiredToday = (await rows(db, "SELECT id FROM riders WHERE is_retired ORDER BY id")).map((r) => r.id);
    assert.equal((await rows(db, "SELECT count(*)::int AS n FROM rider_aging_plan"))[0].n, 0);
    await db.exec("ROLLBACK");
    assert.deepEqual(await everyone(db), before);

    await setAging(db, "on");
    await changeSeason(supabase, S7, { now: CHANGE, agingCfg, load });
    const retired = (await rows(db, "SELECT id FROM riders WHERE is_retired ORDER BY id")).map((r) => r.id);
    assert.deepEqual(retired, retiredToday, "the same riders retire");
    const atStart = await everyone(db);
    const immediate = new Set(retired);
    // Owner 23/12: every rider ages the same way, also on AI teams.
    const planned = new Set((await rows(db, "SELECT DISTINCT rider_id FROM rider_aging_plan")).map((r) => r.rider_id));
    assert.ok(riders.filter((r) => r.teamId === AI && planned.has(r.id)).length >= 3, "AI riders have a plan too");
    for (const [rider, row] of atStart) {
      assert.deepEqual(levels(row), levels((immediate.has(rider) ? today : before).get(rider)), rider);
      assert.deepEqual(row.ability_caps, today.get(rider).ability_caps, "caps move at the change as today");
    }
    // Nothing written at the change says what is coming.
    for (const { rider_id, abilities } of await rows(db, "SELECT rider_id,abilities FROM rider_derived_ability_history WHERE source='season_transition'")) {
      assert.deepEqual(levels(abilities), levels(atStart.get(rider_id)));
    }

    let drops = 0;
    for (const [i, date] of DATES.entries()) {
      // Sold, released and signed on the way: the plan follows the rider.
      if (i === 5) await db.query("UPDATE riders SET team_id=$1 WHERE team_id=$2", [BUYER, TEAM]);
      if (i === 12) await db.query("UPDATE riders SET team_id=NULL WHERE id=$1", [id(1000 + 17)]);
      if (i === 16) await db.query("UPDATE riders SET team_id=$1 WHERE id=$2", [AI, id(1000 + 21)]);
      const previous = await everyone(db);
      // 06:05: a date whose training never settled does not hold the decline back.
      const { points, blocked } = await runGradualAgingTick({ supabase, now: nightAfter(date, "06:05") });
      assert.equal(blocked, null);
      drops += points;
      for (const [rider, row] of await everyone(db)) {
        for (const key of AGING_ABILITIES) assert.ok(previous.get(rider)[key] - row[key] <= 1, "one whole point at a time");
      }
    }
    assert.ok(drops > 50, `the test must have something to prove: ${drops}`);
    assert.equal((await rows(db, "SELECT count(*)::int AS n FROM rider_aging_plan WHERE applied_at IS NULL"))[0].n, 0, "empty before the last race day");
    const end = await everyone(db);
    for (const [rider, row] of end) assert.deepEqual(row, today.get(rider), `${rider}: the same row as today`);

    // Wear: the same points, except the two abilities that never fell in the first place (#9681).
    const wear = await wearOf(db);
    for (const { id: rider } of riders.filter((r) => !immediate.has(r.id))) {
      const expected = Object.fromEntries(Object.entries(todayWear.get(rider) ?? {}).filter(([key]) => AGING_ABILITIES.includes(key)));
      assert.deepEqual(wear.get(rider) ?? {}, expected, rider);
    }
    // The receipts add up to the whole decline.
    const receipts = await rows(db, "SELECT rider_id,changes FROM rider_aging_falls");
    const fallen = receipts.flatMap((r) => r.changes).reduce((sum, c) => sum + c.from - c.to, 0);
    const lost = riders.filter((r) => !immediate.has(r.id)).reduce((sum, r) => sum + Object.values(minus(before.get(r.id), end.get(r.id))).reduce((a, b) => a + b, 0), 0);
    assert.equal(fallen, lost);
  });
}

async function oneRider(t, { points = 6, on = "on" } = {}) {
  const db = await openAgingPglite(t, { now: "2026-12-28T18:00:00Z" });
  const w = await createWorld(db, { riders: [RACER] });
  await db.query("UPDATE seasons SET status='active' WHERE id=$1", [S7.id]);
  await setAging(db, on);
  for (let n = 1; n <= points; n += 1) {
    await db.query("INSERT INTO rider_aging_plan(rider_id,season_id,season_number,ability,point_no,due_date,adds_wear) VALUES ($1,$2,7,'climbing',$3,$4,true)", [RACER, S7.id, n, DATES[n - 1]]);
  }
  return { db, w, supabase: agingTransport(db) };
}
const climbing = async (db) => (await abilitiesOf(db, RACER)).climbing;

test("#8531 daily decline: once per date, missed dates are caught up, never below 0, never before the date is over", async (t) => {
  const { db, supabase } = await oneRider(t);
  const tick = (now) => runGradualAgingTick({ supabase, now });
  assert.equal((await tick(new Date("2026-12-28T22:59:00Z"))).points, 0, "23:59 on the date itself");
  assert.equal((await tick(nightAfter(DATES[0], "06:05"))).points, 1);
  assert.equal((await tick(nightAfter(DATES[0], "06:10"))).points, 0, "the same date twice");
  assert.equal(await climbing(db), 49);
  assert.equal((await tick(nightAfter(DATES[3], "06:05"))).points, 3, "three missed nights at once");
  assert.equal(await climbing(db), 46);
  await db.query("UPDATE rider_derived_abilities SET climbing=1 WHERE rider_id=$1", [RACER]);
  assert.equal((await tick(nightAfter(DATES[5], "06:05"))).points, 2);
  assert.equal(await climbing(db), 0, "the floor of today's rule");
  const last = await rows(db, "SELECT fell FROM rider_aging_plan ORDER BY point_no DESC LIMIT 2");
  assert.deepEqual(last.map((r) => r.fell), [false, true]);
  assert.equal((await wearOf(db)).get(RACER).climbing, 5, "wear only for points that fell");
  await assert.rejects(db.query("SELECT apply_due_rider_aging('2026-12-28','2026-12-28T12:00:00Z')"), /only after the date has ended/);
});

// Owner 22/12: the value moves only in Sunday's value run, the salary only when a contract is signed.
test("#8531 a season of daily declines never moves value or salary; Sunday's value run does", async (t) => {
  const { db, supabase } = await oneRider(t, { points: 20 });
  await db.exec(`ALTER TABLE riders ADD COLUMN IF NOT EXISTS valuation_type text, ADD COLUMN IF NOT EXISTS archetype_draw jsonb,
    ADD COLUMN IF NOT EXISTS best_role text, ADD COLUMN IF NOT EXISTS best_role_rating integer`);
  const refresh = () => refreshChangedRiderValues(supabase, { seasonNumber: 7, model: loadValuationModelById(DEFAULT_VALUATION_MODEL_ID) });
  await db.query("UPDATE riders SET valuation_type='climber',salary=1234,contract_length=2,contract_end_season=8");
  await refresh();
  const tables = (await rows(db, "SELECT table_name AS name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY 1")).map((r) => r.name);
  const everything = async () => new Map(await Promise.all(tables.map(async (name) => [name, (await rows(db, `SELECT to_jsonb(x)::text AS row FROM public."${name}" x ORDER BY 1`)).map((r) => r.row)])));
  const rider = async () => (await rows(db, "SELECT to_jsonb(r) AS row FROM riders r WHERE id=$1", [RACER]))[0].row;
  const before = await everything(), valued = await rider();
  assert.ok(valued.base_value > 0 && valued.current_production_value > 0, "the test must have a value to protect");

  for (const date of DATES) await runGradualAgingTick({ supabase, now: nightAfter(date, "06:05") });
  assert.equal(await climbing(db), 30);
  const after = await everything();
  assert.deepEqual(tables.filter((name) => JSON.stringify(after.get(name)) !== JSON.stringify(before.get(name))),
    ["rider_aging_falls", "rider_aging_plan", "rider_derived_abilities", "rider_wear"], "the only tables a daily decline writes");
  assert.deepEqual(await rider(), valued);

  await refresh();
  const sunday = await rider();
  assert.notEqual(sunday.base_value, valued.base_value, "Sunday's run follows the level of that day");
  assert.equal(sunday.salary, 1234, "a running contract is not touched");
});

test("#8531 daily decline waits for the date's training, but not past 06:00", async (t) => {
  const { db, supabase } = await oneRider(t);
  assert.equal((await runGradualAgingTick({ supabase, now: nightAfter(DATES[0]) })).points, 0);
  assert.equal((await runGradualAgingTick({ supabase, now: nightAfter(DATES[0], "05:55") })).points, 0);
  assert.equal((await runGradualAgingTick({ supabase, now: nightAfter(DATES[0], "06:00") })).points, 1);
  await db.query("UPDATE riders SET team_id=NULL WHERE id=$1", [RACER]);
  assert.equal((await runGradualAgingTick({ supabase, now: nightAfter(DATES[1]) })).points, 1, "a free agent has no training to wait for");
});

test("#8531 daily decline never lands between two stages of the same day", async (t) => {
  const { db, w, supabase } = await oneRider(t);
  const day = dateOf(DATES[1], S7, 6);
  const race = await w.addRace(21, day, [{ day: 6, at: "10:00" }, { day: 7, at: "14:00" }], { type: "stage_race" });
  const at = (time) => runGradualAgingTick({ supabase, now: day.at(time) }); // UTC
  assert.deepEqual(await at("09:55"), { points: 0, blocked: "stages" }, "less than ten minutes before the first stage");
  assert.equal((await at("11:00")).blocked, "stages");
  await db.query("UPDATE races SET stages_completed=1 WHERE id=$1", [race]);
  assert.equal((await at("12:00")).blocked, "stages", "between the two stages");
  assert.equal(await climbing(db), 50);
  await db.query("UPDATE races SET stages_completed=2,status='completed' WHERE id=$1", [race]);
  assert.deepEqual(await at("16:00"), { points: 1, blocked: null }, "caught up after the last stage");
  assert.equal(await climbing(db), 49);
});

// 29/12: closed youth groups keep their calendar, but a race in a group without teams is never run.
const EMPTY = { u23: 21, junior: 30, senior: 40 };
/** En etape, der aldrig er koert, i en bestemt gruppe (null = loeb uden gruppe). */
async function unrunRace(db, w, n, date, group, { at = "14:00", squad = "senior" } = {}) {
  const race = await w.addRace(n, dateOf(date, S7, 1 + DATES.indexOf(date) * 5), [{ day: 1 + DATES.indexOf(date) * 5, at }]);
  if (group) await db.query("INSERT INTO league_divisions(id,tier,pool_index,label,squad) VALUES ($1,1,$1,'Test',$2) ON CONFLICT DO NOTHING", [group, squad]);
  await db.query("UPDATE races SET league_division_id=$2,squad=$3 WHERE id=$1", [race, group, squad]);
  return race;
}

test("#8531 daily decline: a race in a group without teams holds nothing back, on the closed date and today", async (t) => {
  const { db, w, supabase } = await oneRider(t);
  await unrunRace(db, w, 21, DATES[0], EMPTY.u23, { squad: "u23" });
  await unrunRace(db, w, 22, DATES[0], EMPTY.junior, { squad: "junior" });
  await unrunRace(db, w, 23, DATES[0], EMPTY.senior);
  assert.deepEqual(await runGradualAgingTick({ supabase, now: nightAfter(DATES[0], "06:05") }), { points: 1, blocked: null });
  assert.equal(await climbing(db), 49);
  // Today's race in an empty group is due from the morning, but the day starts with the teams' own first stage.
  await unrunRace(db, w, 24, DATES[2], EMPTY.u23, { squad: "u23", at: "07:00" });
  await w.addRace(25, dateOf(DATES[2], S7, 11), [{ day: 11, at: "14:00" }]);
  const today = (at) => runGradualAgingTick({ supabase, now: dateOf(DATES[2], S7).at(at) });
  assert.deepEqual(await today("12:00"), { points: 1, blocked: null });
  assert.equal(await climbing(db), 48);
  await openPoint(db, RACER, { ability: "endurance", due: DATES[1] });
  assert.deepEqual(await today("14:05"), { points: 0, blocked: "stages" }, "the teams' own race has started");
});

test("#8531 daily decline: a real race that hangs or was never run still holds it back, also next to empty groups", async (t) => {
  const { db, w, supabase } = await oneRider(t);
  const night = () => runGradualAgingTick({ supabase, now: nightAfter(DATES[0], "06:05") });
  await unrunRace(db, w, 21, DATES[0], EMPTY.u23, { squad: "u23" });
  const real = await w.addRace(22, dateOf(DATES[0], S7, 1), [{ day: 1, at: "10:00" }, { day: 2, at: "14:00" }], { type: "stage_race" });
  assert.deepEqual(await night(), { points: 0, blocked: "stages" }, "never run");
  await db.query("UPDATE races SET stages_completed=1,status='active' WHERE id=$1", [real]);
  assert.deepEqual(await night(), { points: 0, blocked: "stages" }, "stuck between its two stages");
  await db.query("UPDATE races SET league_division_id=NULL WHERE id=$1", [real]);
  assert.deepEqual(await night(), { points: 0, blocked: "stages" }, "a race without a group is never an empty group");
  assert.equal(await climbing(db), 50);
  await db.query("UPDATE races SET stages_completed=2,status='completed' WHERE id=$1", [real]);
  assert.deepEqual(await night(), { points: 1, blocked: null });
});

for (const [squad, column] of [["senior", "league_division_id"], ["u23", "u23_league_division_id"], ["junior", "junior_league_division_id"]]) {
  test(`#8531 daily decline: a team that enters an empty ${squad} group makes its race count from that moment`, async (t) => {
    const { db, w, supabase } = await oneRider(t);
    const night = (date) => runGradualAgingTick({ supabase, now: nightAfter(date, "06:05") });
    const race = await unrunRace(db, w, 21, DATES[0], EMPTY[squad], { squad });
    await db.query(`UPDATE teams SET ${column}=$1 WHERE id=$2`, [EMPTY[squad], BUYER]);
    assert.deepEqual(await night(DATES[0]), { points: 0, blocked: "stages" }, "the scheduler will run it now, so the decline waits");
    await db.query("UPDATE races SET stages_completed=1,status='completed' WHERE id=$1", [race]);
    assert.deepEqual(await night(DATES[0]), { points: 1, blocked: null });
    // The last team leaves again: the group's next race is never run.
    await db.query(`UPDATE teams SET ${column}=NULL WHERE id=$1`, [BUYER]);
    await unrunRace(db, w, 22, DATES[1], EMPTY[squad], { squad });
    assert.deepEqual(await night(DATES[1]), { points: 1, blocked: null });
  });
}

test("#8531 daily decline: two dates at once after a blocked night, one receipt and never a point twice", async (t) => {
  const { db, w, supabase } = await oneRider(t);
  await openPoint(db, RACER, { ability: "endurance", due: DATES[1] });
  const hanging = await w.addRace(21, dateOf(DATES[0], S7, 1), [{ day: 1, at: "14:00" }]);
  await unrunRace(db, w, 22, DATES[0], EMPTY.junior, { squad: "junior" });
  await unrunRace(db, w, 23, DATES[1], EMPTY.junior, { squad: "junior" });
  assert.equal((await runGradualAgingTick({ supabase, now: nightAfter(DATES[0], "06:05") })).blocked, "stages");
  await db.query("UPDATE races SET stages_completed=1,status='completed' WHERE id=$1", [hanging]);
  const night = nightAfter(DATES[1], "06:05");
  assert.deepEqual(await runGradualAgingTick({ supabase, now: night }), { points: 3, blocked: null });
  assert.deepEqual(await runGradualAgingTick({ supabase, now: night }), { points: 0, blocked: null });
  const now = await abilitiesOf(db, RACER);
  assert.deepEqual([now.climbing, now.endurance], [48, 49]);
  assert.deepEqual(await rows(db, "SELECT fall_date::text,changes FROM rider_aging_falls"), [{ fall_date: DATES[1], changes: [
    { ability: "climbing", from: 50, to: 48 }, { ability: "endurance", from: 50, to: 49 }] }]);
  assert.equal((await rows(db, "SELECT count(*)::int AS n FROM rider_aging_plan WHERE applied_at IS NULL"))[0].n, 4, "later dates are untouched");
});

test("#8531 daily decline: the database and the race scheduler agree on which groups are without teams", async (t) => {
  const { db, w, supabase } = await oneRider(t, { points: 0 });
  await openPoint(db, RACER);
  const race = await unrunRace(db, w, 21, DATES[0], EMPTY.u23, { squad: "u23" });
  const morning = await unrunRace(db, w, 22, DATES[1], EMPTY.u23, { squad: "u23", at: "07:00" });
  await db.query("UPDATE races SET stages_completed=1,status='completed' WHERE id=$1", [morning]);
  await unrunRace(db, w, 23, DATES[1], null, { at: "19:00" });
  const check = async (label, group) => {
    await db.query("UPDATE races SET league_division_id=$2 WHERE id=$1", [race, group]);
    const { inEmptyPool } = await loadEmptyPoolFilter({ supabase });
    const empty = inEmptyPool({ league_division_id: group });
    const blocked = async (at) => (await rows(db, "SELECT apply_due_rider_aging($1,$2) AS result", [DATES[0], at.toISOString()]))[0].result.blocked === "stages";
    await db.exec("BEGIN");
    assert.equal(await blocked(nightAfter(DATES[0], "06:05")), !empty, `${label}, on the closed date`);
    await db.exec("ROLLBACK; BEGIN");
    // The rule stands twice: has today's racing begun? Only the group's morning race can say so.
    await db.query("UPDATE races SET stages_completed=1,status='completed' WHERE id=$1", [race]);
    await db.query("UPDATE races SET league_division_id=$2 WHERE id=$1", [morning, group]);
    assert.equal(await blocked(dateOf(DATES[1], S7).at("12:00")), !empty, `${label}, today`);
    await db.exec("ROLLBACK");
    return empty;
  };
  await db.query("INSERT INTO league_divisions(id,tier,pool_index,label) VALUES (16,1,16,'Test'),(26,1,26,'Test')");
  await db.query("UPDATE teams SET u23_league_division_id=16,junior_league_division_id=26 WHERE id=$1", [BUYER]);
  const seen = [];
  for (const [label, group] of [["senior", 10], ["u23", 16], ["junior", 26], ["empty", 21], ["no group", null]]) seen.push(await check(label, group));
  assert.deepEqual(seen, [false, false, false, true, false]);
  // Every kind of team counts: a group with only computer teams is still raced.
  for (const kind of ["is_ai", "is_bank", "is_frozen"]) {
    await db.query(`UPDATE teams SET ${kind}=true,u23_league_division_id=21 WHERE id=$1`, [BUYER]);
    assert.equal(await check(`only a team with ${kind}`, 21), false);
    await db.query(`UPDATE teams SET ${kind}=false,u23_league_division_id=16 WHERE id=$1`, [BUYER]);
  }
  await db.query("UPDATE teams SET league_division_id=NULL,u23_league_division_id=NULL,junior_league_division_id=NULL");
  assert.equal(await check("nobody has a group", 10), true);
  await db.exec("ALTER TABLE riders DISABLE TRIGGER ALL; UPDATE riders SET team_id=NULL; SET session_replication_role=replica; DELETE FROM teams; SET session_replication_role=DEFAULT");
  assert.equal(await check("no teams at all: the filter is off", 21), false);
});

test("#8531 the next change: what is left falls first, and a change with an unfinished plan is refused", async (t) => {
  const { db, supabase } = await oneRider(t);
  const S8 = { id: id(90), number: 8 };
  await db.query("UPDATE riders SET birthdate='2008-05-05' WHERE id=$1", [RACER]); // no decline of his own in season 8
  await db.query("INSERT INTO seasons(id,number,status,start_date,end_date) VALUES ($1,8,'upcoming','2027-01-24','2027-02-20')", [S8.id]);
  await assert.rejects(db.query("SELECT apply_rider_development_gradual($1,$2,8,'{}','{}','{}','[]')", [RACER, S8.id]), /Earlier season aging plan is not finished/);
  await setAging(db, "off"); // switched off mid-season: the rest still falls, at the change
  assert.deepEqual(await runGradualAgingTick({ supabase, now: nightAfter(DATES[9], "06:05") }), { points: 0, blocked: "off" });
  await changeSeason(supabase, S8, { now: new Date("2027-01-23T16:00:00Z") });
  assert.equal(await climbing(db), 44);
  assert.equal((await rows(db, "SELECT count(*)::int AS n FROM rider_aging_plan WHERE applied_at IS NULL"))[0].n, 0);
  const [log] = await rows(db, "SELECT abilities FROM rider_development_log WHERE season_id=$1", [S8.id]);
  assert.equal(log.abilities.climbing, 44, "the new aging starts from the real level");
});

test("#8531 an interrupted change is resumed: no rider twice, nobody forgotten, the new plan is left alone", async (t) => {
  const db = await openAgingPglite(t, { now: CHANGE.toISOString() });
  await createWorld(db, { riders: [] });
  for (let n = 0; n < 40; n += 1) await addAgingRider(db, { id: id(1000 + n), teamId: TEAM, age: 34, season: 7 });
  await setAging(db, "on");
  let calls = 0;
  const failing = agingTransport(db, { beforeRpc: (name) => { if (name.startsWith("apply_rider_development") && ++calls > 30) throw new Error("connection lost"); } });
  await assert.rejects(changeSeason(failing, S7, { now: CHANGE }), /connection lost/);
  const plans = () => rows(db, "SELECT rider_id,count(*)::int AS n,count(applied_at)::int AS applied FROM rider_aging_plan GROUP BY 1 ORDER BY 1");
  const half = await plans();
  assert.ok(half.length > 0 && half.length < 40, `${half.length}`);
  await changeSeason(agingTransport(db), S7, { now: CHANGE });
  const all = await plans();
  assert.equal(all.length, 40);
  assert.ok(all.every((row) => row.applied === 0));
  for (const row of half) assert.deepEqual(all.find((r) => r.rider_id === row.rider_id), row);
});

test("#8531 switched off: the change and the training call the database exactly as before", async (t) => {
  const { db, w, supabase } = await oneRider(t, { points: 0, on: "off" });
  await db.query("UPDATE riders SET birthdate='1970-01-01' WHERE id=$1", [RACER]);
  const seen = [];
  const watching = agingTransport(db, { beforeRpc: (name, args) => { seen.push([name, args]); } });
  await changeSeason(watching, S7, { now: CHANGE, agingCfg: MADE_UP_PERCENT_AGING });
  assert.deepEqual(seen.map(([name]) => name), ["apply_rider_development"]);
  assert.ok(!("p_plan" in seen[0][1]) && "climbing" in seen[0][1].p_ability_patch);
  const day = dateOf(DATES[0], S7, 1);
  await w.open(day);
  await trainDay({ db, date: day, gameDay: 1, now: day.at("18:00"), teamId: TEAM, riders: [RACER], beforeSave: null });
  assert.deepEqual(await runGradualAgingTick({ supabase, now: nightAfter(DATES[0], "06:05") }), { points: 0, blocked: "off" });
  assert.equal((await rows(db, "SELECT count(*)::int AS n FROM rider_aging_plan"))[0].n, 0);
});

test("#8531 before the migration: off works as today, on stops the change before anything is written", async (t) => {
  const db = await openAgingPglite(t, { now: CHANGE.toISOString(), aging: false });
  await createWorld(db, { riders: [] });
  await addAgingRider(db, { id: id(1000), teamId: TEAM, age: 34, season: 7 });
  await changeSeason(agingTransport(db), S7, { now: CHANGE });
  assert.equal((await rows(db, "SELECT count(*)::int AS n FROM rider_development_log"))[0].n, 1);
  assert.deepEqual(await withAgingFalls(agingTransport(db), id(1000), []), []);
  await db.query("DELETE FROM rider_development_log");
  await db.query("INSERT INTO app_config(key,value) VALUES ('gradual_aging_8531','\"on\"')");
  await assert.rejects(changeSeason(agingTransport(db), S7, { now: CHANGE }), /rider_aging_plan/);
  assert.equal((await rows(db, "SELECT count(*)::int AS n FROM rider_development_log"))[0].n, 0);
});

/** Hele datoens traening med et fald paa et valgt tidspunkt. Hver evne staar lige foer et nyt point. */
async function trainAroundFall(t, { fallBeforeSaveOf = null, fallFirst = false, aging = "on" } = {}) {
  const { db, w, supabase } = await oneRider(t, { on: aging });
  const day = dateOf(DATES[0], S7, 1);
  await w.open(day);
  await db.query(`UPDATE rider_derived_abilities SET ability_progress='{"tempo":0.9999,"endurance":0.9999,"flat":0.9999,"climbing":0.9999}',
    ability_caps='{"tempo":99,"endurance":99,"flat":99,"climbing":99}' WHERE rider_id=$1`, [RACER]);
  const fall = () => runGradualAgingTick({ supabase, now: nightAfter(DATES[0], "06:05") });
  if (fallFirst) await fall();
  let fallen = false;
  for (const gameDay of day.gameDays) {
    await trainDay({ db, date: day, gameDay, now: nightAfter(DATES[0], "06:05"), teamId: TEAM, riders: [RACER],
      beforeSave: async () => { if (gameDay === fallBeforeSaveOf && !fallen) { fallen = true; await fall(); } } });
  }
  if (!fallen && !fallFirst) await fall();
  return { row: await abilitiesOf(db, RACER), db, supabase };
}

test("#8531 training and decline: no point is lost and no gain is lost, whichever comes first", async (t) => {
  const after = (await trainAroundFall(t)).row;
  assert.equal(after.climbing, 50, "one gained and one lost");
  for (const option of [{ fallFirst: true }, { fallBeforeSaveOf: 1 }, { fallBeforeSaveOf: 3 }]) {
    const { row } = await trainAroundFall(t, option);
    // The level the training reads differs by one point, so the progress bar may differ; the points may not.
    assert.deepEqual(levels(row), levels(after), JSON.stringify(option));
  }
});

test("#8531 Train now: a decline during the press is read again, and every race day is saved once", async (t) => {
  const { db, w, supabase } = await oneRider(t);
  const day = dateOf(DATES[1], S7, 6);
  await w.open(day);
  await db.query(`UPDATE rider_derived_abilities SET ability_progress='{"climbing":0.9999}', ability_caps='{"climbing":99}' WHERE rider_id=$1`, [RACER]);
  // The decline of the day before lands while the press is saving its race days.
  const query = db.query;
  let saves = 0;
  const original = w.supabase.rpc;
  w.supabase.rpc = async (name, args) => {
    if (/commit_training_date/.test(name) && ++saves === 2) await runGradualAgingTick({ supabase, now: day.at("07:00") });
    return original.call(w.supabase, name, args);
  };
  await w.press(day, day.at("07:00"));
  assert.equal(db.query, query);
  assert.ok(saves > 5, `one refused save and one per race day: ${saves}`);
  assert.deepEqual(Object.keys(await w.ticks(RACER, S7)).map(Number), day.gameDays);
  assert.equal(await climbing(db), 50, "one gained and one lost");
});

test("#8531 teams without race days: the old save adds the gain to the real level", async (t) => {
  const { db, supabase } = await oneRider(t);
  const observed = await abilitiesOf(db, RACER);
  await runGradualAgingTick({ supabase, now: nightAfter(DATES[0], "06:05") });
  await saveAbilityPatchOnObserved(supabase, { riderId: RACER, patch: { climbing: 51, endurance: 51 }, observed });
  const row = await abilitiesOf(db, RACER);
  assert.equal(row.climbing, 50);
  assert.equal(row.endurance, 51);
});

test("#8531 the rider page shows what has happened and nothing about what is coming", async (t) => {
  const { db, supabase } = await oneRider(t);
  assert.deepEqual(await withAgingFalls(supabase, RACER, [{ snapshot_date: "2026-12-01", source: "daily", abilities: {} }]),
    [{ snapshot_date: "2026-12-01", source: "daily", abilities: {} }], "nothing has fallen yet");
  await runGradualAgingTick({ supabase, now: nightAfter(DATES[1], "06:05") });
  const history = await withAgingFalls(supabase, RACER, [{ snapshot_date: DATES[1], source: "daily", season_number: 7, abilities: { climbing: 50 } }]);
  assert.equal(history.length, 1);
  assert.deepEqual(history[0].falls, [{ ability: "climbing", from: 50, to: 48, season: 7 }]);
  assert.equal(history[0].abilities.climbing, 48);
  assert.equal(history[0].source, "daily");
  const text = JSON.stringify(history);
  for (const later of DATES.slice(2)) assert.ok(!text.includes(later), `no future date: ${later}`);
  assert.doesNotMatch(text, /due_date|point_no|adds_wear/);
  for (const role of ["anon", "authenticated"]) {
    for (const table of ["rider_aging_plan", "rider_aging_falls"]) {
      assert.equal((await rows(db, "SELECT has_table_privilege($1,$2,'SELECT') AS ok", [role, table]))[0].ok, false);
    }
  }
});

test("#8531 the rider page: training saved after the fall is the date's level, training saved before it is not", async (t) => {
  const page = async ({ db, supabase }) => {
    const [row] = (await withAgingFalls(supabase, RACER, await loadDevelopmentReceiptHistory(supabase, RACER)))
      .filter((entry) => entry.snapshot_date === DATES[0]);
    assert.equal(row.abilities.climbing, (await abilitiesOf(db, RACER)).climbing, "the page shows the rider's real level");
    return row;
  };
  const late = await page(await trainAroundFall(t, { fallFirst: true }));
  assert.equal(late.abilities.climbing, 50, "fell to 49, then late training won the point back");
  assert.deepEqual(late.falls, [{ ability: "climbing", from: 50, to: 49, season: 7 }], "the fall is still shown");
  const early = await page(await trainAroundFall(t));
  assert.equal(early.abilities.climbing, 50, "rose to 51, then fell");
  assert.deepEqual(early.falls, [{ ability: "climbing", from: 51, to: 50, season: 7 }]);
});

test("#8531 a sale during the season keeps the plan; season 6 data is untouched by the daily run", async (t) => {
  const { db, supabase } = await oneRider(t);
  await db.query("UPDATE riders SET team_id=$1 WHERE id=$2", [BUYER, RACER]);
  await runGradualAgingTick({ supabase, now: nightAfter(DATES[0], "06:05") });
  assert.equal(await climbing(db), 49);
  assert.equal((await rows(db, "SELECT count(*)::int AS n FROM rider_aging_falls WHERE season_id=$1", [S6.id]))[0].n, 0);
});

const openPoint = (db, rider, { ability = "climbing", point = 1, due = DATES[0] } = {}) => db.query(
  "INSERT INTO rider_aging_plan(rider_id,season_id,season_number,ability,point_no,due_date,adds_wear) VALUES ($1,$2,7,$3,$4,$5,true)", [rider, S7.id, ability, point, due]);

test("#8531 a team's riders always fall in the same batch, whatever their ids are", async (t) => {
  const { db } = await oneRider(t, { points: 0 });
  // Ids alternate between two teams and free riders, so batches by rider id would split both teams.
  for (let n = 0; n < 30; n += 1) {
    await addAgingRider(db, { id: id(2000 + n), teamId: [TEAM, BUYER, null][n % 3], age: 33, season: 7 });
    await openPoint(db, id(2000 + n));
  }
  const seen = [];
  for (;;) {
    const [{ result }] = await rows(db, "SELECT apply_due_rider_aging($1,$2,4) AS result", [DATES[0], nightAfter(DATES[0], "06:05").toISOString()]);
    if (!result.riders) break;
    assert.equal(result.points, result.riders);
    const open = await rows(db, `SELECT COALESCE(r.team_id,r.id) AS team,count(*) FILTER (WHERE p.applied_at IS NULL)::int AS open,count(*)::int AS n
      FROM rider_aging_plan p JOIN riders r ON r.id=p.rider_id GROUP BY 1`);
    assert.ok(open.every((team) => team.open === 0 || team.open === team.n), "a team is either finished or untouched");
    seen.push(result.riders);
  }
  assert.equal(seen.reduce((sum, n) => sum + n, 0), 30);
  assert.deepEqual(seen.filter((n) => n > 4), [10, 10], "the limit is only passed by a single team that is larger than it");
});

/** Holdets fire ryttere traener, mens `falls` bidder falder lige foer hver sin gemning. */
async function trainTeamWhileFalling(t, { falls }) {
  const riders = [RACER, id(2001), id(2002), id(2003)];
  const db = await openAgingPglite(t, { now: CHANGE.toISOString() });
  const w = await createWorld(db, { riders });
  await db.query("UPDATE seasons SET status='active' WHERE id=$1", [S7.id]);
  await setAging(db, "on");
  await db.query(`UPDATE rider_derived_abilities SET ability_progress='{"endurance":0.9999}',ability_caps='{"endurance":99}'`);
  const day = dateOf(DATES[0], S7, 1);
  await w.open(day);
  let saves = 0;
  await trainDay({ db, date: day, gameDay: 1, now: nightAfter(DATES[0], "06:05"), teamId: TEAM, riders,
    beforeSave: async () => { await falls[saves]?.({ db, riders }); saves += 1; } });
  return { db, riders, saves };
}
const oneBatch = (db) => db.query("SELECT apply_due_rider_aging($1,$2,1)", [DATES[0], nightAfter(DATES[0], "06:05").toISOString()]);

test("#8531 four riders of one team fall while the team trains: the training is refused once, not once per rider", async (t) => {
  const batch = ({ db }) => oneBatch(db);
  const { db, riders, saves } = await trainTeamWhileFalling(t, { falls: [
    async ({ db: world, riders: team }) => { for (const rider of team) await openPoint(world, rider, { ability: "endurance" }); await oneBatch(world); }, batch, batch, batch] });
  assert.equal(saves, 2, "one refused save and one accepted");
  assert.equal((await rows(db, "SELECT count(*)::int AS n FROM rider_aging_falls"))[0].n, 4);
  for (const rider of riders) assert.equal((await abilitiesOf(db, rider)).endurance, 50, "one gained and one lost");
});

test("#8531 two declines in a row during the same training: both count and the gain is saved once", async (t) => {
  const fallFor = (index) => async ({ db, riders }) => { await openPoint(db, riders[index], { ability: "endurance" }); await oneBatch(db); };
  const { db, riders, saves } = await trainTeamWhileFalling(t, { falls: [fallFor(0), fallFor(1)] });
  assert.equal(saves, 3);
  assert.deepEqual(await Promise.all(riders.map(async (rider) => (await abilitiesOf(db, rider)).endurance)), [50, 50, 51, 51]);
});

test("#8531 points more than a day overdue raise one alarm, then one a day, and never say who or how much", async (t) => {
  const { db, w, supabase } = await oneRider(t, { points: 0 });
  let state = null;
  const watched = { rpc: supabase.rpc, from: (table) => (table !== "ops_alert_state" ? supabase.from(table) : {
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: state, error: null }) }) }),
    upsert: async (row) => { state = { ...state, ...row }; return { error: null }; },
  }) };
  const alarms = [];
  const run = (now) => runGradualAgingCron({ supabase: watched, now, captureException: (error, context) => alarms.push({ message: error.message, ...context }) });
  await openPoint(db, RACER);
  const day = dateOf(DATES[0], S7, 1);
  await w.addRace(21, day, [{ day: 1, at: "14:00" }]); // the stage is never run
  assert.deepEqual(await run(nightAfter(DATES[0], "06:05")), { points: 0, blocked: "stages", overdueSince: null });
  assert.equal(alarms.length, 0, "the first day is an ordinary wait");
  // Unfinished stages on the following dates keep the decline waiting.
  await w.addRace(22, dateOf(DATES[1], S7, 6), [{ day: 6, at: "14:00" }]);
  await w.addRace(23, dateOf(DATES[2], S7, 11), [{ day: 11, at: "14:00" }]);
  assert.equal((await run(nightAfter(DATES[1], "06:05"))).overdueSince, DATES[0]);
  await run(nightAfter(DATES[1], "06:10"));
  assert.equal(alarms.length, 1, "the same state is reported once");
  assert.deepEqual(alarms[0].extra, { overdueSince: DATES[0], blocked: "stages" });
  assert.ok(!JSON.stringify(alarms).includes(RACER));
  await run(new Date(nightAfter(DATES[1], "06:10").getTime() + 86_400_000));
  assert.equal(alarms.length, 2, "and again after a day");
  await db.query("UPDATE races SET stages_completed=1,status='completed'");
  const caughtUp = await run(nightAfter(DATES[3], "06:05"));
  assert.deepEqual(caughtUp, { points: 1, blocked: null, overdueSince: null });
  assert.equal(state.signature, "", "a new breach would raise a new alarm");
  await setAging(db, "off");
  assert.deepEqual(await run(nightAfter(DATES[4], "06:05")), { points: 0, blocked: "off", overdueSince: null });
});
