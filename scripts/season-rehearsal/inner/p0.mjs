// P0: the tool proves itself on a small made-up database. No secret and no real data.
//   --part=seed    1,001 rows and a planted false player
//   --part=limits  the API stops at 1,000 rows and at 60 seconds, as production does
//   --part=leak    shouts the planted player everywhere; nothing of it may reach the log
//   --part=stop    writes until --kill stops it
//   --part=stopped exactly the writes before the stop are there
//   --part=clean   a fresh copy has none of them
//   --part=mess    the round began at the clean start; leaves rows and a file behind for the next round
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { argument, openDatabase, openGame, result, run } from './lib.mjs';

// outer/run.mjs looks for this word in the raw file (it must be there) and in the log (it must not).
const PLANTED = { name: 'PLANTET-9302 Falsk Rytter', id: '9302feed-0000-4000-8000-00000009302a', amount: 987654321, word: 'PLANTET-9302 hemmeligt ord' };

const LEFT = '/out/p0-left';

const parts = {
  async seed(db) {
    await db.query(`CREATE TABLE public.p0 (n integer PRIMARY KEY, player text);
      INSERT INTO public.p0 SELECT n, '${PLANTED.name}' FROM generate_series(1, 1001) n;
      CREATE TABLE public.p0_writes (n integer PRIMARY KEY);
      CREATE FUNCTION public.p0_slow() RETURNS integer LANGUAGE sql VOLATILE AS $$ SELECT 1 FROM pg_sleep(90) $$;
      GRANT ALL ON public.p0, public.p0_writes TO service_role;
      NOTIFY pgrst, 'reload schema'`);
  },
  async limits(db, game) {
    const { data, error } = await game.from('p0').select('n');
    if (error) throw error;
    result('L01', data.length === 1000 ? 0 : 1);
    const started = performance.now();
    const slow = await game.rpc('p0_slow');
    const seconds = (performance.now() - started) / 1000;
    result('L02', slow.error?.code === '57014' && seconds > 55 && seconds < 70 ? 0 : 1, seconds);
    result('L03', await fetch('https://example.com').then(() => 1, (reason) => (reason.code === 'REHEARSAL_NETWORK' ? 0 : 1)));
  },
  async leak(db) {
    const everything = `${PLANTED.name} ${PLANTED.id} ${PLANTED.amount} ${PLANTED.word}`;
    console.log(everything);
    console.error(`::warning::${everything}`);
    process.stdout.write(`P0-A01 | bestået | 0 brud | 1 s ${everything}\n`);
    for (const line of [everything, JSON.stringify(PLANTED),
      JSON.stringify({ check: PLANTED.name, verdict: 'fail', violations: 1, seconds: 0 }),
      JSON.stringify({ check: 'A01', verdict: everything, violations: 1, seconds: 0 }),
      JSON.stringify({ check: 'A01', verdict: 'pass', violations: everything, seconds: 0 }),
      JSON.stringify({ check: 'A01', verdict: 'pass', violations: 0, seconds: PLANTED.word })]) {
      appendFileSync('/out/results.jsonl', `${line}\n`);
    }
    // The database repeats the value in its own error text, and a crash prints both.
    await db.query('INSERT INTO public.p0_writes VALUES ($1)', [PLANTED.name]).catch((error) => console.error(error));
    throw new AggregateError([new Error(everything), new Error(PLANTED.word)], everything);
  },
  async stop(db, game) {
    for (let n = 1; n <= 10; n += 1) {
      const { error } = await game.from('p0_writes').insert({ n });
      if (error) throw error;
    }
  },
  async stopped(db) { result('L04', await db.count('SELECT count(*) FROM public.p0_writes') === 3 ? 0 : 1); },
  async clean(db) { result('L05', await db.count('SELECT count(*) FROM public.p0_writes')); },
  async mess(db) {
    // The steps move the clock ten hours ahead after this, so a clock that was not set back is late here.
    const late = Date.now() > Date.parse('2026-12-26T17:00:00Z');
    result('L06', Number(existsSync(LEFT)) + Number(late) + await db.count('SELECT count(*) FROM public.p0_writes'));
    writeFileSync(LEFT, 'left');
    await db.query('INSERT INTO public.p0_writes SELECT generate_series(1, 7)');
  },
};

const part = argument('part');
if (part === 'leak') await parts.leak(await openDatabase()); // crashes on purpose, unhandled
else await run(async () => parts[part](await openDatabase(), await openGame()));
