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
  isLuxuryHelperRole, isTimeTrialProfile, planRole, suggestStagePlan, validateStagePlanLegs,
  type StagePlanLeg, type StagePlanRoute,
} from "../components/race/StagePlanModel.ts";
import { attackFromFoot7884, attackPlaceKey7884, planWithAttack7884, planWithoutAttack7884, planWithoutOldAttack7884, withAttackRoute7884, type StagePlaces7884 } from "../components/tactics/longAttack7884Model.ts";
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
  // Serveren tager ikke længere imod et angreb fra en stignings top, når løbet har "Angrib på"-stederne (ejer 12/11).
  // Så ligger det ved foden af samme stigning i stedet, og siden siger det (movedAttacks7884).
  const fromFoot = stage.places ? attackFromFoot7884(rider.plan as StagePlanLeg[], stage.places.places, stage.route) : null;
  const saved = (fromFoot?.legs ?? rider.plan) as StagePlanLeg[];
  // Et angreb fra et sted må alle roller få (ejer 11/11, som serveren): kun resten af planen skal passe til rollen.
  const attackKey = attackPlaceKey7884(saved);
  const fits = validateStagePlanLegs(planWithoutAttack7884(saved), role, stage.route) === null;
  if (fits) return fromFoot ? withAttackRoute7884({ ...rider, plan: saved } as R, stage.places?.fingerprint ?? null) : rider;

  const next = suggestStagePlan({ role, route: stage.route, teamHasSprintCaptain: hasSprintCaptain(stage), luxuryHelper: isLuxuryHelperRole(rawRole), captainBunchSprint: stage.captainBunchSprint === true });
  const place = attackKey !== null ? stage.places?.places.find((p) => p.key === attackKey) ?? null : null;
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
 * og `leadout`: kun den ordre er slået fra. Alle tomme = hans valg passer. `takesPlaces`: tager etapen imod et
 * angreb fra et sted (#7884)? Ellers er der intet sted at flytte et gammelt angreb til, og noten er rollens.
 */
export function replacedStages9993(own: Record<string, Order>, shown: Record<string, Order>, riderId: string, takesPlaces: (stage: number) => boolean = () => false): { plan: number[]; breakaway: number[]; leadout: number[] } {
  const rowOf = (order?: Order) => order?.riders?.find((r) => r.rider_id === riderId);
  const changed = (key: string) => Object.keys(shown).map(Number).filter((sn) => {
    if (shown[sn] === own[sn]) return false;
    const a = rowOf(shown[sn]), b = rowOf(own[sn]);
    return a !== b && a?.[key] !== b?.[key];
  }).sort((a, b) => a - b);
  const plan = changed("plan").filter((sn) => !takesPlaces(sn) || !onlyAttackMoved(legsOfRider(own[sn], riderId), legsOfRider(shown[sn], riderId)));
  const only = (key: string) => changed(key).filter((sn) => !plan.includes(sn));
  return { plan, breakaway: only("try_break"), leadout: only("leadout") };
}

const legsOfRider = (order: Order | undefined, riderId: string) => order?.riders?.find((r) => r.rider_id === riderId)?.plan as StagePlanLeg[] | undefined;
const fromTop = (legs: readonly StagePlanLeg[]) => legs.some((leg, i) => i > 0 && leg.task === "attack" && leg.from?.at === "kom");
/** Er det gamle angreb fra en top det eneste, der er ændret? */
function onlyAttackMoved(before: StagePlanLeg[] | undefined, after: StagePlanLeg[] | undefined): boolean {
  const rest = (legs: readonly StagePlanLeg[]) => JSON.stringify(planWithoutOldAttack7884(planWithoutAttack7884(legs), "stay_sheltered"));
  return Array.isArray(before) && Array.isArray(after) && fromTop(before) && rest(before) === rest(after);
}

/** #7884: har rytteren et angreb fra et sted på etapen? Så beholdt han det, da han fik rollens forslag. */
export const attackKept7884 = (shown: Record<string, Order>, riderId: string, stage: number): boolean => attackPlaceKey7884(legsOfRider(shown[stage], riderId) ?? null) !== null;

/**
 * #7884: etaperne, hvor hans gamle angreb fra en top er flyttet til foden (`moved`), eller ikke kunne ligge
 * der, så han kører resten af planen uden (`gone`). Fik han rollens forslag uden et angreb, er det rollens note.
 */
export function movedAttacks7884(own: Record<string, Order>, shown: Record<string, Order>, riderId: string, takesPlaces: (stage: number) => boolean = () => false): { moved: number[]; gone: number[] } {
  const moved: number[] = [], gone: number[] = [];
  for (const sn of Object.keys(shown).map(Number).sort((a, b) => a - b)) {
    const before = legsOfRider(own[sn], riderId), after = legsOfRider(shown[sn], riderId);
    if (!takesPlaces(sn) || before === after || !Array.isArray(before) || !Array.isArray(after) || !fromTop(before)) continue;
    if (attackPlaceKey7884(after) !== null) moved.push(sn);
    else if (onlyAttackMoved(before, after)) gone.push(sn);
  }
  return { moved, gone };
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
