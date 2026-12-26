// backend/lib/ifCaptainDropped5574Api.js
// #5574: ordren "Hvis kaptajnen er sat: koer dit eget loeb" i ordre-API'et. Feltet ligger paa rytterens
// raekke ved siden af etapeplanen, saa det ogsaa gaelder en hjaelper uden plan.
//
// Koerer loebet ikke med reglen, gemmes resten af taktikken, og svaret naevner, hvem valget mangler
// for (#4246: aldrig et tavst tab, og aldrig et gem der afvises paa grund af et gammelt valg).

import { IF_CAPTAIN_DROPPED_FIELD, IF_CAPTAIN_DROPPED_OWN_RACE } from "./engine/v4/mechanics/helperOwnRace5574.ts";
import { helperIfCaptainDropped5574Rule } from "./helperIfCaptainDropped5574Flag.js";
import { stagePlanRevisionOk } from "./stagePlanApi.js";

const hasField = (rider) => rider !== null && typeof rider === "object" && IF_CAPTAIN_DROPPED_FIELD in rider;
const choseOwnRace = (rider) => hasField(rider) && rider[IF_CAPTAIN_DROPPED_FIELD] === IF_CAPTAIN_DROPPED_OWN_RACE;
const ridersOf = (order) => (Array.isArray(order?.riders) ? order.riders : []);

/** Tager loebet imod valget? Intet DB-kald, naar ingen af ordrerne baerer det. Kaster ved en opslagsfejl: saa fejler gemmet, og spillerens kladde staar. */
export async function ifCaptainDropped5574Open({ supabase, race, orders, openForRace = helperIfCaptainDropped5574Rule.openForRace }) {
  if (!orders.some((order) => ridersOf(order).some(choseOwnRace)) || !stagePlanRevisionOk(race)) return false;
  return openForRace({ supabase, race, strict: true });
}

/** Ordren, som loebet kan tage imod den, og de ryttere, hvis valg blev udeladt. */
export function takeIfCaptainDropped5574(order, open) {
  if (open || !ridersOf(order).some(hasField)) return { order, omitted: [] };
  return {
    order: {
      ...order,
      riders: order.riders.map((rider) => {
        if (!hasField(rider)) return rider;
        const { [IF_CAPTAIN_DROPPED_FIELD]: _omitted, ...rest } = rider;
        return rest;
      }),
    },
    omitted: order.riders.filter(choseOwnRace).map((rider) => rider.rider_id),
  };
}
