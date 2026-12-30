// backend/lib/stayInBunch7884Api.js
// #7884: valget "Bliv i feltet" i ordre-API'et: rytteren maa ikke angribe af sig selv. Feltet ligger paa
// rytterens raekke ved siden af etapeplanen, som "Hvis kaptajnen er sat" (#5574), og foelger samme regel:
// koerer loebet ikke med reglen, gemmes resten af taktikken, og svaret naevner, hvem valget mangler for.

import { ownLateAttack7884OpenForRace } from "./ownLateAttack7884Flag.js";
import { STAY_IN_BUNCH_7884_FIELD, stayForRoles7884 } from "./stayInBunch7884.js";
import { attackPlaces7884 } from "./tacticAttackTrigger7884.js";

const hasField = (rider) => rider !== null && typeof rider === "object" && STAY_IN_BUNCH_7884_FIELD in rider;
const choseStay = (rider) => hasField(rider) && rider[STAY_IN_BUNCH_7884_FIELD] === true;
const ridersOf = (order) => (Array.isArray(order?.riders) ? order.riders : []);

/** Har en af ordrerne valget? */
export const anyStayInBunch7884 = (orders) => orders.some((order) => ridersOf(order).some(choseStay));

/** Tager loebet imod valget? Intet DB-kald, naar ingen af ordrerne baerer det. Kaster ved en opslagsfejl: saa fejler gemmet, og spillerens kladde staar. */
export async function stayInBunch7884Open({ supabase, race, orders, openForRace = ownLateAttack7884OpenForRace }) {
  return anyStayInBunch7884(orders) && await openForRace({ supabase, race, strict: true });
}

/**
 * Ordren, som loebet kan tage imod den, og de ryttere, hvis valg blev udeladt. `roleByRider` er etapens roller:
 * en rolle, siden ikke viser valget for, faar det heller ikke gemt. Det er ikke "udeladt": loebet har reglen.
 */
export function takeStayInBunch7884(order, open, roleByRider = null) {
  if (open && roleByRider) return { order: stayForRoles7884(order, (id) => roleByRider.get(id)), omitted: [] };
  if (open || !ridersOf(order).some(hasField)) return { order, omitted: [] };
  return {
    order: {
      ...order,
      riders: order.riders.map((rider) => {
        if (!hasField(rider)) return rider;
        const { [STAY_IN_BUNCH_7884_FIELD]: _omitted, ...rest } = rider;
        return rest;
      }),
    },
    omitted: order.riders.filter(choseStay).map((rider) => rider.rider_id),
  };
}

/** Saa langt fra maal maa etapens sidste stigning hoejst begynde. Motorens del skal bruge samme tal. */
export const OWN_LATE_ATTACK_7884_WINDOW_KM = 25;

/**
 * Etaperne, hvor en rytter kan finde paa at angribe selv. Siden viser kun valget dér: paa de andre etaper
 * goer det ingen forskel.
 */
export function ownLateAttackStages7884(profiles) {
  return (profiles ?? []).filter((profile) => {
    if (profile.finale_type === "long_climb") return false;
    const last = attackPlaces7884(profile).filter((place) => place.kind === "climb").sort((a, b) => a.crest_km - b.crest_km).at(-1);
    return last !== undefined && Number(profile.distance_km) - last.foot_km <= OWN_LATE_ATTACK_7884_WINDOW_KM;
  }).map((profile) => profile.stage_number).sort((a, b) => a - b);
}

export async function loadOwnLateAttackStages7884({ supabase, raceId }) {
  const { data, error } = await supabase
    .from("race_stage_profiles")
    .select("stage_number, distance_km, profile_type, finale_type, climbs")
    .eq("race_id", raceId); // pagination-safe: eet loebs etaper (maks en grand tour)
  if (error) throw new Error(`race_stage_profiles: ${error.message}`);
  return ownLateAttackStages7884(data);
}
