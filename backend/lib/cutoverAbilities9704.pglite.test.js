// #9704 + #8531: the season change lowers abilities, training raises them, and both save finished
// numbers computed from an earlier read. Neither may overwrite the other, whatever the order and
// whether the gradual decline (#8531) is on or off. The real engine, the real season development
// and the real migrations on PostgreSQL (PGlite). Riders and numbers are made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { developRidersForSeason } from './riderProgressionEngine.js';
import { prepareSeasonStartResets } from './seasonCutoverPreparation9302.js';
import { openPglite, source, transport } from './__fixtures__/trainingRaceSlot9248Schema.js';
import { createWorld, dateOf, RACER, S6, S7, TEAM } from './__fixtures__/trainingRaceSlot9248World.js';

const SATURDAY = dateOf('2026-12-26', S6, 41);
const BEFORE = new Date('2026-12-26T15:58:00Z'), CLAIM = '2026-12-26T16:00:00Z', OPENED = '2026-12-26T16:10:00Z', AFTER = new Date('2026-12-26T18:00:00Z');
const CLOSED = /Training is waiting for season publication/;
const GRADUAL = ['2026-12-22-8531-gradual-aging.sql', '2026-12-29-8531-aging-empty-groups.sql'];
const hasGradual = existsSync(new URL(`../../database/${GRADUAL[0]}`, import.meta.url));

/** The engine's client. `beforeRpc` runs right before a call: between the read and the save. */
function client(db, beforeRpc = null) {
  const inner = transport(db);
  return {
    from: table => Object.assign(inner.from(table), {
      async upsert(rows, { onConflict }) {
        const columns = Object.keys(rows[0]).join(',');
        await db.query(`INSERT INTO public.${table}(${columns}) SELECT ${columns} FROM jsonb_populate_recordset(NULL::public.${table},$1::jsonb) ON CONFLICT(${onConflict}) DO NOTHING`, [JSON.stringify(rows)]);
        return { error: null };
      },
    }),
    async rpc(name, args) {
      await beforeRpc?.(name);
      if (name !== 'read_season_cutover_preparation') return inner.rpc(name, args);
      // Returns a whole row, which PostgREST hands over as JSON.
      const { rows } = await db.query('SELECT to_jsonb(public.read_season_cutover_preparation($1,$2)) AS row', [args.p_from_season_id, args.p_to_season_id]);
      return { data: rows[0].row, error: null };
    },
  };
}

async function openWorld(t, { gradual }) {
  const db = await openPglite(t, { now: BEFORE.toISOString() });
  await db.exec(`CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'service_role'::text $$;
    CREATE TABLE IF NOT EXISTS public.sale_escrows(status text);
    CREATE TABLE IF NOT EXISTS public.season_end_claims(season_id uuid PRIMARY KEY, claimed_at timestamptz NOT NULL);
    -- The rank rollover (#9302) has its own tests; here it only has to exist.
    CREATE FUNCTION public.apply_global_rank_season_rollover(uuid) RETURNS text LANGUAGE sql AS $$ SELECT 'applied' $$;`);
  for (const name of ['2026-07-20-rider-development-atomic-rpc.sql', '2026-09-10-5073-retirement-notice-column.sql', '2026-09-15-5268-mental-abilities.sql',
    '2026-09-20-5443-rider-production-value-model.sql', '2026-11-20-6110-rider-wear.sql', '2026-12-08-9302-season-cutover.sql', '2026-12-08-9302-season-resume.sql',
    '2026-12-18-9435-training-midnight-from.sql', '2026-12-22-9588-midnight-safe-read.sql', '2026-12-22-9704-cutover-training-apart.sql', ...(hasGradual ? GRADUAL : [])]) {
    try { await db.exec(await source(name)); } catch (error) { throw new Error(`${name}: ${error.message}`, { cause: error }); }
  }
  // The rider is 30 in season 6 and 31 in season 7: he still gains on Saturday and declines from
  // the change. His form and fatigue already stand where the resets put them, so only the
  // abilities tell that the season changed.
  const w = await createWorld(db, { riders: [RACER] });
  await db.query(`UPDATE rider_derived_abilities SET ability_progress='{"climbing":0.9999}', ability_caps='{"climbing":99}' WHERE rider_id=$1`, [RACER]);
  if (gradual) await db.query("UPDATE app_config SET value='\"on\"' WHERE key='gradual_aging_8531'");
  await w.open(SATURDAY);
  return { ...w, db };
}

/** The season change in the worker's order. `between(phase)` runs after each step. */
async function changeSeason(db, { between = async () => {}, beforeRpc = null } = {}) {
  const supabase = client(db, beforeRpc);
  const must = async (name, args) => {
    const { data, error } = await supabase.rpc(name, args);
    if (error) throw new Error(`${name}: ${error.message}`);
    return data;
  };
  const identity = { p_from: S6.id, p_to: S7.id, p_token: randomUUID() };
  assert.equal((await must('claim_season_cutover', { ...identity, p_now: CLAIM })).status, 'claimed');
  await between('claim');
  for (const phase of ['standings', 'movement', 'season_end']) await must('record_season_cutover_progress', { ...identity, p_phase: phase, p_now: CLAIM });
  await developRidersForSeason({ supabase, seasonId: S7.id, seasonNumber: S7.number, now: new Date(CLAIM), notify: false,
    loadAgingCfgFn: async () => null, seasonLoadByRider: new Map(), ridersInActiveStageRaceFn: async () => new Set() });
  await between('aging');
  await prepareSeasonStartResets({ supabase, fromSeasonId: S6.id, season: { ...S7, start_date: '2026-12-27' }, now: new Date(CLAIM) });
  await must('record_season_cutover_progress', { ...identity, p_phase: 'season_start', p_now: CLAIM });
  assert.equal((await must('publish_ready_season_cutover', { p_from_season_id: S6.id, p_to_season_id: S7.id, p_now: OPENED, p_check_only: false })).status, 'published');
}

const train = async (w, now, { days = SATURDAY.gameDays, beforeSave = null } = {}) => {
  for (const day of days) await w.runDay(SATURDAY, day, now, { supabase: client(w.db, beforeSave && onceBefore('commit_training_date_tick', beforeSave)) });
};
const abilities = async db => {
  const { rows: [{ row }] } = await db.query('SELECT to_jsonb(a) AS row FROM rider_derived_abilities a WHERE rider_id=$1', [RACER]);
  return Object.fromEntries(Object.entries(row).filter(([, value]) => Number.isInteger(value)));
};
const once = work => { let done = false; return async () => { if (!done) { done = true; await work(); } }; };
const onceBefore = (rpcName, work) => { const run = once(work); return name => (name === rpcName ? run() : null); };

const ORDERS = {
  'training before the change': async w => { await train(w, BEFORE); await changeSeason(w.db); },
  // The run read the abilities before the change and saves after the opening.
  'the whole change between training\'s read and save': async w => {
    await assert.rejects(train(w, BEFORE, { beforeSave: () => changeSeason(w.db) }), CLOSED);
    assert.deepEqual(await w.ticks(RACER), {}, 'nothing was saved');
    await train(w, AFTER);
  },
  'training after the change': async w => { await changeSeason(w.db); await train(w, AFTER); },
};

async function play(t, order, gradual) {
  const w = await openWorld(t, { gradual });
  const start = await abilities(w.db);
  await ORDERS[order](w);
  assert.equal(Object.keys(await w.ticks(RACER)).length, 5, 'five receipts');
  assert.equal(await w.status(SATURDAY), 'complete', 'no quarantine');
  const planned = gradual ? (await w.db.query('SELECT ability, count(*)::int AS points FROM rider_aging_plan GROUP BY 1')).rows : [];
  const end = await abilities(w.db);
  // With the switch on the points are still to fall; the rider's result is the level minus them.
  for (const { ability, points } of planned) end[ability] -= points;
  return { start, end, planned: planned.length };
}

for (const gradual of [false, true]) {
  test(`#9704/#8531 the same rider ends the same in every order (gradual decline ${gradual ? 'on' : 'off'})`, {
    skip: gradual && !hasGradual && `${GRADUAL} is not in the repo yet`,
  }, async t => {
    const reference = await play(t, 'training after the change', gradual);
    assert.ok(Object.keys(reference.end).some(key => reference.end[key] < reference.start[key]), 'the change lowers something');
    if (gradual) assert.ok(reference.planned > 0, 'the decline is planned');
    for (const order of Object.keys(ORDERS)) {
      assert.deepEqual((await play(t, order, gradual)).end, reference.end, order);
    }
    // Both changes are in the result: one gained, and the decline on top of it.
    const w = await openWorld(t, { gradual });
    await train(w, BEFORE);
    assert.equal((await abilities(w.db)).climbing, reference.start.climbing + 1, 'Saturday gives him a point');
    assert.equal(reference.end.climbing, reference.start.climbing + 1 - (await declineOnly(t)).climbing);
  });
}

/** What the change alone takes from the rider. */
async function declineOnly(t) {
  const w = await openWorld(t, { gradual: false });
  const start = await abilities(w.db);
  await changeSeason(w.db);
  const end = await abilities(w.db);
  return Object.fromEntries(Object.keys(start).map(key => [key, start[key] - end[key]]));
}

test('#9704 the season development reads and writes with training closed, so it never overwrites a gain', async t => {
  const w = await openWorld(t, { gradual: false });
  const refused = () => assert.rejects(train(w, new Date(CLAIM), { days: [41] }), CLOSED);
  // Between the development's own read and its first save as well.
  const attempts = [];
  await changeSeason(w.db, {
    between: async phase => { await refused(); attempts.push(phase); },
    beforeRpc: onceBefore('apply_rider_development', async () => { await refused(); attempts.push('development'); }),
  });
  assert.deepEqual(attempts, ['claim', 'development', 'aging']);
  assert.deepEqual(await w.ticks(RACER), {});
});

test('#9704 a receipt the season left behind can still be corrected after the opening', async t => {
  const w = await openWorld(t, { gradual: false });
  await train(w, BEFORE, { days: [41] });
  await changeSeason(w.db);
  // Only a new receipt says what its numbers were computed from; an update of an old one is no training.
  await w.db.query('UPDATE training_rider_ticks SET report = report WHERE rider_id=$1 AND team_id=$2', [RACER, TEAM]);
  await train(w, AFTER);
  assert.equal(await w.status(SATURDAY), 'complete');
});
