// #9993: en etapeplan skal passe til rytterens rolle, FØR den gemmes.
//
// Før ændrede et rolleskift kun rollen. Rytterens gamle opgaver blev stående i kladden, og
// serveren afviste ordren, efter rollen var gemt (stage_plan_task_not_for_role). "Gem resten"
// sendte den samme ugyldige plan igen, til spilleren genindlæste siden.
//
// Nu er kladden spillerens egne valg, og det, der vises og gemmes, udledes af kladden og rollerne: en
// rytter, hvis plan ikke er gyldig i hans rolle, får rollens eget forslag (den plan, fladen i forvejen
// viser for en rytter uden egne valg). Skiftes rollen tilbage før et gem, passer hans egen plan igen.
// En plan, der stadig passer, røres aldrig. Reglen er den samme, uanset hvad der ændrede rollen:
// vælgeren, holdplanen, en konflikt, en ny kaptajn i udtagelsen eller en ugyldig plan fra før.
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
  /** #9895: kører løbet med kaptajnens regel i massespurten? Så foreslår rollen det samme som assistenten. */
  captainBunchSprint?: boolean;
};

const hasSprintCaptain = (stage: Pick<StageRoles9993, "riderIds" | "roleOf">) => stage.riderIds.some((id) => stage.roleOf(id) === "sprint_captain");

/** Rytterens række med en plan, rollen må køre. Passer planen, er det samme objekt. */
export function riderForRole9993<R extends Rider>(rider: R, stage: StageRoles9993): R {
  if (!Array.isArray(rider.plan) || rider.plan.length === 0) return rider;
  const rawRole = stage.roleOf(rider.rider_id);
  const role = planRole(rawRole);
  const saved = rider.plan as StagePlanLeg[];
  const attackKey = attackPlaceKey7884(saved);
  // Serveren tager ikke længere imod et angreb fra en stignings top, når løbet har "Angrib på"-stederne (ejer 12/11).
  const retired = stage.places != null && saved.some((leg, i) => i > 0 && leg.task === "attack" && leg.from?.at === "kom");
  const fits = !retired && validateStagePlanLegs(planWithoutAttack7884(saved), role, stage.route) === null;
  const mayAttack = TASK_ROLES.attack.includes(role);
  if (fits && (attackKey === null || mayAttack)) return rider;

  const next = suggestStagePlan({ role, route: stage.route, teamHasSprintCaptain: hasSprintCaptain(stage), luxuryHelper: isLuxuryHelperRole(rawRole), captainBunchSprint: stage.captainBunchSprint === true });
  const place = attackKey !== null && mayAttack ? stage.places?.places.find((p) => p.key === attackKey) ?? null : null;
  const plan = next && place ? planWithAttack7884(next, place, stage.route) ?? next : next;
  return withAttackRoute7884({ ...rider, plan } as R, stage.places?.fingerprint ?? null);
}

/** Etapens ordre, hvor hver rytters plan passer til hans rolle. Tidskørsel har ingen planer. */
export function orderForRoles9993<O extends Order>(order: O, stage: StageRoles9993): O {
  if (isTimeTrialProfile(stage.route.profile_type) || !(stage.route.distance_km > 0)) return order;
  const riders = order?.riders ?? [];
  // En udgået rytter kører ikke og kan ikke redigeres: hans gemte plan røres aldrig.
  const riding = new Set(stage.riderIds);
  const next = riders.map((r) => (riding.has(r.rider_id) ? riderForRole9993(r, stage) : r));
  return next.some((r, i) => r !== riders[i]) ? { ...order, riders: next } : order;
}

/**
 * Ordren, som den vises og gemmes: planerne som ovenfor, og ryttere uden plan må ikke ende med to
 * ordrer, der udelukker hinanden, fordi rollen er en anden end den gemte ("Arbejd" + udbrud). Kun en
 * modsætning, som skiftet selv skaber, løses. En gammel vælger spilleren selv (oppositeOrders.js).
 */
export function shownOrder9993<O extends Order>(
  order: O,
  { saved, draft, effortOf }: { saved: StageRoles9993; draft: StageRoles9993; effortOf: (riderId: string) => string },
): O {
  const fitted = orderForRoles9993(order, draft);
  const riders = fitted?.riders ?? [];
  const errorIn = (r: Rider, stage: StageRoles9993) => oppositeOrderError(
    { effort: effortOf(r.rider_id), try_break: r.try_break === true, leadout: r.leadout === true },
    stage.roleOf(r.rider_id), { teamHasSprintCaptain: hasSprintCaptain(stage) });
  const next = riders.map((r) => {
    if ((Array.isArray(r.plan) && r.plan.length) || !draft.riderIds.includes(r.rider_id)) return r;
    const error = errorIn(r, draft);
    if (!error || errorIn(r, saved)) return r;
    return error.endsWith("_with_break") && !(r.leadout === true && error === "team_orders_train_with_break") ? { ...r, try_break: false } : { ...r, leadout: false };
  });
  return next.some((r, i) => r !== riders[i]) ? { ...fitted, riders: next } : fitted;
}

/**
 * Etaperne, hvor rollen har skiftet rytterens eget valg ud. `plan`: han kører rollens forslag. `breakaway`
 * og `leadout`: kun den ordre er slået fra. Alle tomme = hans valg passer.
 */
export function replacedStages9993(own: Record<string, Order>, shown: Record<string, Order>, riderId: string): { plan: number[]; breakaway: number[]; leadout: number[] } {
  const rowOf = (order?: Order) => order?.riders?.find((r) => r.rider_id === riderId);
  const changed = (key: string) => Object.keys(shown).map(Number).filter((sn) => {
    if (shown[sn] === own[sn]) return false;
    const a = rowOf(shown[sn]), b = rowOf(own[sn]);
    return a !== b && a?.[key] !== b?.[key];
  }).sort((a, b) => a - b);
  const plan = changed("plan");
  const only = (key: string) => changed(key).filter((sn) => !plan.includes(sn));
  return { plan, breakaway: only("try_break"), leadout: only("leadout") };
}

/** Det, rollen kan skifte ud på en rytters række. */
const DERIVED = ["plan", "long_attack_route_7884", "try_break", "leadout"] as const;

/**
 * Et valg på den viste ordre skrives tilbage i spillerens egen kladde. Ryttere, valget ikke rørte,
 * beholder deres egen plan i kladden, så den kommer igen, hvis rollen skiftes tilbage. Det samme gælder
 * de felter, valget ikke rørte på rytterens egen række (låsen må ikke slette hans plan).
 */
export function writeShown9993<O extends Order>(own: O | undefined, shown: O, next: O): O {
  if (!own || own === shown) return next;
  const shownById = new Map((shown.riders ?? []).map((r) => [r.rider_id, r]));
  const ownById = new Map((own.riders ?? []).map((r) => [r.rider_id, r]));
  return { ...next, riders: (next.riders ?? []).map((r) => {
    const mine = ownById.get(r.rider_id), was = shownById.get(r.rider_id);
    if (!mine || !was || mine === was) return r;
    if (r === was) return mine;
    // En ny plan er spillerens valg for hele rækken; ellers er det kun de felter, han ændrede.
    if (r.plan !== was.plan) return r;
    const kept: Record<string, unknown> & { rider_id: string } = { ...r };
    for (const key of DERIVED) if (r[key] === was[key]) { if (key in mine) kept[key] = mine[key]; else delete kept[key]; }
    return kept as Rider;
  }) };
}
