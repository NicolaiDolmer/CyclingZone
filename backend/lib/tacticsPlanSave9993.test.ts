import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {prepareTacticsDatabase7864,tacticsId7864 as id} from './__fixtures__/tacticsStage7864Db.ts';
import {prepareOrdersWithRoles9993,writeTacticsPlan9993} from './tacticsPlanSave9993.ts';

const team=id(1),race=id(2),rider=id(3);
const now='2026-11-11T10:00:00Z';
const entry={rider_id:rider,race_role:'captain'};
const role=(race_role:string)=>({rider_id:rider,race_role,effort:'normal'});
const order=(plan?:unknown)=>({breakaway_stance:'neutral',riders:[{rider_id:rider,effort:'normal',try_break:false,leadout:false,...(plan?{plan}:{})}]});
const rolePlan=(stage:number,race_role='free_role')=>({stage_number:stage,expected_entries:[entry],expected_roles:[],roles:[role(race_role)]});
const orderPlan=(stage:number,expected:unknown[]=[])=>({stage_number:stage,expected_entries:[entry],expected_roles:expected,order:order()});

async function database(){
 const db=new PGlite();
 await prepareTacticsDatabase7864({exec:source=>db.exec(source)});
 const migration=await readFile(new URL('../../database/2026-12-31-9993-save-tactics-plan.sql',import.meta.url),'utf8');
 await db.exec(migration);await db.exec(migration);
 const supabase={async rpc(_name:string,a:any){
  try{return {data:(await db.query<{receipt:unknown}>('SELECT public.save_race_tactics_plan_9993($1,$2,$3::jsonb,$4::jsonb,$5::timestamptz) AS receipt',[a.p_team_id,a.p_race_id,JSON.stringify(a.p_role_plans),JSON.stringify(a.p_order_plans),now])).rows[0].receipt,error:null};}
  catch(error){return {data:null,error:{message:(error as Error).message}};}
 }};
 const save=(rolePlans:any[],orderPlans:any[])=>writeTacticsPlan9993({supabase,teamId:team,raceId:race,rolePlans,orderPlans,now:null});
 const count=async(table:string)=>(await db.query(`SELECT * FROM ${table}`)).rows.length;
 return {db,save,count};
}

test('#9993 roller og ordrer gemmes samlet, og en ordre kan ligge på en etape uden nye roller',async()=>{
 const {db,save,count}=await database();try{
  assert.deepEqual(await save([rolePlan(1),rolePlan(2)],[orderPlan(1,[role('free_role')]),orderPlan(3)]),{orders:[1,3]});
  assert.equal(await count('race_stage_roles'),2);assert.equal(await count('race_team_orders'),2);
  assert.deepEqual(await save([],[orderPlan(3)]),{orders:[3]},'kun ordrer');
 }finally{await db.close();}
});

test('#9993 fejler ordren, er rollerne heller ikke gemt',async()=>{
 const {db,save,count}=await database();try{
  // Ordren regner med andre roller end dem, der bliver skrevet: anden del afvises.
  await assert.rejects(save([rolePlan(1)],[orderPlan(1,[role('helper')])]),/stage_roles_conflict/);
  await db.exec(`UPDATE race_stage_schedule SET scheduled_at='2026-11-11T09:00:00Z' WHERE stage_number=2`);
  await assert.rejects(save([rolePlan(1)],[orderPlan(1,[role('free_role')]),orderPlan(2)]),/team_orders_stage_locked/);
  for(const table of ['race_stage_roles','race_team_orders','race_tactics_stage_state'])assert.equal(await count(table),0,table);
 }finally{await db.close();}
});

test('#9993 kun service_role må kalde funktionen',async()=>{
 const {db}=await database();try{
  for(const [who,allowed] of [['anon',false],['authenticated',false],['service_role',true]] as const){
   const {rows}=await db.query<{ok:boolean}>("SELECT has_function_privilege($1,'public.save_race_tactics_plan_9993(uuid,uuid,jsonb,jsonb,timestamptz)','EXECUTE') AS ok",[who]);
   assert.equal(rows[0].ok,allowed,who);
  }
 }finally{await db.close();}
});

test('#9993 mangler funktionen, er intet skrevet; andre databasefejl er aldrig et ja',async()=>{
 const call=(result:unknown)=>writeTacticsPlan9993({supabase:{rpc:async()=>result},teamId:team,raceId:race,rolePlans:[rolePlan(1)],orderPlans:[orderPlan(1)],now:null});
 assert.equal(await call({data:null,error:{code:'PGRST202',message:'missing'}}),null);
 await assert.rejects(call({data:null,error:{code:'42501',message:'denied'}}),/tactics_save_failed/);
 for(const data of [null,{},{roles:[1],orders:[]},{roles:[],orders:[1]},{roles:[1],orders:[2]}])await assert.rejects(call({data,error:null}),/tactics_save_failed/);
});

// Ordren prøves mod de roller, der gemmes, ikke mod dem, der står i databasen.
const HELPER_PLAN=[{task:'shelter_leader'}];
function prepare({orders,roleStages=[1],after='free_role',abandoned=[],ownRaceOpen=false,stayOpen=false}:{ownRaceOpen?:boolean;stayOpen?:boolean;orders:unknown;roleStages?:number[];after?:string;abandoned?:string[]}){
 const profile={distance_km:160,profile_type:'flat',climbs:[],sprints:[]};
 const supabase={from:(table:string)=>{const q:any={select:()=>q,eq:()=>q,in:()=>q,maybeSingle:async()=>({data:table==='race_stage_profiles'?profile:table==='app_config'?{value:'on'}:null,error:null}),then:(ok:any)=>Promise.resolve({data:[],error:null}).then(ok)};return q;}};
 const base=new Map([[rider,'helper']]);
 const ctx={teamRiderIds:new Set([rider]),rawRoleByRider:base,baseRoleByRider:base,stage_count:3,stages_completed:0,race_completed:false,scheduleByStage:new Map([[3,'2026-11-11T09:00:00Z']]),profileTypeByStage:new Map([[1,'flat'],[2,'flat'],[3,'flat']])};
 return prepareOrdersWithRoles9993({supabase,race:{id:race,stages:3,stages_completed:0,engine_rules_revision:'s5_profiles_v3'},teamId:team,orders,now:new Date(now),roleStages,
  rolesAfter:[{stage_number:1,...role(after)}],rolesNow:[],abandonedRiderIds:new Set(abandoned),isBetaTester:async()=>false},async()=>ctx as any,async()=>ownRaceOpen,async()=>stayOpen);
}
const row=(stage_number:number,plan?:unknown)=>({stage_number,order:order(plan)});

test('#9993 en opgave, den nye rolle ikke må have, afvises før noget er skrevet',async()=>{
 assert.deepEqual(await prepare({orders:[row(1,HELPER_PLAN)]}),{ok:false,status:400,error:'stage_plan_task_not_for_role'});
 const kept=await prepare({orders:[row(1,HELPER_PLAN)],after:'helper'});assert.equal(kept.ok,true);
});
test('#9993 en udgået rytters gemte plan spærrer ikke, men skal stadig være en plan',async()=>{
 // Hans egen rolle på etapen forsvinder ved et rollegem, så planen passer ikke længere til den, der er tilbage.
 const kept=await prepare({orders:[row(1,HELPER_PLAN)],abandoned:[rider]});
 assert.ok(kept.ok);assert.deepEqual((kept.plans[0].order as any).riders[0].plan,HELPER_PLAN);
 assert.deepEqual(await prepare({orders:[row(1,[{task:'findes_ikke'}])],abandoned:[rider]}),{ok:false,status:400,error:'stage_plan_invalid_leg'});
});
test('#9993 en etape uden nye roller prøves mod dens nuværende roller',async()=>{
 const result=await prepare({orders:[row(1,[{task:'ride_for_result'}]),row(2,HELPER_PLAN)]});
 assert.ok(result.ok);
 assert.deepEqual(result.plans.map(p=>p.expected_roles),[[role('free_role')],[]]);
});
test('#5574 lukker reglen, gemmes resten samlet, og svaret nævner, hvem valget mangler for',async()=>{
 const orders=[1,2].map(n=>({stage_number:n,order:{breakaway_stance:'neutral',riders:[{...order().riders[0],if_captain_dropped:'own_race'}]}}));
 const fields=(r:any)=>r.plans.map((p:any)=>p.order.riders[0].if_captain_dropped);
 const closed=await prepare({orders,after:'helper'}) as any;
 assert.ok(closed.ok);assert.deepEqual(fields(closed),[undefined,undefined]);assert.deepEqual(closed.omittedIfCaptainDropped,[rider]);
 const open=await prepare({orders,after:'helper',ownRaceOpen:true}) as any;
 assert.ok(open.ok);assert.deepEqual(fields(open),['own_race','own_race']);assert.equal(open.omittedIfCaptainDropped,undefined);
});
test('#7884 "Bliv i feltet" følger rollen i samme gem, og lukker reglen, gemmes resten',async()=>{
 const orders=[1,2].map(n=>({stage_number:n,order:{breakaway_stance:'neutral',riders:[{...order().riders[0],stay_in_bunch_7884:true}]}}));
 const fields=(r:any)=>r.plans.map((p:any)=>p.order.riders[0].stay_in_bunch_7884);
 const closed=await prepare({orders,after:'helper'}) as any;
 assert.ok(closed.ok);assert.deepEqual(fields(closed),[undefined,undefined]);assert.deepEqual(closed.omittedStayInBunch,[rider]);assert.equal(closed.omittedIfCaptainDropped,undefined);
 const open=await prepare({orders,after:'helper',stayOpen:true}) as any;
 assert.ok(open.ok);assert.deepEqual(fields(open),[true,true]);assert.equal(open.omittedStayInBunch,undefined);
 const hunter=await prepare({orders,after:'hunter',stayOpen:true}) as any; // etape 1 faar rollen i samme gem, etape 2 er stadig hjaelper
 assert.ok(hunter.ok);assert.deepEqual(fields(hunter),[undefined,true]);assert.equal(hunter.omittedStayInBunch,undefined,'loebet har reglen');
});
test('#9993 låst etape og ugyldig krop',async()=>{
 assert.deepEqual(await prepare({orders:[row(3)]}),{ok:false,status:409,error:'team_orders_stage_locked'});
 for(const orders of [null,{},[1],[{stage_number:1}],[row(1),row(1)],[row(1),row(2),row(3),row(4)]])assert.deepEqual(await prepare({orders}),{ok:false,status:400,error:'team_orders_invalid_body'});
 assert.deepEqual(await prepare({orders:[]}),{ok:true,plans:[]});
});
