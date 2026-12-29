// #9993: et rolleskift på taktikfanen gemmes helt eller slet ikke, og en genindlæsning er aldrig nødvendig.
// Serveren i prøven afviser som den rigtige: en opgave, rollen ikke må have, giver 400.
import { test, expect } from './e2e-base.js';
import type { Page, Route } from '@playwright/test';
import { installNetworkMocks, login, stabilizePage, json, corsHeaders, raceResultsRoute } from './fixtures.js';
import { planRole, stagePlanRouteFromRaw, validateStagePlanLegs, type StagePlanLeg } from '../../src/components/race/StagePlanModel.ts';
import { oppositeOrderError } from '../../src/lib/oppositeOrders.js';

const RACE='00000000-0000-4000-8000-000000009993';
// Rider 5 er udgået med en gemt hjælperplan: den må hverken ændres eller spærre et gem.
const RIDERS=['captain','sprint_captain','helper','helper','helper'].map((race_role,i)=>({rider_id:`r${i+1}`,name:`Rider ${i+1}`,race_role,abandoned:i===4,stage_fit:{2:70-i,3:70-i}}));
const HELPER_PLAN:StagePlanLeg[]=[{task:'shelter_leader'},{task:'sprint_train',from:{at:'final_km'}}];
type Override={stage_number:number;rider_id:string;race_role:string;effort:string};
type Order={breakaway_stance:string;riders:Array<{rider_id:string;plan?:StagePlanLeg[];try_break?:boolean;leadout?:boolean}>};
type RolesPut={stages:number[];overrides:Override[];orders?:Array<{stage_number:number;order:Order}>};
const profile=(stage_number:number)=>({race_id:RACE,stage_number,profile_type:'flat',finale_type:'bunch_sprint',distance_km:150,elevation_gain_m:300,climbs:[],sprints:[],segments:[{kind:'flat',from_km:0,to_km:150}],weather:null});
const visible=(l:ReturnType<Page['locator']>)=>l.filter({visible:true}).first();

/** `atomic`: serveren gemmer roller og ordrer samlet. Ellers en server fra før rettelsen. */
async function setup(page:Page,{atomic,breaker=false}:{atomic:boolean;breaker?:boolean}){
  await stabilizePage(page);await page.clock.setFixedTime(new Date('2026-11-10T10:00:00Z'));await installNetworkMocks(page);
  await page.route('**/api/feature-flags**',route=>json(route,{flags:{race_page_v6:true,tactics_ready_7864:true}}));
  const race={id:RACE,name:'9993 Synthetic',race_type:'stage_race',race_class:'OtherWorldTourA',stages:3,stages_completed:1,edition_year:2026,status:'running',engine_rules_revision:'s5_profiles_v3',season:{id:'season-e2e',number:1},pool_race:null};
  const plain=(r:typeof RIDERS[number])=>({rider_id:r.rider_id,effort:'normal',try_break:false,leadout:false});
  const state={roles:[] as Override[],orders:new Map<number,Order>([2,3].map(sn=>[sn,{breakaway_stance:'neutral',riders:RIDERS.map(r=>r.rider_id==='r3'||r.abandoned?{...plain(r),leadout:true,plan:HELPER_PLAN}:plain(r))}])),refused:[] as string[],started:new Set([1])};
  const orderError=(sn:number,order:Order,roles:Override[])=>{
    for(const row of order.riders){
      const own=roles.find(o=>o.stage_number===sn&&o.rider_id===row.rider_id),role=own?.race_role??RIDERS.find(r=>r.rider_id===row.rider_id)?.race_role;
      if(!row.plan){const opposite=oppositeOrderError({...row,effort:own?.effort??'normal'},role,{teamHasSprintCaptain:true});if(opposite)return opposite;continue;}
      const error=validateStagePlanLegs(row.plan,planRole(role),stagePlanRouteFromRaw(profile(sn)));
      if(error)return error;
    }
    return null;
  };
  // Rider 4 kører i fri rolle med indsatsen "Arbejd" og er sendt i udbrud. Som hjælper må han ikke begge dele.
  if(breaker)for(const sn of [2,3]){
    state.roles.push({stage_number:sn,rider_id:'r4',race_role:'free_role',effort:'protect'});
    state.orders.get(sn)!.riders.find(r=>r.rider_id==='r4')!.try_break=true;
  }
  const refuse=(route:Route,error:string)=>{state.refused.push(error);return route.fulfill({status:400,contentType:'application/json',headers:corsHeaders(route.request()),body:JSON.stringify({error})});};
  await page.route('**/rest/v1/races**',route=>json(route,(route.request().headers().accept||'').includes('vnd.pgrst.object')?race:[race]));
  await page.route('**/rest/v1/race_results**',raceResultsRoute([]));
  await page.route('**/rest/v1/race_stage_profiles**',route=>json(route,[1,2,3].map(profile)));
  await page.route('**/rest/v1/race_stage_schedule**',route=>json(route,[]));
  await page.route(`**/api/races/${RACE}/stage-roles`,route=>{
    const req=route.request();if(req.method()==='OPTIONS')return route.fulfill({status:204,headers:corsHeaders(req)});
    if(req.method()==='PUT'){
      const body=req.postDataJSON() as RolesPut;
      const next=[...state.roles.filter(o=>!body.stages.includes(o.stage_number)),...body.overrides.filter(o=>body.stages.includes(o.stage_number))];
      if(body.stages.some(sn=>state.started.has(sn)))return refuse(route,'stage_roles_stage_locked');
      const orders=atomic?body.orders??[]:[];
      for(const o of orders){const error=orderError(o.stage_number,o.order,next);if(error)return refuse(route,error);}
      state.roles=next;for(const o of orders)state.orders.set(o.stage_number,o.order);
      return json(route,atomic?{ok:true,orders_saved:orders.map(o=>o.stage_number)}:{ok:true});
    }
    return json(route,{enabled:true,intention_enabled:true,valid_efforts:['grupetto','save','normal','protect','all_out'],special_roles_allowed:true,role_scope_choice:true,stages_completed:1,stage_count:3,riders:RIDERS,overrides:state.roles});
  });
  await page.route(`**/api/races/${RACE}/team-orders**`,route=>{
    const req=route.request();if(req.method()==='OPTIONS')return route.fulfill({status:204,headers:corsHeaders(req)});
    if(req.method()==='PUT'){
      const sn=Number(new URL(req.url()).pathname.split('/').at(-1)),order=req.postDataJSON() as Order,error=orderError(sn,order,state.roles);
      if(error)return refuse(route,error);
      state.orders.set(sn,order);return json(route,{ok:true});
    }
    return json(route,{stage_count:3,stages_completed:1,riders:RIDERS,stage_plan_enabled:true,stages:[1,2,3].map(stage_number=>({stage_number,locked:state.started.has(stage_number),scheduled_at:null})),orders:[...state.orders].map(([stage_number,o])=>({stage_number,...o}))});
  });
  await login(page);await page.goto(`/races/${RACE}?stage=2&tab=tactics`);
  await expect(visible(page.getByRole('button',{name:'Gem etape 2',exact:true}))).toBeVisible();
  return {state,planOf:(sn:number,id:string)=>state.orders.get(sn)?.riders.find(r=>r.rider_id===id)?.plan,orderError:(sn:number)=>orderError(sn,state.orders.get(sn)!,state.roles)};
}

const isPhone=()=>test.info().project.name.startsWith('mobile');
/** Rytterens række på computer, hans ark på telefon. */
async function openRider(page:Page,name:string){
  if(!isPhone())return page.locator('tr[data-tactics-rider]').filter({hasText:name});
  if(!await page.getByRole('dialog').count())await page.locator('[data-tactics-phone-rider]').filter({hasText:name}).getByRole('button').first().click();
  return page.getByRole('dialog');
}
async function pickRole(page:Page,name:string,from:string,to:RegExp){
  await (await openRider(page,name)).getByRole('button',{name:from,exact:true}).first().click();
  // Vælgeren står lige under rytteren (computer) eller i hans ark: de andres rolleknapper må ikke rammes.
  const picker=isPhone()?page.getByRole('dialog'):page.locator('tr[data-tactics-rider]').filter({hasText:name}).locator('xpath=following-sibling::tr[1]');
  await visible(picker.getByRole('button',{name:to})).click();
}
async function save(page:Page){
  if(await page.getByRole('dialog').count())await page.keyboard.press('Escape');
  // Rolleskiftet gælder flere etaper, og det siger telefonens knap (#8419).
  await visible(page.getByRole('button',{name:isPhone()?'Gem taktik':'Gem etape 2',exact:true})).click();
}
const NOTE='Hans gamle opgave passer ikke til rollen. Han får rollens foreslåede plan. Etape 2, 3.';
/** Hvor de andre ryttere og Gem står, målt fra den første rytter. Noten må ikke flytte dem. */
async function layout(page:Page){
  if(await page.getByRole('dialog').count()){await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);}
  return page.evaluate((phone)=>{
    const seen=(q:string)=>[...document.querySelectorAll<HTMLElement>(q)].filter((e)=>e.offsetParent!==null).map((e)=>e.getBoundingClientRect());
    const rows=seen(phone?'[data-tactics-phone-rider]':'tr[data-tactics-rider]'),button=[...document.querySelectorAll('button')].find((b)=>(b.textContent==='Gem etape 2'||b.textContent==='Gem taktik')&&b.offsetParent!==null)!;
    const list=button.getBoundingClientRect();
    return {rows:rows.map((b)=>[Math.round(b.top-rows[0].top),Math.round(b.height)]),save:Math.round(phone?list.top:list.top-rows[0].top)};
  },isPhone());
}
const FREE=/^Fri rolle/,HELPER=/^Hjælper/;

for(const atomic of [true,false]){
  test(`#9993 rolleskift til fri rolle gemmes i første forsøg (${atomic?'ny':'gammel'} server)`,async({page})=>{
    const f=await setup(page,{atomic});
    await pickRole(page,'Rider 3','Hjælper',FREE);
    // Skiftet sker ikke i stilhed: ved rytteren står, hvad der sker, og på hvilke etaper.
    await expect(visible(page.getByText(NOTE))).toBeVisible();
    const withNote=await layout(page);
    await save(page);
    await expect.poll(()=>f.planOf(3,'r3')).not.toEqual(HELPER_PLAN);
    expect(f.state.refused).toEqual([]);
    // Rollen gælder også etape 3, så dens gemte plan må heller ikke blive ugyldig.
    for(const sn of [2,3]){
      expect(f.state.roles.find(o=>o.stage_number===sn&&o.rider_id==='r3')?.race_role).toBe('free_role');
      expect(f.orderError(sn)).toBeNull();
      expect(f.planOf(sn,'r3')).not.toEqual(HELPER_PLAN);
    }
    await expect(page.getByText(NOTE)).toHaveCount(0);
    await expect(page.getByTestId('role-note-mark')).toHaveCount(0);
    expect(await layout(page)).toEqual(withNote);
    for(const sn of [2,3])expect(f.planOf(sn,'r5')).toEqual(HELPER_PLAN);
  });
}

test('#9993 skiftes rollen tilbage før et gem, kommer den gamle opgave igen',async({page})=>{
  const f=await setup(page,{atomic:true});
  await pickRole(page,'Rider 3','Hjælper',FREE);
  await expect(visible(page.getByText(NOTE))).toBeVisible();
  await pickRole(page,'Rider 3','Fri rolle',HELPER);
  await expect(page.getByText(NOTE)).toHaveCount(0);
  expect(f.state.refused).toEqual([]);
  expect(f.planOf(2,'r3')).toEqual(HELPER_PLAN);
  await expect(page.getByText('Ikke gemt',{exact:true})).toHaveCount(0);
});

test('#9993 passer kun ordren om udbrud ikke til rollen, siger noten netop det',async({page})=>{
  const f=await setup(page,{atomic:true,breaker:true});
  await pickRole(page,'Rider 4','Fri rolle',HELPER);
  await expect(visible(page.getByText('Hans ordre om udbrud passer ikke til rollen og er slået fra. Etape 2, 3.'))).toBeVisible();
  await save(page);
  await expect.poll(()=>f.state.roles.find(o=>o.stage_number===3&&o.rider_id==='r4')?.race_role).toBe('helper');
  expect(f.state.refused).toEqual([]);
  for(const sn of [2,3]){
    expect(f.orderError(sn)).toBeNull();
    expect(f.state.orders.get(sn)!.riders.find(r=>r.rider_id==='r4')!.try_break).toBe(false);
  }
});

test('#9993 noten kan lukkes og åbnes igen ved rytteren',async({page})=>{
  test.skip(isPhone(),'på telefon står teksten i rytterens ark');
  await setup(page,{atomic:true});
  await pickRole(page,'Rider 3','Hjælper',FREE);
  const note=page.getByTestId('role-note').filter({visible:true}),mark=page.getByTestId('role-note-mark').filter({visible:true});
  await expect(note).toContainText(NOTE);
  await page.keyboard.press('Escape');
  await expect(note).toHaveCount(0);
  await expect(mark).toHaveAccessibleName(NOTE);
  await mark.click();
  await expect(note).toContainText(NOTE);
  // Noten dækker ingen knap: hverken hos den næste rytter eller i vælgeren, og et tryk på rollen lukker den.
  const box=(await note.boundingBox())!;
  const hidden=await page.evaluate((b)=>[...document.querySelectorAll<HTMLElement>('tr[data-tactics-rider] button')].filter(e=>e.offsetParent!==null&&!e.closest('[data-testid=role-note]')).map(e=>({t:e.getAttribute('data-testid')||e.textContent,r:e.getBoundingClientRect()})).filter(({r})=>r.left<b.x+b.width-1&&r.right>b.x+1&&r.top<b.y+b.height-1&&r.bottom>b.y+1).map(({t})=>t),box);
  expect(hidden).toEqual([]);
  await page.locator('tr[data-tactics-rider]').filter({hasText:'Rider 3'}).getByRole('button',{name:'Fri rolle',exact:true}).click();
  await expect(note).toHaveCount(0);
});

test('#9993 noten følger etapen: et etapeskift åbner den ikke',async({page})=>{
  test.skip(isPhone(),'på telefon er der intet panel');
  await setup(page,{atomic:true});
  await pickRole(page,'Rider 3','Hjælper',FREE);
  await page.keyboard.press('Escape');
  await page.locator('[data-race-strip] [data-stage="3"]').filter({visible:true}).first().click();
  await expect(visible(page.getByRole('button',{name:'Gem etape 3',exact:true}))).toBeVisible();
  await expect(page.getByTestId('role-note').filter({visible:true})).toHaveCount(0);
});

test('#9993 en etape starter, mens fanen er åben: resten kan gemmes uden at genindlæse siden',async({page})=>{
  const f=await setup(page,{atomic:true});
  await pickRole(page,'Rider 3','Hjælper',FREE);
  f.state.started.add(2);
  await save(page);
  await expect.poll(()=>f.state.refused).toEqual(['stage_roles_stage_locked']);
  await expect(page.getByRole('button',{name:'Gem etape 2',exact:true}).filter({visible:true})).toHaveCount(0);
  // Grunden står ved låsen, så ændringen ikke forsvinder uden et ord.
  await expect(visible(page.getByText('allerede er startet'))).toBeVisible();
  await page.locator('[data-race-strip] [data-stage="3"]').filter({visible:true}).first().click();
  await visible(page.getByRole('button',{name:'Gem etape 3',exact:true})).click();
  await expect.poll(()=>f.planOf(3,'r3')).not.toEqual(HELPER_PLAN);
  expect(f.state.refused).toHaveLength(1);
  expect(f.state.roles.map(o=>o.stage_number)).toEqual([3]);
  expect(f.planOf(2,'r3')).toEqual(HELPER_PLAN);
});
