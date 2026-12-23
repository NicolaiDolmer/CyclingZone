// RT: races the first stage of four races in the new season, one flat, one in the mountains, one time
// trial and one one-day race, the way the scheduler does (cron.js: runAdminSimulateStage). digest.mjs then
// compares the outcome with the switch off and on; here we prove that the switch did something.
//   --track=on | off   what rider_track_8737 is set to
import { readFileSync, writeFileSync } from 'node:fs';
import { argument, notTried, openDatabase, openGame, result, run, S7 } from './lib.mjs';

const CLIMBS = ['mountain', 'high_mountain', 'medium_mountain'];
// The last is a one-day race: its first stage is also its last, so the race's own ending is run too.
const KINDS = [['J04', 'J07', ['flat']], ['J05', 'J08', CLIMBS], ['J06', 'J09', ['itt', 'itt_hilly']], ['J14', 'J15', ['flat', 'rolling', 'hilly', 'cobbles', ...CLIMBS], 1]];
const FIRST = `SELECT r.id FROM races r JOIN race_stage_profiles p ON p.race_id = r.id AND p.stage_number = 1 JOIN race_stage_schedule s ON s.race_id = r.id AND s.stage_number = 1
  WHERE r.season_id = '${S7}' AND COALESCE(r.squad, 'senior') = 'senior' AND r.status <> 'completed' AND COALESCE(r.stages_completed, 0) = 0 AND p.profile_type = ANY($1) AND ($2::int IS NULL OR r.stages = $2)
    AND EXISTS (SELECT 1 FROM teams t WHERE t.league_division_id = r.league_division_id AND NOT t.is_ai)
  ORDER BY s.scheduled_at, r.id LIMIT 1`;
const WRITES = 100;
// The track may make a stage at most 0.1 s slower to save. Between two stages production spends 12-23 s.
const SLOWER = 0.1 * WRITES;
const WRITE_TIMES = '/out/races-write-times.json';

await run(async () => {
  const track = argument('track');
  if (!['on', 'off'].includes(track)) throw new Error('track');
  const [db, supabase] = [await openDatabase(), await openGame()];
  const { runAdminSimulateStage } = await import('/app/backend/lib/adminSimulateRace.js');
  const { makeEnsureSeasonStandings } = await import('/app/backend/lib/seasonStandingsBootstrap.js');
  const { updateStandings } = await import('/app/backend/lib/economyEngine.js');
  const { riderTrackSamples } = await import('/app/backend/lib/riderTrack8737.ts');
  const ensureSeasonStandings = makeEnsureSeasonStandings(supabase);

  const raced = [];
  const written = {};
  let timeTrial = null;
  let broken = 0;
  for (const [stageTime, writeTime, kinds, stages = null] of KINDS) {
    const [race] = await db.query(FIRST, [kinds, stages]);
    if (!race) { console.error('no race', kinds); continue; }
    const started = performance.now();
    const answer = await runAdminSimulateStage({ supabase, raceId: race.id, runSource: 'scheduler', expectedStageIndex: 0, ensureSeasonStandings, updateStandings });
    // A race can be cancelled or skipped without an error.
    if (answer.cancelled || answer.skipped || !(answer.rowsImported > 0)) { console.error('not raced', race.id, answer); continue; }
    result(stageTime, 0, (performance.now() - started) / 1000);
    raced.push(race.id);
    if (stageTime === 'J06') timeTrial = race.id;

    // The game's own delete and insert, a hundred times: seconds in the log are hundredths per write.
    const { data: rows, error } = await supabase.from('race_stage_timelines').select('*').eq('race_id', race.id);
    if (error) throw error;
    if (!rows.length) continue;
    // The film must be able to use the track: it ends at the finish, and the game's own reader finds riders there.
    if (track === 'on' && stageTime !== 'J06' && !rows.every(({ rider_track: t }) => t?.version === 1 && t.frames.at(-1).km === t.distance_km
      && riderTrackSamples(t, { windowKm: 10, stepKm: 0.1 }).at(-1)?.riders.length > 0)) broken += 1;
    if (track === 'off') for (const row of rows) delete row.rider_track;
    const writing = performance.now();
    for (let time = 0; time < WRITES; time += 1) {
      for (const { error: failed } of [await supabase.from('race_stage_timelines').delete().eq('race_id', race.id), await supabase.from('race_stage_timelines').insert(rows)]) if (failed) throw failed;
    }
    written[writeTime] = (performance.now() - writing) / 1000;
    result(writeTime, 0, written[writeTime]);
  }
  if (track === 'off') writeFileSync(WRITE_TIMES, JSON.stringify(written));
  else {
    const without = JSON.parse(readFileSync(WRITE_TIMES, 'utf8'));
    result('J16', KINDS.filter(([, writeTime]) => !(written[writeTime] - without[writeTime] <= SLOWER)).length);
    result('J17', broken);
  }

  // Work the game started without waiting for it belongs to the outcome too.
  const stats = globalThis.rehearsalStats;
  while (stats.active > 0 || performance.now() - stats.lastEnd < 5_000) await new Promise((resolve) => setTimeout(resolve, 500));

  result('J01', KINDS.length - raced.length);
  result('J02', KINDS.length - await db.count(`SELECT count(*) FROM unnest($1::uuid[]) AS race(id) WHERE EXISTS (SELECT 1 FROM race_results x WHERE x.race_id = race.id AND x.rider_id IS NOT NULL)
    AND EXISTS (SELECT 1 FROM race_entries e WHERE e.race_id = race.id)`, [raced]));
  // A track that could not be saved is only a warning in the game. Here it is a breach. A time trial
  // never has one: nobody rides in a group (docs/superpowers/specs/2026-12-20-rider-track-8737-design.md).
  result('J03', KINDS.length - await db.count(`SELECT count(*) FROM race_stage_timelines WHERE race_id = ANY($1::uuid[]) AND stage_number = 1 AND jsonb_array_length(to_jsonb(events)) > 0
    AND (COALESCE(jsonb_typeof(to_jsonb(rider_track)), 'null') <> 'null') = ($2 AND race_id IS DISTINCT FROM $3::uuid)`, [raced, track === 'on', timeTrial]));
  // Standings that could not be updated are only a warning too. Nothing else is raced in the new season yet,
  // so each team's points must be exactly those of these races.
  result('J12', await db.count(`SELECT count(*) FROM (SELECT COALESCE(x.team_id, d.team_id) AS team_id, sum(COALESCE(x.points_earned, 0)) AS points
      FROM race_results x LEFT JOIN riders d ON d.id = x.rider_id WHERE x.race_id = ANY($1::uuid[]) GROUP BY 1) won
    WHERE won.team_id IS NOT NULL AND won.points > 0
      AND NOT EXISTS (SELECT 1 FROM season_standings s WHERE s.season_id = '${S7}' AND s.team_id = won.team_id AND s.total_points = won.points)`, [raced]));
  if (await db.count('SELECT count(*) FROM race_incidents WHERE race_id = ANY($1::uuid[])', [raced]) > 0) result('J13', 0); else notTried('J13');
});
