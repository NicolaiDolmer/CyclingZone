// #9993: en etapeplan skal passe til rytterens rolle, FØR den gemmes.
//
// Før ændrede et rolleskift kun rollen. Rytterens gamle opgaver blev stående i kladden, og
// serveren afviste ordren, efter rollen var gemt (stage_plan_task_not_for_role). "Gem resten"
// sendte den samme ugyldige plan igen, til spilleren genindlæste siden.
//
// Nu får en rytter, hvis plan ikke er gyldig i hans rolle, rollens eget forslag: den plan, fladen
// i forvejen viser for en rytter uden egne valg. En plan, der stadig passer, røres aldrig.
//
// Ren: ingen React, intet netværk. Uændret ordre = samme objekt.
import {
  isLuxuryHelperRole, isTimeTrialProfile, planRole, suggestStagePlan, TASK_ROLES, validateStagePlanLegs,
  type StagePlanLeg, type StagePlanRoute,
} from "../components/race/StagePlanModel.ts";
import { attackPlaceKey7884, planWithAttack7884, planWithoutAttack7884, withAttackRoute7884, type StagePlaces7884 } from "../components/tactics/longAttack7884Model.ts";
import { oppositeOrderError } from "./oppositeOrders.js";

type Rider = { rider_id: string; plan?: unknown; try_break?: boolean; leadout?: boolean; [key: string]: unknown };
type Order = { riders?: Rider[]; [key: string]: unknown };

export type StageRoles9993 = {
  /** Etapens rute med de samme kontakter, som serveren bruger. */
  route: StagePlanRoute;
  /** Rytterens rolle på etapen, som kladden har den. */
  roleOf: (riderId: string) => string;
  /** Holdets ryttere på etapen, der ikke er udgået. */
  riderIds: readonly string[];
  /** "Angrib på"-stederne, når løbet tager imod dem. */
  places?: StagePlaces7884 | null;
};

const hasSprintCaptain = (stage: Pick<StageRoles9993, "riderIds" | "roleOf">) => stage.riderIds.some((id) => stage.roleOf(id) === "sprint_captain");

/** Rytterens række med en plan, rollen må køre. Passer planen, er det samme objekt. */
export function riderForRole9993<R extends Rider>(rider: R, stage: StageRoles9993): R {
  if (!Array.isArray(rider.plan) || rider.plan.length === 0) return rider;
  const rawRole = stage.roleOf(rider.rider_id);
  const role = planRole(rawRole);
  const saved = rider.plan as StagePlanLeg[];
  const attackKey = attackPlaceKey7884(saved);
  const legs = planWithoutAttack7884(saved);
  const fits = validateStagePlanLegs(legs, role, stage.route) === null;
  const mayAttack = TASK_ROLES.attack.includes(role);
  if (fits && (attackKey === null || mayAttack)) return rider;

  const next = fits ? legs : suggestStagePlan({ role, route: stage.route, teamHasSprintCaptain: hasSprintCaptain(stage), luxuryHelper: isLuxuryHelperRole(rawRole) });
  const place = attackKey !== null && mayAttack ? stage.places?.places.find((p) => p.key === attackKey) ?? null : null;
  const plan = next && place ? planWithAttack7884(next, place, stage.route) ?? next : next;
  return withAttackRoute7884({ ...rider, plan } as R, stage.places?.fingerprint ?? null);
}

/** Etapens ordre, hvor hver rytters plan passer til hans rolle. Tidskørsel har ingen planer. */
export function orderForRoles9993<O extends Order>(order: O, stage: StageRoles9993): O {
  if (isTimeTrialProfile(stage.route.profile_type) || !(stage.route.distance_km > 0)) return order;
  const riders = order?.riders ?? [];
  const next = riders.map((r) => riderForRole9993(r, stage));
  return next.some((r, i) => r !== riders[i]) ? { ...order, riders: next } : order;
}

/**
 * Efter et rolleskift: planerne som ovenfor, og ryttere uden plan må ikke ende med to ordrer, der
 * udelukker hinanden, fordi rollen er en anden ("Arbejd" + udbrud). Kun en modsætning, som skiftet
 * selv skaber, løses. En gammel modsætning vælger spilleren selv (oppositeOrders.js).
 */
export function orderAfterRoleChange9993<O extends Order>(
  order: O,
  { before, after, effortOf }: { before: StageRoles9993; after: StageRoles9993; effortOf: (riderId: string) => string },
): O {
  const fitted = orderForRoles9993(order, after);
  const riders = fitted?.riders ?? [];
  const errorIn = (r: Rider, stage: StageRoles9993) => oppositeOrderError(
    { effort: effortOf(r.rider_id), try_break: r.try_break === true, leadout: r.leadout === true },
    stage.roleOf(r.rider_id), { teamHasSprintCaptain: hasSprintCaptain(stage) });
  const next = riders.map((r) => {
    if (Array.isArray(r.plan) && r.plan.length) return r;
    const error = errorIn(r, after);
    if (!error || errorIn(r, before)) return r;
    return error.endsWith("_with_break") && !(r.leadout === true && error === "team_orders_train_with_break") ? { ...r, try_break: false } : { ...r, leadout: false };
  });
  return next.some((r, i) => r !== riders[i]) ? { ...fitted, riders: next } : fitted;
}
