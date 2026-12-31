// #8931: en lukket ungdomsgruppe åbnes midt i sæsonen, på den ægte databasekæde (PGlite).
import test from "node:test";
import assert from "node:assert/strict";
import { openPglite, source } from "../lib/__fixtures__/trainingRaceSlot9248Schema.js";
import { S6, S7, client, id, migrate, models, team } from "../lib/__fixtures__/youthSeasonRun8931World.js";
import { VISIBLE_ABILITIES } from "../lib/abilityDerivation.js";
import { deriveForRiderIds } from "../lib/backfillCores.js";
import { buildOpening, countRaces, openGroup, parseArgs } from "./openYouthGroup8931.mjs";

const NOW = "2027-01-05T19:00:00Z", now = new Date(NOW);
const OPEN = 201, CLOSED = 205, LATER_CLOSED = 206;
const RACE = { ran: id(701), missed: id(702), tourBegun: id(703), next: id(704), last: id(705), other: id(706) };
const FILES = ["2026-09-15-5268-mental-abilities.sql", "2026-09-25-4620-youth-season-standings.sql", "2026-10-01-5944-youth-race-opt-out.sql",
  "2026-12-05-9205-race-cancelled-no-field.sql", "2026-12-06-9231-race-cancelled-missed-date.sql", "2026-12-28-8931-open-youth-group.sql"];
// Hold 1-20 er managere med plads, 21-24 computerhold med plads. 25-54 er computerhold uden plads:
// de første 22 kan starte, resten mangler alle syv juniorer. Hold 55 er en manager uden plads.
const READY = 46, TEAMS = 55;

async function world(t) {
  const db = await openPglite(t, { now: NOW });
  await migrate(db);
  await db.exec(`ALTER TABLE public.teams ADD COLUMN IF NOT EXISTS parked_at timestamptz, ADD COLUMN IF NOT EXISTS retired_at timestamptz,
      ADD COLUMN IF NOT EXISTS pending_removal_at timestamptz;
    ALTER TABLE public.riders ADD COLUMN IF NOT EXISTS generation_tag text, ADD COLUMN IF NOT EXISTS valuation_type text, ADD COLUMN IF NOT EXISTS archetype_draw jsonb;
    ALTER TABLE public.races ADD COLUMN IF NOT EXISTS prize_paid_at timestamptz;
    CREATE TABLE IF NOT EXISTS public.pending_rider_releases (id uuid PRIMARY KEY, rider_id uuid, status text);`);
  for (const file of FILES) await db.exec(await source(file));
  await db.exec(`TRUNCATE public.teams, public.riders, public.races, public.seasons, public.youth_season_runs CASCADE;
    INSERT INTO public.league_divisions(id,tier,pool_index,label,squad,retired_at) VALUES (100,1,90,'S','senior',NULL),
      (${OPEN},4,60,'J1','junior',NULL),(${CLOSED},4,64,'J5','junior','2026-12-26'),(${LATER_CLOSED},4,65,'J6','junior','2026-12-26');
    INSERT INTO public.seasons(id,number,status,start_date,end_date) VALUES
      ('${S6}',6,'completed','2026-12-01','2026-12-26'),('${S7}',7,'active','2026-12-27','2027-01-20');
    INSERT INTO public.teams(id,name,is_ai,league_division_id,junior_league_division_id)
      SELECT ('00000000-0000-0000-0000-'||lpad((100+n)::text,12,'0'))::uuid, 'Hold '||n, n BETWEEN 21 AND 54, 100, CASE WHEN n <= 24 THEN ${OPEN} END
        FROM generate_series(1,${TEAMS}) n;
    INSERT INTO public.riders(id,team_id,squad,is_academy,firstname,lastname,birthdate,is_retired,contract_end_season,base_value)
      SELECT gen_random_uuid(), ('00000000-0000-0000-0000-'||lpad((100+n)::text,12,'0'))::uuid, 'junior', true, 'Test', n||'-'||i, '2014-05-05', false, 8, 100
        FROM generate_series(1,${TEAMS}) n, generate_series(1,7) i WHERE n <= ${READY} OR n = ${TEAMS};
    INSERT INTO public.rider_derived_abilities(rider_id,${VISIBLE_ABILITIES.join(",")})
      SELECT id,${VISIBLE_ABILITIES.map(() => "40").join(",")} FROM public.riders ON CONFLICT (rider_id) DO NOTHING;`);
  const race = async (raceId, pool, status, dates) => {
    await db.query("INSERT INTO public.races(id,season_id,name,league_division_id,race_type,squad,status,stages) VALUES ($1,$2,'Løb',$3,$4,'junior',$5,$6)",
      [raceId, S7, pool, dates.length > 1 ? "stage_race" : "single", status, dates.length]);
    for (const [i, at] of dates.entries()) {
      await db.query("INSERT INTO public.race_stage_schedule(race_id,stage_number,game_day,scheduled_at) VALUES ($1,$2,$3,$4)", [raceId, i + 1, i + 1, at]);
    }
  };
  await race(RACE.ran, OPEN, "completed", ["2027-01-02T12:00:00Z"]);
  await race(RACE.missed, CLOSED, "scheduled", ["2027-01-02T12:00:00Z"]);
  await race(RACE.tourBegun, CLOSED, "scheduled", ["2027-01-05T12:00:00Z", "2027-01-06T12:00:00Z"]);
  await race(RACE.next, CLOSED, "scheduled", ["2027-01-07T12:00:00Z"]);
  await race(RACE.last, CLOSED, "scheduled", ["2027-01-10T12:00:00Z"]);
  await race(RACE.other, LATER_CLOSED, "scheduled", ["2027-01-02T12:00:00Z"]);
  return db;
}

const build = (db, over = {}) => buildOpening({ supabase: client(db), squad: "junior", levelPolicy: { upperQuantile: 1 }, now, ...over });
/** Står i stedet for evneberegningen: skriver præcis den værdi og type, planen venter. */
const deriveFrom = (built) => async (supabase, ids) => {
  for (const c of built.riders.create.filter((x) => ids.includes(x.id))) {
    const { error } = await supabase.from("riders").update({ ...c.expected, current_production_value: 100 }).eq("id", c.id);
    if (error) throw error;
  }
};
const open = (db, built, over = {}) => openGroup({ supabase: client(db), built, approve: built.code, models, derive: deriveFrom(built), clock: () => now, ...over });
const rows = async (db, sql, args = []) => (await db.query(sql, args)).rows;
const snapshot = (db) => rows(db, `SELECT (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM public.races r) races,
  (SELECT jsonb_agg(to_jsonb(d) ORDER BY d.id) FROM public.league_divisions d) groups,
  (SELECT jsonb_agg(jsonb_build_array(t.id, t.junior_league_division_id) ORDER BY t.id) FROM public.teams t) seats`);

test("hele vejen: gruppen åbner med 24 startklare computerhold, og de forpassede løb er taget ud", async (t) => {
  const db = await world(t), before = await snapshot(db), built = await build(db);
  assert.deepEqual([built.groupId, built.teamIds.length, built.races, built.violations], [CLOSED, 24, { missed: 2, left: 2 }, []]);
  assert.deepEqual(built.needed.map((n) => n.count), [7, 7], "kun de to, der mangler, får nye ryttere");
  assert.deepEqual(await snapshot(db), before, "prøvekørslen skriver intet");
  assert.equal((await build(db)).code, built.code, "samme tal giver samme kode");

  assert.deepEqual(await open(db, built), { teams: 24, missedRaces: 2, racesLeft: 2 });
  assert.deepEqual(await rows(db, `SELECT count(*)::int teams, bool_and(t.is_ai) ai, bool_and((SELECT count(*) FROM public.riders r
      WHERE r.team_id=t.id AND r.squad='junior' AND r.contract_end_season IS NOT NULL AND r.base_value IS NOT NULL) >= 6) ready
    FROM public.teams t WHERE t.junior_league_division_id=$1`, [CLOSED]), [{ teams: 24, ai: true, ready: true }]);
  assert.deepEqual(await rows(db, "SELECT id FROM public.league_divisions WHERE retired_at IS NOT NULL"), [{ id: LATER_CLOSED }]);
  assert.deepEqual(await rows(db, "SELECT id, status, cancel_reason FROM public.races ORDER BY id"), [
    { id: RACE.ran, status: "completed", cancel_reason: null },
    { id: RACE.missed, status: "completed", cancel_reason: "group_not_open" },
    { id: RACE.tourBegun, status: "completed", cancel_reason: "group_not_open" },
    { id: RACE.next, status: "scheduled", cancel_reason: null },
    { id: RACE.last, status: "scheduled", cancel_reason: null },
    { id: RACE.other, status: "scheduled", cancel_reason: null },
  ]);
  assert.equal((await rows(db, "SELECT count(*)::int n FROM public.teams WHERE junior_league_division_id=$1", [OPEN]))[0].n, 24, "den åbne gruppe er urørt");
  await assert.rejects(open(db, built), /group_not_closed/, "kan ikke åbnes to gange");
});

test("starter et af gruppens løb, mens rytterne skrives, tages det også ud", async (t) => {
  const db = await world(t), built = await build(db);
  let time = now;
  const derive = async (...args) => { await deriveFrom(built)(...args); time = new Date("2027-01-07T12:03:00Z"); };
  assert.deepEqual(await open(db, built, { derive, clock: () => time }), { teams: 24, missedRaces: 3, racesLeft: 1 });
  assert.deepEqual(await rows(db, "SELECT status, cancel_reason FROM public.races WHERE id=$1", [RACE.next]), [{ status: "completed", cancel_reason: "group_not_open" }]);
});

test("afbrydes kørslen efter rytterne, er gruppen urørt, og en ny prøvekørsel tæller dem med", async (t) => {
  const db = await world(t), before = await snapshot(db), built = await build(db);
  const supabase = client(db), broken = { from: supabase.from, rpc: async () => ({ data: null, error: { message: "afbrudt" } }) };
  await assert.rejects(open(db, built, { supabase: broken }), /afbrudt. Gruppen er urørt/);
  assert.deepEqual(await snapshot(db), before);
  const again = await build(db);
  assert.deepEqual([again.needed, again.teamIds.length, again.violations], [[], 24, []]);
  await assert.rejects(open(db, again, { approve: built.code }), /Tallene er ændret/);
  assert.equal((await open(db, again)).teams, 24);
});

const juniors = (db) => rows(db, "SELECT count(*)::int total, count(*) FILTER (WHERE contract_end_season IS NULL)::int unfinished FROM public.riders WHERE generation_tag='s7'").then(([r]) => r);

test("afbrydes kørslen, mens rytterne laves, gør den næste dem færdige i stedet for at lave nye", async (t) => {
  const db = await world(t), first = await build(db);
  const broken = async () => { throw new Error("afbrudt"); };
  await assert.rejects(open(db, first, { derive: broken }), /afbrudt/);
  assert.deepEqual(await juniors(db), { total: 14, unfinished: 14 });

  // Den ene halvdel nåede slet ikke ind, og næste kørsel afbrydes også.
  const lost = first.riders.create.slice(0, 3).map((r) => r.id);
  await db.query("DELETE FROM public.riders WHERE id = ANY($1)", [lost]);
  const second = await build(db);
  assert.deepEqual([second.teamIds, second.newRiders, second.unfinished, second.violations], [first.teamIds, 3, 11, []]);
  assert.equal(second.riders.create.length, 14);
  await assert.rejects(open(db, second, { derive: broken }), /afbrudt/);
  assert.deepEqual(await juniors(db), { total: 14, unfinished: 14 }, "gentagne afbrydelser fylder ikke holdene op");

  const third = await build(db);
  assert.deepEqual([third.newRiders, third.unfinished], [0, 14]);
  for (const r of third.riders.create) {
    const planned = [...first.riders.create, ...second.riders.create].find((x) => x.id === r.id);
    assert.deepEqual([r.teamId, r.expected.primary_type, r.expected.base_value], [planned.teamId, planned.expected.primary_type, planned.expected.base_value], "samme rytter som planlagt");
  }
  assert.equal((await open(db, third)).teams, 24);
  assert.deepEqual(await juniors(db), { total: 14, unfinished: 0 });
});

test("med den ægte evneberegning: afbrudt efter nogle af rytterne, og næste kørsel giver dem alle evner, værdi og kontrakt", async (t) => {
  const db = await world(t), first = await build(db), real = { models: undefined, derive: undefined };
  const half = async (supabase, ids, opts) => { await deriveForRiderIds(supabase, ids.slice(0, 5), opts); throw new Error("afbrudt"); };
  await assert.rejects(open(db, first, { ...real, derive: half }), /afbrudt/);

  const again = await build(db);
  assert.deepEqual([again.newRiders, again.unfinished], [0, 14]);
  assert.equal((await open(db, again, real)).teams, 24);
  const stored = await rows(db, `SELECT r.id, r.base_value, r.primary_type, r.salary > 0 paid, r.contract_end_season IS NOT NULL signed,
      num_nonnulls(${VISIBLE_ABILITIES.map((k) => `a.${k}`).join(",")})::int abilities
    FROM public.riders r LEFT JOIN public.rider_derived_abilities a ON a.rider_id=r.id WHERE r.generation_tag='s7' ORDER BY r.id`);
  const planned = first.riders.create.map((r) => ({ id: r.id, ...r.expected, paid: true, signed: true, abilities: VISIBLE_ABILITIES.length }));
  assert.deepEqual(stored, planned.sort((a, b) => (a.id < b.id ? -1 : 1)), "de samme 14 ryttere, som planen havde fra begyndelsen");
});

test("afbrydes kørslen midt i kontrakterne, tæller de færdige med, og resten gøres færdige", async (t) => {
  const db = await world(t), first = await build(db);
  await open(db, first, { supabase: { from: client(db).from, rpc: async () => ({ data: null, error: { message: "afbrudt" } }) } }).catch(() => {});
  const undone = first.riders.create.slice(0, 5).map((r) => r.id);
  await db.query("UPDATE public.riders SET contract_end_season=NULL, contract_length=NULL WHERE id = ANY($1)", [undone]);
  const again = await build(db);
  assert.deepEqual([again.newRiders, again.unfinished, again.riders.create.map((r) => r.id).sort()], [0, 5, undone.sort()]);
  assert.equal((await open(db, again)).teams, 24);
  assert.deepEqual(await juniors(db), { total: 14, unfinished: 0 });
});

test("ændrer noget sig efter prøvekørslen, åbner databasen ikke, og intet er rørt", async (t) => {
  const db = await world(t), first = await build(db);
  await open(db, first, { supabase: { from: client(db).from, rpc: async () => ({ data: null, error: { message: "afbrudt" } }) } }).catch(() => {});
  const built = await build(db), [seat] = built.teamIds;
  for (const [change, undo, error] of [
    [`UPDATE public.teams SET junior_league_division_id=${OPEN} WHERE id='${seat}'`, `UPDATE public.teams SET junior_league_division_id=NULL WHERE id='${seat}'`, /teams_changed: 23/],
    [`UPDATE public.teams SET is_ai=false WHERE id='${seat}'`, `UPDATE public.teams SET is_ai=true WHERE id='${seat}'`, /teams_changed: 23/],
    [`UPDATE public.teams SET pending_removal_at=now() WHERE id='${seat}'`, `UPDATE public.teams SET pending_removal_at=NULL WHERE id='${seat}'`, /teams_changed: 23/],
    [`UPDATE public.riders SET is_retired=true WHERE team_id='${seat}'`, `UPDATE public.riders SET is_retired=false WHERE team_id='${seat}'`, /team_cannot_start: 1/],
    [`UPDATE public.teams SET junior_league_division_id=${CLOSED} WHERE id='${team(TEAMS)}'`, `UPDATE public.teams SET junior_league_division_id=NULL WHERE id='${team(TEAMS)}'`, /group_not_empty/],
    [`INSERT INTO public.youth_season_runs(id,season_id,status,plan) VALUES ('${id(9)}','${S7}','planned','{}')`, "DELETE FROM public.youth_season_runs", /groups_changing/],
    [`UPDATE public.race_stage_schedule SET scheduled_at='2027-01-05T18:00:00Z' WHERE race_id IN ('${RACE.next}','${RACE.last}')`, "SELECT 1", /no_races_left/],
  ]) {
    await db.exec(change);
    const before = await snapshot(db);
    await assert.rejects(open(db, built), error, change);
    assert.deepEqual(await snapshot(db), before, change);
    await db.exec(undo);
  }
  assert.match((await build(db)).violations.join(), /ingen løb tilbage/);
});

test("uden 24 ledige computerhold eller en lukket gruppe med kalender er der ingen plan", async (t) => {
  const db = await world(t);
  await db.exec(`UPDATE public.teams SET pending_removal_at=now() WHERE id IN (SELECT id FROM public.teams WHERE is_ai AND junior_league_division_id IS NULL ORDER BY id LIMIT 8)`);
  const short = await build(db);
  assert.deepEqual([short.violations, short.riders.create], [["kun 22 af 24 computerhold er ledige"], []]);
  await assert.rejects(open(db, short), /kun 22 af 24/);
  await db.query("DELETE FROM public.races WHERE league_division_id <> $1", [OPEN]);
  await assert.rejects(build(db), /ingen lukket junior-gruppe med løb i sæson 7/);
});

test("kun serveren må kalde funktionen", async (t) => {
  const db = await world(t);
  const [access] = await rows(db, `SELECT ${["anon", "authenticated", "service_role"].map((r) =>
    `has_function_privilege('${r}','public.open_youth_group(text,integer,uuid[],timestamptz,integer,integer)','EXECUTE') ${r}`).join(",")}`);
  assert.deepEqual(access, { anon: false, authenticated: false, service_role: true });
});

test("et løb tæller som forpasset fra sin første etape, og ejerens ja kræves for at skrive", () => {
  const races = [{ id: "a", status: "scheduled" }, { id: "b", status: "scheduled" }, { id: "c", status: "completed" }];
  const starts = [{ race_id: "a", scheduled_at: "2027-01-05T19:00:30Z" }, { race_id: "b", scheduled_at: "2027-01-05T19:02:00Z" }];
  assert.deepEqual(countRaces(races, starts, now), { missed: 1, left: 1 });

  assert.deepEqual(parseArgs(["--squad=u23"]), { squad: "u23", apply: false, approve: null });
  assert.throws(() => parseArgs([]), /Vælg trup/);
  assert.throws(() => parseArgs(["--squad=senior"]), /Ukendt argument/);
  assert.throws(() => parseArgs(["--squad=junior", "--apply", "--approve=abcdefabcdef"]), /ejerens ja/);
  assert.throws(() => parseArgs(["--squad=junior", "--apply", "--owner-go"]), /--approve/);
});
