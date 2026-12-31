// The count the owner gets after the real cutover (backend/scripts/countAfterSeasonSwitch.mjs), run on the copy
// with the script's own functions: messages, points on the curve and riders nobody aged.
//   --part=before  before the cutover. The client may only read, so this also proves that the cutover's receipt can be read with GET
//   --part=after   after the opening
import { readFileSync, writeFileSync } from 'node:fs';
import { argument, notTried, openDatabase, openGame, result, run, S7 } from './lib.mjs';

const FILE = '/out/count-before.json';
const SCRIPT = '/app/backend/scripts/countAfterSeasonSwitch.mjs';

/** Riders who left the game with a computer team the cutover closed, counted without the script. */
export const LEFT_WITH_TEAM = `SELECT count(*) FROM rehearsal.riders_before b JOIN rehearsal.teams_before o ON o.id = b.team_id
    JOIN riders r ON r.id = b.id JOIN teams t ON t.id = b.team_id
  WHERE NOT COALESCE(b.is_retired, false) AND r.is_retired AND o.retired_at IS NULL AND t.retired_at IS NOT NULL
    AND b.primary_type IS NOT NULL AND b.potentiale IS NOT NULL AND b.birthdate IS NOT NULL
    AND EXISTS (SELECT 1 FROM rehearsal.rider_derived_abilities_before a WHERE a.rider_id = b.id)
    AND NOT EXISTS (SELECT 1 FROM rider_development_log l WHERE l.rider_id = b.id AND l.season_id = '${S7}')`;

/** Only what the count compares: no names reach the file. */
export const withoutNames = (copy) => ({ ...copy, teams: undefined, riders: copy.riders.map(({ name: _, ...rider }) => rider) });

/** Check number -> breaches. null: there was nothing to try it on. */
export function verdicts(counted, exit, left, ridersBefore) {
  return {
    R01: counted.missingMessages.length, R02: counted.duplicateMessages, R03: counted.missingPoints.length, R05: counted.neverAged.length,
    I10: left || counted.leftWithClosedTeam.length ? Math.abs(left - counted.leftWithClosedTeam.length) : null,
    // Zero missing among nobody would prove nothing.
    I11: exit === 0 && ridersBefore.some(({ willAge }) => willAge) && counted.aged > 0 && counted.retired > 0 && counted.perTeam.length > 0 ? 0 : 1,
  };
}

if (process.argv[1]?.endsWith('count.mjs')) await run(async () => {
  const { countMissing, exitCode, loadAfter, readOnlyFetch, takeCopy } = await import(SCRIPT);
  const supabase = await openGame(readOnlyFetch);
  if (argument('part') === 'before') {
    // Some rows carry the machine's time and others the moved one. The copy must be older than both.
    const now = new Date(Math.min(Date.now(), performance.timeOrigin + performance.now()));
    writeFileSync(FILE, JSON.stringify(withoutNames(await takeCopy({ supabase, season: 7, now }))));
    return;
  }
  const copy = JSON.parse(readFileSync(FILE, 'utf8'));
  const counted = countMissing(copy, await loadAfter({ supabase, copy }));
  const db = await openDatabase();
  for (const [check, breaches] of Object.entries(verdicts(counted, exitCode(counted), await db.count(LEFT_WITH_TEAM), copy.riders))) {
    if (breaches === null) notTried(check); else result(check, breaches);
  }
});
