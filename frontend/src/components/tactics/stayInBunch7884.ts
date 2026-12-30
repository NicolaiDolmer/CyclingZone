// #7884 · "Bliv i feltet": rytteren må ikke angribe af sig selv. Ren logik, samme mønster som
// "Hvis kaptajnen er sat" (ifCaptainDropped5574.ts): feltet følger rytterens række i etapens ordre, så det
// overlever planskift, kopi og hurtigvalg. Uden feltet vælger rytteren selv.
export const STAY_IN_BUNCH_7884_FIELD = "stay_in_bunch_7884";
/** Mærket, når løbet ikke har reglen: så siger siden, at valget ikke gælder. Gemmes aldrig. */
export const STAY_OFF = "stay_in_bunch_off";

/** Valgene i feltet "Angreb", der ikke er et sted: han vælger selv, han bliver i feltet, eller planen angriber på den gamle måde. */
export const ATTACK_SELF = "self";
export const ATTACK_STAY = "stay";
export const ATTACK_OLD = "old";
/** Krydset på telefonen: fjern valget, og giv rytteren det, han havde før. */
export const ATTACK_REMOVE = "remove";

type Row = Record<string, unknown>;
type OrderLike = { riders?: Array<{ rider_id: string } & Row> };

const LEADERS: ReadonlySet<unknown> = new Set(["captain", "co_captain", "sprint_captain", "free_role"]);
const HELPERS: ReadonlySet<unknown> = new Set(["helper", "luxury_helper"]);

/** Kan han finde på at angribe selv? En hjælper kun uden opgaver, og en udbrudsjæger aldrig. Ellers intet valg. */
export const mayAttackSelf7884 = (role: unknown, hasPlan: boolean): boolean => LEADERS.has(role) || (HELPERS.has(role) && !hasPlan);

const attacks = (row: Row): boolean => Array.isArray(row.plan) && row.plan.some((leg) => (leg as Row | null)?.task === "attack");

/** Er valget sat? Et angreb i planen er spillerens eget og vinder (samme regel som serveren). */
export function hasStay7884(row: object | null | undefined): boolean {
  const r = row as Row | null | undefined;
  return r?.[STAY_IN_BUNCH_7884_FIELD] === true && !attacks(r);
}

/** Vælger spilleren et angreb, er "Bliv i feltet" fravalgt for alvor: det må ikke dukke op igen af sig selv. */
export function withoutHiddenStay7884<T extends object>(order: T): T {
  const riders = (order as OrderLike).riders ?? [], hidden = (r: Row) => r[STAY_IN_BUNCH_7884_FIELD] === true && attacks(r);
  return riders.some(hidden) ? { ...order, riders: riders.map((r) => (hidden(r) ? withChoice(r, false) : r)) } : order;
}

/** Ordren, som den gemmes: uden valget hos dem, hvis rolle ikke har det (samme regel som serveren). Intet at fjerne: samme objekt. */
export function stayForRolesShown7884<T extends object>(order: T, roleOf: (riderId: string) => unknown): T {
  const riders = (order as OrderLike).riders ?? [];
  const hidden = (r: Row & { rider_id: string }) => r[STAY_IN_BUNCH_7884_FIELD] === true && !mayAttackSelf7884(roleOf(r.rider_id), Array.isArray(r.plan) && r.plan.length > 0);
  return riders.some(hidden) ? { ...order, riders: riders.map((r) => (hidden(r) ? withChoice(r, false) : r)) } : order;
}

function withChoice<R extends object>(row: R, on: boolean): R {
  const { [STAY_IN_BUNCH_7884_FIELD]: _choice, [STAY_OFF]: _seen, ...rest } = row as Row;
  return (on ? { ...rest, [STAY_IN_BUNCH_7884_FIELD]: true } : rest) as R;
}

export function setStay7884<T extends object>(order: T, riderId: string, on: boolean): T {
  const riders = (order as OrderLike).riders ?? [];
  return { ...order, riders: riders.map((r) => (r.rider_id === riderId ? withChoice(r, on) : r)) };
}

/**
 * Spilleren prøver en holdplan: giver den rytteren et angreb, er "Bliv i feltet" dækket. `hidden` husker det, så
 * valget kommer igen med den næste holdplan. Har han selv fjernet angrebet imens, er det glemt.
 */
export function carryStay7884<T extends object>(current: object, hidden: readonly string[], next: T): { order: T; hidden: string[] } {
  const keeps = ((current as OrderLike).riders ?? []).filter((r) => hasStay7884(r) || (hidden.includes(r.rider_id) && attacks(r))).map((r) => r.rider_id);
  const riders = (next as OrderLike).riders ?? [];
  const back = riders.filter((r) => keeps.includes(r.rider_id) && !attacks(r) && !hasStay7884(r)).map((r) => r.rider_id);
  return {
    order: back.length ? { ...next, riders: riders.map((r) => (back.includes(r.rider_id) ? withChoice(r, true) : r)) } : next,
    hidden: riders.filter((r) => keeps.includes(r.rider_id) && attacks(r)).map((r) => r.rider_id),
  };
}

/** "Brug på flere etaper": de andre etaper får kildeetapens valg. */
export function copyStay7884<T extends object>(source: object, target: T): T {
  const chosen = new Set(((source as OrderLike).riders ?? []).filter(hasStay7884).map((r) => r.rider_id));
  const riders = (target as OrderLike).riders ?? [];
  if (!riders.some((r) => hasStay7884(r) !== chosen.has(r.rider_id))) return target;
  return { ...target, riders: riders.map((r) => (hasStay7884(r) === chosen.has(r.rider_id) ? r : withChoice(r, chosen.has(r.rider_id)))) };
}

/** Ordren, når løbet ikke har reglen: uden valget, og rytteren får et mærke. Uden valg: samme objekt. */
export function orderWithoutStay7884<T extends object>(order: T): T {
  const riders = (order as OrderLike).riders ?? [];
  if (!riders.some(hasStay7884)) return order;
  return { ...order, riders: riders.map((r) => (hasStay7884(r) ? { ...withChoice(r, false), [STAY_OFF]: true } : r)) };
}

/** "Brug på flere etaper": lukkede reglen for løbet, mens siden var åben? */
export function stayClosedByFill7884(result: { receipt: unknown; readback: { orderCtx?: { ownLateAttack7884?: readonly number[] | null } | null } | null }): boolean {
  const omitted = (result.receipt as { omitted_stay_in_bunch?: unknown } | null)?.omitted_stay_in_bunch;
  return (Array.isArray(omitted) && omitted.length > 0) || (!!result.readback?.orderCtx && !result.readback.orderCtx.ownLateAttack7884);
}
