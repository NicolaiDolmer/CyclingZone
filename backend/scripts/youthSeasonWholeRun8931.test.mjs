// #8931: planlægning, kode og skrivning samlet mod én database med grupper i fuld størrelse.
// Viser også, at det, databasen stopper for, står i prøvekørslen, FØR ejeren bliver bedt om et ja.
import test from "node:test";
import assert from "node:assert/strict";
import { openPglite, source } from "../lib/__fixtures__/trainingRaceSlot9248Schema.js";
import { NOW, S6, S7, client, id, migrate, team } from "../lib/__fixtures__/youthSeasonRun8931World.js";
import { VISIBLE_ABILITIES } from "../lib/abilityDerivation.js";
import { abandonRun, buildYouthSeasonRun, continueRun, startRun } from "./applyYouthSeason8931.mjs";

const now = new Date(NOW);
const JUNIOR = [201, 202, 203, 204, 205], U23 = [211, 212, 213, 214, 215];
const OLD = { withTeams: id(601), empty: id(602) };
// 20 managerhold (det sidste på "Train only"), 110 computerhold. 96 juniorpladser og 120 U23-pladser:
// tre computerhold mangler juniorer, og to mangler U23-ryttere.
const MANAGERS = 20, TEAMS = 130, JUNIOR_READY = 94, U23_READY = 119;

const LATER = ["2026-09-15-5268-mental-abilities.sql", "2026-09-25-4620-youth-season-standings.sql", "2026-10-01-5944-youth-race-opt-out.sql"];
const SEATS = ["2026-12-24-8931-youth-seat-requests.sql", "2026-12-27-8931-youth-seat-standing.sql", "2026-12-29-8931-youth-seat-auto-join.sql", "2026-12-30-8931-youth-seat-last-choice.sql"]; // "Deltag": planen læser, hvem der venter

async function world(t) {
  const db = await openPglite(t, { now: NOW });
  await migrate(db);
  for (const file of LATER) await db.exec(await source(file));
  // Kolonner og en tabel, som planen kun læser, og hvis migrationer ellers intet ændrer her.
  await db.exec(`ALTER TABLE public.teams ADD COLUMN IF NOT EXISTS parked_at timestamptz, ADD COLUMN IF NOT EXISTS retired_at timestamptz,
      ADD COLUMN IF NOT EXISTS pending_removal_at timestamptz;
    ALTER TABLE public.riders ADD COLUMN IF NOT EXISTS generation_tag text, ADD COLUMN IF NOT EXISTS valuation_type text, ADD COLUMN IF NOT EXISTS archetype_draw jsonb;
    CREATE TABLE IF NOT EXISTS public.pending_rider_releases (id uuid PRIMARY KEY, rider_id uuid, status text);`);
  for (const file of SEATS) await db.exec(await source(file));
  await db.exec(`TRUNCATE public.teams, public.riders, public.races, public.seasons CASCADE;
    INSERT INTO public.league_divisions(id,tier,pool_index,label,squad) VALUES (100,1,90,'S','senior'),
      ${JUNIOR.map((g, i) => `(${g},4,${60 + i},'J${i}','junior')`).join(",")}, ${U23.map((g, i) => `(${g},4,${60 + i},'U${i}','u23')`).join(",")};
    INSERT INTO public.seasons(id,number,status,start_date,end_date) VALUES
      ('${S6}',6,'completed','2026-12-01','2026-12-26'),('${S7}',7,'active','2026-12-27','2027-01-20');
    INSERT INTO public.teams(id,name,is_ai,league_division_id,junior_league_division_id,u23_league_division_id)
      SELECT ('00000000-0000-0000-0000-'||lpad((100+n)::text,12,'0'))::uuid, 'Hold '||n, n > ${MANAGERS}, 100,
        CASE WHEN n <= 100 THEN 201 + n % 4 END, CASE WHEN n <= 110 THEN 211 + n % 5 END FROM generate_series(1,${TEAMS}) n;
    INSERT INTO public.team_youth_race_opt_outs(team_id,squad) VALUES ('${team(MANAGERS)}','junior'),('${team(MANAGERS)}','u23');`);
  // Junior: 18 år i sæson 7. U23: fordelt på 19-22 år.
  await db.exec(`INSERT INTO public.riders(id,team_id,squad,is_academy,firstname,lastname,birthdate,is_retired,contract_end_season,base_value)
      SELECT gen_random_uuid(), ('00000000-0000-0000-0000-'||lpad((100+n)::text,12,'0'))::uuid, s.squad, true, 'Test', s.squad||n||'-'||i,
        make_date(CASE s.squad WHEN 'junior' THEN 2014 ELSE 2010 + i % 4 END, 5, 5), false, 8, 100
      FROM generate_series(1,${TEAMS}) n, (VALUES ('junior',${JUNIOR_READY},7),('u23',${U23_READY},6)) s(squad,ready,size), generate_series(1,s.size) i WHERE n <= s.ready;
    INSERT INTO public.rider_derived_abilities(rider_id,${VISIBLE_ABILITIES.join(",")})
      SELECT id,${VISIBLE_ABILITIES.map(() => "40").join(",")} FROM public.riders ON CONFLICT (rider_id) DO NOTHING;`);
  const race = (raceId, season, squad, pool, status) => db.query(
    "INSERT INTO public.races(id,season_id,name,league_division_id,race_type,squad,status) VALUES ($1,$2,'Løb',$3,'single',$4,$5)", [raceId, season, pool, squad, status]);
  for (const [i, g] of [...JUNIOR, ...U23].entries()) await race(id(701 + i), S7, i < 5 ? "junior" : "u23", g, "scheduled");
  await race(OLD.withTeams, S6, "u23", U23[0], "completed");
  await race(OLD.empty, S6, "junior", JUNIOR[4], "scheduled"); // gruppen har ingen hold
  return db;
}
const build = (db, over = {}) => buildYouthSeasonRun({ supabase: client(db), targetSeason: 7, levelPolicy: { upperQuantile: 1 }, now, ...over });
const perTeam = (built) => Object.entries(Object.groupBy(built.plan.riders.create, (c) => `${c.squad}`)).map(([squad, list]) => [squad, list.length]).sort();

/** Står i stedet for evneberegningen: skriver præcis den værdi og type, planen venter. */
const deriveFrom = (built) => async (supabase, ids) => {
  for (const c of built.plan.riders.create.filter((x) => ids.includes(x.id))) {
    const { error } = await supabase.from("riders").update({ ...c.expected, current_production_value: 100 }).eq("id", c.id);
    if (error) throw error;
  }
};
const go = (db, built) => continueRun({ supabase: client(db), targetSeason: 7, models: { valuationModel: {}, productionValuationModel: {} }, derive: deriveFrom(built), clock: () => now });

test("det, databasen stopper omlægningen for, er et STOP i prøvekørslen, og et løb i en gruppe uden hold er ikke", async (t) => {
  const db = await world(t);
  assert.deepEqual((await build(db)).violations, []);

  await db.query("UPDATE public.races SET status='scheduled' WHERE id=$1", [OLD.withTeams]);
  const blocked = await build(db);
  assert.match(blocked.violations.join(), /tidligere sæson er ikke kørt færdigt \(previous_youth_races_unfinished\)/);
  await assert.rejects(startRun({ supabase: client(db), built: blocked, approve: blocked.code, now }), /bryder ejerens krav/);
  await db.query("UPDATE public.races SET status='completed' WHERE id=$1", [OLD.withTeams]);

  await db.query("UPDATE public.races SET stages_completed=1 WHERE id=$1", [id(701)]);
  assert.match((await build(db)).violations.join(), /youth_season_started/);
  await db.query("UPDATE public.races SET stages_completed=0 WHERE id=$1", [id(701)]);

  // En manager, hvis hold skal flyttes, har selv udtaget.
  const { moves } = (await build(db)).plan;
  const move = moves.find((m) => m.from !== null && Number(m.teamId.slice(-3)) <= 100 + MANAGERS);
  await db.query(`INSERT INTO public.race_entries(race_id,rider_id,team_id,is_auto_filled)
    SELECT r.id, p.id, p.team_id, false FROM public.races r, public.riders p
     WHERE r.season_id=$1 AND r.league_division_id=$2 AND p.team_id=$3 AND p.squad=$4 LIMIT 1`, [S7, move.from, move.teamId, move.squad]);
  assert.match((await build(db)).violations.join(), /^1 udtagelser, managere selv har lavet.*manual_entries/);
  assert.deepEqual((await build(db, { releaseManual: true })).violations, []);
});

test("hele vejen: plan, kode og skrivning giver grupperne, også efter en opgivet kørsel med halvfærdige ryttere", async (t) => {
  const db = await world(t), first = await build(db);
  assert.deepEqual(perTeam(first), [["junior", 21], ["u23", 12]]);
  assert.deepEqual(first.violations, []);

  // Rytterne bliver indsat, men evneberegningen fejler, og kørslen opgives.
  await startRun({ supabase: client(db), built: first, approve: first.code, now });
  await assert.rejects(continueRun({
    supabase: client(db), targetSeason: 7, models: { valuationModel: {}, productionValuationModel: {} }, clock: () => now,
    derive: async () => { throw new Error("evner fejlede"); },
  }), /evner fejlede/);
  assert.match((await build(db)).violations.join(), /^der er allerede en kørsel for sæsonen \(planned\)/, "ingen kode, mens en kørsel er i gang");
  assert.deepEqual(await abandonRun({ supabase: client(db), targetSeason: 7 }), { created: 33, unfinished: 33 });

  const second = await build(db);
  assert.deepEqual(perTeam(second), perTeam(first), "de halvfærdige må ikke tælle som startklare");
  assert.deepEqual(second.violations, []);
  await startRun({ supabase: client(db), built: second, approve: second.code, now });
  assert.equal((await go(db, second)).applied, true);
  assert.match((await build(db)).violations.join(), /en kørsel for sæsonen \(applied\)/);

  const { rows } = await db.query(`SELECT s.squad, s.pool::int, count(*)::int AS teams, bool_and(s.ready >= 6) AS ready, bool_or(s.id = '${team(MANAGERS)}') AS trainer FROM (
      SELECT t.id, x.squad, x.pool, (SELECT count(*) FROM public.riders r WHERE r.team_id=t.id AND r.squad=x.squad AND r.base_value IS NOT NULL AND r.contract_end_season IS NOT NULL) AS ready
        FROM public.teams t, LATERAL (VALUES ('junior', t.junior_league_division_id), ('u23', t.u23_league_division_id)) x(squad, pool) WHERE x.pool IS NOT NULL) s
    GROUP BY 1, 2 ORDER BY 2`);
  assert.deepEqual(rows, [...JUNIOR.slice(0, 4), ...U23].map((pool) => ({ squad: pool < 210 ? "junior" : "u23", pool, teams: 24, ready: true, trainer: false })));
  assert.equal((await db.query("SELECT count(*)::int n FROM public.riders r JOIN public.teams t ON t.id=r.team_id WHERE r.generation_tag='s7' AND NOT t.is_ai")).rows[0].n, 0);
});

test("et hold på Kun træning, der venter i juniorkøen, får sin juniorplads i omlægningen, men ingen U23-plads", async (t) => {
  const db = await world(t), trainer = team(MANAGERS);
  await db.query("INSERT INTO public.app_config(key,value) VALUES ('youth_join','\"on\"'::jsonb)");
  await db.query(`INSERT INTO public.youth_seat_requests(team_id,squad,season_id,status,created_at,train_only_since)
    SELECT $1,'junior',$2,'waiting',$3,created_at FROM public.team_youth_race_opt_outs WHERE team_id=$1 AND squad='junior'`, [trainer, S6, NOW]); // som request_youth_seat
  const built = await build(db);
  assert.deepEqual(built.violations, []);
  await startRun({ supabase: client(db), built, approve: built.code, now });
  assert.equal((await go(db, built)).applied, true);
  const { rows: [seat] } = await db.query("SELECT junior_league_division_id::int AS junior, u23_league_division_id AS u23 FROM public.teams WHERE id=$1", [trainer]);
  assert.ok(JUNIOR.slice(0, 4).includes(seat.junior), "holdet sidder i en af de fire juniorgrupper");
  assert.equal(seat.u23, null);
});

test("køen holder rækkefølgen gennem omlægningen, også når holdene var lovet en gruppe, der blev lukket", async (t) => {
  const db = await world(t), [second, first, fresh] = [18, 19, MANAGERS].map(team), CLOSED = JUNIOR[4];
  await db.query("UPDATE public.teams SET junior_league_division_id=NULL WHERE id=ANY($1)", [[first, second]]);
  await db.query("UPDATE public.riders SET is_retired=true WHERE squad='junior' AND team_id=ANY($1)", [[first, second]]); // for få, da planen lægges
  for (const [who, at] of [[first, "2026-12-20T12:00:00Z"], [second, "2026-12-21T12:00:00Z"]]) {
    await db.query("INSERT INTO public.youth_seat_requests(team_id,squad,season_id,status,created_at,league_division_id) VALUES ($1,'junior',$2,'waiting',$3,$4)", [who, S6, at, CLOSED]);
  }
  const built = await build(db);
  assert.deepEqual(built.violations, []);
  await startRun({ supabase: client(db), built, approve: built.code, now });
  assert.equal((await go(db, built)).applied, true);
  assert.deepEqual((await db.query("SELECT retired_at IS NOT NULL AS closed FROM public.league_divisions WHERE id=$1", [CLOSED])).rows, [{ closed: true }]);

  await db.query("UPDATE public.riders SET is_retired=false WHERE squad='junior' AND team_id=ANY($1)", [[first, second]]);
  // Kun ét computerhold er tilbage, så der er én plads til tre hold.
  await db.exec(`UPDATE public.teams SET is_ai=false WHERE junior_league_division_id IS NOT NULL AND is_ai
    AND id <> (SELECT min(id::text)::uuid FROM public.teams WHERE junior_league_division_id IS NOT NULL AND is_ai)`);
  const rules = [NOW, 24, [], 6, "2014-01-01"];
  const settle = async (who) => (await db.query("SELECT public.settle_youth_seat(q.id,$2,$3,$4,$5,$6) AS r FROM public.youth_seat_requests q WHERE q.team_id=$1 AND q.status='waiting'", [who, ...rules])).rows[0].r;
  const press = (await db.query("SELECT public.request_youth_seat($1,'junior',$2,6,'2014-01-01',24,'{}') AS r", [fresh, NOW])).rows[0].r;
  assert.equal(press.status, "waiting", "et nyt hold tager ikke pladsen lige efter omlægningen");
  assert.equal((await settle(second)).status, "waiting");
  assert.equal((await settle(first)).status, "accepted");
  assert.deepEqual([(await settle(second)).status, (await settle(fresh)).status], ["waiting", "waiting"]);
});
