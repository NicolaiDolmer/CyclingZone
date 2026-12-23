// Svarer Stop-hooks paa, om noget allerede er i gang (#8331). Exit 0 = ja. Exit 1 = nej
// eller ukendt, og saa viser hooken sin linje som foer.
//
//   node running-work.mjs merge-session --session-id <id>  koerer en ANDEN session som merge-session?
//   node running-work.mjs preflight                        koerer eller venter preflight-pr for denne mappe?

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const readJsonFiles = (dir, pattern) => {
  let names = [];
  try { names = readdirSync(dir).filter((f) => pattern.test(f)); } catch { return []; }
  return names.flatMap((f) => {
    try { return [JSON.parse(readFileSync(join(dir, f), 'utf8'))]; } catch { return []; }
  });
};

const alive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
};

const nowMs = () => (Number(process.env.CHECK_NOW_MD_NOW_EPOCH) || Date.now() / 1000) * 1000;

// Merge-sessionen staar "idle" mellem sine ture, mens den venter paa toget. Har den vaeret stille
// i 30 min (samme vindue som linjerne om main), er det bare en aaben fane.
const IDLE_MAX_MS = 30 * 60_000;
const working = (s) => String(s.status ?? '').toLowerCase() !== 'idle' || nowMs() - Number(s.updatedAt) < IDLE_MAX_MS;

/** Merge-sessionen kendes paa navnet ("Merge og til dørs"). Kender hooken ikke sin egen session: nej. */
function otherMergeSession(ownId) {
  if (!ownId) return false;
  const merge = readJsonFiles(join(homedir(), '.claude', 'sessions'), /^\d+\.json$/)
    .filter((s) => s?.sessionId && /^merge\b/i.test(String(s.name ?? '')) && working(s) && alive(s.pid));
  return merge.length > 0 && !merge.some((s) => s.sessionId === ownId);
}

// Koeen venter hoejst 30 min. Er filen aeldre end 3 timer, er den efterladt, og processens nummer kan vaere genbrugt.
const MAX_AGE_MS = 3 * 60 * 60_000;

/** scripts/verify-lock.ps1 skriver en fil pr. koersel i hoved-repoet: slot-* koerer, waiting-* venter. */
function preflightHere() {
  const git = (...args) => execFileSync('git', ['rev-parse', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const key = (p) => {
    const abs = resolve(String(p ?? ''));
    return process.platform === 'win32' ? abs.toLowerCase() : abs;
  };
  const here = key(git('--show-toplevel'));
  const runDir = join(dirname(resolve(git('--git-common-dir'))), '.claude', 'run');
  return ['verify-slots-light', 'verify-slots']
    .flatMap((dir) => readJsonFiles(join(runDir, dir), /^(slot|waiting)-.*\.json$/))
    .some((s) => s?.label === 'preflight-pr' && s.worktree && key(s.worktree) === here
      && nowMs() - Date.parse(s.acquiredAt) < MAX_AGE_MS && alive(s.pid));
}

let yes = false;
try {
  const [cmd, flag, value] = process.argv.slice(2);
  if (cmd === 'merge-session') yes = otherMergeSession(flag === '--session-id' ? value : '');
  else if (cmd === 'preflight') yes = preflightHere();
} catch { /* ukendt: vis linjen */ }
process.exitCode = yes ? 0 : 1;
