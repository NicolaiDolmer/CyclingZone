// Loaded before the game code in every case container (node --import).
//   1. The clock: Date runs /clock/offset seconds away from the machine's clock.
//   2. The API: the game asks SUPABASE_URL/rest/v1/..., and the local PostgREST answers on /...
//   3. The network: every attempt to reach anything but 127.0.0.1 is counted and refused.
//   4. Stop points: --kill=phase:movement, --kill=write:1500 or --kill=rpc:apply_stage_result (when that
//      database function has answered, so what it did is saved) ends the process the hard way,
//      as a deploy or an out-of-memory kill would.
import { appendFileSync, readFileSync } from 'node:fs';
import net from 'node:net';

const REAL_DATE = Date;
const offsetMs = Number(readFileSync('/clock/offset', 'utf8')) * 1000;
if (!Number.isFinite(offsetMs)) throw new Error('clock');

globalThis.Date = class Date extends REAL_DATE {
  constructor(...args) { if (args.length) super(...args); else super(REAL_DATE.now() + offsetMs); }
  static now() { return REAL_DATE.now() + offsetMs; }
};

const isLocal = (host) => host === undefined || ['127.0.0.1', '::1', 'localhost'].includes(host);
const refuse = () => {
  appendFileSync('/out/refused', '1\n');
  throw Object.assign(new Error('rehearsal: no network'), { code: 'REHEARSAL_NETWORK' });
};

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedConnect(...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = first !== null && typeof first === 'object' ? first.host : typeof args[1] === 'string' ? args[1] : undefined;
  if (!isLocal(host)) refuse();
  return connect.apply(this, args);
};

const stats = { active: 0, lastEnd: performance.now(), calls: 0, writes: 0, slow: 0, longestMs: 0, phases: [] };
globalThis.rehearsalStats = stats;

const kill = process.argv.find((arg) => arg.startsWith('--kill='))?.slice(7).split(':');
// --kill=middle:season_end stops halfway through that step, counted in the first whole run's writes.
if (kill?.[0] === 'middle') {
  const phases = JSON.parse(readFileSync('/out/profile.json', 'utf8'));
  const at = phases.findIndex(({ phase }) => phase === kill[1]);
  if (at < 0) throw new Error('unknown step');
  kill.splice(0, 2, 'write', String(Math.max(1, Math.round(((phases[at - 1]?.writes ?? 0) + phases[at].writes) / 2))));
}
const stopNow = () => process.kill(process.pid, 'SIGKILL');

const PHASE_CALLS = new Set(['record_season_cutover_progress', 'commit_season_cutover_reset', 'publish_ready_season_cutover']);
function phaseOf(name, body) {
  if (!PHASE_CALLS.has(name)) return null;
  const args = JSON.parse(body);
  if (name === 'publish_ready_season_cutover') return args.p_check_only ? null : 'opened';
  return args.p_phase;
}

const realFetch = globalThis.fetch;
globalThis.fetch = async function rehearsalFetch(input, init) {
  const request = typeof input === 'object' && !(input instanceof URL) ? input : null;
  const url = new URL(request?.url ?? input);
  if (!isLocal(url.hostname)) refuse();
  const name = /^\/rest\/v1\/rpc\/(\w+)$/.exec(url.pathname)?.[1];
  if (url.pathname.startsWith('/rest/v1/')) url.pathname = url.pathname.slice('/rest/v1'.length);
  url.port = '3000';
  const method = String(init?.method ?? request?.method ?? 'GET').toUpperCase();
  const isWrite = !['GET', 'HEAD'].includes(method);
  const phase = name ? phaseOf(name, init?.body) : null;

  stats.active += 1;
  const started = performance.now();
  try {
    const response = await realFetch(request ? new Request(url, request) : url, init);
    stats.calls += 1;
    if (isWrite) stats.writes += 1;
    if (phase && response.ok) {
      stats.phases.push({ phase, at: performance.now(), writes: stats.writes });
      if (kill?.[0] === 'phase' && kill[1] === phase) stopNow();
    }
    if (name && response.ok && kill?.[0] === 'rpc' && kill[1] === name) stopNow();
    if (isWrite && kill?.[0] === 'write' && stats.writes >= Number(kill[1])) stopNow();
    return response;
  } finally {
    const spent = performance.now() - started;
    if (spent > 15_000) stats.slow += 1;
    stats.longestMs = Math.max(stats.longestMs, spent);
    stats.active -= 1;
    stats.lastEnd = performance.now();
  }
};
