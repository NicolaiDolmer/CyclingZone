// #9248 (ejer 6/12: "alarm + Claude frigiver"). Frigiv et etapeløb, som datovagten holdt.
// Dry-run er standard; --apply kun efter ejerens "kør". Se recoverRecordedRaceLoads.md.
import { config } from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import { releaseSettledDateHold } from '../lib/raceSettledDate9231.js';

const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log('node backend/scripts/releaseSettledDateHold.mjs --race=<uuid> [--apply --expect-updated-at=<finalizeUpdatedAt from the approved dry-run>]');
  console.log('Dry-run by default. --apply only after the owner\'s explicit "kør". Releases one held later stage once; the engine runs it only if no starter has a final settlement and all are awaiting reconciliation.');
  process.exit(0);
}
config();
const raceId = args.find((arg) => arg.startsWith('--race='))?.slice(7);
const apply = args.includes('--apply');
const expectUpdatedAt = args.find((arg) => arg.startsWith('--expect-updated-at='))?.slice(20) ?? null;
if (!raceId || args.some((arg) => arg !== '--apply' && !arg.startsWith('--race=') && !arg.startsWith('--expect-updated-at='))) throw new Error('Use --race=<uuid> [--apply --expect-updated-at=<value>]; --help describes the safe workflow');
if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_KEY required');
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
try {
  const result = await releaseSettledDateHold({ supabase, raceId, apply, expectUpdatedAt });
  console.log(JSON.stringify(result, null, 2));
  if (!result.canRelease) process.exitCode = 2;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
