// #9993: roller og ordrer fra taktikfanen i ét gem. Ordrerne prøves mod de NYE roller, før noget
// skrives, og begge dele skrives i samme transaktion. Reglerne bor stadig i raceTeamOrdersApi.js.
import {getTeamOrdersContext,loadStageRoleByRider,validateTeamOrder,normalizeTeamOrder} from './raceTeamOrdersApi.js';
import {isStagePlanEnabled,loadStagePlanContext,longAttack7884OpenForRaceApi,orderHasStagePlan,stagePlanRevisionOk} from './stagePlanApi.js';
import {ifCaptainDropped5574Open,takeIfCaptainDropped5574} from './ifCaptainDropped5574Api.js'; // #5574
import {stayInBunch7884Open,takeStayInBunch7884} from './stayInBunch7884Api.js'; // #7884
import {jerseyHunt7855OpenForRace} from './jerseyHunt7855Flag.js';
import {entrySnapshot7864,roleSnapshot7864,TacticsSaveError7864,type RoleRow7864,type StageWrite7864} from './tacticsStageSave7864.ts';

type Race={id:string;stages:number}&Record<string,unknown>;
type OverrideRow=RoleRow7864&{stage_number:number};
type OrdersContext=Awaited<ReturnType<typeof getTeamOrdersContext>>;
/** `omittedIfCaptainDropped`: rytterne, hvis valg "Hvis kaptajnen er sat" løbet ikke kører med (#5574). Udeladt = ingen.
 `omittedStayInBunch`: det samme for "Bliv i feltet" (#7884). */
type Prepared={ok:true;plans:StageWrite7864[];omittedIfCaptainDropped?:string[];omittedStayInBunch?:string[]}|{ok:false;status:number;error:string};
type Input={
 supabase:any;race:Race;teamId:string;orders:unknown;now:Date;
 /** Etaperne, der får nye roller i samme gem, og hele holdets rækker, som de står bagefter. */
 roleStages:number[];rolesAfter:OverrideRow[];
 /** Holdets rækker, som de står nu (også dem, der ikke startede). */
 rolesNow:OverrideRow[];
 abandonedRiderIds:Set<string>;
 isBetaTester:()=>Promise<boolean>;
};

const CONFLICT=new Set(['team_orders_race_completed','team_orders_stage_locked','long_attack_route_changed']);
const refused=(error:string):Prepared=>({ok:false,status:CONFLICT.has(error)?409:400,error});
const object=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value);

/** Er alle ordrer gyldige med de roller, holdet har efter gemmet? Skriver intet. */
export async function prepareOrdersWithRoles9993({supabase,race,teamId,orders,now,roleStages,rolesAfter,rolesNow,abandonedRiderIds,isBetaTester}:Input,loadContext:(args:any)=>Promise<OrdersContext>=getTeamOrdersContext,ownRaceOpen:(args:any)=>Promise<boolean>=ifCaptainDropped5574Open,stayOpen:(args:any)=>Promise<boolean>=stayInBunch7884Open):Promise<Prepared>{
 if(!Array.isArray(orders)||orders.length>race.stages||orders.some(row=>!object(row)||!Number.isInteger(row.stage_number)||!object(row.order))
   ||new Set(orders.map(row=>row.stage_number)).size!==orders.length)return refused('team_orders_invalid_body');
 if(!orders.length)return {ok:true,plans:[]};
 const ctx=await loadContext({supabase,race,teamId});
 const planned=orders.some(row=>orderHasStagePlan(row.order))&&stagePlanRevisionOk(race)&&await isStagePlanEnabled(supabase,{isBetaTester:await isBetaTester()});
 const [jerseyHunt7855,longAttack7884]=planned?await Promise.all([jerseyHunt7855OpenForRace({supabase,race}),longAttack7884OpenForRaceApi({supabase,race} as any)]):[false,false];
 const ifCaptainOpen=await ownRaceOpen({supabase,race,orders:orders.map(row=>row.order)}); // #5574
 const stayInBunchOpen=await stayOpen({supabase,race,orders:orders.map(row=>row.order)}); // #7884
 const omittedRiders=new Set<string>(),omittedStay=new Set<string>();
 const plans:StageWrite7864[]=[];
 for(const {stage_number:stageNumber,order:sentOrder} of orders as Array<{stage_number:number;order:Record<string,unknown>}>){
  // Kører løbet ikke med valget, gemmes resten, som når ordren gemmes for sig.
  const ownRace=takeIfCaptainDropped5574(sentOrder,ifCaptainOpen) as {order:Record<string,unknown>;omitted:string[]};
  const stageRows=(roleStages.includes(stageNumber)?rolesAfter:rolesNow).filter(row=>row.stage_number===stageNumber);
  const overrideRows=stageRows.filter(row=>ctx.teamRiderIds.has(row.rider_id));
  const roleByRider=await loadStageRoleByRider({supabase,raceId:race.id,stageNumber,baseRoleByRider:ctx.baseRoleByRider,overrideRows});
  const {order,omitted}=takeStayInBunch7884(ownRace.order,stayInBunchOpen,roleByRider) as {order:Record<string,unknown>;omitted:string[]};
  for(const riderId of ownRace.omitted)omittedRiders.add(riderId);
  for(const riderId of omitted)omittedStay.add(riderId);
  const known=stageNumber>=1&&stageNumber<=ctx.stage_count;
  const stagePlan=planned&&known&&orderHasStagePlan(order)
   ?await loadStagePlanContext({supabase,raceId:race.id,stageNumber,baseRoleByRider:ctx.baseRoleByRider,jerseyHunt7855,longAttack7884,overrideRows} as any):null;
  const result=validateTeamOrder({order,stagePlan,roleByRider,abandonedRiderIds,raceCompleted:ctx.race_completed,stageNumber,stageCount:ctx.stage_count,
   stagesCompleted:ctx.stages_completed,scheduledAt:ctx.scheduleByStage.get(stageNumber)??null,teamRiderIds:ctx.teamRiderIds,
   profileType:ctx.profileTypeByStage.get(stageNumber)??null,now} as any);
  if(!result.ok)return refused(result.errors[0]);
  plans.push({stage_number:stageNumber,expected_entries:entrySnapshot7864(ctx.rawRoleByRider as Map<string,string|null>),
   expected_roles:roleSnapshot7864(stageRows,stageNumber),order:normalizeTeamOrder(order)});
 }
 return {ok:true,plans,...(omittedRiders.size?{omittedIfCaptainDropped:[...omittedRiders]}:{}),...(omittedStay.size?{omittedStayInBunch:[...omittedStay]}:{})};
}

/**
 * Skriver alt eller intet. null = databasen har ikke funktionen endnu (deploy før migration), og intet
 * er skrevet: kalderen gemmer rollerne som før, og fladen sender ordrerne bagefter.
 */
export async function writeTacticsPlan9993({supabase,teamId,raceId,rolePlans,orderPlans,now}:{supabase:any;teamId:string;raceId:string;rolePlans:StageWrite7864[];orderPlans:StageWrite7864[];now:Date|null}):Promise<{orders:number[]}|null>{
 const {data,error}=await supabase.rpc('save_race_tactics_plan_9993',{p_team_id:teamId,p_race_id:raceId,p_role_plans:rolePlans,p_order_plans:orderPlans,p_now:now===null?null:now.toISOString()});
 if(error){
  if(error.code==='PGRST202')return null;
  const code=error.message??'';
  if(['stage_roles_conflict','stage_roles_stage_locked','team_orders_stage_locked','tactics_context_changed'].includes(code))throw new TacticsSaveError7864(code==='tactics_context_changed'?'stage_roles_conflict':code,409);
  throw new TacticsSaveError7864('tactics_save_failed',500,error);
 }
 const same=(got:unknown,plans:StageWrite7864[])=>Array.isArray(got)&&got.length===plans.length&&plans.every(p=>got.includes(p.stage_number));
 if(!object(data)||!same(data.roles,rolePlans)||!same(data.orders,orderPlans))throw new TacticsSaveError7864('tactics_save_failed');
 return {orders:data.orders as number[]};
}
