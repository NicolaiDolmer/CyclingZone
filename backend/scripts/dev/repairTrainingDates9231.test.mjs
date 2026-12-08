import test from 'node:test';
import assert from 'node:assert/strict';
import { backupSql } from './resettle6490CancelledRaceSlot.mjs';
import { parseRepairArgs, assertRepairPlanDate, summarizeActiveManagerDates, countIncompleteRiderDates } from './repairTrainingDates9231.mjs';

test('P14b: repair defaults to dry-run and only owner-approved, date-specific plans are accepted', () => {
  const date = '2026-12-04';
  const dateArg = '--tick-date=' + date;
  const hash = '--approved-hash=' + '0'.repeat(64);
  assert.equal(parseRepairArgs([dateArg, '--as-of=2026-12-08T10:00:00Z']).apply, false);
  assert.throws(() => parseRepairArgs([dateArg, '--apply', '--plan=p', hash]), /owner go/);
  assert.throws(() => parseRepairArgs(['--tick-date=2026-12-06', '--print-backup-sql']), /repair date/);
  assert.equal(parseRepairArgs([dateArg, '--apply', '--plan=p', hash, '--owner-go=kør']).apply, true);
  const plan = { through: date, plans: [{ days: [{ tickDate: date }] }] };
  assert.doesNotThrow(() => assertRepairPlanDate(plan, date));
  plan.plans[0].days.push({ tickDate: '2026-12-03' });
  assert.throws(() => assertRepairPlanDate(plan, date), /outside the selected repair date/);
});

test('P14a: count only eligible active S6 manager teams, including missing registrations', () => {
  const date = '2026-12-04';
  const team = id => ({ id, user_id: id, created_at: '2026-12-01T10:00:00Z' });
  const teams = [
    team('complete'), team('missing'), { ...team('ai'), is_ai: true },
    { ...team('parked'), parked_at: '2026-12-03T10:00:00Z' },
    { ...team('frozen'), is_frozen: true }, { ...team('unowned'), user_id: null },
    { ...team('new'), created_at: '2026-12-05T00:00:00Z' },
  ];
  const works = [{ team_id: 'complete', season_id: 's6', tick_date: date, status: 'complete',
    expected_rider_ids: ['a', 'b'], quarantined_rider_ids: [] }];
  const summary = summarizeActiveManagerDates({ teams, works, tickDate: date, seasonId: 's6' });
  assert.deepEqual([...summary.teamIds], ['complete', 'missing']);
  assert.deepEqual(summary.statuses, { complete: 1, missing_registration: 1 });
  assert.equal(summary.expectedRiders, 2);
  assert.equal(parseRepairArgs(['--tick-date=' + date, '--verify']).verify, true);
  works[0].game_days = [24, 25, 26, 27, 28];
  const settlements = ['a', 'b'].map(rider_id => ({ rider_id, team_id: 'complete', status: 'complete' }));
  const ticks = ['a', 'b'].flatMap(rider_id => works[0].game_days.map(game_day => ({ rider_id, game_day })));
  assert.equal(countIncompleteRiderDates({ scope: summary, settlements, ticks }), 0);
  assert.equal(countIncompleteRiderDates({ scope: summary, settlements, ticks: ticks.slice(1) }), 1);
  assert.equal(countIncompleteRiderDates({ scope: summary, settlements, ticks,
    eligibleRiders: [{ id: 'outside_frozen_roster' }], incidentStarters: [{ rider_id: 'incident_starter' }] }), 2);
});

test('P14b: the incident backup uses a fresh archive separate from the previous owner-approved repair', () => {
  const sql = backupSql('2026-12-04', { incidentRepair: true });
  assert.match(sql, /CREATE TABLE public\.backup_9231_resettle_20261204 AS/);
  assert.doesNotMatch(sql, /IF NOT EXISTS|backup_6490/);
});
