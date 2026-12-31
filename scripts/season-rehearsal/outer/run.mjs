// Runs one rehearsal case of the season cutover on a throwaway copy (#9302, #9704, #9431).
//
// This file and everything beside it comes from main whenever real data is used. Code from the
// branches under test (the game, and ../inner) only runs in containers without a network card,
// and what they say reaches the log through report.mjs alone. Raw output goes to a file on the
// runner that is deleted and never shown.
import { spawnSync } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statfsSync, writeFileSync, writeSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { formatLine, GROUPS, isValidResult, MAX_COUNT, SWITCHED_ON, SWITCHES_ON } from './report.mjs';
import { judge } from './network-proof.mjs';
import { HELPER_SCHEMAS } from './dump.mjs';
import { isMigrationName } from '../../lib/migration-files.mjs';

const OUTER = path.dirname(fileURLToPath(import.meta.url));
const INNER = 'scripts/season-rehearsal/inner';
const NAMES = Object.freeze({ pg: 'szr-pg', rest: 'szr-rest', node: 'szr-node' });
const SAFE_ARGUMENT = /^[A-Za-z0-9_=:+.,-]{1,120}$/;
const SAFE_NAME = /^[a-z0-9-]{1,30}$/;
const OPS = Object.freeze(['migrate', 'snapshot', 'fresh', 'clock', 'clock-proof', 'node']);
const MIN_FREE_BYTES = 25e9;
const MAX_RESULT_BYTES = 64 * 1024;
// P0 shouts a made-up player with this word in it. It must be in the raw file, and report.mjs
// --planted looks for it in what the log was given.
const PLANTED = 'PLANTET-9302';

/** The steps come as data from the tested branch; nothing in them may reach a shell or a path. */
export function validateSteps(steps) {
  if (!Array.isArray(steps) || !steps.length || steps.length > 200) throw new Error('steps');
  for (const step of steps) {
    if (!OPS.includes(step.op)) throw new Error('op');
    if (!isValidResult({ check: step.check, verdict: 'pass', violations: 0, seconds: 0 })) throw new Error('check');
    if (['snapshot', 'fresh'].includes(step.op) && !SAFE_NAME.test(step.name ?? '')) throw new Error('name');
    if (step.op === 'clock' && !(Number.isFinite(Date.parse(step.at ?? '')) || Number.isInteger(step.plusMinutes))) throw new Error('clock');
    if (step.op === 'node') {
      if (!/^[a-z0-9-]{1,40}\.mjs$/.test(step.script ?? '')) throw new Error('script');
      if (!Array.isArray(step.args ?? []) || (step.args ?? []).some((arg) => !SAFE_ARGUMENT.test(arg))) throw new Error('args');
      if (!Number.isInteger(step.timeoutS) || step.timeoutS < 1 || step.timeoutS > 7200) throw new Error('timeout');
      if (![undefined, 0, 1, 137].includes(step.exit)) throw new Error('exit');
      if (step.rejected !== undefined && !(Number.isInteger(step.rejected) && step.rejected > 0)) throw new Error('rejected');
    }
  }
  return steps;
}

/** service_role for the local API only: signed with a random secret that dies with the runner. */
export function localServiceKey(secret) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ role: 'service_role' })}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}

/** Every foreign key to auth.users in the dump's own DDL, so the stub table can be filled first. */
export function authUserColumns(ddl) {
  return [...ddl.matchAll(/ALTER TABLE ONLY public\.(\w+)\s+ADD CONSTRAINT \w+ FOREIGN KEY \((\w+)\) REFERENCES auth\.users\(id\)/g)]
    .map(([, table, column]) => ({ table, column }));
}

/** Same list and order as .github/workflows/auto-migrate.yml. */
export function pendingMigrations(files, applied) {
  const done = new Set(applied);
  return files.filter(isMigrationName).map((name) => `database/${name}`)
    .filter((name) => !done.has(name)).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
}

/** inner/clock.mjs answers this when the clock follows but a timeout does not. */
const CLOCK_FOLLOWS = 3;

const TIMED = /^(T\d\d|J0[4-9]|J1[45])$/;
/**
 * What one step may show: each known number once, and seconds only where time is the answer.
 * The tested code chooses the counts, so this keeps the log from carrying anything else.
 */
export function readResults(lines) {
  const shown = new Map();
  let rejected = 0;
  for (const line of lines) {
    let result = null;
    try { result = JSON.parse(line); } catch { /* counted below */ }
    if (!isValidResult(result) || shown.has(result.check) || !/^[ABCDEFGHIJKLMQRSTX]/.test(result.check)) { rejected += 1; continue; }
    shown.set(result.check, { check: result.check, verdict: result.verdict, violations: result.violations, seconds: TIMED.test(result.check) ? result.seconds : 0 });
  }
  return { shown: [...shown.values()], rejected };
}

// Every text column in the copy that is named like an address or an identity is empty or made up.
const LEFT_BEHIND = `SELECT COALESCE(sum((xpath('/row/n/text()', query_to_xml(format(
    'SELECT count(*) AS n FROM public.%I WHERE %I::text <> '''' AND %I::text NOT LIKE ''%%@example.invalid'' AND %I::text NOT LIKE ''https://discord.invalid/%%''',
    c.relname, a.attname, a.attname, a.attname), false, true, '')))[1]::text::int), 0)::int
  FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND a.atttypid IN ('text'::regtype, 'varchar'::regtype, 'inet'::regtype)
    AND a.attname ~ '(^|_)(e?mail|email_address|recipient|discord_id|discord_handle|ip|ip_prefix|ip_address|user_agent|endpoint|webhook_url|phone)$'`;
// An address can also hide in free text or JSON, so every row is searched. The few tables with
// more than a million rows are written by the race and training engines and are left out.
const MAIL_LEFT = String.raw`SELECT COALESCE(sum((xpath('/row/n/text()', query_to_xml(format(
    $q$SELECT count(*) AS n FROM public.%I t WHERE position('@' in t::text) > 0
      AND t::text ~ '[A-Za-z0-9._%%+-]@(?!example\.invalid)[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}'$q$, c.relname), false, true, '')))[1]::text::int), 0)::int
  FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.reltuples < 1000000`;
// The helper schemas come without rows. This counts any that did come along.
const HELPER_ROWS = `SELECT COALESCE(sum((xpath('/row/n/text()', query_to_xml(format(
    'SELECT count(*) AS n FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text::int), 0)::int
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind = 'r' AND n.nspname IN (${HELPER_SCHEMAS.map((schema) => `'${schema}'`).join(', ')})`;
// The tables anonymise.sql changes. Postgres keeps the old rows in the files until they are rewritten.
export const CHANGED_TABLES = ['users', 'teams', 'transfer_offers', 'swap_offers', 'rider_watchlist', 'admin_log'];

/**
 * S3 reads both switches again right before every cutover that begins or goes on. The parts of G11 and G12 that
 * show the game with one of them off have turned it off themselves, and are left alone.
 */
export function readBeforeCutovers(steps, read) {
  const saved = { raw: [], base: [] };
  let off = [];
  return steps.flatMap((step) => {
    const [key, value] = step.script === 'switch.mjs' ? step.args.map((arg) => arg.split('=')[1]) : [];
    if (step.op === 'snapshot') saved[step.name] = off;
    if (step.op === 'fresh') off = saved[step.name];
    if (value) off = off.filter((name) => name !== key).concat(value === 'off' && SWITCHES_ON.includes(key) ? [key] : []);
    const begins = step.script === 'cutover.mjs' && /^--expect=(published|stopped|resumed|not-open)$/.test(step.args[0]);
    // Red either way, but only where the cutover itself would have ended the case does this end it.
    return begins && !off.length ? [step.goOn ? { ...read, goOn: true } : read, step] : [step];
  });
}

/** The steps every case of this run shares, and the cases that follow, each with its own steps. */
export function casesOf(run, plan) {
  if (run === 'P0') {
    // P0 plays its steps twice, and leaves a mess behind each time: the second round is green only from a clean start.
    const shared = plan.cases.P0.findIndex(({ op }) => op === 'snapshot') + 1;
    const steps = validateSteps(plan.cases.P0.slice(shared));
    return { prepare: validateSteps(plan.cases.P0.slice(0, shared)), cases: [['P0', steps], ['P0', steps]], reset: true };
  }
  const names = Object.hasOwn(GROUPS, run) ? GROUPS[run] : [run];
  // A case that does not begin at the cutover brings its own preparation.
  let prepare = plan.prepares?.[run] ?? plan.prepare;
  let stepsOf = (name) => plan.cases[name];
  if (run === SWITCHED_ON) {
    // Before the first snapshot, so the switches are on in every state a case can begin from.
    const first = prepare.findIndex(({ op }) => op === 'snapshot');
    prepare = [...prepare.slice(0, first), ...plan.switchesOn, ...prepare.slice(first)];
    stepsOf = (name) => [...readBeforeCutovers(plan.cases[name], plan.switchesOn.at(-1)), ...plan.switchesProof];
  }
  return { prepare: validateSteps(prepare), cases: names.map((name) => [name, validateSteps(stepsOf(name))]), reset: Object.hasOwn(GROUPS, run) };
}

export class Rehearsal {
  constructor({ run, app, work, dump, raw, images, now = Date.now }) {
    Object.assign(this, { run, app, work, dump, images, now });
    this.raw = openSync(raw, 'a', 0o600);
    this.user = `${process.getuid()}:${process.getgid()}`;
    this.secret = randomBytes(48).toString('hex');
    this.key = localServiceKey(this.secret);
    this.movedClock = false;
    this.failed = 0;
    this.rawPath = raw;
    this.dumpMounted = Boolean(dump);
    this.dirs = Object.fromEntries(['pg', 'snapshots', 'out', 'clock', 'lists', 'kept'].map((name) => [name, path.join(work, name)]));
    for (const dir of Object.values(this.dirs)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.setOffset(0);
  }

  report(result) {
    const line = formatLine(this.run, result) ?? formatLine(this.run, { check: 'X48', verdict: 'fail', violations: 1, seconds: 0 });
    if (result?.verdict !== 'pass' && result?.verdict !== 'skip') this.failed += 1;
    process.stdout.write(`${line}\n`);
  }

  verdict(check, violations, seconds = 0) {
    this.report({ check, verdict: violations ? 'fail' : 'pass', violations: Math.min(Number(violations), MAX_COUNT), seconds });
    return !violations;
  }

  /** Output goes to the raw file, or comes back as text for the caller; never to the log. */
  exec(file, args, { input, capture = false, timeoutS = 600, env = {} } = {}) {
    const stdin = input?.file ? openSync(input.file, 'r') : 'ignore';
    try {
      const result = spawnSync(file, args, {
        env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
        ...(input?.text !== undefined ? { input: input.text } : {}),
        stdio: [input?.text !== undefined ? 'pipe' : stdin, capture ? 'pipe' : this.raw, this.raw],
        encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, timeout: timeoutS * 1000,
      });
      return { status: result.status, text: result.stdout ?? '' };
    } finally {
      if (typeof stdin === 'number') closeSync(stdin);
    }
  }

  docker(args, options) { return this.exec('docker', args, options); }

  must(result) { if (result.status !== 0) throw new Error('step'); return result; }

  setOffset(seconds) {
    this.offset = Math.round(seconds);
    writeFileSync(path.join(this.dirs.clock, 'offset'), `${this.offset < 0 ? '-' : '+'}${Math.abs(this.offset)}\n`);
    // The same number for clock.c, which has the file mapped: written in place, never replaced.
    const seconds64 = Buffer.alloc(8);
    seconds64.writeBigInt64LE(BigInt(this.offset));
    const file = openSync(path.join(this.dirs.clock, 'seconds'), constants.O_WRONLY | constants.O_CREAT, 0o644);
    writeSync(file, seconds64, 0, 8, 0);
    closeSync(file);
  }

  stop() {
    for (const name of [NAMES.node, NAMES.rest]) this.docker(['rm', '--force', name]);
    if (this.docker(['inspect', NAMES.pg]).status === 0) this.must(this.docker(['stop', '--time', '300', NAMES.pg]));
    this.docker(['rm', '--force', NAMES.pg]);
  }

  startDatabase() {
    const clock = this.movedClock ? ['--env', 'LD_PRELOAD=/usr/local/lib/rehearsal-clock.so'] : [];
    const settings = { listen_addresses: '127.0.0.1', port: 5432, max_connections: 160, shared_buffers: '2GB', effective_cache_size: '6GB',
      work_mem: '12MB', maintenance_work_mem: '512MB', random_page_cost: '1.1', jit: 'off', max_parallel_workers_per_gather: 1,
      fsync: 'off', full_page_writes: 'off', max_wal_size: '4GB', timezone: 'UTC', log_statement: 'none',
      shared_preload_libraries: 'pg_stat_statements',
      // Off until the real names are gone: it samples values into the statistics, and can keep old rows alive.
      autovacuum: this.dumpMounted ? 'off' : 'on' };
    this.must(this.docker(['run', '--detach', '--name', NAMES.pg, '--network', 'none', '--log-driver', 'none', '--cap-drop', 'ALL',
      '--security-opt', 'no-new-privileges', '--shm-size', '1g', '--user', this.user, ...clock,
      '--volume', `${this.dirs.pg}:/data`, '--volume', `${this.dirs.clock}:/clock:ro`,
      ...(this.dumpMounted ? ['--volume', `${path.dirname(this.dump)}:/dump:ro`] : []), '--volume', `${this.dirs.lists}:/lists:ro`,
      '--entrypoint', 'postgres', this.images.pg, '-D', '/data',
      ...Object.entries(settings).flatMap(([key, value]) => ['-c', `${key}=${value}`])]));
    for (let attempt = 0; attempt < 240; attempt += 1) {
      if (this.docker(['exec', NAMES.pg, 'pg_isready', '-q', '-h', '127.0.0.1', '-U', 'supabase_admin']).status === 0) return;
      this.exec('sleep', ['0.5']);
    }
    throw new Error('database');
  }

  startApi() {
    this.must(this.docker(['run', '--detach', '--name', NAMES.rest, '--network', `container:${NAMES.pg}`, '--log-driver', 'none',
      '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--env', 'PGRST_JWT_SECRET',
      '--env', 'PGRST_DB_URI=postgresql://authenticator@127.0.0.1:5432/postgres', '--env', 'PGRST_DB_SCHEMAS=public',
      '--env', 'PGRST_DB_EXTRA_SEARCH_PATH=public,extensions', '--env', 'PGRST_DB_ANON_ROLE=anon', '--env', 'PGRST_DB_MAX_ROWS=1000',
      '--env', 'PGRST_DB_POOL=40', '--env', 'PGRST_SERVER_HOST=127.0.0.1', '--env', 'PGRST_SERVER_PORT=3000', '--env', 'PGRST_LOG_LEVEL=crit',
      this.images.rest], { env: { PGRST_JWT_SECRET: this.secret } }));
    this.must(this.outerNode('ready.mjs', []));
  }

  start() { this.startDatabase(); this.startApi(); }

  // --init: a process that is number 1 in its container cannot kill itself, and G6 does just that.
  nodeArguments({ network, mounts, command }) {
    return ['run', '--rm', '--init', '--name', NAMES.node, '--network', network, '--log-driver', 'none', '--cap-drop', 'ALL',
      '--security-opt', 'no-new-privileges', '--read-only', '--tmpfs', '/tmp:rw,size=512m', '--user', this.user, ...mounts,
      '--env', 'SUPABASE_URL=http://127.0.0.1:54321', '--env', 'SUPABASE_SERVICE_KEY', '--env', 'NODE_ENV=production', '--env', 'HOME=/tmp',
      '--env', 'TZ=UTC', this.images.node, 'node', ...command];
  }

  /** The tool's own small scripts, in the sealed network. */
  outerNode(script, args, options = {}) {
    return this.docker(this.nodeArguments({ network: `container:${NAMES.pg}`, mounts: ['--volume', `${OUTER}:/outer:ro`],
      command: [`/outer/${script}`, ...args] }), { ...options, env: { SUPABASE_SERVICE_KEY: this.key } });
  }

  /** The game and the case scripts, in the sealed network. */
  innerNode({ script, args = [], timeoutS }) {
    const result = this.docker(this.nodeArguments({ network: `container:${NAMES.pg}`, mounts: [
      '--volume', `${this.app}:/app:ro`, '--volume', `${this.dirs.out}:/out`, '--volume', `${this.dirs.clock}:/clock:ro`,
      '--workdir', '/app/backend'],
    command: ['--max-old-space-size=4096', '--import', `/app/${INNER}/preload.mjs`, `/app/${INNER}/${script}`, ...args] }),
    { timeoutS, env: { SUPABASE_SERVICE_KEY: this.key } });
    this.docker(['rm', '--force', NAMES.node]);
    return result.status;
  }

  psql(input, { user = 'supabase_admin', capture = false, timeoutS = 1800 } = {}) {
    return this.docker(['exec', '--interactive', NAMES.pg, 'psql', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1',
      '-h', '127.0.0.1', '-U', user, '-d', 'postgres', '-f', '-'], { input, capture, timeoutS });
  }

  number(sql) {
    const { status, text } = this.psql({ text: sql }, { capture: true });
    const value = Number(text.trim());
    if (status !== 0 || text.trim() === '' || !Number.isSafeInteger(value)) throw new Error('query');
    return value;
  }

  /** An empty server, and the proof that it is sealed. Nothing else happens until this is green. */
  seal() {
    this.must(this.docker(['run', '--rm', '--network', 'none', '--log-driver', 'none', '--cap-drop', 'ALL', '--user', this.user,
      '--volume', `${this.dirs.pg}:/data`, '--entrypoint', 'initdb', this.images.pg, '-D', '/data', '-U', 'supabase_admin', '-A', 'trust',
      '-E', 'UTF8', '--locale=en_US.UTF-8', '--locale-provider=icu', '--icu-locale=en-US']));
    this.startDatabase();
    this.must(this.psql({ file: path.join(OUTER, 'bootstrap.sql') }));
    this.startApi();
    this.prove();
  }

  prove() {
    const gateway = this.docker(['network', 'inspect', 'bridge', '--format', '{{(index .IPAM.Config 0).Gateway}}'], { capture: true }).text.trim();
    const parse = ({ status, text }) => { try { return status === 0 ? JSON.parse(text) : null; } catch { return null; } };
    const open = parse(this.docker(this.nodeArguments({ network: 'bridge', mounts: ['--volume', `${OUTER}:/outer:ro`],
      command: ['/outer/network-proof.mjs', 'probe'] }), { capture: true, env: { SUPABASE_SERVICE_KEY: '' } }));
    const sealed = parse(this.outerNode('network-proof.mjs', ['probe', gateway], { capture: true }));
    const checks = [...judge(open, sealed), { check: 'N11', verdict: gateway ? 'pass' : 'fail', violations: gateway ? 0 : 1, seconds: 0 }];
    for (const check of checks) this.report(check);
    if (checks.some(({ verdict }) => verdict !== 'pass')) throw new Error('sealed');
  }

  countRestoreErrors(args) {
    const log = path.join(this.work, 'restore.log');
    const fd = openSync(log, 'w', 0o600);
    const keep = this.raw;
    this.raw = fd;
    let status;
    try {
      ({ status } = this.docker(['exec', NAMES.pg, 'pg_restore', '-h', '127.0.0.1', '-U', 'supabase_admin', '-d', 'postgres',
        '--use-list=/lists/restore.list', ...args, `/dump/${path.basename(this.dump)}`], { timeoutS: 5400 }));
    } finally { this.raw = keep; closeSync(fd); }
    const errors = readFileSync(log, 'utf8').split('\n').filter((line) => line.startsWith('pg_restore: error:')).length;
    return errors || (status === 0 ? 0 : 1);
  }

  restore() {
    let started = performance.now();
    const seconds = () => { const spent = Math.round((performance.now() - started) / 1000); started = performance.now(); return spent; };
    const file = `/dump/${path.basename(this.dump)}`;
    const list = this.must(this.docker(['exec', NAMES.pg, 'pg_restore', '--list', file], { capture: true })).text;
    // The schema itself is already there; everything in it is restored with its owner and its privileges.
    writeFileSync(path.join(this.dirs.lists, 'restore.list'),
      list.split('\n').filter((line) => !/ (SCHEMA - public|COMMENT - SCHEMA public) /.test(line)).join('\n'), { mode: 0o600 });
    this.verdict('V01', this.countRestoreErrors(['--section=pre-data']) + this.countRestoreErrors(['--section=data', '--jobs=4']), seconds());
    const ddl = this.must(this.docker(['exec', NAMES.pg, 'pg_restore', '--section=post-data', '--file=-', file], { capture: true })).text;
    this.must(this.psql({ text: [{ table: 'users', column: 'id' }, ...authUserColumns(ddl)].map(({ table, column }) =>
      `INSERT INTO auth.users (id) SELECT DISTINCT ${column} FROM public.${table} WHERE ${column} IS NOT NULL ON CONFLICT DO NOTHING;`).join('\n') }));
    this.verdict('V02', this.countRestoreErrors(['--section=post-data', '--jobs=4']), seconds());
    this.must(this.psql({ file: path.join(OUTER, 'anonymise.sql') }));
    this.must(this.psql({ text: CHANGED_TABLES.map((table) => `VACUUM FULL public.${table};`).join('\n') }));
    this.must(this.psql({ text: 'ANALYZE; CHECKPOINT;' }));
    const missing = this.number(`SELECT (SELECT (count(*) < 200)::int FROM pg_tables WHERE schemaname = 'public')
      + (SELECT (count(*) < 1000)::int FROM public.riders) + (SELECT (count(*) < 50)::int FROM public.teams)
      + (SELECT (count(*) < 100000)::int FROM public.race_results) + (SELECT (count(*) <> 1)::int FROM public.seasons WHERE status = 'active')
      + (${LEFT_BEHIND}) + (${MAIL_LEFT}) + (${HELPER_ROWS})
      + (SELECT ${HELPER_SCHEMAS.length} - count(*)::int FROM pg_namespace WHERE nspname IN (${HELPER_SCHEMAS.map((schema) => `'${schema}'`).join(', ')}))`);
    if (!this.verdict('V03', missing, seconds())) throw new Error('restore');
    // The dump and the write-ahead log still have the names the copy has lost. Both are gone
    // before any branch's code runs.
    this.stop();
    this.must(this.docker(['run', '--rm', '--network', 'none', '--log-driver', 'none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
      '--user', this.user, '--volume', `${this.dirs.pg}:/data`, '--entrypoint', 'pg_resetwal', this.images.pg, '-D', '/data']));
    this.dumpMounted = false;
    rmSync(this.dump);
    this.start();
  }

  migrate() {
    const applied = this.must(this.psql({ text: 'SELECT filename FROM public.schema_migrations;' }, { capture: true })).text.split('\n').filter(Boolean);
    for (const name of pendingMigrations(readdirSync(path.join(this.app, 'database')), applied)) {
      const file = path.join(this.app, name);
      if (/K(Ø|OE)RES IKKE AUTOMATISK|MANUAL[- ]ONLY/i.test(readFileSync(file, 'utf8'))) throw new Error('manual migration');
      this.must(this.psql({ file }, { user: 'postgres' }));
      this.must(this.psql({ text: `INSERT INTO public.schema_migrations (filename) VALUES ('${name.replaceAll("'", "''")}') ON CONFLICT DO NOTHING;` }, { user: 'postgres' }));
    }
    this.docker(['rm', '--force', NAMES.rest]);
    this.startApi();
  }

  copy(from, to) {
    rmSync(to, { recursive: true, force: true });
    this.must(this.exec('cp', ['--archive', '--reflink=always', from, to]));
  }

  /** Results the case scripts left behind. Anything that is not a known shape is counted, not shown. */
  collect(expectedRejects = 0) {
    const file = path.join(this.dirs.out, 'results.jsonl');
    const found = lstatSync(file, { throwIfNoEntry: false });
    if (!found) { if (expectedRejects) this.verdict('X47', 1); return; }
    // The folder belongs to the tested code: a link, a pipe or a huge file is not read.
    const lines = found.isFile() && found.size <= MAX_RESULT_BYTES ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : ['?'];
    rmSync(file);
    const { shown, rejected } = readResults(lines);
    for (const result of shown) this.report(result);
    if (expectedRejects) this.verdict('R01', Math.abs(rejected - expectedRejects));
    else if (rejected) this.verdict('X47', rejected);
  }

  /** Moves the database's clock too, if the image allows it. Otherwise the case runs without, and says so. */
  proveClock(step) {
    this.stop();
    this.movedClock = true;
    let started = false;
    let answer = null;
    try { this.startDatabase(); started = true; this.startApi(); answer = this.innerNode({ script: 'clock.mjs', timeoutS: 120 }); } catch { /* falls back below */ }
    const moved = answer === 0;
    if (!moved) {
      const file = path.join(this.dirs.out, 'results.jsonl'); // why it failed is not a breach
      if (lstatSync(file, { throwIfNoEntry: false })) rmSync(file);
      try { this.stop(); } catch { this.docker(['rm', '--force', NAMES.pg]); }
      this.movedClock = false;
      this.start();
    }
    // The parts tell why when the whole is not tried: it starts, it follows, and a statement is still stopped in time.
    for (const [check, ok] of [['U02', started], ['U03', moved || answer === CLOCK_FOLLOWS], [step.check, moved]]) {
      this.report({ check, verdict: ok ? 'pass' : 'skip', violations: 0, seconds: 0 });
    }
    return null;
  }

  perform(step) {
    const saved = path.join(this.dirs.snapshots, step.name ?? '');
    switch (step.op) {
      case 'migrate': this.migrate(); return true;
      case 'snapshot': this.stop(); this.copy(this.dirs.pg, saved); this.start(); return true;
      case 'fresh': this.stop(); this.copy(saved, this.dirs.pg); this.start(); return true;
      case 'clock':
        this.setOffset(step.at ? (Date.parse(step.at) - this.now()) / 1000 : this.offset + step.plusMinutes * 60);
        this.exec('sleep', ['3']);
        return true;
      case 'clock-proof': return this.proveClock(step);
      case 'node': return this.innerNode(step) === (step.exit ?? 0);
      default: throw new Error('op');
    }
  }

  play(steps) {
    let stopped = false;
    for (const step of steps) {
      if (stopped) { this.report({ check: step.check, verdict: 'skip', violations: 0, seconds: 0 }); continue; }
      const started = performance.now();
      let ok = false;
      try { ok = this.perform(step); } catch { /* the verdict below is the whole message */ }
      this.collect(step.rejected);
      if (ok !== null) this.verdict(step.check, ok ? 0 : 1, Math.round((performance.now() - started) / 1000));
      if (ok === false && !step.goOn) stopped = true;
    }
    return !stopped;
  }

  skip(steps) { for (const step of steps) this.report({ check: step.check, verdict: 'skip', violations: 0, seconds: 0 }); }

  /** The clean start is what the preparation left: the database as its last snapshot, the snapshots, the files and the time. */
  keep() {
    this.copy(this.dirs.snapshots, path.join(this.dirs.kept, 'snapshots'));
    this.copy(this.dirs.out, path.join(this.dirs.kept, 'out'));
    this.keptTime = this.now() + this.offset * 1000;
  }

  reset() {
    this.stop();
    this.copy(path.join(this.dirs.kept, 'snapshots'), this.dirs.snapshots);
    this.copy(path.join(this.dirs.kept, 'out'), this.dirs.out);
    this.copy(path.join(this.dirs.snapshots, 'base'), this.dirs.pg);
    // The clock first: a database that starts with a later clock than it gets plans its cleaning by the later one.
    this.setOffset((this.keptTime - this.now()) / 1000);
    this.start();
  }

  /**
   * The cases one after the other. With `reset` each begins at the clean start, so what one case did, or
   * how it failed, never reaches the next. If the preparation failed there is no clean start, and none is tried.
   */
  playCases({ prepare, cases, reset }) {
    const group = this.run;
    let ready = this.play(prepare);
    if (ready && reset) {
      try { this.keep(); } catch { ready = false; this.verdict('X49', 1); }
    }
    for (const [name, steps] of cases) {
      this.run = name;
      if (!ready) { this.skip(steps); continue; }
      try {
        if (reset) this.reset();
      } catch { this.verdict('X49', 1); this.skip(steps); continue; }
      // A crash in the tool itself ends this case and not the others.
      try { this.play(steps); } catch { this.verdict('X49', 1); }
    }
    this.run = group;
  }

  main() {
    const synthetic = this.run === 'P0';
    if (!synthetic) {
      if (!this.dump) throw new Error('dump');
      const { bavail, bsize } = statfsSync(this.work);
      if (!this.verdict('P01', bavail * bsize < MIN_FREE_BYTES)) return;
    }
    const plan = JSON.parse(readFileSync(path.join(this.app, INNER, 'scenarios.json'), 'utf8'));
    const cases = casesOf(this.run, plan);
    this.seal();
    if (!synthetic) this.restore();
    this.playCases(cases);
    if (synthetic) this.verdict('R02', readFileSync(this.rawPath, 'utf8').includes(PLANTED) ? 0 : 1);
    this.verdict('R04', this.docker(['inspect', NAMES.pg]).status === 0 && this.docker(['logs', NAMES.pg]).status !== 0 ? 0 : 1);
    this.prove();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const option = (name) => { const at = process.argv.indexOf(`--${name}`); return at < 0 ? '' : process.argv[at + 1] ?? ''; };
  let rehearsal = null;
  try {
    rehearsal = new Rehearsal({
      run: option('case'), app: path.resolve(option('app')), work: path.resolve(option('work')),
      dump: option('dump') ? path.resolve(option('dump')) : null, raw: option('raw'),
      images: { pg: process.env.PG_IMAGE, rest: process.env.REST_IMAGE, node: process.env.NODE_IMAGE },
    });
    rehearsal.main();
  } catch {
    const line = formatLine(option('case'), { check: 'X49', verdict: 'fail', violations: 1, seconds: 0 });
    if (line) process.stdout.write(`${line}\n`);
    process.exitCode = 1;
  } finally {
    try { rehearsal?.stop(); } catch { /* the runner is thrown away */ }
  }
  if (rehearsal?.failed) process.exitCode = 1;
}
