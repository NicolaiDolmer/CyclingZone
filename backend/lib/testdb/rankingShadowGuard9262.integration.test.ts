// #9262: the ranking shadow's derived tables can only be written by
// apply_ranking_deltas, and a parity difference queues exactly one rebuild
// per rolling day. Real migrations in order (M1 -> M1.5 -> P1/P2 -> read-ready
// -> 9262) on PGlite, same fixture shape and legacy reference SELECTs as the
// 6765 suites.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { runRankingShadowPass } from '../rankingShadowPass.ts';

const read=(path:string)=>readFileSync(new URL('../../../database/'+path,import.meta.url),'utf8');
const migrations=[
  '2026-10-19-6765-incremental-rankings-shadow.sql',
  '2026-10-23-6765-ranking-shadow-contrib-transfers.sql',
  '2026-10-31-6765-ranking-shadow-codex-p1-p2.sql',
  '2026-11-13-7664-ranking-shadow-read-ready.sql',
].map(read);
const guard=read('2026-12-07-9262-ranking-shadow-guard.sql');
const oldSenior=read('2026-09-25-5535-senior-only-result-aggregates.sql');
const oldYouth=read('2026-09-25-4620-youth-rider-rankings-mv.sql');
const views=['rider_rankings_mv','youth_rider_rankings_mv','team_standings_ext_mv','team_race_points_mv'];
const tables=['ranking_rider_season','ranking_youth_rider_season','ranking_team_season_ext','ranking_team_race_points'];
const guarded=['ranking_race_contrib',...tables];
const definitions=views.map(name=>(name.startsWith('youth')?oldYouth:oldSenior)
  .match(new RegExp('CREATE MATERIALIZED VIEW (?:IF NOT EXISTS )?public\\.'+name+' AS\\s*([\\s\\S]*?);'))![1]);
const RACES=60;
// Outside the Copenhagen evening peak (19-22), no wall-clock read in the pass.
const MORNING=Date.parse('2026-12-07T08:00:00Z');
const DAY=24*60*60*1000;

async function fixture(){
  const db=await PGlite.create();
  await db.exec([
    'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;',
    'GRANT USAGE ON SCHEMA public TO anon,authenticated,service_role;',
    'CREATE TABLE app_config(key text PRIMARY KEY,value jsonb);',
    'CREATE TABLE races(id uuid PRIMARY KEY,season_id uuid,squad text,race_type text,name text);',
    'CREATE TABLE riders(id uuid PRIMARY KEY,team_id uuid);',
    'CREATE INDEX idx_riders_team ON riders(team_id);',
    'CREATE TABLE race_results(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,race_id uuid REFERENCES races(id) ON DELETE CASCADE,rider_id uuid REFERENCES riders(id) ON DELETE SET NULL,team_id uuid,points_earned integer,prize_money bigint,rank int,result_type text);',
    'CREATE INDEX idx_race_results ON race_results(race_id);',
    "CREATE FUNCTION fid(int) RETURNS uuid LANGUAGE SQL IMMUTABLE AS 'SELECT md5($1::text)::uuid';",
    'CREATE TABLE ranking_refresh_work_state(matview_group text,lease_token uuid,leased_version bigint,lease_expires_at timestamptz,requested_version bigint,completed_version bigint);',
    "INSERT INTO ranking_refresh_work_state VALUES('ranking',NULL,NULL,NULL,7,7);",
    'INSERT INTO riders SELECT fid(i),CASE WHEN i%9=0 THEN NULL ELSE fid(100+i%4) END FROM generate_series(1,24) i;',
    `INSERT INTO races SELECT fid(1000+i),CASE WHEN i%50=0 THEN NULL ELSE fid(2000+i%3) END,(ARRAY['senior','senior','u23','junior'])[1+i%4],CASE WHEN i%2=0 THEN 'single' ELSE 'stage_race' END,'race '||i FROM generate_series(1,${RACES}) i;`,
    "INSERT INTO race_results(race_id,rider_id,team_id,points_earned,prize_money,rank,result_type) SELECT r.id,CASE WHEN i%11=0 THEN NULL ELSE fid(1+i%24) END,CASE WHEN i%3=0 THEN fid(100+i%4) ELSE NULL END,CASE WHEN i%7=0 THEN NULL ELSE i END,CASE WHEN i%5=0 THEN NULL ELSE i*100 END,1+i%12,(ARRAY['stage','gc','points','mountain','young','leader','points_day','mountain_day','young_day','team'])[1+i%10] FROM races r CROSS JOIN generate_series(1,12) i;",
    ...views.map((n,i)=>'CREATE MATERIALIZED VIEW public.'+n+' AS '+definitions[i]+';'),
    ...views.map((n,i)=>'CREATE UNIQUE INDEX '+n+'_pk ON public.'+n+'('+
      ['season_id,rider_id','season_id,squad,rider_id','season_id,team_id','season_id,team_id,race_id'][i]+');'),
  ].join('\n'));
  for(const m of migrations) await db.exec(m);
  await db.exec(guard);
  await db.exec(guard); // replay is a no-op
  await db.exec("UPDATE app_config SET value='\"on\"'::jsonb WHERE key='ranking_shadow_enabled';");
  await drain(db);
  await parity(db,'backfill through the guard');
  return db;
}
async function drain(db:PGlite){
  for(let i=0;i<200;i++){
    const r=(await db.query<{v:{pending:boolean}}>('SELECT apply_ranking_deltas(200) v')).rows[0].v;
    if(!r.pending) return;
  }
  assert.fail('queue did not drain');
}
async function refreshLegacy(db:PGlite){
  for(const v of views) await db.exec('REFRESH MATERIALIZED VIEW CONCURRENTLY public.'+v+';');
}
async function differences(db:PGlite){
  let total=0;
  for(let i=0;i<views.length;i++){
    const a=definitions[i],b='SELECT * FROM '+tables[i];
    total+=(await db.query<{n:number}>('SELECT count(*)::int n FROM (('+a+' EXCEPT ALL '+b+') UNION ALL ('+b+' EXCEPT ALL '+a+')) d')).rows[0].n;
  }
  return total;
}
async function parity(db:PGlite,label:string){ assert.equal(await differences(db),0,label); }
const count=async(db:PGlite,sql:string)=>(await db.query<{n:number}>('SELECT count(*)::int n FROM '+sql)).rows[0].n;
async function rejects(db:PGlite,sql:string){
  await assert.rejects(db.exec(sql),(e:{code?:string;message?:string})=>{
    assert.equal(e.code,'42501',sql);
    assert.match(e.message??'',/only apply_ranking_deltas writes them/);
    return true;
  });
}
// The repair scripts' mistake, done on purpose through the owner-gated break-glass.
async function corruptShadow(db:PGlite){
  await db.exec(`BEGIN;
    ALTER TABLE ranking_youth_rider_season DISABLE TRIGGER ranking_shadow_write_guard;
    UPDATE ranking_youth_rider_season SET points=coalesce(points,0)+5;
    ALTER TABLE ranking_youth_rider_season ENABLE TRIGGER ranking_shadow_write_guard;
    COMMIT;`);
}
const CASTS:Record<string,string>={p_max_items:'int',p_owner_token:'uuid',p_target_version:'bigint',p_now:'timestamptz',p_differences:'jsonb'};
function client(db:PGlite,calls:string[]){
  return {
    from:()=>({select:()=>({eq:(_c:string,key:string)=>({maybeSingle:async()=>{
      const r=await db.query<{value:unknown}>('SELECT value FROM app_config WHERE key=$1',[key]);
      return {data:r.rows[0]??null,error:null};
    }})})}),
    rpc:async(name:string,args:Record<string,unknown>)=>{
      calls.push(name);
      const keys=Object.keys(args).filter(k=>args[k]!==null&&args[k]!==undefined);
      const sql='SELECT public.'+name+'('+keys.map((k,i)=>k+' => $'+(i+1)+'::'+CASTS[k]).join(',')+') v';
      const values=keys.map(k=>CASTS[k]==='jsonb'?JSON.stringify(args[k]):args[k]);
      try { return {data:(await db.query<{v:unknown}>(sql,values)).rows[0].v,error:null}; }
      catch(e){ return {data:null,error:{code:(e as {code?:string}).code,message:(e as Error).message}}; }
    },
  };
}

test('#9262 ranking shadow guard and self-heal',async t=>{
  const db=await fixture(); t.after(()=>db.close());

  await t.test('direct DML on every derived table is rejected, inside or outside a DO block',async()=>{
    for(const table of guarded){
      await rejects(db,'DELETE FROM '+table+';');
      await rejects(db,'UPDATE '+table+' SET season_id=season_id;');
      await rejects(db,'TRUNCATE '+table+';');
      await rejects(db,'INSERT INTO '+table+' SELECT * FROM '+table+' WHERE false;');
      // A repair script's DO block is not the processor either.
      await rejects(db,'DO $$ BEGIN DELETE FROM public.'+table+'; END $$;');
    }
    // The exact statement from the 9231 repair script.
    await rejects(db,"DELETE FROM public.ranking_race_contrib WHERE race_id=fid(1001);");
    // A function named like the processor but with another signature is not it.
    await db.exec("CREATE FUNCTION apply_ranking_deltas_fake() RETURNS void LANGUAGE plpgsql AS $$ BEGIN DELETE FROM public.ranking_race_contrib; END $$;");
    await rejects(db,'SELECT apply_ranking_deltas_fake();');
    // Same name in another schema is not the public processor.
    await db.exec("CREATE SCHEMA other; CREATE FUNCTION other.apply_ranking_deltas(integer) RETURNS void LANGUAGE plpgsql AS $$ BEGIN DELETE FROM public.ranking_race_contrib; END $$;");
    await rejects(db,'SELECT other.apply_ranking_deltas(1);');
    await parity(db,'nothing changed after the rejected writes');
  });

  await t.test('a processor whose signature changes later (extra parameter) still writes through the guard',async()=>{
    // Opus review 7/12: a future DROP+CREATE with one more parameter must not
    // freeze the rankings. Simulated with the real body under a new signature.
    const body=(await db.query<{d:string}>(
      "SELECT pg_get_functiondef('public.apply_ranking_deltas(integer,uuid,bigint,boolean)'::regprocedure) d")).rows[0].d;
    const widened=body
      .replace(/p_maintenance boolean DEFAULT false\s*\)/,'p_maintenance boolean DEFAULT false, p_extra text DEFAULT NULL)')
      .replace('CREATE OR REPLACE FUNCTION public.apply_ranking_deltas','CREATE FUNCTION public.apply_ranking_deltas');
    assert.notEqual(widened,body,'the signature was widened');
    await db.exec('BEGIN; DROP FUNCTION public.apply_ranking_deltas(integer,uuid,bigint,boolean);');
    await db.exec(widened+';');
    await db.exec('COMMIT;');
    assert.ok((await db.query<{s:string|null}>("SELECT to_regprocedure('public.apply_ranking_deltas(integer,uuid,bigint,boolean,text)')::text s")).rows[0].s);
    await db.exec('UPDATE race_results SET points_earned=coalesce(points_earned,0)+1 WHERE race_id=fid(1002);');
    await drain(db); // apply_ranking_deltas(200) resolves to the widened function
    await refreshLegacy(db);
    await parity(db,'widened processor through the guard');
    // Restore the original signature for the remaining subtests.
    await db.exec('BEGIN; DROP FUNCTION public.apply_ranking_deltas(integer,uuid,bigint,boolean,text);');
    await db.exec(body+';');
    await db.exec('COMMIT;');
  });

  await t.test('the right way to clear a race: delete the source, the processor subtracts it',async()=>{
    const before=await count(db,"ranking_race_contrib WHERE race_id=fid(1004)");
    assert.ok(before>0);
    await db.exec('DELETE FROM race_results WHERE race_id=fid(1004);');
    await drain(db);
    assert.equal(await count(db,"ranking_race_contrib WHERE race_id=fid(1004)"),0);
    await refreshLegacy(db);
    await parity(db,'processor through the guard');
  });

  await t.test('a full rebuild marker still works through the guard',async()=>{
    await db.exec("INSERT INTO ranking_dirty_log(kind) VALUES('rebuild');");
    await drain(db);
    await parity(db,'rebuild through the guard');
    assert.equal((await db.query<{v:{ready:boolean}}>('SELECT get_ranking_shadow_read_ready() v')).rows[0].v.ready,true);
  });

  await t.test('self-heal: a difference queues one rebuild per rolling day, the alarm is always sent',async()=>{
    await corruptShadow(db);
    assert.ok(await differences(db)>0,'the shadow is wrong');
    const calls:string[]=[],alarms:Array<{message:string;tags:Record<string,string>;extra:Record<string,unknown>}>=[];
    const logs:Array<Record<string,unknown>>=[];
    const pass=(now:number)=>runRankingShadowPass(client(db,calls),{now,clock:()=>0,parityEveryPass:true,
      logger:{info:(_m,d)=>{logs.push(d);}},
      captureExceptionFn:(e,c)=>{alarms.push({message:e.message,tags:c.tags,extra:c.extra});}});

    assert.equal(await pass(MORNING),false,'a difference is still a failed pass');
    assert.equal(alarms.length,1);
    assert.equal(alarms[0].message,'Ranking shadow parity differs from legacy matviews');
    assert.equal(alarms[0].tags.self_heal,'queued');
    const diff=alarms[0].extra.differences as Record<string,number>;
    assert.ok(diff.youth_rider_rankings_mv>0);
    assert.equal(diff.rider_rankings_mv+diff.team_standings_ext_mv+diff.team_race_points_mv,0);
    assert.equal((alarms[0].extra.self_heal as {status:string}).status,'queued');
    assert.equal(logs.at(-1)?.self_heal,'queued');
    assert.equal(await count(db,"ranking_dirty_log WHERE kind='rebuild'"),1,'exactly one marker');
    assert.equal(await count(db,'ranking_shadow_self_heal_log'),1);
    // Readers fall back to the matviews while the rebuild runs (#7664).
    assert.equal((await db.query<{v:{ready:boolean}}>('SELECT get_ranking_shadow_read_ready() v')).rows[0].v.ready,false);

    // The next passes drain the rebuild and parity is equal again.
    for(let i=0;i<50&&await count(db,'ranking_dirty_log')>0;i++) await pass(MORNING+60000*(i+1));
    await parity(db,'self-healed');
    assert.equal((await db.query<{v:{ready:boolean}}>('SELECT get_ranking_shadow_read_ready() v')).rows[0].v.ready,true);

    // A second difference the same day: alarm again, but no second rebuild.
    await corruptShadow(db);
    alarms.length=0;
    await pass(MORNING+3600000);
    assert.equal(alarms.length,1);
    assert.equal(alarms[0].tags.self_heal,'capped');
    assert.equal(await count(db,"ranking_dirty_log WHERE kind='rebuild'"),0,'capped: no loop');
    assert.equal(await count(db,'ranking_shadow_self_heal_log'),1);
    // Every further pass that day stays capped (parity on every pass, staging cadence).
    for(let i=0;i<5;i++) await pass(MORNING+3600000+60000*(i+1));
    assert.equal(await count(db,'ranking_shadow_self_heal_log'),1);
    assert.ok(alarms.every(a=>a.tags.self_heal==='capped'));

    // Just under a day later on the injected clock: still capped.
    alarms.length=0;
    await pass(MORNING+DAY-60000);
    assert.equal(alarms[0].tags.self_heal,'capped');
    assert.equal(await count(db,'ranking_shadow_self_heal_log'),1);
    // The cap and the audit row follow the pass's clock, not the database's.
    assert.equal((await db.query<{t:string}>('SELECT max(requested_at)::text t FROM ranking_shadow_self_heal_log')).rows[0].t.slice(0,16),'2026-12-07 08:00');
    // A day later on the same injected clock the cap opens again.
    alarms.length=0;
    await pass(MORNING+DAY+60000);
    assert.equal(alarms[0].tags.self_heal,'queued');
    assert.equal(await count(db,'ranking_shadow_self_heal_log'),2);
    await drain(db);
    await parity(db,'healed on the next day');
  });

  await t.test('self-heal never adds a second marker and does nothing while the flag is off',async()=>{
    await db.exec("INSERT INTO ranking_dirty_log(kind) VALUES('rebuild');");
    await db.exec("DELETE FROM ranking_shadow_self_heal_log;");
    const heal=async()=>(await db.query<{v:{status:string}}>('SELECT request_ranking_shadow_self_heal(NULL) v')).rows[0].v.status;
    assert.equal(await heal(),'already-queued');
    assert.equal(await count(db,"ranking_dirty_log WHERE kind='rebuild'"),1);
    assert.equal(await count(db,'ranking_shadow_self_heal_log'),0,'already-queued does not use the daily cap');
    await drain(db);
    await db.exec("UPDATE app_config SET value='\"off\"'::jsonb WHERE key='ranking_shadow_enabled';");
    const markers=await count(db,"ranking_dirty_log WHERE kind='rebuild'");
    assert.equal(await heal(),'disabled');
    assert.equal(await count(db,"ranking_dirty_log WHERE kind='rebuild'"),markers);
  });
});
