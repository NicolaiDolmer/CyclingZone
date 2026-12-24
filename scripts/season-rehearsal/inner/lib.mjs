// Shared by the case scripts. They run inside the sealed container and may print what they like:
// their output goes to a file on the runner that is never shown. Only result() reaches the log,
// and only as a check number, a verdict, a count and seconds.
import { appendFileSync } from 'node:fs';
import { createRequire } from 'node:module';

export const S6 = '00000000-0000-0000-0000-000000000006';
export const S7 = '00000000-0000-0000-0000-000000000007';

const fromBackend = createRequire('/app/backend/package.json');

export function result(check, violations, seconds = 0, verdict = violations ? 'fail' : 'pass') {
  // The log shows at most 9,999. The exact number is in the raw file only.
  console.log('result', check, violations);
  appendFileSync('/out/results.jsonl', `${JSON.stringify({ check, verdict, violations: Math.min(Number(violations), 9_999), seconds: Math.round(seconds) })}\n`);
  return !violations;
}
export const notTried = (check) => result(check, 0, 0, 'skip');

export const argument = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;

/** A direct line to the copy, as its superuser. Refuses anything that is not marked as the copy. */
export async function openDatabase() {
  const { default: pg } = await import(fromBackend.resolve('pg'));
  const client = new pg.Client({ host: '127.0.0.1', port: 5432, user: 'supabase_admin', database: 'postgres' });
  await client.connect();
  await client.query('SELECT this_is_the_copy FROM rehearsal.marker');
  await client.query("SET statement_timeout = '20min'");
  const db = {
    query: async (sql, values) => (await client.query(sql, values)).rows,
    /** The single number a control query answers with. */
    count: async (sql, values) => {
      const { rows, fields } = await client.query(sql, values);
      const value = Number(rows[0]?.[fields[0].name]);
      if (rows.length !== 1 || !Number.isFinite(value)) throw new Error('control query must give one number');
      return value;
    },
    has: async (name) => (await client.query('SELECT to_regclass($1) IS NOT NULL OR to_regproc($1) IS NOT NULL AS found', [name])).rows[0].found,
    close: () => client.end(),
  };
  return db;
}

// The game often wraps a database error in a sentence of its own, and the code is lost. The answers
// that were errors are kept here, so that errorClass can find the code again by its text.
const refused = new Map();
export function rememberErrors(baseFetch) {
  return async (input, init) => {
    const response = await baseFetch(input, init);
    if (!response.ok) {
      const { code, message } = await response.clone().json().catch(() => ({}));
      if (code && message) refused.set(String(message), String(code));
    }
    return response;
  };
}

/** The same client the scheduler in production uses, against the local API. `guard` may refuse some of its calls. */
export async function openGame(guard = (fetch) => fetch) {
  const { createClient } = await import(fromBackend.resolve('@supabase/supabase-js'));
  const { createSupabaseFetchWithRetry } = await import('/app/backend/lib/supabaseFetchRetry.js');
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: guard(createSupabaseFetchWithRetry(rememberErrors(globalThis.fetch))) },
  });
}

/** What kind of error stopped the script: a fixed number instead of its text. */
export function errorClass(error) {
  const text = String(error?.message ?? '');
  const code = String(error?.code ?? error?.cause?.code ?? [...refused].findLast(([message]) => text.includes(message))?.[1] ?? '');
  if (code === 'REHEARSAL_NETWORK') return 'S01';
  if (code === '57014' || /statement timeout/.test(text)) return 'S02';
  if (['55P03', '40P01', '40001'].includes(code)) return 'S03';
  if (code === '23505') return 'S04';
  if (code.startsWith('23')) return 'S05';
  if (/^(42|3F)/.test(code)) return 'S06'; // 3F: a schema that is not there
  if (/^(P0|55|22)/.test(code)) return 'S07';
  if (code.startsWith('PGRST')) return 'S08';
  if (code === 'ERR_MODULE_NOT_FOUND' || error instanceof SyntaxError) return 'S09';
  if (error instanceof TypeError || error instanceof ReferenceError) return 'S10';
  if (code === 'training_calendar_invalid') return 'S12';
  return 'S11';
}

export async function run(main) {
  try {
    await main();
    process.exit(0);
  } catch (error) {
    console.error(error);
    result(errorClass(error), 1);
    process.exit(1);
  }
}
