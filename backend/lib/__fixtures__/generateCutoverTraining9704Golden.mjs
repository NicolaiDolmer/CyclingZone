// #9704: writes the frozen fixture cutoverTraining9704.golden.json. Runs ONLY in a separate checkout of
// the merge base, with cutoverTraining9704Scenario.js and cutoverTraining9704Db.js copied in next to it
// (#7587). Never with the new code. Hashes only.
// In the merge base's backend/: node lib/__fixtures__/generateCutoverTraining9704Golden.mjs <sourceCommit> <out.json>
import { writeFileSync } from 'node:fs';
import { digest, playQuietNight } from './cutoverTraining9704Scenario.js';

const [sourceCommit, out] = process.argv.slice(2);
if (!/^[0-9a-f]{40}$/.test(sourceCommit ?? '') || !out) throw new Error('usage: <sourceCommit> <out.json>');
writeFileSync(out, `${JSON.stringify({ sourceCommit, ...digest(await playQuietNight({ migrated: false })) }, null, 2)}\n`);
