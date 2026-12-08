import test from "node:test";
import assert from "node:assert/strict";
import { isTrainingReservationHeldError, runTeamTrainingDay } from "./dailyTrainingEngine.js";
import { resolveTrainingDateReadiness } from "./trainingDateReadiness.js";
import { settleWholeDayPress } from "./trainNowWholeDay.js";
import { recoverInstantTrainingBeforeStage } from "./trainNowInstantRecovery7737.js";
import { setupTrainingRaceSlotPg17 } from "./__fixtures__/trainingRaceSlot9248Schema.js";

const port = process.env.RACE_SLOT_PG_PORT;

// Translate the query shapes used by the engine to PostgreSQL, including
// the real named-argument RPC calls. No canned table rows or RPC results.
function identifier(name) {
  assert.match(name, /^[a-z_][a-z_0-9]*$/i);
  return '"' + name + '"';
}

function projection(name) {
  if (name === '*') return name;
  return name.split(',').map(col => {
    const [alias, expression] = col.trim().split(':');
    if (!expression && !alias.includes('->')) return identifier(alias);
    const [jsonColumn, op, jsonKey] = (expression ?? alias).split(/(->>?)/);
    return identifier(jsonColumn) + op + "'" + identifier(jsonKey).slice(1,-1) + "' AS " + identifier(expression ? alias : jsonKey);
  }).join(',');
}

function transport(connection) {
  const sql = (text, values = []) => connection.query(text, values);
  const apiResult = async callback => {
    try { return { data: await callback(), error: null }; }
    catch (error) {
      if (!error.code) throw error;
      return { data: null, error };
    }
  };
  return {
    rpc(name, args) {
      return apiResult(async () => {
        const params = Object.entries(args);
        const asJson = key => ['p_report','p_abilities','p_conditions','p_history','p_race_history','p_scores','p_race_loads'].includes(key);
        const argsSql = params.map(([key], i) => identifier(key) + ' => $' + (i + 1)).join(',');
        const values = params.map(([key, val]) => asJson(key) ? JSON.stringify(val) : val);
        const { rows } = await sql('SELECT public.' + identifier(name) + '(' + argsSql + ') AS value', values);
        return rows[0].value;
      });
    },
    from(table) {
      const qualified = 'public.' + identifier(table);
      let fields = '*', single = false, patch = null, offset = null, limit = null;
      const where = [], order = [], values = [];
      const value = input => { values.push(input); return '$' + values.length; };
      const filter = (col, op, rhs) => where.push(identifier(col) + ' ' + op + ' ' + value(rhs));
      const query = {
        select(cols) { fields = cols; return query; },
        update(next) { patch = next; return query; },
        eq(col, rhs) { filter(col, '=', rhs); return query; },
        neq(col, rhs) { filter(col, '<>', rhs); return query; },
        gte(col, rhs) { filter(col, '>=', rhs); return query; },
        lte(col, rhs) { filter(col, '<=', rhs); return query; },
        lt(col, rhs) { filter(col, '<', rhs); return query; },
        gt(col, rhs) { filter(col, '>', rhs); return query; },
        in(col, rhs) { where.push(identifier(col) + ' = ANY(' + value(rhs) + ')'); return query; },
        is(col, rhs) { assert.equal(rhs, null); where.push(identifier(col) + ' IS NULL'); return query; },
        not(col, op, rhs) { assert.equal(op, 'is'); assert.equal(rhs, null); where.push(identifier(col) + ' IS NOT NULL'); return query; },
        order(col, { ascending = true } = {}) { order.push(identifier(col) + (ascending ? ' ASC' : ' DESC')); return query; },
        range(from, to) { offset = from; limit = to - from + 1; return query; },
        limit(count) { limit = count; return query; },
        maybeSingle() { single = true; return query; },
        then(done, failed) {
          return apiResult(async () => {
            const predicate = where.length ? ' WHERE ' + where.join(' AND ') : '';
            const orderBy = order.length ? ' ORDER BY ' + order.join(',') : '';
            const pagination = (limit === null ? '' : ' LIMIT ' + value(limit)) + (offset === null ? '' : ' OFFSET ' + value(offset));
            const returning = projection(fields);
            const statement = patch ? 'UPDATE ' + qualified + ' SET ' + Object.entries(patch).map(([key, input]) => identifier(key) + '=' + value(input)).join(',')
              + predicate + ' RETURNING ' + returning : 'SELECT ' + returning + ' FROM ' + qualified + predicate + orderBy + pagination;
            const wrapped = patch ? 'WITH q AS (' + statement + ') SELECT row_to_json(q) AS value FROM q'
              : 'SELECT row_to_json(q) AS value FROM (' + statement + ') q';
            const { rows } = await sql(wrapped, values);
            if (single) assert.ok(rows.length <= 1, 'maybeSingle must not discard extra rows');
            return single ? rows[0]?.value ?? null : rows.map(row => row.value);
          }).then(done, failed);
        }
      };
      return query;
    }
  };
}

const id = n => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
const rider = id(11), availableRider = id(12), team = {id:id(2)};
const raceId = id(3), season = {id:id(4), number:6}, user = id(5);
const tickDate = '2026-12-05', gameDays = [41,42,43,44,45], available = [rider, availableRider];
const now = new Date(tickDate + 'T09:00:00Z');
const at = new Date(tickDate + 'T13:00:00Z');
const deadlineAt = new Date('2026-12-06T01:00:00Z');


async function receipts(db) {
  const { rows } = await db.query("SELECT rider_id, game_day, report->>'intensity' AS intensity FROM training_rider_ticks ORDER BY rider_id,game_day");
  return rows;
}

async function seed(db, supabase) {
  await db.query(`
    INSERT INTO public.users(id,email,username) VALUES ('${user}','test@example.invalid','training_9248');
    INSERT INTO public.league_divisions(id,tier,pool_index,label) VALUES (10,1,1,'Local test') ON CONFLICT DO NOTHING;
    INSERT INTO public.teams(id,user_id,name,league_division_id) VALUES ('${team.id}','${user}','Local training team',10);
    INSERT INTO public.seasons(id,number,status,start_date,end_date) VALUES ('${season.id}',6,'active','2026-12-01','2026-12-21');
    INSERT INTO public.riders(id,team_id,firstname,lastname,birthdate,primary_type,secondary_type,potentiale) VALUES
      ('${rider}','${team.id}','Race','Rider','2001-01-03','rouleur','climber',4),
      ('${availableRider}','${team.id}','Free','Rider','2001-01-03','rouleur','climber',4);
    INSERT INTO public.rider_derived_abilities(rider_id,climbing,time_trial,sprint,punch,endurance,cobblestone,acceleration,recovery,tactics,positioning)
      SELECT id,50,50,50,50,50,50,50,50,50,50 FROM public.riders WHERE team_id='${team.id}';
    INSERT INTO public.rider_condition(rider_id, form, fatigue, updated_at)
      SELECT id, 50, 20, '2026-12-04T20:00:00Z' FROM public.riders WHERE team_id='${team.id}'
      ON CONFLICT (rider_id) DO UPDATE SET form=excluded.form, fatigue=excluded.fatigue, updated_at=excluded.updated_at;
    INSERT INTO public.training_plans(rider_id,team_id,season_id,focus,intensity)
      SELECT id, '${team.id}', '${season.id}', 'tempo', 'normal' FROM public.riders WHERE team_id='${team.id}';
    INSERT INTO public.races(id,season_id,name,league_division_id) VALUES ('${raceId}','${season.id}','Slot 43',10);
    INSERT INTO public.race_stage_schedule(race_id,stage_number,game_day,scheduled_at) VALUES ('${raceId}',1,43,'${at.toISOString()}');
    INSERT INTO public.race_entries(race_id,rider_id,team_id) VALUES ('${raceId}','${rider}','${team.id}');
    INSERT INTO public.app_config(key,value) VALUES ('training_condition_per_date','true'),('training_tick_per_race_day','true'),('race_day_engine_enabled','true')
      ON CONFLICT(key) DO UPDATE SET value=excluded.value;
    INSERT INTO public.training_train_now_locks(rider_id,tick_date,season_id,team_id,pressed_at)
      SELECT id, '${tickDate}', '${season.id}', '${team.id}', '${now.toISOString()}' FROM public.riders WHERE team_id='${team.id}';
  `);
  const result = await supabase.rpc('register_training_date_work', {
    p_team_id:team.id, p_season_id:season.id, p_tick_date:tickDate, p_game_days:gameDays,
    p_expected_rider_ids:available, p_deadline_at:deadlineAt.toISOString(), p_registered_at:now.toISOString(),
  });
  assert.ifError(result.error);
  const work = result.data;
  assert.equal(work.chronological_slots_9248,true);
  return work;
}

async function recordStage(db) {
  const snapshot = JSON.stringify([rider]);
  const loads = JSON.stringify([{rider_id:rider,load:8}]);
  await db.query('INSERT INTO public.race_simulation_runs(race_id,stage_number,seed,entrant_snapshot,input_checksum,condition_load_snapshot) VALUES ($1,1,1,$2,2026,$3)',[raceId,snapshot,loads]);
  await db.query('SELECT public.record_training_race_load($1,1,$2)', [raceId,loads]);
  await db.query("INSERT INTO public.race_results(race_id,stage_number,rider_id,team_id,result_type,rank) VALUES ($1,1,$2,$3,'stage',1)",[raceId,rider,team.id]);
  await db.query("UPDATE public.races SET stages_completed=1,status='completed' WHERE id=$1",[raceId]);
}

test("#9248 PG17: a lost press resumes before its stage, then settles the rest exactly once", { skip: !port }, async (t) => {
  const db = await setupTrainingRaceSlotPg17(t, port);
  const supabase = transport(db);
  const work = await seed(db, supabase);
  const readReadiness = async () => {
    const load = async (table) => (await db.query("SELECT * FROM public." + identifier(table))).rows;
    const [stages, races, entries, runs, results, loads, locks] = await Promise.all([
      "race_stage_schedule", "races", "race_entries", "race_simulation_runs", "race_results",
      "training_race_loads", "training_train_now_locks",
    ].map(load));
    const frozenEntries = locks.flatMap((lock) => lock.instant_entry_snapshot
      ? [{ rider_id: lock.rider_id, slots: lock.instant_entry_snapshot.slots }] : []);
    return resolveTrainingDateReadiness({ tickDate, now, riderIds: available, stages, races, entries, runs, results, loads, frozenEntries });
  };
  const readiness = await readReadiness();
  assert.deepEqual(readiness.unresolvedSlotsByRider[rider], [{ raceId, stageNumber: 1, gameDay: 43 }]);
  const press = { supabase, team, season, now, tickDate, work, available, readiness, pressedAt: now.toISOString(),
    runDay: runTeamTrainingDay, readReadiness, instant: true };
  const interrupt = new Error('test interruption');
  await assert.rejects(() => settleWholeDayPress({...press,
    timing:{step: (name, action) => {if (name === 'run_day_2') throw interrupt; return action();}}
  }), e => e === interrupt);
  assert.deepEqual((await receipts(db)).map(row=>row.game_day), [41,41]);
  await recoverInstantTrainingBeforeStage({supabase,raceId,stageNumber:1,seasonId:season.id,seasonNumber:season.number,now:at});
  assert.deepEqual((await receipts(db)).map(row=>row.game_day),[41,42,41]);
  await recordStage(db);
  const raceTick = await runTeamTrainingDay({supabase,teamId:team.id,seasonId:season.id,seasonNumber:season.number,tickDateOverride:tickDate,
    executedBy:'assistant',now:at,gameDay:43,dateGameDays:gameDays,eligibleRiderIds:[rider],raceSessionRiderIds:new Set([rider])});
  assert.equal(raceTick.alreadyRan,false);
  const settledReadiness = await readReadiness();
  assert.deepEqual(settledReadiness.unresolvedSlotsByRider, {});
  const finished = await settleWholeDayPress({ ...press, now: at, readiness: settledReadiness });
  assert.equal(finished.status,200);
  const expected = gameDays.map((gameDay) => ({ rider_id: rider, game_day: gameDay, intensity: gameDay === 43 ? "race" : "normal" }))
    .concat(gameDays.map((gameDay) => ({ rider_id: availableRider, game_day: gameDay, intensity: "normal" })));
  assert.deepEqual(await receipts(db), expected);
  assert.deepEqual((await db.query("SELECT status FROM training_date_work")).rows, [{ status: "complete" }]);
  assert.deepEqual((await db.query("SELECT status FROM training_condition_settlements ORDER BY rider_id")).rows,
    [{ status: "complete" }, { status: "complete" }]);
  assert.equal((await db.query("SELECT consumed_at IS NOT NULL AS consumed FROM training_race_loads")).rows[0].consumed, true);

  const repeated = await settleWholeDayPress({ ...press, now: at, readiness: settledReadiness });
  assert.equal(repeated.status, 200);
  assert.deepEqual(await receipts(db), expected);
});

test("#9248 PG17: a stale sweep rolls back its whole slot, alerts once and resumes", { skip: !port }, async (t) => {
  const db = await setupTrainingRaceSlotPg17(t, port);
  const supabase = transport(db);
  await seed(db, supabase);

  const run = (gameDay, override = {}) => runTeamTrainingDay({
    supabase, teamId: team.id, seasonId: season.id, seasonNumber: season.number,
    now: at, tickDateOverride: tickDate, gameDay, dateGameDays: gameDays,
    executedBy: "assistant", eligibleRiderIds: available, ...override,
  });
  const state = async () => ({
    receipts: await receipts(db),
    abilities: (await db.query("SELECT * FROM rider_derived_abilities ORDER BY rider_id")).rows,
    conditions: (await db.query("SELECT * FROM rider_condition ORDER BY rider_id")).rows,
    scores: (await db.query("SELECT * FROM rider_training_scores ORDER BY rider_id, game_day")).rows,
  });

  await run(41);
  const beforeEarlyStage = await state();
  const early = await run(43, { eligibleRiderIds: [rider], raceSessionRiderIds: new Set([rider]) });
  assert.equal(early.alreadyRan, true, "the early stage cannot cross the missing slot 42");
  assert.deepEqual(await state(), beforeEarlyStage);
  await run(42);

  // The worker has no readiness slot for the stored entry. Only the guard in
  // the actual commit RPC can catch this stale decision and roll back both riders.
  const beforeConflict = await state();
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(() => run(43), isTrainingReservationHeldError);
    assert.deepEqual(await state(), beforeConflict);
  }
  assert.deepEqual((await db.query("SELECT race_slot_conflicts FROM training_condition_timeout_outbox")).rows,
    [{ race_slot_conflicts: { 43: true } }]);
  assert.deepEqual((await db.query("SELECT status FROM training_date_work")).rows, [{ status: "partial" }]);

  await recordStage(db);
  for (const day of [43, 44, 45]) await run(day);
  assert.deepEqual((await receipts(db)).map(({ intensity }) => intensity),
    ["normal", "normal", "race", "normal", "normal", ...gameDays.map(() => "normal")]);
  assert.deepEqual((await db.query("SELECT status FROM training_date_work")).rows, [{ status: "complete" }]);
  const settled = await state();
  for (const day of gameDays) assert.equal((await run(day)).alreadyRan, true);
  assert.deepEqual(await state(), settled);
});

test("#9339 A2 PG17: a completed stage keeps its receipt and the next two game days consume the injury", { skip: !port }, async (t) => {
  const db = await setupTrainingRaceSlotPg17(t, port);
  const supabase = transport(db);
  await seed(db, supabase);

  const run = (gameDay, override = {}) => runTeamTrainingDay({
    supabase, teamId: team.id, seasonId: season.id, seasonNumber: season.number,
    now: at, tickDateOverride: tickDate, gameDay, dateGameDays: gameDays,
    executedBy: "assistant", eligibleRiderIds: available, ...override,
  });
  const result = () => db.query(
    "SELECT game_day, report->>'intensity' AS intensity, report->'injured' AS injured FROM training_rider_ticks WHERE rider_id=$1 ORDER BY game_day",
    [rider],
  );

  await run(41);
  await run(42);
  await recordStage(db);
  await run(43);
  const original = (await result()).rows;
  assert.equal(original[2].intensity, "race");

  // A crash on field 43 leaves two race days, both after the recorded stage.
  await db.query(
    "UPDATE rider_condition SET injured_until=$1, injury_end_game_day=45, injury_season_id=$2, injury_race_days_left=2, updated_at=$4 WHERE rider_id=$3",
    [tickDate, season.id, rider, at.toISOString()],
  );
  await run(44);
  await run(45);
  assert.deepEqual((await result()).rows, [
    ...original,
    { game_day: 44, intensity: "rest", injured: true },
    { game_day: 45, intensity: "rest", injured: true },
  ]);
});
