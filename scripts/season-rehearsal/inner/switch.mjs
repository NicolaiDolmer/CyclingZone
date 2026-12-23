// Turns one of the switches a case compares, on the copy.
import { argument, openDatabase, run } from './lib.mjs';

const SWITCHES = ['auctions_cross_season_8875', 'gradual_aging_8531', 'rider_track_8737', 'training_train_now_bonus'];

await run(async () => {
  const [key, value] = [argument('key'), argument('value')];
  if (!SWITCHES.includes(key) || !['on', 'off'].includes(value)) throw new Error('switch');
  const db = await openDatabase();
  await db.query('INSERT INTO app_config (key, value) VALUES ($1, to_jsonb($2::text)) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, value]);
});
