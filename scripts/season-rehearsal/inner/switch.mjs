// Turns one of the switches a case compares, on the copy.
//   --part=on    are auctions across the season and gradual aging on, as the game itself reads them? Ends the case, or the preparation, if not
//   --part=used  the same after a cutover, and did that cutover use both?
import { argument, openDatabase, openGame, result, run, S6, S7 } from './lib.mjs';

const SWITCHES = ['auctions_cross_season_8875', 'gradual_aging_8531', 'rider_track_8737', 'training_train_now_bonus', 'race_stage_atomic_resume_9615'];
// Only a cutover with the switch on pauses the auctions, and only one with the switch on plans the aging.
export const NOT_USED = `SELECT (NOT EXISTS (SELECT 1 FROM season_auction_pauses_8875 WHERE from_season_id = '${S6}'))::int
  + (NOT EXISTS (SELECT 1 FROM rider_aging_plan WHERE season_id = '${S7}'))::int`;

/** The game's own readers, one for each switch that S3 has on. */
export const readersOf = async (lib) => [(await import(`${lib}/auctionSeasonLimit8875.ts`)).isAuctionsCrossSeasonOn, (await import(`${lib}/gradualAging8531.ts`)).isGradualAgingOn];

/** How many of the two the game does not read as on. */
export const countOff = async (game, readers) => (await Promise.all(readers.map((isOn) => isOn(game)))).filter((on) => on !== true).length;

/** Reads both switches back and, after a cutover, whether it used both. The numbers come first, then the step fails on any of them. */
export async function confirm({ part, game, readers, db, report }) {
  const off = await countOff(game, readers);
  report('X02', off);
  const unused = part === 'used' ? await db.count(NOT_USED) : 0;
  if (part === 'used') report('X03', unused);
  if (off || unused) throw new Error('the switches are not on, or were not used');
}

if (process.argv[1]?.endsWith('switch.mjs')) await run(async () => {
  const [key, value, part] = [argument('key'), argument('value'), argument('part')];
  const db = await openDatabase();
  if (part) {
    if (!['on', 'used'].includes(part)) throw new Error('part');
    const game = await openGame();
    await confirm({ part, game, readers: await readersOf('/app/backend/lib'), db, report: result });
    return;
  }
  if (!SWITCHES.includes(key) || !['on', 'off'].includes(value)) throw new Error('switch');
  await db.query('INSERT INTO app_config (key, value) VALUES ($1, to_jsonb($2::text)) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, value]);
});
