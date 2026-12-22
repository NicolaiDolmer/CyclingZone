// #9302: the season cutover's injury reset on PostgreSQL (PGlite) with the real reset code and the
// real commit_season_cutover_reset. An expired injury used to keep its "race days left", and the
// game went on showing the rider as injured in the new season. Riders and numbers are made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { addTeam, buildDatabase, id, restClient, runCutover, S6, S7 } from './__fixtures__/cutoverTraining9704Db.js';

type Condition = { rider_id: string; form: number; injured_until: string | null; injury_cause: string | null; injury_end_game_day: number | null; injury_season_id: string | null; injury_race_days_left: number | null };
const TEAM = id(1);
const EXPIRED = id(11), ACTIVE = id(12), HEALTHY = id(13), PAUSE = id(14);
const HEALTHY_FIELDS = { injured_until: null, injury_cause: null, injury_end_game_day: null, injury_season_id: null, injury_race_days_left: null };

async function open(t: test.TestContext, mode: string) {
  const db = new PGlite();
  t.after(() => db.close());
  await buildDatabase(db);
  await addTeam(db, TEAM, [EXPIRED, ACTIVE, HEALTHY, PAUSE]);
  await db.query(`INSERT INTO app_config(key,value) VALUES('season_injury_reset_mode',$1::jsonb) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`, [JSON.stringify(mode)]);
  const injure = (rider: string, until: string, left: number) => db.query(
    `UPDATE rider_condition SET injured_until=$2, injury_cause='race_crash', injury_end_game_day=130, injury_season_id='${S6}', injury_race_days_left=$3 WHERE rider_id=$1`, [rider, until, left]);
  await injure(EXPIRED, '2026-12-20', 6);
  await injure(ACTIVE, '2027-01-04', 9);
  const riders = async () => {
    const { rows } = await db.query<{ c: Condition }>('SELECT to_jsonb(c) AS c FROM rider_condition c ORDER BY rider_id');
    return Object.fromEntries(rows.map(({ c }) => [c.rider_id, c]));
  };
  return { db, riders };
}
const injury = ({ injured_until, injury_cause, injury_end_game_day, injury_season_id, injury_race_days_left }: Condition) =>
  ({ injured_until, injury_cause, injury_end_game_day, injury_season_id, injury_race_days_left });

test('clear: the rest of an expired injury and an active injury both go, a healthy rider is untouched', async (t) => {
  const { db, riders } = await open(t, 'clear');
  assert.deepEqual(await runCutover(db, restClient(db), { stopAfter: 'resets' }), { status: 'stopped', phase: 'resets' });
  const after = await riders();
  for (const rider of [EXPIRED, ACTIVE, HEALTHY]) assert.deepEqual(injury(after[rider]), HEALTHY_FIELDS, rider);
});

test('clear: stopped at the injury reset nothing is half done, and the next run finishes it once', async (t) => {
  const { db, riders } = await open(t, 'clear');
  const client = restClient(db);
  const stopAt = (phase: string) => ({ ...client, rpc: (name: string, args: Record<string, unknown> = {}) => (name === 'commit_season_cutover_reset' && args.p_phase === phase
    ? Promise.resolve({ data: null, error: { code: '57014', message: 'stopped' } }) : client.rpc(name, args)) });
  const before = await riders();
  await assert.rejects(runCutover(db, stopAt('injury')), /stopped/);
  assert.deepEqual(injury((await riders())[EXPIRED]), injury(before[EXPIRED]), 'nothing written yet');

  // The worker's claim lasts 30 minutes; the next worker takes over after it.
  const later = { at: '2026-12-26T16:31:00Z', openedAt: '2026-12-26T16:40:00Z' };
  await assert.rejects(runCutover(db, stopAt('form'), later), /stopped/);
  assert.deepEqual(injury((await riders())[EXPIRED]), HEALTHY_FIELDS);

  // Injured in the break, after the reset has its receipt: a third run leaves him alone.
  await db.exec(`UPDATE rider_condition SET injured_until='2026-12-29', injury_cause='training_overload', injury_end_game_day=4, injury_season_id='${S7}', injury_race_days_left=5 WHERE rider_id='${PAUSE}'`);
  assert.deepEqual(await runCutover(db, client, { at: '2026-12-26T17:02:00Z', openedAt: '2026-12-26T17:10:00Z', stopAfter: 'resets' }), { status: 'stopped', phase: 'resets' });
  assert.equal((await riders())[PAUSE].injury_race_days_left, 5);
});

test('off, cap and light leave the rest of an expired injury as it is', async (t) => {
  for (const mode of ['off', 'cap', 'light']) {
    const { db, riders } = await open(t, mode);
    const before = await riders();
    await runCutover(db, restClient(db), { stopAfter: 'resets' });
    assert.deepEqual(injury((await riders())[EXPIRED]), injury(before[EXPIRED]), mode);
  }
});
