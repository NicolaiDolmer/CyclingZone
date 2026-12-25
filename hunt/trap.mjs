// #9684: a trap for the rare 40P01. The crowd of the PG17 test, but no worker breaks a deadlock by
// itself. A watcher sees that somebody has waited too long, and writes down every lock and row first.
// Usage: HUNT_LIB=<url of backend/lib/> HUNT_SECONDS=300 node --test trap.mjs   (HUNT_WRONG=1: control)
import test from "node:test";
const { openClaimDb, id, file, MIGRATION, NO_DEADLOCK } = await import(new URL("__fixtures__/stageClaim9684Db.js", process.env.HUNT_LIB));
const SECONDS = Number(process.env.HUNT_SECONDS ?? 300), RACE = id(1), LISTEN = [];
const right = await file(MIGRATION) + await file(NO_DEADLOCK);
// Control: without SKIP LOCKED the new claim waits for the old takeover while it holds the race.
const migration = process.env.HUNT_WRONG ? right.replace("AND stage_index=p_stage_index FOR UPDATE SKIP LOCKED;", "AND stage_index=p_stage_index FOR UPDATE;") : right;
if (process.env.HUNT_WRONG && migration === right) throw new Error("the control is not a change");

for (let lane = 1; lane <= Number(process.env.HUNT_LANES ?? 1); lane += 1) test(`lane ${lane}`, { timeout: (SECONDS + 120) * 1000 }, async t => {
  const { db, connect } = await openClaimDb(t, { migration });
  await db.query("INSERT INTO races(id,stages,stages_completed) VALUES($1,1,0)", [RACE]);
  await db.exec("CREATE EXTENSION IF NOT EXISTS pageinspect");
  const one = async (w, sql, p) => Object.values((await w.query(sql, p)).rows[0] ?? {})[0];
  const codes = {}, count = { taken: 0, stolen: 0, written: 0 }, names = {}, last = {}, end = Date.now() + SECONDS * 1000;
  let found = 0;
  const running = () => Date.now() < end && found < 3;
  const loop = async (name, work) => {
    const raw = await connect();
    await raw.exec("SET deadlock_timeout='1h'");
    const pid = await one(raw, "SELECT pg_backend_pid()");
    names[pid] = name;
    const step = kind => (sql, p) => { last[pid] = [...(last[pid] ?? []).slice(-7), `${Date.now() % 1e6} ${sql.slice(0, 110)}`]; return raw[kind](sql, p); };
    const w = { exec: step("exec"), query: step("query") };
    while (running()) {
      try { await work(w); } catch (error) {
        codes[error.code] = (codes[error.code] ?? 0) + 1;
        await w.exec("ROLLBACK");
      }
    }
  };
  const tagged = async (w, lease) => {
    await w.exec("BEGIN");
    await w.query("SELECT set_config('request.headers',$1,true)", [JSON.stringify({ "x-cz-stage-claim": JSON.stringify({ race: RACE, stage: 0, lease }) })]);
  };
  const leaseOf = w => one(w, "SELECT lease_id FROM race_stage_claims WHERE race_id=$1", [RACE]);
  const fresh = async w => {
    const claim = await one(w, "SELECT try_stage_claim_9684($1,0,'new',1)", [RACE]);
    if (!claim.lease_id) return;
    count.taken += 1;
    await w.query("SELECT stage_claim_write_9684($1,0,$2,'checkpoint','{}')", [RACE, claim.lease_id]);
    for (const write of ["INSERT INTO race_stage_moments(race_id) VALUES($1)", "UPDATE races SET finalize_state=NULL WHERE id=$1"]) {
      await tagged(w, claim.lease_id);
      await w.query(write, [RACE]);
      if (await leaseOf(w) !== claim.lease_id) codes.LOST_INSIDE = (codes.LOST_INSIDE ?? 0) + 1;
      await w.exec("COMMIT");
    }
    count.written += 1;
    await w.query("SELECT stage_claim_write_9684($1,0,$2,'release','{}')", [RACE, claim.lease_id]);
  };
  const old = async w => {
    await w.query("INSERT INTO race_stage_claims(race_id,stage_index,claimed_at,claimed_by) VALUES($1,0,now(),'old') ON CONFLICT DO NOTHING", [RACE]);
    const seen = await one(w, "SELECT claimed_at::text FROM race_stage_claims WHERE race_id=$1", [RACE]);
    const stolen = await w.query("UPDATE race_stage_claims SET claimed_at=clock_timestamp(), claimed_by='old' WHERE race_id=$1 AND claimed_at=$2 RETURNING race_id", [RACE, seen ?? null]);
    count.stolen += stolen.rows.length;
    await w.query("UPDATE races SET finalize_state=NULL WHERE id=$1", [RACE]);
    await w.query("DELETE FROM race_stage_claims WHERE race_id=$1 AND stage_index=0", [RACE]);
  };
  const reader = w => w.exec(`BEGIN; SELECT 1 FROM races WHERE id='${RACE}' FOR UPDATE; SELECT count(*) FROM race_stage_claims; COMMIT`);
  const watch = async () => {
    const w = await connect();
    const stuck = `SELECT pid, wait_event, state, round(extract(epoch FROM clock_timestamp()-query_start)::numeric,2) AS s, backend_xid, backend_xmin,
      pg_blocking_pids(pid) AS blocked_by, left(query,90) AS query FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() ORDER BY pid`;
    while (running()) {
      await new Promise(resolve => setTimeout(resolve, 500));
      if (!(await w.query(`SELECT 1 FROM (${stuck}) q WHERE wait_event IN ('transactionid','tuple') AND s>2`)).rows.length) continue;
      found += 1;
      const out = { found, at: Date.now() % 1e6, count: { ...count }, codes: { ...codes } };
      out.activity = (await w.query(stuck)).rows.map(row => ({ who: names[row.pid], ...row }));
      out.locks = (await w.query(`SELECT pid, locktype, relation::regclass::text AS rel, page, tuple, transactionid AS xid, mode, granted FROM pg_locks
        WHERE locktype IN ('tuple','transactionid','speculative token') ORDER BY pid, granted DESC`)).rows.map(row => `${names[row.pid] ?? row.pid} ${row.locktype} ${row.rel ?? ""} ${row.page ?? ""},${row.tuple ?? ""} ${row.xid ?? ""} ${row.mode} ${row.granted ? "HELD" : "WAITS"}`);
      for (const table of ["races", "race_stage_claims"]) {
        const pages = await one(w, `SELECT pg_relation_size('${table}')::int/8192`);
        out[table] = [];
        for (let page = 0; page < Math.min(pages, 6); page += 1) for (const r of (await w.query(`SELECT lp, lp_flags, t_xmin, t_xmax, t_ctid::text,
          (heap_tuple_infomask_flags(t_infomask,t_infomask2)).raw_flags::text AS flags FROM heap_page_items(get_raw_page('${table}',${page})) WHERE lp_flags IN (1,2)`)).rows)
          out[table].push(`(${page},${r.lp}) xmin=${r.t_xmin} xmax=${r.t_xmax} next=${r.t_ctid} ${r.flags}`);
        // Only the newest versions of the row matter.
        out[table] = out[table].filter(l => !l.includes('xmin=null')).sort((x, y) => Number(x.match(/xmin=(\d+)/)[1]) - Number(y.match(/xmin=(\d+)/)[1])).slice(-8);
        for (const line of [...out[table]]) {
          const [, xmax] = line.match(/xmax=(\d+)/) ?? [];
          if (line.includes("XMAX_IS_MULTI")) out[table].push(`  multi ${xmax}: ${JSON.stringify((await w.query("SELECT xid,mode FROM pg_get_multixact_members($1::text::xid)", [xmax]).catch(e => ({ rows: e.message }))).rows)}`);
        }
      }
      out.last = Object.fromEntries(Object.entries(last).map(([pid, steps]) => [names[pid], steps]));
      console.log("FOUND " + JSON.stringify(out, null, 1));
      await w.query("SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND state='active'");
    }
    LISTEN.push(lane);
  };
  await Promise.all([loop("new1", fresh), loop("new2", fresh), loop("new3", fresh), loop("old1", old), loop("old2", old), loop("reader", reader), watch()]);
  console.log(`lane ${lane}: found ${found} ${JSON.stringify(count)} ${JSON.stringify(codes)}`);
});
