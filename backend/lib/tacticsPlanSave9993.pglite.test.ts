// #9993: save_race_tactics_plan_9993 mod en rigtig Postgres (PGlite), med begge migrationer som filer.
// Kaldene går gennem serverens egen writeTacticsPlan9993 og kører som service_role, som i drift.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {prepareTacticsDatabase7864,tacticsId7864 as id} from './__fixtures__/tacticsStage7864Db.ts';
import {writeTacticsPlan9993} from './tacticsPlanSave9993.ts';
import type {StageWrite7864} from './tacticsStageSave7864.ts';

const team=id(1),race=id(2),rider=id(3),mate=id(5);
const now=new Date('2026-11-11T10:00:00Z');
const entries=[{rider_id:rider,race_role:'captain'},{rider_id:mate,race_role:'helper'}];
const roles=(race_role:string)=>[{rider_id:rider,race_role,effort:'normal'}];
const orderRow=(rider_id:string)=>({rider_id,effort:'normal',try_break:false,leadout:false});
const rolePlan=(stage_number:number,to='helper',from:StageWrite7864['expected_roles']=[]):StageWrite7864=>({stage_number,expected_entries:entries,expected_roles:from,roles:roles(to)});
const orderPlan=(stage_number:number,expected_roles:StageWrite7864['expected_roles']=[],riders=[rider]):StageWrite7864=>({stage_number,expected_entries:entries,expected_roles,order:{breakaway_stance:'chase',riders:riders.map(orderRow)}});
const SIGNATURE='public.save_race_tactics_plan_9993($1::uuid,$2::uuid,$3::jsonb,$4::jsonb,$5::timestamptz)';

async function fixture(){
 const db=new PGlite();
 await prepareTacticsDatabase7864({exec:source=>db.exec(source),riderEntries:entries});
 // Supabase giver som udgangspunkt klienterne adgang til nye funktioner: filen skal selv tage den igen.
 await db.exec('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated');
 const migration=await readFile(new URL('../../database/2026-12-31-9993-save-tactics-plan.sql',import.meta.url),'utf8');
 await db.exec(migration);await db.exec(migration);
 const supabase={rpc:async(name:string,args:Record<string,unknown>)=>{
  assert.equal(name,'save_race_tactics_plan_9993');
  await db.exec('SET ROLE service_role');
  try{
   const {rows}=await db.query<{receipt:unknown}>(`SELECT ${SIGNATURE} AS receipt`,[args.p_team_id,args.p_race_id,JSON.stringify(args.p_role_plans),JSON.stringify(args.p_order_plans),args.p_now]);
   return {data:rows[0].receipt,error:null};
  }catch(error){return {data:null,error:{code:(error as {code?:string}).code,message:(error as Error).message}};}
  finally{await db.exec('RESET ROLE');}
 }};
 const save=(rolePlans:StageWrite7864[],orderPlans:StageWrite7864[],at:Date|null=now)=>writeTacticsPlan9993({supabase,teamId:team,raceId:race,rolePlans,orderPlans,now:at});
 /** Alt, et gem kan skrive, med indhold: et afvist gem skal efterlade præcis det samme. */
 const stored=async()=>({
  roles:(await db.query<{stage_number:number;rider_id:string;race_role:string}>('SELECT stage_number,rider_id,race_role FROM race_stage_roles ORDER BY 1,2')).rows,
  orders:(await db.query<{stage_number:number;riders:Array<{rider_id:string}>}>('SELECT stage_number,riders FROM race_team_orders ORDER BY 1')).rows,
  marks:(await db.query<{stage_number:number;at:string}>('SELECT stage_number,updated_at::text AS at FROM race_tactics_stage_state ORDER BY 1')).rows,
 });
 return {db,supabase,save,stored};
}
const counts=(s:Awaited<ReturnType<Awaited<ReturnType<typeof fixture>>['stored']>>)=>[s.roles.length,s.orders.length,s.marks.length];

test('#9993 PG: roller og ordrer på flere etaper gemmes i ét kald, og svaret har de rigtige etaper',async()=>{
 const {db,save,supabase,stored}=await fixture();try{
  const args={p_team_id:team,p_race_id:race,p_role_plans:[rolePlan(3),rolePlan(2)],p_order_plans:[orderPlan(3,roles('helper')),orderPlan(1)],p_now:now.toISOString()};
  assert.deepEqual((await supabase.rpc('save_race_tactics_plan_9993',args)).data,{roles:[2,3],orders:[1,3]});
  const s=await stored();
  assert.deepEqual(s.roles.map(r=>[r.stage_number,r.race_role]),[[2,'helper'],[3,'helper']]);
  assert.deepEqual(s.orders.map(o=>o.stage_number),[1,3]);
  assert.deepEqual(s.marks.map(m=>m.stage_number),[1,2,3]);
  // Samme svar gennem serverens egen kontrol af kvitteringen.
  assert.deepEqual(await save([rolePlan(2,'captain',roles('helper'))],[orderPlan(1),orderPlan(2,roles('captain'))]),{orders:[1,2]});
 }finally{await db.close();}
});

test('#9993 PG: bliver ordren afvist, er rollerne heller ikke gemt',async()=>{
 const refusals:Array<[string,string,()=>StageWrite7864,string]>=[
  ['etapen er kørt','UPDATE races SET stages_completed=1',()=>orderPlan(1),'team_orders_stage_locked'],
  ['etapen er startet',"UPDATE race_stage_schedule SET scheduled_at='2026-11-11T09:59:00Z' WHERE stage_number=1",()=>orderPlan(1),'team_orders_stage_locked'],
  ['tilmeldingen er ændret','SELECT 1',()=>({...orderPlan(1),expected_entries:[entries[0]]}),'stage_roles_conflict'],
  ['ordren nævner en rytter uden for holdet','SELECT 1',()=>orderPlan(1,[],[id(9)]),'stage_roles_conflict'],
 ];
 for(const [name,setup,order,code] of refusals){
  const {db,save,stored}=await fixture();try{
   await save([rolePlan(2,'captain')],[orderPlan(3)]);
   await db.exec(setup);
   const before=await stored();
   assert.deepEqual(counts(before),[1,1,2],name);
   await assert.rejects(save([rolePlan(2,'helper',roles('captain')),rolePlan(3)],[order()]),{message:code,status:409},name);
   assert.deepEqual(await stored(),before,name);
   // Rollerne var ikke grunden: uden den afviste ordre går de igennem.
   assert.deepEqual(await save([rolePlan(2,'helper',roles('captain')),rolePlan(3)],[orderPlan(3,roles('helper'))]),{orders:[3]},name);
  }finally{await db.close();}
 }
});

test('#9993 PG: fejler databasen midt i ordrerne, rulles roller og de første ordrer tilbage',async()=>{
 const {db,save,stored}=await fixture();try{
  await db.exec(`CREATE FUNCTION test_reject() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.stage_number=2 THEN RAISE EXCEPTION 'injected refusal'; END IF; RETURN NEW; END $$;
  CREATE TRIGGER reject_second BEFORE INSERT ON race_team_orders FOR EACH ROW EXECUTE FUNCTION test_reject();`);
  await assert.rejects(save([rolePlan(1)],[orderPlan(1,roles('helper')),orderPlan(2)]),{message:'tactics_save_failed',status:500});
  assert.deepEqual(counts(await stored()),[0,0,0]);
 }finally{await db.close();}
});

test('#9993 PG: ordren på en etape med rolleskift måles mod de nye roller, ikke de gamle',async()=>{
 const {db,save,stored}=await fixture();try{
  await save([rolePlan(1,'captain')],[orderPlan(1,roles('captain'))]);
  const before=await stored();
  const change=()=>rolePlan(1,'helper',roles('captain'));
  await assert.rejects(save([change()],[orderPlan(1,roles('captain'))]),{message:'stage_roles_conflict',status:409});
  assert.deepEqual(await stored(),before);
  assert.deepEqual(await save([change()],[orderPlan(1,roles('helper'))]),{orders:[1]});
  assert.equal((await stored()).roles[0].race_role,'helper');
 }finally{await db.close();}
});

test('#9993 PG: en udgået rytter i ordren spærrer ikke for holdets gem',async()=>{
 const {db,save,stored}=await fixture();try{
  await db.exec(`INSERT INTO race_stage_roles(race_id,stage_number,rider_id,race_role,effort) VALUES('${race}',2,'${mate}','helper','normal');
  INSERT INTO race_incidents VALUES('${race}','${mate}','abandon');`);
  const mateRole=[{rider_id:mate,race_role:'helper',effort:'normal'}];
  assert.deepEqual(await save([rolePlan(2,'helper',mateRole)],[orderPlan(2,roles('helper'),[rider,mate])]),{orders:[2]});
  assert.deepEqual((await stored()).orders[0].riders.map(r=>r.rider_id),[rider,mate]);
 }finally{await db.close();}
});

test('#9993 PG: kun ordrer virker; en tom ordreliste og en ugyldig etape afvises uden at skrive',async()=>{
 const {db,save,supabase,stored}=await fixture();try{
  assert.deepEqual(await save([],[orderPlan(1),orderPlan(2)]),{orders:[1,2]});
  const before=await stored();
  assert.deepEqual(counts(before),[0,2,2]);
  const call=(p_role_plans:unknown,p_order_plans:unknown)=>supabase.rpc('save_race_tactics_plan_9993',{p_team_id:team,p_race_id:race,p_role_plans,p_order_plans,p_now:now.toISOString()});
  for(const [r,o] of [[[rolePlan(3)],[]],[[rolePlan(3)],{}],[{},[orderPlan(3)]],[[rolePlan(3)],[{...orderPlan(3),stage_number:0}]],[[rolePlan(3)],[orderPlan(4)]]])
   assert.equal((await call(r,o)).error?.message,'team_orders_invalid_body');
  assert.deepEqual(await stored(),before);
 }finally{await db.close();}
});

test('#9993 PG: låsen falder præcis ved starttidspunktet',async()=>{
 const {db,save,stored}=await fixture();try{
  await db.exec("UPDATE race_stage_schedule SET scheduled_at='2026-11-11T10:00:01Z' WHERE stage_number=1; UPDATE race_stage_schedule SET scheduled_at='2026-11-11T10:00:00Z' WHERE stage_number=2;");
  assert.deepEqual(await save([rolePlan(1)],[orderPlan(1,roles('helper'))]),{orders:[1]});
  const before=await stored();
  await assert.rejects(save([rolePlan(3)],[orderPlan(2)]),{message:'team_orders_stage_locked',status:409});
  await assert.rejects(save([rolePlan(2)],[orderPlan(3)]),{message:'stage_roles_stage_locked',status:409});
  assert.deepEqual(await stored(),before);
 }finally{await db.close();}
});

test('#9993 et gem uden tidspunkt sender p_now=null, og databasen bruger sit eget ur',async()=>{
 const sent:Array<Record<string,unknown>>=[];
 const supabase={rpc:async(_name:string,args:Record<string,unknown>)=>{sent.push(args);return {data:{roles:[],orders:[1]},error:null};}};
 for(const at of [null,now])await writeTacticsPlan9993({supabase,teamId:team,raceId:race,rolePlans:[],orderPlans:[orderPlan(1)],now:at});
 assert.deepEqual(sent.map(args=>args.p_now),[null,now.toISOString()]);
 // Etaperne ligger i år 2000 og 2100, så udfaldet ikke afhænger af, hvornår prøven kører.
 const {db,save,stored}=await fixture();try{
  await db.exec("UPDATE race_stage_schedule SET scheduled_at='2100-01-01T00:00:00Z'; UPDATE race_stage_schedule SET scheduled_at='2000-01-01T00:00:00Z' WHERE stage_number=2;");
  assert.deepEqual(await save([rolePlan(1)],[orderPlan(1,roles('helper'))],null),{orders:[1]});
  const before=await stored();
  await assert.rejects(save([rolePlan(3)],[orderPlan(2)],null),{message:'team_orders_stage_locked',status:409});
  assert.deepEqual(await stored(),before);
 }finally{await db.close();}
});

test('#9993 PG: klienterne må ikke køre funktionen, heller ikke efter Supabases standardadgang',async()=>{
 const {db}=await fixture();try{
  assert.equal((await db.query("SELECT 1 FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='save_race_tactics_plan_9993'")).rows.length,1);
  for(const roleName of ['anon','authenticated']){
   await db.exec(`SET ROLE ${roleName}`);
   await assert.rejects(db.query(`SELECT ${SIGNATURE}`,[team,race,'[]',JSON.stringify([orderPlan(1)]),now.toISOString()]),/permission denied for function save_race_tactics_plan_9993/);
   await db.exec('RESET ROLE');
  }
 }finally{await db.close();}
});
