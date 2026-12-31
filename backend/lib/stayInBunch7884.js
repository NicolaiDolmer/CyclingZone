// #7884: feltet paa rytterens raekke i race_team_orders for "Bliv i feltet". Kun `true` gemmes; uden feltet
// vaelger rytteren selv. Eget modul uden importer, saa ordre-API'et og motoren laeser samme felt.
export const STAY_IN_BUNCH_7884_FIELD = "stay_in_bunch_7884";

const LEADERS = new Set(["captain", "co_captain", "sprint_captain", "free_role"]);
const HELPERS = new Set(["helper", "luxury_helper"]);

/** Kan rytteren finde paa at angribe selv? En hjaelper kun uden opgaver, en udbrudsjaeger aldrig. Samme regel som siden (stayInBunch7884.ts); en proeve holder dem ens. */
export const mayAttackSelf7884 = (role, hasPlan) => LEADERS.has(role) || (HELPERS.has(role) && !hasPlan);

/** Ordren uden valget hos dem, hvis rolle ikke har det: siden viser det ikke dér, saa det maa ikke ligge skjult. Intet at fjerne: samme objekt. */
export function stayForRoles7884(order, roleOf) {
  const riders = Array.isArray(order?.riders) ? order.riders : [];
  const hidden = (r) => r?.[STAY_IN_BUNCH_7884_FIELD] === true && !mayAttackSelf7884(roleOf(r.rider_id), Array.isArray(r.plan) && r.plan.length > 0);
  if (!riders.some(hidden)) return order;
  return { ...order, riders: riders.map((r) => {
    if (!hidden(r)) return r;
    const { [STAY_IN_BUNCH_7884_FIELD]: _hidden, ...rest } = r;
    return rest;
  }) };
}

/** Feltet, som det gemmes. Et angreb i planen er spillerens eget valg og vinder. */
export const stayInBunch7884Saved = (rider) => (rider?.[STAY_IN_BUNCH_7884_FIELD] === true && !(Array.isArray(rider.plan) && rider.plan.some((leg) => leg?.task === "attack")) ? { [STAY_IN_BUNCH_7884_FIELD]: true } : {});
