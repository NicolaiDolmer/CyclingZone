import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as transport from './tacticsStageSave7864.ts';

import {PGlite} from '@electric-sql/pglite';
import {prepareTacticsDatabase7864,tacticsId7864 as id} from './__fixtures__/tacticsStage7864Db.ts';
import {prepareFillStage7864} from './raceTacticsBulk7864.js';
import * as ordersApi from './raceTeamOrdersApi.js';
import * as rolesApi from './raceStageRolesApi.js';
import {anyOwnRace5574,takeIfCaptainDropped5574} from './ifCaptainDropped5574Api.js';
import {anyStayInBunch7884,takeStayInBunch7884} from './stayInBunch7884Api.js';
import {resolveWriteScope} from './stageRolesWriteScope.ts';

const source=readFileSync(new URL('../routes/api.js',import.meta.url),'utf8');
const fixed='2026-11-11T10:00:00Z';
class FixedDate extends Date {constructor(value:string|number=fixed){super(value);}static now(){return Date.parse(fixed);}}
const routes=[['put','/races/:raceId/stage-roles'],['put','/races/:raceId/team-orders/:stageNumber'],['post','/races/:raceId/tactics-fill']] as const;

const pickOrders={validateTeamOrder:ordersApi.validateTeamOrder};
function fixture({stage='on',flagError=null,raceError=null,markerError=null,markerData=[],throwFlag=false,failure=null}:{stage?:unknown;flagError?:unknown;raceError?:unknown;markerError?:unknown;markerData?:unknown;throwFlag?:boolean;failure?:unknown}={}){
 const reads:string[]=[],captured:unknown[]=[],writes:string[]=[],validated:any[]=[];
 const chain=(result:unknown,shouldThrow=false)=>({select(){return this;},eq(){return this;},async maybeSingle(){if(shouldThrow)throw new Error('read unavailable');return result;},then(resolve:(v:unknown)=>unknown,reject?:(e:unknown)=>unknown){return Promise.resolve(result).then(resolve,reject);}});
 const race={id:'race',status:'scheduled',stages:1,stages_completed:0};
 const supabase={from(table:string){reads.push(table);return chain(table==='races'?{data:race,error:raceError}:table==='app_config'?{data:stage===undefined?null:{value:stage},error:flagError}:{data:markerData,error:markerError},table==='app_config'&&throwFlag);},async rpc(){writes.push('rpc');return {data:{applied:[1],preserved:[],locked:[]},error:null};}};
 const ctx={rawRoleByRider:new Map([['rider','captain']]),rawOverrides:[],stage_count:1,stages_completed:0,race_completed:false,teamRiderIds:new Set(['rider']),baseRoleByRider:new Map([['rider','captain']]),abandonedRiderIds:new Set(),overrides:[],timeLockedStages:new Set(),stage_versions:{1:'empty'},scheduleByStage:new Map(),profileTypeByStage:new Map(),orders:[{stage_number:1,breakaway_stance:'neutral',riders:[]}],default_order:{breakaway_stance:'neutral',riders:[]}};
 const deps={...transport,takeIfCaptainDropped5574,anyOwnRace5574,ifCaptainDropped5574Open:async()=>false,helperIfCaptainDropped5574Rule:{openForRace:async()=>false},captainBunchSprint9895Rule:{openForRace:async()=>false},loadSwitchPlaces7417:async()=>false,surfaceRulesRevision:()=>'s5_profiles_v3',takeStayInBunch7884,anyStayInBunch7884,stayInBunch7884Open:async()=>false,ownLateAttack7884OpenForRace:async()=>false,loadOwnLateAttackStages7884:async()=>[],supabase,Date:FixedDate,captureException:(e:unknown)=>captured.push(e),getStageRolesContext:async()=>ctx,getTeamOrdersContext:async()=>ctx,
  resolveWriteScope:()=>({ok:true,stages:[1],overrides:[]}),validateStageRoleOverrides:()=>({ok:true}),raceAllowsCoCaptain:()=>false,
  saveStageRoleOverrides:async()=>{writes.push('legacy-roles');},saveTeamOrder:async()=>{writes.push('legacy-orders');return ctx.default_order;},
  loadStageRoleRows:async()=>[],loadAbandonedRiderIds:async()=>new Set(['out']),loadStageRoleByRider:async()=>ctx.baseRoleByRider,orderHasStagePlan:()=>false,stagePlanRevisionOk:()=>false,validateTeamOrder:(args:any)=>{validated.push(args);return {ok:true};},normalizeTeamOrder:()=>ctx.default_order,
  isStageLocked:()=>false,sprintTrainFlatOnlyForRace:()=>false,VALID_EFFORTS_FIVE_STEP:['normal'],isViewerBetaTester:async()=>false,
  fillRaceTactics7864:async()=>{if(failure)throw failure;return {applied:[1],preserved:[],locked:[]};},
  ...(failure?{writeTacticsStages7864:async()=>{throw failure;}}:{}),
 };
 async function invoke(method:string,path:string,bindings:Record<string,unknown>={},request?:unknown){
  const injected={...deps,...bindings};
  const start=source.indexOf(`router.${method}("${path}"`);assert.ok(start>=0);
  const callback=source.indexOf('async (req, res) => {',start),end=source.indexOf('\n});',callback);assert.ok(callback>start&&end>callback);
  // Execute the production callback with explicit dependencies and clock.
  const handler=new Function(...Object.keys(injected),`return (${source.slice(callback,end+2)});`)(...Object.values(injected));
  const response={statusCode:200,body:null as any,status(code:number){this.statusCode=code;return this;},json(body:unknown){this.body=body;return this;}};
  await handler(request??{team:{id:'team'},params:{raceId:'race',stageNumber:'1'},body:{overrides:[],stages:[1],base_versions:{1:'empty'}}},response);
  return response;
 }
 return {invoke,reads,captured,writes,validated,ctx};
}

for(const [method,path] of routes.slice(0,2)){
 test(`${path}: OFF after migration uses legacy without marker lookup or RPC`,async()=>{
  for(const stage of [null,false,'off']){
   const f=fixture({stage});const response=await f.invoke(method,path);
   assert.equal(response.statusCode,200);assert.equal(f.writes.length,1);assert.match(f.writes[0],/^legacy-/);
   assert.equal(f.reads.includes('race_tactics_stage_state'),false);
  }
 });
 test(`${path}: beta/on uses shared atomic boundary even for a non-beta viewer`,async()=>{
  for(const stage of ['beta','on',true]){const f=fixture({stage});assert.equal((await f.invoke(method,path)).statusCode,200);assert.deepEqual(f.writes,['rpc']);}
 });
 test(`${path}: unknown write capability fails closed and is reported neutrally`,async()=>{
  const f=fixture({flagError:{code:'42501',message:'private database detail'}});const response=await f.invoke(method,path);
  assert.equal(response.statusCode,500);assert.equal(response.body.error,'tactics_save_failed');assert.deepEqual(f.writes,[]);assert.equal(f.captured.length,1);
 });
 test(`${path}: race read failures are also captured without leaking details`,async()=>{
  const error={message:'private race read detail'},f=fixture({raceError:error}),response=await f.invoke(method,path);
  assert.equal(response.statusCode,500);assert.equal(response.body.error,'tactics_save_failed');assert.deepEqual(f.captured,[error]);
 });
}
for(const [method,path] of routes){
 test(`${path}: all 5xx errors are captured and cannot leak or blame invalid input`,async()=>{
  for(const failure of [new transport.TacticsSaveError7864('private database detail',500),new transport.TacticsSaveError7864('private unavailable detail',503),new Error('private network detail')]){
   const f=fixture({failure});const response=await f.invoke(method,path);
   assert.equal(response.statusCode,failure instanceof transport.TacticsSaveError7864?failure.status:500);assert.deepEqual(response.body,{error:'tactics_save_failed',errors:['tactics_save_failed']});assert.deepEqual(f.captured,[failure]);
  }
 });
 test(`${path}: expected conflicts retain their code and do not create Sentry errors`,async()=>{
  const f=fixture({failure:new transport.TacticsSaveError7864('stage_roles_conflict',409)});const response=await f.invoke(method,path);
  assert.equal(response.statusCode,409);assert.equal(response.body.error,'stage_roles_conflict');assert.deepEqual(f.captured,[]);
 });
}
test('GET team-orders keeps existing orders/defaults when optional capability metadata fails',async()=>{
 for(const options of [{flagError:{message:'offline'}},{throwFlag:true},{stage:'invalid'},{markerError:{code:'42501',message:'denied'}},{markerData:[{stage_number:0}]}]){
  const f=fixture(options),response=await f.invoke('get','/races/:raceId/team-orders');
  assert.equal(response.statusCode,200);assert.equal(response.body.atomic_stage_save,false);assert.deepEqual(response.body.saved_stage_numbers,[]);
  assert.deepEqual(response.body.orders,f.ctx.orders);assert.deepEqual(response.body.default_order,f.ctx.default_order);
 }
});

test('#6912 GET team-orders siger, om loebet koerer med udbrudsreglerne, og spoerger kun under s5_profiles_v3',async()=>{
 const asked:string[]=[];
 const get=async(revisionOk:boolean,open:boolean)=>(await fixture().invoke('get','/races/:raceId/team-orders',{
  stagePlanRevisionOk:()=>revisionOk,isStagePlanEnabled:async()=>true,jerseyHunt7855OpenForRace:async()=>false,longAttack7884OpenForRaceApi:async()=>false,
  breakawayHold6912OpenForRace:async({race}:{race:{id:string}})=>{asked.push(race.id);return open;}})).body.breakaway_hold_6912;
 assert.equal(await get(true,true),true);assert.equal(await get(true,false),false);assert.deepEqual(asked,['race','race']);
 assert.equal(await get(false,true),false);assert.equal(asked.length,2,'en aeldre revision koerer aldrig med reglerne');
});

test('#7417 GET team-orders sender stederne til Vælg hvornår, og spoerger kun under s5_profiles_v3',async()=>{
 const asked:string[]=[],places={1:[{at:'final_km',km:150}]};
 const get=async(revisionOk:boolean)=>(await fixture().invoke('get','/races/:raceId/team-orders',{
  stagePlanRevisionOk:()=>revisionOk,isStagePlanEnabled:async()=>true,jerseyHunt7855OpenForRace:async()=>false,longAttack7884OpenForRaceApi:async()=>false,breakawayHold6912OpenForRace:async()=>false,
  loadSwitchPlaces7417:async({race}:{race:{id:string}})=>{asked.push(race.id);return places;}})).body.choose_when_7417;
 assert.deepEqual(await get(true),places);assert.equal(await get(false),false);assert.deepEqual(asked,['race'],'en aeldre revision faar ingen steder');
});

test('#5574 #9895 GET team-orders siger, om loebet koerer med de to regler, hver for sig og kun under s5_profiles_v3',async()=>{
 const asked:string[]=[];
 const rule=(name:string,open:boolean)=>({openForRace:async({race}:{race:{id:string}})=>{asked.push(name+race.id);return open;}});
 const get=async(revisionOk:boolean,helper:boolean,captain:boolean)=>{
  const {body}=await fixture().invoke('get','/races/:raceId/team-orders',{stagePlanRevisionOk:()=>revisionOk,isStagePlanEnabled:async()=>true,jerseyHunt7855OpenForRace:async()=>false,longAttack7884OpenForRaceApi:async()=>false,
   breakawayHold6912OpenForRace:async()=>false,helperIfCaptainDropped5574Rule:rule('a-',helper),captainBunchSprint9895Rule:rule('c-',captain)});
  return [body.helper_if_captain_dropped_5574,body.captain_bunch_sprint_9895];};
 assert.deepEqual(await get(true,true,false),[true,false]);assert.deepEqual(await get(true,false,true),[false,true]);
 assert.deepEqual([...new Set(asked)].sort(),['a-race','c-race']);asked.length=0;
 assert.deepEqual(await get(false,true,true),[false,false]);assert.deepEqual(asked,[]);
});

test('#5574 GET team-orders: har holdet valget gemt, bliver en databasefejl aldrig til, at loebet ikke har reglen',async()=>{
 const rule={openForRace:async({strict}:{strict?:boolean})=>{if(strict)throw new Error('offline');return false;}};
 const get=async(choice:object)=>{
  const f=fixture();
  return f.invoke('get','/races/:raceId/team-orders',{stagePlanRevisionOk:()=>true,isStagePlanEnabled:async()=>true,jerseyHunt7855OpenForRace:async()=>false,longAttack7884OpenForRaceApi:async()=>false,
   breakawayHold6912OpenForRace:async()=>false,helperIfCaptainDropped5574Rule:rule,getTeamOrdersContext:async()=>({...f.ctx,orders:[{stage_number:1,riders:[{rider_id:'rider',...choice}]}]})});};
 assert.equal((await get({if_captain_dropped:'own_race'})).statusCode,500,'siden maa laese igen');
 const without=await get({});
 assert.equal(without.statusCode,200);assert.equal(without.body.helper_if_captain_dropped_5574,false,'uden valget er siden som foer');
});

test('#5574 PUT team-orders gemmer resten, naar loebet ikke har reglen, og naevner hvem valget mangler for',async()=>{
 const rider={rider_id:'rider',effort:'normal',try_break:false,leadout:false};
 const put=async(open:boolean)=>{
  const saved:any[]=[];
  const response=await fixture({stage:'off'}).invoke('put','/races/:raceId/team-orders/:stageNumber',{...pickOrders,ifCaptainDropped5574Open:async()=>open,takeIfCaptainDropped5574,
   saveTeamOrder:async({order}:{order:unknown})=>{saved.push(ordersApi.normalizeTeamOrder(order as any));return saved[0];}},
   {team:{id:'team'},params:{raceId:'race',stageNumber:'1'},body:{breakaway_stance:'chase',riders:[{...rider,if_captain_dropped:'own_race'}]}});
  assert.equal(response.statusCode,200,JSON.stringify(response.body));
  return {saved:saved[0],body:response.body};};
 const closed=await put(false);
 assert.deepEqual(closed.saved,{breakaway_stance:'chase',riders:[rider]});
 assert.deepEqual(closed.body.omitted_if_captain_dropped,['rider']);
 const open=await put(true);
 assert.equal(open.saved.riders[0].if_captain_dropped,'own_race');
 assert.equal('omitted_if_captain_dropped' in open.body,false);
});

test('#7884 GET team-orders giver etaperne, hvor en rytter kan angribe selv, kun naar loebet koerer med reglen',async()=>{
 const asked:unknown[]=[];
 const get=async(open:boolean,choice:object={})=>{const f=fixture();return (await f.invoke('get','/races/:raceId/team-orders',{
  ownLateAttack7884OpenForRace:async({strict}:{strict:boolean})=>{asked.push(strict);return open;},loadOwnLateAttackStages7884:async({raceId}:{raceId:string})=>raceId==='race'?[2,5]:[],
  getTeamOrdersContext:async()=>({...f.ctx,orders:[{stage_number:1,riders:[{rider_id:'rider',...choice}]}]})})).body.own_late_attack_7884;};
 assert.deepEqual(await get(true),[2,5]);assert.equal(await get(false),false);
 await get(true,{stay_in_bunch_7884:true});assert.deepEqual(asked,[false,false,true],'er valget gemt, maa en opslagsfejl ikke skjule det');
});

test('#7884 PUT team-orders gemmer resten, naar loebet ikke har reglen, og naevner hvem valget mangler for',async()=>{
 const rider={rider_id:'rider',effort:'normal',try_break:false,leadout:false};
 const put=async(open:boolean,role='captain')=>{
  const saved:any[]=[];
  const response=await fixture({stage:'off'}).invoke('put','/races/:raceId/team-orders/:stageNumber',{...pickOrders,stayInBunch7884Open:async()=>open,loadStageRoleByRider:async()=>new Map([['rider',role]]),
   saveTeamOrder:async({order}:{order:unknown})=>{saved.push(ordersApi.normalizeTeamOrder(order as any));return saved[0];}},
   {team:{id:'team'},params:{raceId:'race',stageNumber:'1'},body:{breakaway_stance:'chase',riders:[{...rider,stay_in_bunch_7884:true}]}});
  assert.equal(response.statusCode,200,JSON.stringify(response.body));
  return {saved:saved[0],body:response.body};};
 const closed=await put(false);
 assert.deepEqual(closed.saved,{breakaway_stance:'chase',riders:[rider]});assert.deepEqual(closed.body.omitted_stay_in_bunch,['rider']);
 const open=await put(true);
 assert.equal(open.saved.riders[0].stay_in_bunch_7884,true);assert.equal('omitted_stay_in_bunch' in open.body,false);
 const hunter=await put(true,'hunter');assert.deepEqual(hunter.saved.riders,[rider]);assert.equal('omitted_stay_in_bunch' in hunter.body,false);
});

test('#7884 alle fire ruter henter loebets type: ellers ligner et etapeloeb et endagsloeb, og valget falder ud i stilhed',()=>{
 for(const start of ["router.get(\"/races/:raceId/team-orders\"",...routes.map(([method,path])=>`router.${method}("${path}"`)]){
  const from=source.indexOf(start),route=source.slice(from,source.indexOf('\n});',from));
  assert.match(route,/\.select\("[^"]*\brace_type\b/,start);
 }
});

test('#9667 stage two saves compare the stored selection, not the replacement on the road',async t=>{
 const db=new PGlite();
 t.after(()=>db.close());
 const team=id(1),race=id(2),original=id(3),starter=id(5);
 await prepareTacticsDatabase7864({exec:sql=>db.exec(sql),riderEntries:[
  {rider_id:original,race_role:'captain'},{rider_id:starter,race_role:'helper'}]});
 await db.exec('ALTER TABLE race_entries ADD COLUMN is_auto_filled boolean, ADD COLUMN auto_filled_source text; UPDATE races SET stages_completed=1;');
 const directory=process.env.CZ_RESCUE_SCHEMA_DIR??new URL('../../database/',import.meta.url);
 await db.exec(readFileSync(new URL('../../database/2026-06-12-race-entries-roles.sql',import.meta.url),'utf8'));
 await db.exec(readFileSync(new URL('2026-12-21-9667-start-rescue-role.sql',directory),'utf8'));
 const raceRow={id:race,status:'scheduled',stages:3,stages_completed:1};
 let before='',failure='',calls=0;
 const supabase={
  from(table:string){
   const filters:Array<(row:any)=>boolean>=[];
   async function read(){
    const rows:any[]=table==='race_entries'?(await db.query('SELECT * FROM race_entries')).rows:
     table==='race_stage_roles'?(await db.query('SELECT * FROM race_stage_roles')).rows:
     table==='race_simulation_runs'?[{race_id:race,stage_number:1,entrant_snapshot:[starter]}]:[];
    return {data:rows.filter(r=>filters.every(fn=>fn(r))),error:null};
   }
   const q={select:()=>q,order:()=>q,or:()=>q,is:()=>q,range:()=>read(),
    eq:(k:string,v:unknown)=>{filters.push(r=>r[k]===v);return q;},
    in:(k:string,v:unknown[])=>{filters.push(r=>v.includes(r[k]));return q;},
    maybeSingle:async()=>({data:table==='races'?raceRow:{value:'on'}}),
    then:(resolve:any,reject:any)=>read().then(resolve,reject)};
   return q;
  },
  async rpc(name:string,args:any){
   if(name!=='save_race_tactics_7864')return {data:[],error:null};
   calls++;failure='';
   if(before)await db.exec(before);
   try{
    const result=await db.query<{receipt:unknown}>('SELECT save_race_tactics_7864($1,$2,$3,$4::jsonb,$5::timestamptz) AS receipt',
     [args.p_team_id,args.p_race_id,args.p_mode,JSON.stringify(args.p_plans),fixed]);
    return {data:result.rows[0].receipt,error:null};
   }catch(error){failure=(error as Error).message;return {error:{message:failure}};}
  }
 };
 const request=async(mode:'orders'|'roles')=>{
  const f=fixture();
  const body=mode==='orders'?{breakaway_stance:'chase',riders:[{rider_id:starter,effort:'normal',try_break:false,leadout:false}]}:
    {stages:[2],overrides:[{rider_id:starter,stage_number:2,race_role:'helper',effort:'normal'}]};
  const prior=calls;
  const [method,path]=routes[mode==='orders'?1:0];
  const res=await f.invoke(method,path,{...ordersApi,...rolesApi,supabase,resolveWriteScope},
    {team:{id:team},params:{raceId:race,stageNumber:'2'},body});
  assert.equal(calls,prior+1,JSON.stringify([res.body,...f.captured.map(String)]));
  return res;
 };
 const clear=async()=>{before='';await db.exec('DELETE FROM race_stage_roles; DELETE FROM race_team_orders; DELETE FROM race_tactics_stage_state;');};
 for(const mode of ['orders','roles'] as const)await t.test('control '+mode,async()=>{
  await clear();assert.equal((await request(mode)).statusCode,200,failure);
 });
 await db.exec(`UPDATE race_entries SET is_auto_filled=true,auto_filled_source='start_rescue',start_rescue_role='captain' WHERE rider_id='${starter}'`);
 for(const mode of ['orders','roles'] as const){
  await t.test('replacement '+mode,async()=>{
   await clear();
   const res=await request(mode);
   assert.equal(res.statusCode,200,JSON.stringify([res.body,failure]));
   const stored=await db.query(mode==='orders'?'SELECT riders FROM race_team_orders WHERE stage_number=2':'SELECT rider_id FROM race_stage_roles WHERE stage_number=2');
   assert.equal(stored.rows.length,1);
   assert.ok(JSON.stringify(stored.rows).includes(starter));
  });
  await t.test('preserve existing nonstarter role '+mode,async()=>{
   await clear();
   await db.exec(`INSERT INTO race_stage_roles(race_id,stage_number,rider_id,race_role,effort) VALUES('${race}',2,'${original}','helper','save')`);
   assert.equal((await request(mode)).statusCode,200,failure);
   assert.equal((await db.query("SELECT * FROM race_stage_roles WHERE effort='save'")).rows.length,1);
  });
  for(const kind of ['entry','override'])await t.test('concurrent '+kind+' '+mode,async()=>{
   await clear();
   before=kind==='entry'?`UPDATE race_entries SET race_role='helper' WHERE rider_id='${original}'`:
    `INSERT INTO race_stage_roles(race_id,stage_number,rider_id,race_role,effort) VALUES('${race}',2,'${original}','helper','save')`;
   const res=await request(mode);
   assert.equal(res.statusCode,409);
   assert.equal(res.body.error,'stage_roles_conflict');
   assert.equal(failure,kind==='entry'?'tactics_context_changed':'stage_roles_conflict');
   assert.equal((await db.query('SELECT * FROM race_tactics_stage_state')).rows.length,0);
   assert.equal((await db.query('SELECT * FROM race_stage_roles')).rows.length,kind==='entry'?0:1);
   await db.exec(`UPDATE race_entries SET race_role='captain' WHERE rider_id='${original}'`);
  });
 }
 await clear();
 const context=await rolesApi.getStageRolesContext({supabase,race:raceRow,teamId:team,now:new FixedDate(),forWrite:true});
 assert.deepEqual(context.riders.map(r=>[r.rider_id,r.race_role]),[[starter,'captain']]);
 const ordersCtx=await ordersApi.getTeamOrdersContext({supabase,race:raceRow,teamId:team});
 const fill=prepareFillStage7864({rolesCtx:context,ordersCtx,race:raceRow,now:new FixedDate(),
  coCaptainAllowed:false,jerseyHunt:false,profile:{stage_number:2,distance_km:160,profile_type:'flat',climbs:[],sprints:[]},
  plan:{stage_number:2,overrides:[],order:{breakaway_stance:'neutral',
   riders:[{rider_id:starter,effort:'normal',try_break:false,leadout:false}]}}});
 const receipt=await transport.writeTacticsStages7864({supabase,teamId:team,raceId:race,mode:'fill',plans:[fill],now:new FixedDate()});
 assert.deepEqual(receipt,{applied:[2],locked:[],preserved:[]});
});

test('#9993 PUT team-orders siger til valideringen, hvem der er udgået',async()=>{
 const f=fixture();assert.equal((await f.invoke('put','/races/:raceId/team-orders/:stageNumber')).statusCode,200);
 assert.deepEqual([...f.validated[0].abandonedRiderIds],['out']);
});
test('#9993 PUT stage-roles med ordrer: alt eller intet, og en ældre database gemmer rollerne som før',async()=>{
 const put=async(bindings:Record<string,unknown>,stage='on')=>{
  const f=fixture({stage});let plan=0;
  const response=await f.invoke('put','/races/:raceId/stage-roles',{
   prepareOrdersWithRoles9993:async()=>({ok:true,plans:[{stage_number:1}]}),writeTacticsPlan9993:async()=>{plan++;return {orders:[1]};},...bindings},
   {team:{id:'team'},params:{raceId:'race'},body:{overrides:[],stages:[1],base_versions:{1:'empty'},orders:[{stage_number:1,order:{}}]}});
  return {response,plan,writes:f.writes};
 };
 const saved=await put({});
 assert.deepEqual(saved.response.body,{ok:true,orders_saved:[1]});assert.equal(saved.plan,1);assert.deepEqual(saved.writes,[]);
 const partly=await put({prepareOrdersWithRoles9993:async()=>({ok:true,plans:[{stage_number:1}],omittedIfCaptainDropped:['r2']})}); // #5574
 assert.deepEqual(partly.response.body,{ok:true,orders_saved:[1],omitted_if_captain_dropped:['r2']});
 const stay=await put({prepareOrdersWithRoles9993:async()=>({ok:true,plans:[{stage_number:1}],omittedStayInBunch:['r3']})}); // #7884
 assert.deepEqual(stay.response.body,{ok:true,orders_saved:[1],omitted_stay_in_bunch:['r3']});
 const invalid=await put({prepareOrdersWithRoles9993:async()=>({ok:false,status:400,error:'stage_plan_task_not_for_role'})});
 assert.equal(invalid.response.statusCode,400);assert.equal(invalid.response.body.error,'stage_plan_task_not_for_role');
 assert.equal(invalid.plan,0);assert.deepEqual(invalid.writes,[],'rollen er heller ikke gemt');
 const before=await put({writeTacticsPlan9993:async()=>null});
 assert.deepEqual(before.response.body,{ok:true});assert.deepEqual(before.writes,['rpc']);
 const off=await put({},'off');
 assert.deepEqual(off.response.body,{ok:true});assert.equal(off.plan,0);assert.deepEqual(off.writes,['legacy-roles']);
});
