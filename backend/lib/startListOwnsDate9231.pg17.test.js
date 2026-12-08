// #9231 fund 3 (A+): startlisten ejer datoen. Samtidighed på en rigtig PostgreSQL 17 med én
// psql-forbindelse pr. deltager og den ægte commit_training_date_tick (prod-kroppen, #7947).
// Springes over uden START_LIST_PG_PORT og START_LIST_PG_BIN (en engangsklynge; samme som
// TRAIN_NOW_INSTANT_PG_*). Hver kørsel får sin egen database, som slettes bagefter.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";

const port = process.env.START_LIST_PG_PORT ?? process.env.TRAIN_NOW_INSTANT_PG_PORT;
const bin = process.env.START_LIST_PG_BIN ?? process.env.TRAIN_NOW_INSTANT_PG_BIN;
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const TEAM = id(1), SEASON = id(900), RACE = id(800), RACE2 = id(801), A = id(11);
// En forsinket etape: datoen ligger før i dag, så triggeren tager den langsomme sti.
const DATE = "2026-11-09", DAYS = [41, 42, 43, 44, 45];
const AT = (minute) => `2026-11-09T06:${String(minute).padStart(2, "0")}:00Z`;

const TICK_MIGRATIONS = [
  "2026-11-10-7737-train-now-instant-beta.sql",
  "2026-11-12-7982-commit-training-date-tick-samlet-tjek.sql",
  "2026-11-13-7982-commit-training-date-tick-opslag-pr-rytter.sql",
  "2026-11-15-7982-settle-race-session.sql",
  "2026-11-18-7982-race-session-no-provisional.sql",
  "2026-11-21-7947-effort-executed-level.sql",
];

test("#9231 PG17: autofyld og datoens afregning krydser aldrig hinanden", { skip: !port || !bin }, async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), "start-list-9231-"));
  const exe = join(bin, "psql.exe");
  const dbName = `t9231_${process.pid}_${Date.now()}`;
  const base = ["-X", "-h", "127.0.0.1", "-p", port, "-U", "postgres", "-v", "ON_ERROR_STOP=1", "-tA"];
  const args = [...base, "-d", dbName];
  let seq = 0;
  const run = async (text, db = args) => {
    const path = join(scratch, `${seq++}.sql`);
    await writeFile(path, text);
    return (await promisify(execFile)(exe, [...db, "-f", path], { windowsHide: true, maxBuffer: 1 << 24 })).stdout.trim();
  };
  const sql = (text) => run(text);
  const file = (name) => readFile(new URL(`../../database/${name}`, import.meta.url), "utf8");

  await run(`CREATE DATABASE ${dbName}`, [...base, "-d", "postgres"]);
  t.after(async () => { await run(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`, [...base, "-d", "postgres"]); });

  assert.match(await sql("SELECT version()"), /PostgreSQL 17\./);
  // Rollerne er klyngens; en tidligere kørsel kan have oprettet dem.
  const fixture = (await readFile(new URL("./__fixtures__/trainingHeldSchema.sql", import.meta.url), "utf8"))
    .replace("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;", () =>
      `DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role BYPASSRLS; END IF;
      END $$;`);
  await sql(fixture);
  for (const name of ["2026-09-29-5928-training-condition-date.sql", "2026-09-29-5928-training-condition-partial.sql", "2026-09-29-5928-training-condition-recovery.sql", "2026-09-29-5928-training-condition-initialization.sql"]) await sql(await file(name));
  await sql("ALTER TABLE race_results ADD COLUMN rider_id uuid; ALTER TABLE training_day_runs ADD COLUMN id uuid DEFAULT gen_random_uuid(); ALTER TABLE app_config ADD COLUMN description text");
  // Som i prod: FK til riders, så indsættelsen tager KEY SHARE på rytterens række.
  await sql("CREATE TABLE race_entries(race_id uuid,rider_id uuid REFERENCES riders(id),team_id uuid,race_role text,is_auto_filled boolean DEFAULT false,auto_filled_source text, PRIMARY KEY(race_id,rider_id))");
  for (const name of ["2026-09-30-5860-shared-race-day-recovery.sql", "2026-10-10-6439-training-follows-rider.sql", "2026-10-01-traen-nu-locks.sql", "2026-10-25-6461-train-now-whole-day.sql", "2026-11-09-7737-train-now-instant.sql"]) await sql(await file(name));
  for (const name of TICK_MIGRATIONS) await sql(await file(name));
  await sql("ALTER TABLE races ADD COLUMN cancelled_at timestamptz");
  // Hard rule 16 (Codex P1 på #9247): triggerens "i dag" fryses til 5/12-2026 (København), så
  // fixturens 9/11 altid er fortid og 2099 altid fremtid, uanset maskinens ur.
  const startListSql = await file("2026-12-06-9231-start-list-owns-date.sql");
  assert.ok(startListSql.includes("clock_timestamp()"), "migrationen læser clock_timestamp(); testen skal kunne fryse den");
  await sql(startListSql.split("clock_timestamp()").join("'2026-12-05T10:00:00Z'::timestamptz"));

  let openings;
  const reset = async () => {
    await sql(`TRUNCATE race_results, race_entries, riders, rider_derived_abilities, rider_condition, training_day_runs, races, race_stage_schedule, race_simulation_runs, training_date_work,
        training_train_now_locks, training_race_loads, training_rider_ticks, training_condition_settlements, training_condition_timeout_outbox CASCADE;
      INSERT INTO riders VALUES('${A}','${TEAM}',false);
      INSERT INTO rider_derived_abilities VALUES('${A}',50,'{}');
      INSERT INTO rider_condition(rider_id,form,fatigue,updated_at) VALUES('${A}',50,32,'2026-11-08T20:00:00Z');
      INSERT INTO races(id,season_id) VALUES('${RACE}','${SEASON}'),('${RACE2}','${SEASON}');
      INSERT INTO race_stage_schedule VALUES('${RACE}',1,41,'2026-11-09T15:00:00Z'),('${RACE2}',1,41,'2026-11-09T16:00:00Z');`);
    const work = JSON.parse(await sql(`SELECT register_training_date_work('${TEAM}','${SEASON}','${DATE}','{${DAYS}}','{${A}}',NULL,'${AT(0)}')`));
    openings = work.opening_conditions;
  };
  const lit = (x) => `'${JSON.stringify(x).replace(/'/g, "''")}'::jsonb`;
  const tickSql = (day, { intensity = "normal", deadlineReached = false, at = AT(1) } = {}) => {
    const report = { condition_per_date: true, riders: [{ rider_id: A, game_day: day, intensity, condition_before_date: openings[A], condition_observed: openings[A], missing_evidence: [] }] };
    return `SELECT commit_training_date_tick('${TEAM}','${SEASON}','senior',${day},'${DATE}','{${DAYS}}','sweep',${lit(report)},'[]','[]','[]','[]','[]','[]',${deadlineReached},'${at}')`;
  };
  const insertSql = (race = RACE) => `INSERT INTO race_entries(race_id,rider_id,team_id,race_role,is_auto_filled,auto_filled_source) VALUES('${race}','${A}','${TEAM}','helper',true,'late_fill')`;
  const count = async (query) => Number(await sql(query));
  const ticks = () => count(`SELECT count(*) FROM training_rider_ticks WHERE rider_id='${A}'`);
  const entries = () => count(`SELECT count(*) FROM race_entries WHERE rider_id='${A}'`);

  // Den første deltager holder sin transaktion åben, til den anden står og venter (eller er
  // færdig); så committer den første. Rækkefølgen er dermed bestemt, ikke et kapløb.
  const firstHolds = async (first, second, { secondWaits }) => {
    const holder = spawn(exe, args, { windowsHide: true });
    let out = "", err = "";
    const held = new Promise((resolve, reject) => {
      holder.stdout.on("data", (chunk) => { out += chunk; if (out.includes("HELD")) resolve(); });
      holder.stderr.on("data", (chunk) => { err += chunk; });
      holder.once("error", reject);
      holder.once("exit", () => reject(new Error(`holder exited: ${err}`)));
    });
    holder.stdin.write(`BEGIN;\n${first};\n\\echo HELD\n`);
    await held;
    const second$ = sql(second).then((o) => ({ out: o }), (e) => ({ error: String(e.stderr ?? e.message) }));
    if (secondWaits) {
      for (let i = 0; i < 200; i += 1) {
        if (await count("SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND NOT granted") >= 1) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    const secondEarly = secondWaits ? null : await second$;
    const closed = once(holder, "exit");
    holder.stdin.end("COMMIT;\n\\q\n");
    await closed;
    return { first: { out, err }, second: secondEarly ?? await second$ };
  };

  await t.test("tick'et afregner først: autofyldet får 'optaget' og bagefter den sande afvisning", async () => {
    await reset();
    const { first, second } = await firstHolds(tickSql(41), insertSql(), { secondWaits: false });
    assert.equal(first.err.includes("ERROR"), false, first.err);
    assert.match(second.error, /selection_save_busy/);
    assert.equal(await ticks(), 1);
    // Samme kode og tekst som manuel udtagelse (#9244); SQLSTATE 23514 (check_violation).
    await assert.rejects(sql(`\\set VERBOSITY verbose\n${insertSql()}`), (e) => /23514: selection_rider_date_settled/.test(e.stderr));
    assert.equal(await entries(), 0);
  });

  await t.test("autofyldet skriver først: tick'et venter på låsen og afviser træning på løbets slot", async () => {
    await reset();
    const { second } = await firstHolds(insertSql(), tickSql(41), { secondWaits: true });
    assert.match(second.error, /Race entry holds this training slot/);
    assert.equal(await entries(), 1);
    assert.equal(await ticks(), 0, "ingen træningskvittering på løbets slot");
    // Ved fristen skriver tick'et slottet som ukendt; det tager ledgeren imod.
    const ok = JSON.parse((await sql(tickSql(41, { intensity: "unknown_pending", deadlineReached: true, at: "2026-11-10T02:00:00Z" }))).split("\n").at(-1));
    assert.equal(ok.already_ran, false);
    assert.equal(await ticks(), 1);
  });

  await t.test("samme transaktion sætter rytteren i to løb samme dato: låsen er genindtrædende", async () => {
    await reset();
    await sql(`BEGIN; ${insertSql(RACE)}; ${insertSql(RACE2)}; COMMIT;`);
    assert.equal(await entries(), 2);
  });

  await t.test("en etape med simulering: tick'et må træne (JS læser da øjebliksbilledet)", async () => {
    await reset();
    await sql(insertSql());
    await sql(`INSERT INTO race_simulation_runs(race_id,stage_number,entrant_snapshot) VALUES('${RACE}',1,'[]'),('${RACE2}',1,'[]')`);
    await sql(tickSql(41));
    assert.equal(await ticks(), 1);
  });

  // Krav b (dirigent 7/12): triggeren afbryder hele holdets commit, når en rytter har en
  // startliste-række, JS ikke nåede at se. Holdkammeraten må aldrig blive hængende: næste forsøg
  // læser startlisten igen, A venter (notWaitingRiders), og B afregnes. To datoer i træk; ved
  // fristen står A som ukendt.
  await t.test("krav b: en holdkammerat uden startliste afregnes ved næste forsøg på to datoer", async () => {
    const B = id(12), RACE_D2 = id(802);
    const DATES = [
      { date: "2026-11-09", days: [41, 42, 43, 44, 45], race: RACE, at: (m) => `2026-11-09T06:${String(m).padStart(2, "0")}:00Z`, deadline: "2026-11-10T02:00:00Z" },
      { date: "2026-11-10", days: [46, 47, 48, 49, 50], race: RACE_D2, at: (m) => `2026-11-10T06:${String(m).padStart(2, "0")}:00Z`, deadline: "2026-11-11T02:00:00Z" },
    ];
    await sql(`TRUNCATE race_results, race_entries, riders, rider_derived_abilities, rider_condition, training_day_runs, races, race_stage_schedule, race_simulation_runs, training_date_work,
        training_train_now_locks, training_race_loads, training_rider_ticks, training_condition_settlements, training_condition_timeout_outbox CASCADE;
      INSERT INTO riders VALUES('${A}','${TEAM}',false),('${B}','${TEAM}',false);
      INSERT INTO rider_derived_abilities VALUES('${A}',50,'{}'),('${B}',50,'{}');
      INSERT INTO rider_condition(rider_id,form,fatigue,updated_at) VALUES('${A}',50,32,'2026-11-08T20:00:00Z'),('${B}',50,32,'2026-11-08T20:00:00Z');
      INSERT INTO races(id,season_id) VALUES('${RACE}','${SEASON}'),('${RACE_D2}','${SEASON}');
      INSERT INTO race_stage_schedule VALUES('${RACE}',1,41,'2026-11-09T15:00:00Z'),('${RACE_D2}',1,46,'2026-11-10T15:00:00Z');`);
    const receipts = (rider, date) => count(`SELECT count(*) FROM training_rider_ticks WHERE rider_id='${rider}' AND tick_date='${date}'`);
    const intensity = (rider, date) => sql(`SELECT report->>'intensity' FROM training_rider_ticks WHERE rider_id='${rider}' AND tick_date='${date}' ORDER BY game_day LIMIT 1`);
    for (const d of DATES) {
      const work = JSON.parse(await sql(`SELECT register_training_date_work('${TEAM}','${SEASON}','${d.date}','{${d.days}}','{${A},${B}}',NULL,'${d.at(0)}')`));
      const open = work.opening_conditions;
      const commit = (riders, { deadlineReached = false, at = d.at(1), day = d.days[0] } = {}) => {
        const report = { condition_per_date: true, riders: riders.map(([rider, intensity]) => ({ rider_id: rider, game_day: day, intensity, condition_before_date: open[rider], condition_observed: open[rider], missing_evidence: [] })) };
        // Datoens sidste løbsdag afregner tilstanden (uændret: testen handler om kvitteringerne).
        const conditions = day === d.days.at(-1) ? riders.map(([rider]) => ({ ...open[rider], rider_id: rider })) : [];
        return sql(`SELECT commit_training_date_tick('${TEAM}','${SEASON}','senior',${day},'${d.date}','{${d.days}}','sweep',${lit(report)},'[]',${lit(conditions)},'[]','[]','[]','[]',${deadlineReached},'${at}')`);
      };
      // Autofyldet sætter A på datoens løb, efter at JS læste startlisten (ingen række).
      await sql(`INSERT INTO race_entries(race_id,rider_id,team_id,race_role,is_auto_filled,auto_filled_source) VALUES('${d.race}','${A}','${TEAM}','helper',true,'late_fill')`);
      // Forsøg 1 (gammel læsning: begge træner): triggeren afviser A, og hele holdets commit ruller tilbage.
      await assert.rejects(commit([[A, "normal"], [B, "normal"]]), (e) => /Race entry holds this training slot/.test(e.stderr));
      assert.equal(await receipts(B, d.date), 0, `${d.date}: B er rullet tilbage sammen med A`);
      // Forsøg 2 (ny læsning før fristen): A venter på løbet, B afregnes normalt.
      await commit([[B, "normal"]], { at: d.at(2) });
      assert.equal(await intensity(B, d.date), "normal", `${d.date}: B afregnet ved næste forsøg`);
      assert.equal(await receipts(A, d.date), 0, `${d.date}: A venter stadig`);
      // Fristen: A står som ukendt, og ledgeren tager imod.
      await commit([[A, "unknown_pending"]], { deadlineReached: true, at: d.deadline });
      assert.equal(await intensity(A, d.date), "unknown_pending", `${d.date}: A ukendt ved fristen`);
      // Datoens øvrige løbsdage er frie for begge; datoen lukkes, så næste dato kan åbnes.
      for (const day of d.days.slice(1)) await commit([[A, "normal"], [B, "normal"]], { deadlineReached: true, at: d.deadline, day });
      assert.equal(await count(`SELECT count(*) FROM training_condition_settlements WHERE rider_id='${B}' AND tick_date='${d.date}' AND status='complete'`), 1, `${d.date}: B's dato er afregnet færdig`);
    }
  });

  // Målinger på et hold med 25 ryttere, som alle har en startliste-række på datoens løb (den
  // dyreste vej for tick-triggeren: opslaget rammer, og etapen er simuleret, så intet afvises).
  // Autofyldet måles som én bulk-indsættelse på 25 ryttere x 8 fremtidige løb (hurtig sti) og
  // 25 ryttere på et forsinket løb (langsom sti med lås og opslag).
  await t.test("målinger: tick og bulk-autofyld med og uden triggerne", async (tt) => {
    const N = 25, RIDERS = Array.from({ length: N }, (_, i) => id(100 + i));
    const FUTURE = Array.from({ length: 8 }, (_, i) => id(700 + i));
    const ms = (out) => Number(/Time: ([\d.,]+) ms/.exec(out)?.[1]?.replace(",", "."));
    const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    let teamOpenings;
    const resetTeam = async () => {
      await sql(`TRUNCATE race_entries, riders, rider_derived_abilities, rider_condition, training_day_runs, races, race_stage_schedule, race_simulation_runs, training_date_work,
          training_train_now_locks, training_race_loads, training_rider_ticks, training_condition_settlements, training_condition_timeout_outbox CASCADE;
        INSERT INTO riders SELECT r::uuid,'${TEAM}',false FROM unnest(ARRAY['${RIDERS.join("','")}']) r;
        INSERT INTO rider_derived_abilities SELECT r::uuid,50,'{}' FROM unnest(ARRAY['${RIDERS.join("','")}']) r;
        INSERT INTO rider_condition(rider_id,form,fatigue,updated_at) SELECT r::uuid,50,32,'2026-11-08T20:00:00Z' FROM unnest(ARRAY['${RIDERS.join("','")}']) r;
        INSERT INTO races(id,season_id) VALUES('${RACE}','${SEASON}');
        INSERT INTO race_stage_schedule VALUES('${RACE}',1,41,'2026-11-09T15:00:00Z');
        INSERT INTO races(id,season_id) SELECT f::uuid,'${SEASON}' FROM unnest(ARRAY['${FUTURE.join("','")}']) f;
        INSERT INTO race_stage_schedule SELECT f::uuid,s,100+s,'2099-01-01T12:00:00Z'::timestamptz+(s||' days')::interval FROM unnest(ARRAY['${FUTURE.join("','")}']) f, generate_series(1,3) s;`);
      const work = JSON.parse(await sql(`SELECT register_training_date_work('${TEAM}','${SEASON}','${DATE}','{${DAYS}}','{${RIDERS}}',NULL,'${AT(0)}')`));
      teamOpenings = work.opening_conditions;
    };
    const teamTick = () => {
      const report = { condition_per_date: true, riders: RIDERS.map((r) => ({ rider_id: r, game_day: 41, intensity: "normal", condition_before_date: teamOpenings[r], condition_observed: teamOpenings[r], missing_evidence: [] })) };
      return `SELECT commit_training_date_tick('${TEAM}','${SEASON}','senior',41,'${DATE}','{${DAYS}}','sweep',${lit(report)},'[]','[]','[]','[]','[]','[]',false,'${AT(1)}')`;
    };
    const values = (races) => races.flatMap((race) => RIDERS.map((r) => `('${race}','${r}','${TEAM}','helper',true,'ai_generator')`)).join(",");
    const measure = async () => {
      const tick = [], future = [], delayed = [];
      for (let i = 0; i < 11; i += 1) {
        await resetTeam();
        // Tick: alle 25 står på datoens løb, og etapen er simuleret (ingen afvisning).
        await sql(`INSERT INTO race_entries(race_id,rider_id,team_id,race_role,is_auto_filled,auto_filled_source) VALUES ${values([RACE])};
          INSERT INTO race_simulation_runs(race_id,stage_number,entrant_snapshot) VALUES('${RACE}',1,'[]')`);
        // Varm måling: samme sætning køres først i en transaktion, der rulles tilbage, i samme
        // session, så plpgsql-oversættelsen og planerne ikke tælles med (dommerens fund).
        const timed = (text) => sql(`BEGIN;\n${text};\nROLLBACK;\n\\timing on\n${text};`).then(ms);
        tick.push(await timed(teamTick()));
        future.push(await timed(`INSERT INTO race_entries(race_id,rider_id,team_id,race_role,is_auto_filled,auto_filled_source) VALUES ${values(FUTURE)}`));
        await sql(`DELETE FROM race_entries WHERE race_id='${RACE}'; DELETE FROM training_rider_ticks;`);
        delayed.push(await timed(`INSERT INTO race_entries(race_id,rider_id,team_id,race_role,is_auto_filled,auto_filled_source) VALUES ${values([RACE])}`));
      }
      return { tick: median(tick), future: median(future), delayed: median(delayed) };
    };
    // Uden triggerne først, så "med" aldrig er den kolde første kørsel.
    await sql(`ALTER TABLE training_rider_ticks DISABLE TRIGGER training_rider_ticks_start_list_owns_date;
      ALTER TABLE race_entries DISABLE TRIGGER race_entries_z_start_list_owns_date;`);
    const off = await measure();
    await sql(`ALTER TABLE training_rider_ticks ENABLE TRIGGER training_rider_ticks_start_list_owns_date;
      ALTER TABLE race_entries ENABLE TRIGGER race_entries_z_start_list_owns_date;`);
    const on = await measure();
    for (const key of ["tick", "future", "delayed"]) {
      tt.diagnostic(`${key}: uden ${off[key].toFixed(2)} ms, med ${on[key].toFixed(2)} ms (median af 11)`);
      assert.ok(Number.isFinite(on[key]) && Number.isFinite(off[key]), key);
    }
  });
});
