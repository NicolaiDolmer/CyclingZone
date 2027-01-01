// backend/lib/stagePlanApi.js
// #7003: etapeplanen i ordre-API'et (PUT /api/races/:raceId/team-orders/:stage).
// raceTeamOrdersApi.js kalder hertil med faa linjer; reglerne bor i stagePlan.ts.
//
// Gate (alle tre skal holde, ellers afvises `plan` som et ukendt felt, praecis som i dag):
//   1. stadie-flaget stage_plan_v1 er taendt for manageren (off | beta | on),
//   2. femtrins-indsatsen er taendt (grupetto/arbejd kraever den),
//   3. loebet koerer paa s5_profiles_v3 (den eneste revision hvor motoren laeser planen).
//
// Kaeden valideres mod etapens EGEN rute (race_stage_profiles) og rytterens
// EFFEKTIVE rolle paa etapen (holdudtagelsen + evt. etape-rolle fra race_stage_roles,
// samme rolle motoren faar), saa en plan API'et tager imod, aldrig ignoreres i motoren.

import { readFlagStage, evaluateFlagStage } from "./featureStage.js";
import { isS5ProfilesV3OrLater, surfaceRulesRevision } from "./raceEngineRulesRevision.ts";
import {
  legacyOrderFromPlan,
  normalizeStagePlanLegs,
  planHasJerseyHunt,
  planWithoutJerseyHunt,
  stagePlanRouteFromRaw,
  validateStagePlanLegs,
  withJerseyHunt7855,
} from "./stagePlan.ts";
import {
  LONG_ATTACK_7884_ENGINE_READY,
  attackPlaces7884,
  attackPlacesView7884,
  attackRouteFingerprint7884,
  longAttackStorage7884,
  planHasLongAttack7884,
  routeFingerprintError7884,
  validateStagePlan7884,
} from "./tacticAttackTrigger7884.js"; // #8828
import { longAttack7884OpenForRaceStamped } from "./longAttack7884Flag.js"; // #8828: stemplet paa loebet afgoer

export const STAGE_PLAN_FLAG_KEY = "stage_plan_v1";

/** Stadie-flaget for manageren (beta-testere ser det i beta). Fejl = false. */
export async function isStagePlanEnabled(supabase, opts = {}) {
  return evaluateFlagStage(await readFlagStage(supabase, STAGE_PLAN_FLAG_KEY), opts);
}

/** Kan etapeplanen bruges i dette loeb (revisionen)? `race` baerer engine_rules_revision + stages_completed. */
export function stagePlanRevisionOk(race) {
  return isS5ProfilesV3OrLater(surfaceRulesRevision({ race, storedRevision: race?.engine_rules_revision }));
}

// #7239: samme roller som motoren (stagePlanEngine.ts), saa en delt kaptajn valideres som leder.
const VALID_ROLES = new Set(["captain", "co_captain", "sprint_captain", "helper", "hunter", "free_role"]);

/**
 * Konteksten til at validere planer for EN etape: rutens skift-punkter og rytternes
 * effektive rolle. Kaldes kun naar PUT-kroppen faktisk baerer en plan.
 */
// #7855: `jerseyHunt7855` = loebet tager imod troejejagtens opgaver (jerseyHunt7855Flag.jerseyHunt7855OpenForRace).
// #8828: `longAttack7884` = loebet tager imod "Angrib paa"-stederne (longAttack7884OpenForRaceApi).
export async function loadStagePlanContext({ supabase, raceId, stageNumber, baseRoleByRider, jerseyHunt7855 = false, longAttack7884 = false, overrideRows }) {
  const riderIds = [...baseRoleByRider.keys()];
  const [profileRes, rolesRes] = await Promise.all([
    supabase
      .from("race_stage_profiles")
      .select(longAttack7884 === true ? "distance_km, profile_type, climbs, sprints, sectors, segments" : "distance_km, profile_type, climbs, sprints") // #7855: spurterne til troejejagten. #7884: stykkerne brosten og grus
      .eq("race_id", raceId)
      .eq("stage_number", stageNumber)
      .maybeSingle(),
    overrideRows !== undefined ? Promise.resolve({ data: overrideRows, error: null }) : riderIds.length
      ? supabase
        .from("race_stage_roles")
        .select("rider_id, race_role")
        .eq("race_id", raceId)
        .eq("stage_number", stageNumber)
        .in("rider_id", riderIds) // pagination-safe: eet holds ryttere paa EN etape (maks feltstoerrelsen)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (profileRes.error) throw new Error(`race_stage_profiles: ${profileRes.error.message}`);
  if (rolesRes.error) throw new Error(`race_stage_roles: ${rolesRes.error.message}`);
  const roleByRider = new Map();
  // #5982: luksushjaelperen er en hjaelper i planen (samme som motoren, entrantAdapter.ts).
  const planRole = (role) => (role === "luxury_helper" ? "helper" : role);
  for (const [riderId, role] of baseRoleByRider) roleByRider.set(riderId, VALID_ROLES.has(planRole(role)) ? planRole(role) : "free_role");
  for (const row of rolesRes.data || []) {
    if (VALID_ROLES.has(planRole(row.race_role))) roleByRider.set(row.rider_id, planRole(row.race_role));
  }
  const ctx = { route: withJerseyHunt7855(stagePlanRouteFromRaw(profileRes.data), jerseyHunt7855 === true), roleByRider, hasRoute: Boolean(profileRes.data) };
  return longAttack7884 === true && profileRes.data ? withLongAttack7884Context(ctx, profileRes.data) : ctx;
}

/**
 * #8828: tager loebet imod "Angrib paa"-stederne? Kun naar motoren vil koere dem i netop dette loeb:
 * stemplet ved foerste etape (og ikke "stop"), eller kontakten "on" og loebet ikke startet
 * (longAttack7884Flag.longAttack7884OpenForRaceStamped, samme regel som troejejagten). Intet DB-kald
 * uden motorens trin (LONG_ATTACK_7884_ENGINE_READY) eller uden etapeplanens revision. Fejl = false.
 */
export async function longAttack7884OpenForRaceApi({ supabase, race, readStage = readFlagStage, openForRace = longAttack7884OpenForRaceStamped }) {
  if (LONG_ATTACK_7884_ENGINE_READY !== true || !stagePlanRevisionOk(race)) return false;
  return openForRace({ supabase, race, readStage });
}

/**
 * #8828: stederne pr. etape til fladen ({ [stage_number]: { fingerprint, places } }), kun kaldt
 * naar loebet tager imod dem. Etiketterne er data; fladen oversaetter dem.
 */
export async function loadLongAttack7884Places({ supabase, raceId }) {
  const { data, error } = await supabase
    .from("race_stage_profiles")
    .select("stage_number, distance_km, profile_type, climbs, sectors, segments")
    .eq("race_id", raceId); // pagination-safe: eet loebs etaper (maks en grand tour)
  if (error) throw new Error(`race_stage_profiles: ${error.message}`);
  const byStage = {};
  for (const row of data || []) byStage[row.stage_number] = attackPlacesView7884(row);
  return byStage;
}

/** #8828: konteksten med "Angrib paa"-stederne og rutens fingeraftryk. Slukket: samme objekt. */
export function withLongAttack7884Context(ctx, rawProfile) {
  const places = attackPlaces7884(rawProfile);
  return { ...ctx, places7884: places, fingerprint7884: attackRouteFingerprint7884(places) };
}

/** Baerer kroppen en plan paa mindst en rytter? */
export function orderHasStagePlan(order) {
  return Array.isArray(order?.riders) && order.riders.some((r) => r && typeof r === "object" && "plan" in r);
}

/**
 * Valider alle planer i kroppen. Returnerer foerste fejlkode eller null.
 * `plan: null` betyder "ingen plan" (rytteren koerer paa sin almindelige ordre).
 */
export function validateRiderPlans(riders, { route, roleByRider, hasRoute = true, places7884, fingerprint7884 }, abandonedRiderIds = new Set()) {
  for (const r of riders ?? []) {
    if (!r || typeof r !== "object" || !("plan" in r) || r.plan === null) continue;
    if (!hasRoute) return "stage_plan_no_route";
    // #9993: en udgaaet rytter koerer ikke, og hans raekke kan ikke rettes. Hans rolle falder tilbage ved et
    // rollegem, saa hans gemte plan skal kun vaere en plan, en rolle kan have, ikke passe til hans rolle nu.
    if (abandonedRiderIds.has(r.rider_id)) {
      const inSomeRole = (role) => (places7884 ? validateStagePlan7884(r.plan, role, route, places7884, { newPlan: false }) : validateStagePlanLegs(r.plan, role, route)) === null;
      if (![...VALID_ROLES].some(inSomeRole)) return "stage_plan_invalid_leg";
      continue;
    }
    const role = roleByRider.get(r.rider_id) ?? "free_role";
    // #8828: kun naar loebet tager imod stederne; ellers er et sted et ukendt skiftepunkt som i dag.
    const error = places7884
      ? validateStagePlan7884(r.plan, role, route, places7884) ?? routeFingerprintError7884(r, fingerprint7884)
      : validateStagePlanLegs(r.plan, role, route);
    if (error) return error;
  }
  return null;
}

/**
 * En normaliseret rytter-raekke med plan: de gamle felter udledes af kaeden
 * (bagudkompatibilitet, se stagePlan.ts), og kaeden gemmes i kanonisk form.
 * Uden plan: raekken uaendret.
 */
export function withStagePlan(normalizedRider, rawRider) {
  if (!Array.isArray(rawRider?.plan) || rawRider.plan.length === 0) return normalizedRider;
  // #8828: en plan med "Angrib paa"-steder (kun naar validateRiderPlans tog imod dem) gemmes med
  // planen uden stederne ved siden af og rutens fingeraftryk. Alle andre planer: som foer.
  if (planHasLongAttack7884(rawRider.plan)) return { ...normalizedRider, ...longAttackStorage7884(rawRider.plan, rawRider.long_attack_route_7884, legacyOrderFromPlan) };
  const plan = normalizeStagePlanLegs(rawRider.plan);
  // #7855: planen uden jagt gemmes ved siden af, kun for planer med jagt. Slukkes opgaverne, inden
  // etapen koeres, falder motoren tilbage paa den i stedet for at droppe hele planen. Feltet kan
  // ikke sendes af klienten (raceTeamOrdersApi afviser ukendte felter).
  return { ...normalizedRider, ...legacyOrderFromPlan(plan), plan, ...(planHasJerseyHunt(plan) ? { plan_no_hunt: planWithoutJerseyHunt(plan) } : {}) };
}
