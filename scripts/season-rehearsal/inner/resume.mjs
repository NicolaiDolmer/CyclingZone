// RS: a stage race is stopped the hard way right after a stage's result is saved, and the game's own scheduler takes the stage up again
// (#9615, race_stage_atomic_resume_9615). digest.mjs compares the outcome row for row with the same stage run without a stop.
//   --part=ready --at=middle | last   picks a race, and runs it up to a stage in the middle, or up to its last stage
//   --part=stage    runs the next stage; with --kill=rpc:... it is stopped when that call has answered. Without, its notices are saved
//   --part=stopped  right after the stop: is the result there, the timeline not, and the marker only with the switch on?
//   --part=resume   the scheduler is asked twice. On: it finishes the stage once. Off: the stage stays without its timeline
//   --switch=on | off   what the switch is set to. The game itself must read it that way
// A number that would be green because there was nothing to look at is red instead.
import { readFileSync, writeFileSync } from 'node:fs';
import { argument, openDatabase, openGame, result, run, S7 } from './lib.mjs';

const NOTICES_FILE = '/out/resume-notices.json';

/** A senior stage race with at least two stages left. One production has begun comes first, then the one with the fewest left. */
export const RACE = `SELECT r.id, r.stages FROM races r WHERE r.season_id = '${S7}' AND COALESCE(r.squad, 'senior') = 'senior' AND r.race_type = 'stage_race' AND r.stages >= 3
    AND r.status <> 'completed' AND r.finalize_state IS NULL AND COALESCE(r.stages_completed, 0) <= r.stages - 2
    AND EXISTS (SELECT 1 FROM teams t WHERE t.league_division_id = r.league_division_id AND NOT t.is_ai)
    AND (SELECT count(*) FROM race_stage_profiles p WHERE p.race_id = r.id) >= r.stages
  ORDER BY COALESCE(r.stages_completed, 0) = 0, r.stages - COALESCE(r.stages_completed, 0),
    (SELECT s.scheduled_at FROM race_stage_schedule s WHERE s.race_id = r.id AND s.stage_number = COALESCE(r.stages_completed, 0) + 1), r.id LIMIT 1`;

const STATE = `SELECT r.id, r.stages, r.status, COALESCE(r.stages_completed, 0) AS done, r.finalize_state AS marker,
    (SELECT count(*)::int FROM race_results x WHERE x.race_id = r.id AND x.stage_number = COALESCE(r.stages_completed, 0) AND x.rider_id IS NOT NULL) AS results,
    (SELECT count(*)::int FROM race_stage_timelines x WHERE x.race_id = r.id AND x.stage_number = COALESCE(r.stages_completed, 0) AND jsonb_array_length(to_jsonb(x.events)) > 0) AS timelines
  FROM races r JOIN rehearsal.resume_race USING (id)`;

/** Who was told what about the race, without ids and times. A notice sent twice counts two. */
export const NOTICES = `SELECT md5((to_jsonb(n) - ARRAY['id', 'created_at', 'is_read'])::text) AS print, count(*)::int AS n FROM notifications n
  WHERE n.related_id::text = (SELECT id::text FROM rehearsal.resume_race) GROUP BY 1 ORDER BY 1`;

const state = async (db) => {
  const [race] = await db.query(STATE);
  if (!race) throw new Error('no race');
  return race;
};

/** Every row in the copy that says a race was left in the middle of a stage. None may be there when the switch is turned on. */
export const OLD_MARKERS = `SELECT count(*) FROM races WHERE finalize_state IS NOT NULL`;

export async function ready({ db, at, game, report }) {
  if (at === 'middle') {
    report('J16', await db.count(OLD_MARKERS));
    await db.query(`CREATE TABLE rehearsal.resume_race AS ${RACE}`);
  } else if (at !== 'last') throw new Error('at');
  let race = await state(db);
  const wanted = at === 'last' ? race.stages - 1 : Math.max(1, race.done);
  while (race.done < wanted) {
    const before = race.done;
    await game.next(race);
    race = await state(db);
    if (race.done !== before + 1) break;
  }
  // The stage that is stopped has one before it, and in the middle also one after it.
  report('J01', race.done === wanted && race.results > 0 && race.timelines === 1 && race.marker === null ? 0 : 1);
}

/** The next stage, run as the scheduler does. A stop never gets past game.next. */
export async function stage({ db, game, report, save }) {
  const before = await state(db);
  await game.next(before);
  const after = await state(db);
  report('J01', after.done === before.done + 1 && after.results > 0 && after.timelines === 1 && after.marker === null ? 0 : 1);
  save(await db.query(NOTICES));
}

export async function stopped({ db, on, report }) {
  const race = await state(db);
  report('J02', race.done > 1 && race.results > 0 ? 0 : 1);
  const { marker } = race;
  const marked = marker?.stage_index === race.done - 1 && marker.stage_number === race.done && marker.final === (race.done === race.stages) && marker.done?.join() === 'write';
  // A timeline already there would mean that the stop came too late to prove anything.
  report('J12', (race.timelines ? 1 : 0) + (on ? !marked : marker !== null));
}

export async function resume({ db, on, game, report, saved }) {
  const before = await state(db);
  const first = await game.schedule(before);
  const race = await state(db);
  const second = await game.schedule(race);
  const same = JSON.stringify(await state(db)) === JSON.stringify(race) && second.length === 0;
  if (!on) {
    // The fault the switch removes. Were the timeline there, this case could not see that fault.
    report('J17', first.length === 0 && same && race.timelines === 0 ? 0 : 1);
    return;
  }
  report('J13', first.length === 1 && first[0].resume === true && first[0].stageIndex === before.done - 1 && same && race.done === before.done && race.marker === null
    && (race.status === 'completed') === (race.done === race.stages) ? 0 : 1);
  report('J03', race.timelines === 1 ? 0 : 1);
  const notices = await db.query(NOTICES);
  if (!saved.length) report('I10', 0, 0, 'skip');
  else report('I10', JSON.stringify(notices) === JSON.stringify(saved) ? 0 : 1);
}

/** How many of the switches the case stands on the game does not read as it should. */
export async function wrongSwitches({ game, readers, on }) {
  const [atomic, ...others] = await Promise.all(readers.map((read) => read(game)));
  return (on === null || atomic === on ? 0 : 1) + others.filter((value) => value !== true).length;
}

async function theGame(supabase) {
  const { runAdminSimulateStage } = await import('/app/backend/lib/adminSimulateRace.js');
  const { makeEnsureSeasonStandings } = await import('/app/backend/lib/seasonStandingsBootstrap.js');
  const { updateStandings } = await import('/app/backend/lib/economyEngine.js');
  const { runStageScheduler } = await import('/app/backend/lib/stageScheduler.js');
  const { isRaceEngineV2Enabled } = await import('/app/backend/lib/raceEngineFlag.js');
  const { emitRaceResultNotifications, emitStageResultNotifications } = await import('/app/backend/lib/notificationService.js');
  const ensureSeasonStandings = makeEnsureSeasonStandings(supabase);
  // As cron.js does it, without the Discord message.
  const raceStage = ({ raceId, stageIndex, resume: again = false }) => runAdminSimulateStage({ supabase, raceId, runSource: 'scheduler', ensureSeasonStandings, updateStandings,
    expectedStageIndex: again ? null : stageIndex, resumeStageIndex: again ? stageIndex : null,
    notifyInApp: ({ race }) => emitRaceResultNotifications({ supabase, race }),
    notifyStageInApp: ({ race, stageNumber, totalStages }) => emitStageResultNotifications({ supabase, race, stageNumber, totalStages }) });
  // Work the game started without waiting for it belongs to the outcome too.
  const idle = async () => {
    const stats = globalThis.rehearsalStats;
    while (stats.active > 0 || performance.now() - stats.lastEnd < 5_000) await new Promise((resolve) => setTimeout(resolve, 500));
  };
  return {
    next: async ({ id, done }) => { console.log('stage', await raceStage({ raceId: id, stageIndex: done })); await idle(); },
    /** One round of the scheduler. What it wants to finish in our race is done; new stages and other races are left alone. */
    schedule: async ({ id }) => {
      const taken = [];
      const answer = await runStageScheduler({ supabase, now: new Date(), isStageSchedulerEnabled: async () => true, isRaceEngineV2Enabled, startTrainingDayClose: () => {},
        captureExceptionFn: (error) => console.error(error),
        runStageFn: async (wanted) => { if (wanted.raceId === id && (wanted.resume || wanted.recovery)) { taken.push(wanted); await raceStage(wanted); } } });
      console.log('scheduler', answer, taken);
      // Nobody asked is no answer: a round that was skipped proves neither that it resumes nor that it does not.
      if (answer.skipped && answer.skipped !== 'no_due_stages') throw new Error('the scheduler did not run');
      await idle();
      return taken;
    },
  };
}

if (process.argv[1]?.endsWith('resume.mjs')) await run(async () => {
  const [db, supabase] = [await openDatabase(), await openGame()];
  const [part, wanted] = [argument('part'), argument('switch')];
  if (![null, 'on', 'off'].includes(wanted) || (part !== 'ready' && !wanted)) throw new Error('switch');
  const on = wanted && wanted === 'on';
  const { isAtomicStageResumeEnabled, isRaceFinalizeResumableEnabled } = await import('/app/backend/lib/raceFinalizeResumableFlag.ts');
  const { isRaceStageTimelineEnabled } = await import('/app/backend/lib/raceEngineFlag.js');
  const wrong = await wrongSwitches({ game: supabase, readers: [isAtomicStageResumeEnabled, isRaceFinalizeResumableEnabled, isRaceStageTimelineEnabled], on });
  result('X02', wrong);
  if (wrong) throw new Error('the switches are not as the case needs them');
  const game = await theGame(supabase);
  if (part === 'ready') await ready({ db, at: argument('at'), game, report: result });
  else if (part === 'stage') await stage({ db, game, report: result, save: (notices) => writeFileSync(NOTICES_FILE, JSON.stringify(notices)) });
  else if (part === 'stopped') await stopped({ db, on, report: result });
  else if (part === 'resume') await resume({ db, on, game, report: result, saved: on ? JSON.parse(readFileSync(NOTICES_FILE, 'utf8')) : [] });
  else throw new Error('part');
});
