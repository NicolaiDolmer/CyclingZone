// backend/lib/raceTeamOrdersApi.js
// F3 taktik-ordrer v1 (#4030/#3855/#4246) — GET/PUT /api/races/:raceId/team-orders.
// race_team_orders er ENESTE sandhed for ETAPENS overlay (effort + udbrud +
// sprint-tog) pr. (team, race, stage) (ejer-beslutning 21/8; race_stage_roles
// udfases efter v4-flippet). Mønster fra raceStageRolesApi.js: ren validering
// her, DB-kald co-locerede, fejl som snake_case-koder (errors[0] til brugeren).
//
// ROLLEN ER IKKE HER (#4246, ejer 27/8 + 2/9). Den bor i `race_entries.race_role`,
// gælder hele løbet og ER standardordren; taktik-kortet er dagens overlay oven
// på den og kan aldrig overskrive den. En PUT der bærer `race_role` afvises
// derfor med 400 i stedet for at blive gemt.
//
// T2 (taktik-spec): ordrer LÅSES ved etapestart — ikke ved løbsstart. Låsen
// afgøres af race_stage_schedule.scheduled_at (etapens faktiske starttidspunkt);
// kørte etaper (stage_number <= stages_completed) er altid låst. locked_at-
// SNAPSHOTTET i tabellen sættes af F3/raceRunner ved etapestart — API'et her
// afviser blot writes efter lock, det stempler aldrig selv.
// T4: ingen række = neutrale defaults (roller fra lineup, effort normal,
// stance neutral, intet break-flag). Passivitet straffes aldrig.

// #4246 (ejer 27/8 + 2/9): ÉN kontrakt. Vokabular og feltsæt importeres fra
// motorens egen `teamOrderContract.ts` — den samme fil AI-taktikken og
// ordre-adapteren bruger — så spiller-stien strukturelt ikke KAN diverge fra
// den form motoren accepterer. (Auditten 5/9 fandt kontrakten i fire uenige
// kopier, hvor netop denne fil sendte et `race_role`-felt som motorens
// kontrakt afviste.) Node 24 kører .ts direkte via type stripping — samme
// mønster som raceEngineV4Bridge.js's engine-imports, ingen build-step.
import {
  BREAKAWAY_STANCE_VALUES,
  TEAM_ORDER_RIDER_FIELDS,
  REJECTED_TEAM_ORDER_RIDER_FIELDS,
  defaultTeamOrderForRoster,
} from "./engine/v4/ai/teamOrderContract.ts";
import { VALID_EFFORTS_FIVE_STEP } from "./raceRoles.js";
import { confirmedStartEntries, readStartRoles } from "./raceStartRescueRoles.js";
import { resolveStageEntrants } from "./raceStageRoles.js";
import { isStageLocked } from "./raceStartLock.js";
import { isOfficialTimesV5OrLater, surfaceRulesRevision } from "./raceEngineRulesRevision.ts";
import { validateRiderPlans, withStagePlan } from "./stagePlanApi.js"; // #7003

export const VALID_BREAKAWAY_STANCES = [...BREAKAWAY_STANCE_VALUES];

// #7317 (D6): paa enkeltstart, bakket enkeltstart og holdtidskoersel kaerer motoren ingen
// udbruds-/tog-/angrebsordrer. Spejlet i frontend/src/lib/tacticsProfileGate.ts.
const TIME_TRIAL_PROFILE_TYPES = new Set(["itt", "itt_hilly", "ttt"]);
export const isTimeTrialProfileType = (profileType) => typeof profileType === "string" && TIME_TRIAL_PROFILE_TYPES.has(profileType);

/** De felter en rytter-ordre må bære. `race_role` er bevidst IKKE et af dem. */
export const VALID_RIDER_ORDER_FIELDS = [...TEAM_ORDER_RIDER_FIELDS];

/**
 * Felter der aktivt AFVISES med 400 i stedet for at blive ignoreret.
 *
 * Ejer-beslutning 27/8 (#4246): rollen bor i holdudtagelsen og må ALDRIG kunne
 * overskrives af taktik-kortet. En klient der stadig sender `race_role` skal
 * derfor have en fejl — ikke en tavs, tabt skrivning der ligner et gemt valg.
 */
export const REJECTED_RIDER_ORDER_FIELDS = [...REJECTED_TEAM_ORDER_RIDER_FIELDS];

/**
 * T4-defaulten: den ordre motoren skal se når holdet intet har gemt.
 * Ren konstant-fabrik (nyt objekt pr. kald — kalderen må mutere frit).
 */
export function neutralTeamOrder() {
  return { breakaway_stance: "neutral", riders: [] };
}

// #7003 (spec 2026-10-25-taktik-roller-design §3, fund 2 fra #7266): ordrer der
// udelukker hinanden for SAMME rytter. Haandhaeves her og paa fladen, ikke i
// motoren (den opfoerer sig allerede saadan; spilleren skal bare have besked).
// "Arbejd" er `protect` for en hjaelper eller jaeger; for en leder betyder samme
// trin "foelg angrebene", og dér er udbrud tilladt. Frontend-kopien bor i
// frontend/src/lib/oppositeOrders.js og holdes lig af
// raceTeamOrdersApi.oppositeOrders7003.test.js.
const WORK_ROLES = new Set(["helper", "hunter"]);

// Toget virker kun for et hold med spurtkaptajn og aldrig for ham selv (motoren
// koerer intet tog uden kaptajn). Et doedt tog-flag spaerrer derfor intet, saa en
// gemt raekke aldrig laaser rytteren (#7281 review).
function liveLeadout(rider, role, opts) {
  return rider?.leadout === true && opts?.teamHasSprintCaptain !== false && role !== "sprint_captain";
}

export const OPPOSITE_ORDER_ERRORS = Object.freeze([
  "team_orders_grupetto_with_break",
  "team_orders_grupetto_with_train",
  "team_orders_work_with_break",
  "team_orders_train_with_break",
]);

/**
 * Foerste modsaetning i EN rytters ordre (fejlkode), eller null. Ren.
 * @param {{effort?: string, try_break?: boolean, leadout?: boolean}|null|undefined} rider
 * @param {string|null|undefined} role rytterens rolle paa etapen
 * @param {{teamHasSprintCaptain?: boolean}} [opts] holdet har en spurtkaptajn paa etapen
 */
export function oppositeOrderError(rider, role, opts) {
  const tryBreak = rider?.try_break === true;
  const leadout = liveLeadout(rider, role, opts);
  if (rider?.effort === "grupetto" && tryBreak) return "team_orders_grupetto_with_break";
  if (rider?.effort === "grupetto" && leadout) return "team_orders_grupetto_with_train";
  if (rider?.effort === "protect" && tryBreak && WORK_ROLES.has(role ?? "")) return "team_orders_work_with_break";
  if (leadout && tryBreak) return "team_orders_train_with_break";
  return null;
}

/**
 * #7003: rytternes rolle paa EN etape, som motoren ser den: etapens override
 * (race_stage_roles) ellers basis-rollen fra holdudtagelsen. Fladen gemmer
 * rollerne foer ordren, saa et rolleskift i samme gem er med her.
 */
export async function loadStageRoleRows({ supabase, raceId, stageNumber, baseRoleByRider }) {
  const riderIds = [...baseRoleByRider.keys()];
  if (!riderIds.length || !Number.isInteger(stageNumber)) return [];
  const { data, error } = await supabase.from("race_stage_roles")
    .select("rider_id, race_role, effort").eq("race_id", raceId).eq("stage_number", stageNumber).in("rider_id", riderIds);
  if (error) throw new Error(`race_stage_roles: ${error.message}`);
  return data || [];
}
export async function loadStageRoleByRider({ supabase, raceId, stageNumber, baseRoleByRider, overrideRows }) {
  const roleByRider = new Map(baseRoleByRider);
  const riderIds = [...baseRoleByRider.keys()];
  if (!riderIds.length || !Number.isInteger(stageNumber)) return roleByRider;
  const rows = overrideRows ?? await loadStageRoleRows({ supabase, raceId, stageNumber, baseRoleByRider });
  // This context always belongs to one team. Use the same exclusive-role
  // resolution as the runner when a stage leader replaces the base leader.
  const entrants = riderIds.map(id => ({ rider_id: id, team_id: "team", race_role: roleByRider.get(id) }));
  const overrides = new Map(rows.filter(row => row?.race_role).map(row => [row.rider_id, row]));
  return new Map(resolveStageEntrants(entrants, overrides).entrants.map(e => [e.rider_id, e.race_role]));
}

// T2: er en etape låst for ordre-writes? Reglen bor i raceStartLock.js (#6959) og deles
// med trup-låsen, så taktik og trup låser i samme øjeblik ved løbets start.
export { isStageLocked };

/**
 * Ren validering af én PUT-body (ordren for ÉN etape). Fejlrækkefølge
 * (errors[0] vises til brugeren): løb completed → etape-lås → ugyldig body →
 * ugyldig stance → fremmed rytter → rolle-felt sendt → ukendt felt →
 * ugyldig effort → ugyldigt tog-flag → modsatte ordrer (#7003) → dublet-rytter.
 *
 * @param {{
 *   order: {breakaway_stance?: string, riders?: Array<{rider_id, effort, try_break, leadout}>},
 *   raceCompleted: boolean,
 *   stageNumber: number,
 *   stageCount: number,
 *   stagesCompleted: number,
 *   scheduledAt: string|null,
 *   teamRiderIds: Set<string>,
 *   now?: Date,
 * }} args
 * @returns {{ok: boolean, errors: string[]}}
 */
export function validateTeamOrder({
  order,
  raceCompleted = false,
  stageNumber,
  stageCount = 0,
  stagesCompleted = 0,
  scheduledAt = null,
  teamRiderIds = new Set(),
  now = new Date(),
  // #7003: etapeplanens kontekst (stagePlanApi.loadStagePlanContext). null = `plan` er et ukendt felt.
  stagePlan = null,
  // #7003: rytterens rolle paa etapen (loadStageRoleByRider). Mangler den, er "Arbejd + udbrud" ikke spaerret.
  roleByRider = new Map(),
  // #7317: etapens profiltype. null/ukendt = ingen profilgate (som foer).
  profileType = null,
}) {
  if (raceCompleted) return { ok: false, errors: ["team_orders_race_completed"] };
  if (!Number.isInteger(stageNumber) || stageNumber < 1 || stageNumber > stageCount) {
    return { ok: false, errors: ["team_orders_invalid_stage"] };
  }
  if (isStageLocked({ stageNumber, stagesCompleted, scheduledAt, now })) {
    return { ok: false, errors: ["team_orders_stage_locked"] };
  }
  if (!order || typeof order !== "object" || Array.isArray(order)) {
    return { ok: false, errors: ["team_orders_invalid_body"] };
  }
  const riders = order.riders ?? [];
  if (!Array.isArray(riders)) return { ok: false, errors: ["team_orders_invalid_body"] };

  const errors = [];
  const stance = order.breakaway_stance ?? "neutral";
  if (!VALID_BREAKAWAY_STANCES.includes(stance)) errors.push("team_orders_invalid_stance");
  // #6912: valgfrit; en klient der ikke kender feltet, sender det ikke.
  if (order.stance_chosen_by_manager != null && typeof order.stance_chosen_by_manager !== "boolean") errors.push("team_orders_invalid_body");

  for (const r of riders) {
    if (!teamRiderIds.has(r?.rider_id)) { errors.push("team_orders_rider_not_entered"); break; }
  }
  // #4246 (ejer 27/8): rollen er IKKE en del af ordren. En klient der stadig
  // sender den afvises — rollen sættes i holdudtagelsen og gælder hele løbet.
  for (const r of riders) {
    if (REJECTED_RIDER_ORDER_FIELDS.some((f) => r != null && f in r)) {
      errors.push("team_orders_role_not_allowed");
      break;
    }
  }
  // Ingen side-kanaler: præcis kontraktens felter, hverken flere eller andre.
  for (const r of riders) {
    const unknown = Object.keys(r ?? {}).some(
      (k) => !VALID_RIDER_ORDER_FIELDS.includes(k) && !REJECTED_RIDER_ORDER_FIELDS.includes(k) && !(stagePlan && (k === "plan" || k === "locked"))
        && !(stagePlan?.places7884 && k === "long_attack_route_7884"), // #8828: kun naar loebet tager imod "Angrib paa"-stederne
    );
    if (unknown) { errors.push("team_orders_unknown_field"); break; }
  }
  // #8298 (ejer 17/11, valg A): låsen pr. rytter pr. etape. Kun med etapeplanen, kun boolean.
  // Motoren læser den ikke; den siger kun, at holdplanen ikke må røre rytterens plan.
  for (const r of riders) {
    if (r?.locked !== undefined && typeof r.locked !== "boolean") { errors.push("team_orders_invalid_locked"); break; }
  }
  const planError = stagePlan ? validateRiderPlans(riders, stagePlan) : null; // #7003
  if (planError) errors.push(planError);
  // #4632: femtrins-intentionen — se raceStageRolesApi.js. Begge skrivestier
  // deler ET vokabular (VALID_EFFORTS_FIVE_STEP) saa de aldrig kan diverge.
  for (const r of riders) {
    if (!VALID_EFFORTS_FIVE_STEP.includes(r?.effort)) { errors.push("team_orders_invalid_effort"); break; }
  }
  // #4246 (b): sprint-toget. Valgfrit felt — men er det sat, skal det være en
  // boolean (en streng "false" ville ellers blive til et tog-medlem).
  for (const r of riders) {
    if (r?.leadout !== undefined && typeof r.leadout !== "boolean") {
      errors.push("team_orders_invalid_leadout");
      break;
    }
  }

  // #7317: ingen vej-ordrer paa tidskoersel. Indsats og gemte ordrer paa andre etaper roeres ikke;
  // fladen sender neutral holdholdning, intet udbrud og intet tog.
  if (isTimeTrialProfileType(profileType)) {
    const roadOrder = stance !== "neutral" || riders.some((r) => r?.try_break === true || r?.leadout === true);
    if (roadOrder) errors.push("team_orders_road_orders_on_time_trial");
  }

  // #7003: modsatte ordrer. En rytter med etapeplan tjekkes af planens egne regler
  // (de gamle felter udledes af kaeden ved gem), ikke af body-felterne.
  const teamHasSprintCaptain = [...roleByRider.values()].includes("sprint_captain");
  for (const r of riders) {
    if (stagePlan && Array.isArray(r?.plan) && r.plan.length) continue;
    const opposite = oppositeOrderError(r, roleByRider.get(r?.rider_id), { teamHasSprintCaptain });
    if (opposite) { errors.push(opposite); break; }
  }

  const ids = riders.map((r) => r?.rider_id);
  if (new Set(ids).size !== ids.length) errors.push("team_orders_duplicate_rider");

  return { ok: errors.length === 0, errors };
}

/**
 * Normalisér en valideret body til DB-rækkens form: stance-default + PRÆCIS
 * kontraktens felter pr. rytter, try_break/leadout tvunget til boolean. Ren.
 *
 * `race_role` skrives ikke (#4246, ejer 27/8) — rækken er etapens overlay,
 * ikke en kopi af holdudtagelsen. Motorens adapter læser rollen fra
 * `race_entries` og bruger rækken oven på den.
 */
export function normalizeTeamOrder(order) {
  return {
    breakaway_stance: order.breakaway_stance ?? "neutral",
    riders: (order.riders ?? []).map((r) => withStagePlan({
      rider_id: r.rider_id,
      effort: r.effort,
      try_break: r.try_break === true,
      leadout: r.leadout === true,
      ...(r.locked === true ? { locked: true } : {}), // #8298: kun gemt naar den er sat (validateTeamOrder tog kun imod den med etapeplanen)
    }, r)), // #7003: planens felter udledes af kaeden (kun naar validateTeamOrder tog imod en plan)
    // #6912: trykkede manageren selv paa holdets stance? Kun med naar klienten har sagt det.
    ...(typeof order.stance_chosen_by_manager === "boolean" ? { stance_chosen_by_manager: order.stance_chosen_by_manager } : {}),
  };
}

/**
 * Kontekst til GET + PUT-validering: holdets udtagne ryttere (race_entries),
 * holdets eksisterende ordrer for ALLE etaper (låst historik vises i UI) og
 * etapernes starttidspunkter (T2-låsen + "Locks Tue 11:00"-metaen i kortet).
 *
 * @param {{supabase, race: {id, stages, stages_completed, status}, teamId: string}} args
 */
/**
 * #6462: er sprint-toget KUN standard paa flade etaper i dette loeb? Svaret er
 * den revision motoren koerer loebet paa: den gemte, eller (ikke-startet loeb
 * uden gemt revision) den aktuelle, som motoren binder ved foerste etape-claim.
 * Samme helper som ordre-adapteren (teamOrdersAdapter.trainIsDefaultOnStage),
 * saa taktik-fladen og motoren aldrig er uenige. `race` skal baere
 * engine_rules_revision og stages_completed.
 */
export function sprintTrainFlatOnlyForRace(race) {
  return isOfficialTimesV5OrLater(surfaceRulesRevision({ race, storedRevision: race?.engine_rules_revision }));
}

/** #6912: holdets gemte ordrer med managerens eget valg; uden feltet, til kolonnen er lagt ud. */
async function readTeamOrderRows({ supabase, race, teamId }) {
  const read = (columns) => supabase
    .from("race_team_orders")
    // schema-columns-ok: stance_chosen_by_manager tilfoejes af database/2026-12-22-6912-breakaway-hold.sql.
    .select(columns)
    .eq("race_id", race.id)
    .eq("team_id", teamId); // pagination-safe: PK-scopet (team, race) — maks 1 raekke pr. etape (<=21)
  const columns = "stage_number, breakaway_stance, riders, locked_at, updated_at";
  const res = await read(`${columns}, stance_chosen_by_manager`);
  return res.error && isMissingStanceChoice(res.error) ? read(columns) : res;
}

export async function getTeamOrdersContext({ supabase, race, teamId }) {
  const [entriesRes, ordersRes, schedRes, profilesRes] = await Promise.all([
    readStartRoles(columns => supabase.from("race_entries")
      .select(columns).eq("race_id", race.id).eq("team_id", teamId)), // pagination-safe: eet holds entries i EET loeb — maks feltstoerrelsen (6-8 raekker)
    readTeamOrderRows({ supabase, race, teamId }),
    supabase
      .from("race_stage_schedule")
      .select("stage_number, scheduled_at")
      .eq("race_id", race.id), // pagination-safe: eet loebs etaper — maks 21 raekker (GT)
    supabase
      .from("race_stage_profiles")
      .select("stage_number, profile_type")
      .eq("race_id", race.id), // pagination-safe: eet loebs etaper — maks 21 raekker (GT)
  ]);
  if (entriesRes.error) throw new Error(`race_entries: ${entriesRes.error.message}`);
  if (ordersRes.error) throw new Error(`race_team_orders: ${ordersRes.error.message}`);
  if (schedRes.error) throw new Error(`race_stage_schedule: ${schedRes.error.message}`);
  if (profilesRes.error) throw new Error(`race_stage_profiles: ${profilesRes.error.message}`);

  const entries = await confirmedStartEntries(supabase, entriesRes.data || []);
  const scheduleByStage = new Map((schedRes.data || []).map((s) => [s.stage_number, s.scheduled_at]));

  return {
    // #4246: rollens standardordre, regnet af motorens EGEN kontrakt. Fladen
    // skal kunne skrive "Standard: jæger. I dag: bliv i feltet" uden at
    // genopfinde rolle-til-ordre-tabellen i frontend (det ville være en femte
    // kopi af netop den kontrakt denne bølge samler til én). Fog of war
    // (#1791): kun enum-værdier, aldrig hvad et valg er værd.
    default_order: defaultTeamOrderForRoster(
      teamId,
      // #5982: luksushjaelperen faar en hjaelpers standardordre (samme som motoren, teamOrdersAdapter.toRole).
      entries.map((e) => ({ rider_id: e.rider_id, role: e.race_role === "luxury_helper" ? "helper" : (e.race_role ?? "free_role") })),
    ),
    stage_count: race.stages ?? 0,
    stages_completed: race.stages_completed ?? 0,
    race_completed: race.status === "completed",
    teamRiderIds: new Set(entries.map((e) => e.rider_id)),
    // The RPC compares all stored choices, including nonstarters.
    rawRoleByRider: new Map((entriesRes.data || []).map(e => [e.rider_id, e.race_role ?? null])),
    baseRoleByRider: new Map(entries.map((e) => [e.rider_id, e.race_role ?? null])),
    orders: ordersRes.data || [],
    scheduleByStage,
    profileTypeByStage: new Map((profilesRes.data || []).map((p) => [p.stage_number, p.profile_type])), // #7317
  };
}

/** #6912: kolonnen er ikke lagt ud endnu (database/2026-12-22-6912-breakaway-hold.sql). */
function isMissingStanceChoice(error) {
  return ["42703", "PGRST204"].includes(error.code) && String(error.message).includes("stance_chosen_by_manager");
}

/**
 * Gem én etapes ordre (upsert på PK (team, race, stage)). REPLACE-semantik for
 * rækken — riders-arrayet erstattes helt (én række ER hele etapens taktik).
 * Låste rækker afvises af validateTeamOrder FØR dette kald.
 */
export async function saveTeamOrder({ supabase, teamId, raceId, stageNumber, order, now = new Date() }) {
  const normalized = normalizeTeamOrder(order);
  const row = {
    team_id: teamId,
    race_id: raceId,
    stage_number: stageNumber,
    breakaway_stance: normalized.breakaway_stance,
    riders: normalized.riders,
    updated_at: now.toISOString(),
  };
  const save = (values) => supabase.from("race_team_orders").upsert(values, { onConflict: "team_id,race_id,stage_number" });
  // #6912: feltet skrives altid (null = klienten sagde det ikke), saa et gammelt svar aldrig
  // haenger ved en ny stance. Findes kolonnen ikke endnu, gemmes ordren uden den.
  let { error } = await save({ ...row, stance_chosen_by_manager: normalized.stance_chosen_by_manager ?? null });
  if (error && isMissingStanceChoice(error)) ({ error } = await save(row));
  if (error) throw new Error(`race_team_orders upsert: ${error.message}`);
  return normalized;
}
