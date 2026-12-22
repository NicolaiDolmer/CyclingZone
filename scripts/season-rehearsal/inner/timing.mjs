// Diagnosis only (#9302), never merged: which statement is behind the 45 seconds, and what
// happens when that call is stopped by the clock.
//   --mode=old | new   one whole cutover; the closing of the extra pools is taken apart
//   --mode=abort       the closing is stopped after 20 seconds, then the next try runs on
// The J numbers are borrowed from RT, which this branch does not run:
//   J04 the closing itself, J05 ai_team_retirement_reason, J06 plan_ai_pool_retirements,
//   J07 trigger functions (own time), J08 inner statements on race_entries, J09 the longest other call,
//   J14 retire_ai_pool_team, J15 consolidate_signup_overflow as the database sees it (count = calls).
//   J10 whole-table reads of race_entries, J12 the kind of inner statement that takes longest.
//   L01 stopped as planned, L02 tables changed by the stopped call, L03 the next try opened the season.
import { argument, openDatabase, openGame, result, run, S7 } from './lib.mjs';

const CLOSING = 'consolidate_signup_overflow';
const KINDS = [[/count\s*\(\*\).*race_entries|exists\s*\(\s*select.*race_entries/is, 1], [/^\s*select.*for share/is, 2],
  [/^\s*delete from public\.race_entries/i, 3], [/^\s*delete/i, 4], [/^\s*update public\.riders/i, 5], [/^\s*update public\.teams/i, 6], [/^\s*insert/i, 7]];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const shown = (check, count, ms) => result(check, Math.round(count), ms / 1000, 'pass');

await run(async () => {
  const mode = argument('mode');
  const db = await openDatabase();
  const watch = await openDatabase();
  await db.query("ALTER SYSTEM SET track_functions = 'all'");
  await db.query("ALTER SYSTEM SET pg_stat_statements.track = 'all'");
  await db.query('SELECT pg_reload_conf()');
  const timeout = async (value) => {
    await db.query(`ALTER ROLE service_role SET statement_timeout = '${value}'`);
    await db.query("NOTIFY pgrst, 'reload config'");
    await sleep(5_000);
  };
  const functions = async () => new Map((await watch.query(`SELECT s.funcname AS name, p.prorettype = 'trigger'::regtype AS trigger, sum(s.calls)::float AS calls,
    sum(s.total_time)::float AS total, sum(s.self_time)::float AS self FROM pg_stat_user_functions s JOIN pg_proc p ON p.oid = s.funcid GROUP BY 1, 2`)).map((row) => [row.name, row]));
  const scans = () => watch.count("SELECT seq_scan FROM pg_stat_user_tables WHERE schemaname = 'public' AND relname = 'race_entries'");
  const tables = (await watch.query(`SELECT c.relname AS name FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.reltuples < 1500000 ORDER BY 1`)).map(({ name }) => name);
  const state = async () => {
    const out = new Map();
    for (const name of tables) {
      const [row] = await watch.query(`SELECT count(*) || ':' || COALESCE(sum(('x' || substr(md5(t::text), 1, 8))::bit(32)::bigint), 0) AS print FROM public."${name}" t`);
      out.set(name, row.print);
    }
    return out;
  };

  const calls = new Map();
  let stoppedOnce = false;
  let taken = null;
  const before = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'object' && !(input instanceof URL) ? input.url : input);
    const name = `${init?.method ?? 'GET'} ${url.pathname}`;
    const closing = url.pathname.endsWith(`/rpc/${CLOSING}`);
    let had = null;
    if (closing && mode === 'abort' && !stoppedOnce) had = await state();
    if (closing && mode !== 'abort') {
      await sleep(12_000);
      taken = { functions: await functions(), scans: await scans() };
      await watch.query('SELECT extensions.pg_stat_statements_reset()');
    }
    const started = performance.now();
    try { return await before(input, init); } finally {
      const spent = performance.now() - started;
      const seen = calls.get(name) ?? { calls: 0, longest: 0 };
      calls.set(name, { calls: seen.calls + 1, longest: Math.max(seen.longest, spent) });
      if (had) {
        stoppedOnce = true;
        const has = await state();
        const changed = tables.filter((table) => had.get(table) !== has.get(table));
        console.log('stopped after', spent, 'changed', changed);
        result('L01', spent > 19_000 && spent < 30_000 ? 0 : 1);
        result('L02', changed.length);
      }
      if (closing && taken) {
        await sleep(12_000);
        const after = await functions();
        const spentIn = (key, field) => (after.get(key)?.[field] ?? 0) - (taken.functions.get(key)?.[field] ?? 0);
        shown('J04', calls.get(name).calls, spent);
        shown('J05', spentIn('ai_team_retirement_reason', 'calls'), spentIn('ai_team_retirement_reason', 'total'));
        shown('J06', spentIn('plan_ai_pool_retirements', 'calls'), spentIn('plan_ai_pool_retirements', 'total'));
        const triggers = [...after.values()].filter(({ trigger }) => trigger).map((row) => row.name);
        shown('J07', triggers.reduce((sum, key) => sum + spentIn(key, 'calls'), 0), triggers.reduce((sum, key) => sum + spentIn(key, 'self'), 0));
        shown('J14', spentIn('retire_ai_pool_team', 'calls'), spentIn('retire_ai_pool_team', 'total'));
        shown('J15', spentIn(CLOSING, 'calls'), spentIn(CLOSING, 'total'));
        shown('J10', await scans() - taken.scans, 0);
        const inner = await watch.query(`SELECT query, calls::float AS calls, total_exec_time AS ms FROM extensions.pg_stat_statements
          WHERE NOT toplevel AND userid <> 'supabase_admin'::regrole ORDER BY total_exec_time DESC`);
        console.log(inner.slice(0, 25), [...after.entries()]);
        const entries = inner.filter(({ query }) => /race_entries/.test(query));
        shown('J08', entries.reduce((sum, row) => sum + row.calls, 0), entries.reduce((sum, row) => sum + row.ms, 0));
        const plain = inner.find(({ query }) => !/^\s*select\s+public\./i.test(query) && !/retire_ai_pool_team|plan_ai_pool|ai_team_retirement_reason\s*\(/i.test(query));
        shown('J12', KINDS.find(([pattern]) => pattern.test(plain?.query ?? ''))?.[1] ?? 9, 0);
        taken = null;
      }
    }
  };

  const supabase = await openGame();
  const { advanceSeasonCutover } = await import('/app/backend/lib/seasonTransition.js');
  const { createSeasonCutoverTick } = await import('/app/backend/lib/seasonCutoverTick9435.js');
  const { readPlannedCutoverAt } = await import('/app/backend/lib/seasonCutoverStart9435.js');
  const { isAutomaticSeasonCutoverEnabled } = await import('/app/backend/lib/seasonCutover9302.js');
  const alarms = [];
  const tick = createSeasonCutoverTick({
    isEnabled: () => isAutomaticSeasonCutoverEnabled(supabase), readPlannedAt: () => readPlannedCutoverAt(supabase),
    advance: (now) => advanceSeasonCutover({ supabase, now }), listBlockers: async () => [],
    report: async (alarm) => { console.log('alarm', alarm); alarms.push(alarm); },
  });
  const open = () => db.count(`SELECT count(*) FROM seasons WHERE id = '${S7}' AND status = 'active'`);

  if (mode === 'abort') {
    await timeout('20s');
    const first = await tick();
    if (!stoppedOnce || !first?.failed || await open() !== 0) result('L01', 1);
    alarms.length = 0;
    await timeout('60s');
  }
  const answer = await tick();
  console.log('answer', answer, [...calls.entries()].sort((a, b) => b[1].longest - a[1].longest).slice(0, 10));
  const stats = globalThis.rehearsalStats;
  while (stats.active > 0 || performance.now() - stats.lastEnd < 15_000) await sleep(500);
  const failed = alarms.find(({ error }) => error)?.error;
  if (failed) throw failed;
  if (mode === 'abort') { result('L03', answer?.status === 'published' && await open() === 1 ? 0 : 1); return; }
  result('A01', answer?.status === 'published' && await open() === 1 ? 0 : 1);
  const [, longest] = [...calls.entries()].filter(([name]) => !name.endsWith(CLOSING)).sort((a, b) => b[1].longest - a[1].longest)[0];
  shown('J09', longest.calls, longest.longest);
});
