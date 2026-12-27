// #8931 "Deltag": en lille ungdomsverden på den ægte databasekæde. Grupper på tre hold.
// Junior: gruppe A (manager 1 + computerhold 11 og 12), gruppe B (manager 2 og 3 + computerhold 13),
// gruppe C er lukket. U23: gruppe D (computerhold 14, 15, 16). Holdene 4-8 har 6 juniorer og ingen plads.
import { enter as enterEntry, id, migrate as migrateSeason, team } from "./youthSeasonRun8931World.js";
import { source } from "./trainingRaceSlot9248Schema.js";

export { id, team };
export const NOW = "2026-12-29T12:00:00Z";
export const S6 = id(6), S7 = id(7);
export const A = 201, B = 202, C = 203, D = 204;
export const SIZE = 3, MIN = 6, FLOOR = { junior: "2014-01-01", u23: "2010-01-01" }; // sæson 7
export const rider = (t, i) => id(10000 + t * 100 + i);
export const RACE = { a1: id(601), a2: id(602), b1: id(603), b2: id(604), d1: id(605) };

export async function migrate(db) {
  await migrateSeason(db);
  await db.exec("ALTER TABLE public.teams ADD COLUMN IF NOT EXISTS retired_at timestamptz, ADD COLUMN IF NOT EXISTS pending_removal_at timestamptz;");
  for (const file of ["2026-10-01-5944-youth-race-opt-out.sql", "2026-12-24-8931-youth-seat-requests.sql", "2026-12-27-8931-youth-seat-standing.sql", "2026-12-29-8931-youth-seat-auto-join.sql", "2026-12-30-8931-youth-seat-last-choice.sql"]) await db.exec(await source(file));
}

export async function addRiders(db, t, count, { squad = "junior", from = 1, birthdate = "2014-05-05" } = {}) {
  await db.query(`INSERT INTO public.riders(id,team_id,squad,is_academy,firstname,lastname,birthdate,is_retired)
    SELECT ('00000000-0000-0000-0000-' || lpad((10000 + $1::int * 100 + n)::text, 12, '0'))::uuid, $2, $3, true, 'Test', n::text, $4::date, false
      FROM generate_series($5::int, $5::int + $6::int - 1) n`, [t, team(t), squad, birthdate, from, count]);
}

export async function seed(db) {
  await db.exec(`TRUNCATE public.teams, public.riders, public.races, public.seasons, public.rider_ownership_events, public.youth_season_runs CASCADE;
    DELETE FROM public.league_divisions WHERE id BETWEEN 100 AND 210;
    INSERT INTO public.league_divisions(id,tier,pool_index,label,squad) VALUES (100,1,90,'S','senior'),
      (${A},1,0,'A','junior'),(${B},1,1,'B','junior'),(${C},1,2,'C','junior'),(${D},1,0,'D','u23');
    UPDATE public.league_divisions SET retired_at = now() WHERE id = ${C};
    INSERT INTO public.seasons(id,number,status,start_date,end_date) VALUES
      ('${S6}',6,'completed','2026-12-01','2026-12-26'),('${S7}',7,'active','2026-12-27','2027-01-20');`);
  const seats = { 1: [A, null], 2: [B, null], 3: [B, null], 11: [A, null], 12: [A, null], 13: [B, null], 14: [null, D], 15: [null, D], 16: [null, D] };
  for (const t of [1, 2, 3, 4, 5, 6, 7, 8, 11, 12, 13, 14, 15, 16]) {
    const [junior = null, u23 = null] = seats[t] ?? [];
    await db.query("INSERT INTO public.teams(id,name,is_ai,league_division_id,junior_league_division_id,u23_league_division_id) VALUES ($1,$2,$3,100,$4,$5)",
      [team(t), `Hold ${t}`, t > 10, junior, u23]);
    await addRiders(db, t, 6, t > 13 ? { squad: "u23", birthdate: "2010-05-05" } : {});
  }
  // a1 og b1 er etapeløb over tre dage, a2 og b2 er endagsløb senere. Ingen er startet ved NOW.
  await addRace(db, RACE.a1, "junior", A, ["2026-12-31T18:00:00Z", "2027-01-01T18:00:00Z", "2027-01-02T18:00:00Z"], 1);
  await addRace(db, RACE.b1, "junior", B, ["2026-12-31T18:00:00Z", "2027-01-01T18:00:00Z", "2027-01-02T18:00:00Z"], 1);
  await addRace(db, RACE.a2, "junior", A, ["2027-01-05T18:00:00Z"], 6);
  await addRace(db, RACE.b2, "junior", B, ["2027-01-05T18:00:00Z"], 6);
  await addRace(db, RACE.d1, "u23", D, ["2026-12-31T19:00:00Z"], 1);
}

export async function addRace(db, raceId, squad, pool, starts, day) {
  await db.query("INSERT INTO public.races(id,season_id,name,league_division_id,race_type,stages,squad,status) VALUES ($1,$2,$3,$4,$5,$6,$7,'scheduled')",
    [raceId, S7, `Løb ${raceId.slice(-3)}`, pool, starts.length > 1 ? "stage_race" : "single", starts.length, squad]);
  for (const [i, at] of starts.entries()) {
    await db.query("INSERT INTO public.race_stage_schedule(race_id,stage_number,game_day,scheduled_at) VALUES ($1,$2,$3,$4)", [raceId, i + 1, day + i, at]);
  }
}

export const enter = (db, raceId, t, i = 1, auto = true) => enterEntry(db, raceId, rider(t, i), t, auto);

/** Et tidspunkt midt i etapeløbene a1/b1. */
export const MID = "2027-01-01T12:00:00Z";
export const startRace = (db, raceId) => db.query("UPDATE public.races SET stages_completed=1, status='active' WHERE id=$1", [raceId]);
export const finishRace = (db, raceId) => db.query("UPDATE public.races SET stages_completed=stages, status='completed' WHERE id=$1", [raceId]);

export const REQUEST = "SELECT public.request_youth_seat($1,$2,$3,$4,$5,$6,$7) AS r";
export const AUTO_REQUEST = "SELECT public.auto_request_youth_seat($1,$2,$3,$4,$5,$6,$7) AS r";
export const requestArgs = (t, { squad = "junior", now = NOW, order = [] } = {}) => [team(t), squad, now, MIN, FLOOR[squad], SIZE, order];
export const request = async (db, t, options) => (await db.query(REQUEST, requestArgs(t, options))).rows[0].r;
export const autoRequest = async (db, t, options) => (await db.query(AUTO_REQUEST, requestArgs(t, options))).rows[0].r;
export const withdraw = async (db, t, { squad = "junior", now = NOW } = {}) =>
  (await db.query("SELECT public.withdraw_youth_seat($1,$2,$3) AS r", [team(t), squad, now])).rows[0].r;
export const waiting = async (db) =>
  (await db.query("SELECT id FROM public.youth_seat_requests WHERE status='waiting' ORDER BY created_at,id")).rows.map((r) => r.id);
export const SETTLE = "SELECT public.settle_youth_seat($1,$2,$3,$4,$5,$6) AS r";
export const settleArgs = (requestId, { now = NOW, order = [], squad = "junior" } = {}) => [requestId, now, SIZE, order, MIN, FLOOR[squad]];
export const settle = async (db, requestId, options) => (await db.query(SETTLE, settleArgs(requestId, options))).rows[0].r;
export const startable = async (db, t, squad = "junior") =>
  (await db.query("SELECT public.youth_squad_startable($1,$2,$3) AS n", [team(t), squad, FLOOR[squad]])).rows[0].n;

export async function group(db, pool, column = "junior_league_division_id") {
  const { rows } = await db.query(`SELECT id FROM public.teams WHERE ${column === "junior_league_division_id" ? column : "u23_league_division_id"}=$1 ORDER BY id`, [pool]);
  return rows.map((r) => Number(r.id.slice(-3)) - 100);
}
export const requests = async (db) => (await db.query(
  `SELECT team_id, squad, league_division_id AS pool, status, replaced_ai_team_id AS out, closed_reason AS reason FROM public.youth_seat_requests ORDER BY created_at,id`)).rows
  .map((r) => ({ ...r, team_id: undefined, team: Number(r.team_id.slice(-3)) - 100, out: r.out && Number(r.out.slice(-3)) - 100 }))
  .map(({ team_id: _drop, ...r }) => r);
export const entered = async (db, raceId) => (await db.query("SELECT DISTINCT team_id FROM public.race_entries WHERE race_id=$1 ORDER BY 1", [raceId])).rows
  .map((r) => Number(r.team_id.slice(-3)) - 100);
export const trainOnly = async (db, t, squad = "junior") => (await db.query(
  "SELECT 1 FROM public.team_youth_race_opt_outs WHERE team_id=$1 AND squad=$2", [team(t), squad])).rows.length === 1;
export const setTrainOnly = (db, t, squad = "junior") => db.query("INSERT INTO public.team_youth_race_opt_outs(team_id,squad) VALUES ($1,$2)", [team(t), squad]);

/** Ungdomsstillingen, som driften har den. auth.role() er Supabases egen; her kalder serveren altid. */
export async function migrateStandings(db) {
  await db.exec("CREATE SCHEMA IF NOT EXISTS auth; CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT 'service_role' $$;");
  await db.exec(await source("2026-09-25-4620-youth-season-standings.sql"));
}
export const result = (db, raceId, t, rank, points) => db.query(
  "INSERT INTO public.race_results(race_id,team_id,rider_id,result_type,rank,points_earned) VALUES ($1,$2,$3,'gc',$4,$5)", [raceId, team(t), rider(t, 1), rank, points]);
export const RECOMPUTE = "SELECT public.recompute_youth_season_standings($1,$2)";
export const recompute = (db, squad = "junior") => db.query(RECOMPUTE, [S7, squad]);
