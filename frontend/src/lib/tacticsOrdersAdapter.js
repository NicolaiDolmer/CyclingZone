// Taktik-ordrer v1 (race engine v4, #4030/#4246) — I/O-laget for TacticsCard.
//
// Kortet var indtil nu en attrap: al I/O gik i en hukommelses-mock uden netværk,
// så ejeren ikke kunne teste den rigtige kæde på preview (audit-fund 5/9).
// Denne fil taler nu med det endpoint der har været live hele tiden:
//
//   GET  /api/races/:raceId/team-orders            → alle etapers ordrer + lås-meta
//                                                    + rollernes standardordre
//   PUT  /api/races/:raceId/team-orders/:stage     → gem ÉN etapes overlay
//
// Kontrakten er backend/lib/engine/v4/ai/teamOrderContract.ts. To ting der
// bider hvis man glemmer dem:
//   · `race_role` må ALDRIG sendes (ejer 27/8) — endpointet svarer 400
//     `team_orders_role_not_allowed`. Rollen sættes i holdudtagelsen.
//   · Ukendte felter afvises også. Send præcis rider_id/effort/try_break/leadout.

import { authHeaders } from "./supabase.js"; // #4348: kanonisk kopi
import { apiFetch } from "./apiFetch.ts"; // #5242: Retry-After-respekt + centraliseret 401-vej
import { defaultTeamOrder, mergeOrderWithRoster, trainDefaultForStage } from "./tacticsPlan.js";
import { orderWithoutJerseyHunt, withStagePlanFields } from "../components/race/StagePlanModel.ts"; // #7003, #7855
import { tacticsOrderPayload7864 } from "./tacticsOrderPayload7864.ts";
import { orderWithoutOwnRace5574 } from "../components/tactics/ifCaptainDropped5574.ts"; // #5574
import { orderWithoutStay7884 } from "../components/tactics/stayInBunch7884.ts"; // #7884
import { orderWithoutAttack7884 } from "../components/tactics/longAttack7884Model.ts"; // #8828

const API = import.meta.env.VITE_API_URL;


/**
 * Hent HELE holdets ordre-kontekst for løbet: alle etapers lås-meta, alle gemte
 * ordrer og rollernes standardordre.
 *
 * Taktik-fanen (#4613) har én etape-vælger for hele fanen og skal derfor kende
 * ALLE etapers lås-status, ikke kun den åbne. Ét kald, ikke ét pr. etape — et
 * etape-skift må ikke koste et round-trip når serveren allerede sendte hele
 * listen. Kaster med serverens fejlkode, så fladen kan vise "kunne ikke hente"
 * i stedet for en tom taktik (samme silent-degradation-regel som #2849).
 */
export async function fetchTeamOrders({ raceId }) {
  const headers = await authHeaders({ json: false }); // ren GET, ingen body
  if (!headers) return null;
  const res = await apiFetch(`${API}/api/races/${raceId}/team-orders`, { headers }); // catch-ok: kaldstedets load()
  // #5242: dækker også limited (429-vindue, status 429), unauthorized (401) og
  // networkError (status 0) — alle tre giver den samme kastede fejl kaldstedets
  // load() allerede fanger, nu blot med en entydig status i fallback-koden.
  if (!res.ok) {
    const body = res.data || {};
    throw new Error(body.error || `team_orders_fetch_failed_${res.status}`);
  }
  const body = /** @type {Record<string, any> | null} */ (res.data); // #7003: checkJs kender ikke svarets form
  // #9933: serveren sender altid listen (tom, når intet er gemt). Et svar uden den er ikke "ingen ordrer".
  if (!body || !Array.isArray(body.orders)) throw new Error("team_orders_fetch_failed_body");
  return {
    stages: body.stages ?? [],
    stageCount: body.stage_count ?? (body.stages?.length ?? 0),
    stagesCompleted: body.stages_completed ?? 0,
    raceCompleted: body.race_completed === true,
    riders: body.riders ?? [],
    defaultOrder: body.default_order ?? null,
    // #6462: serverens svar for loebets revision (toget kun standard paa flade etaper).
    sprintTrainFlatOnly: body.sprint_train_flat_only === true,
    orders: body.orders,
    effortKeys: body.valid_efforts ?? null,
    stagePlanEnabled: body.stage_plan_enabled === true, // #7003
    atomicStageSave: body.atomic_stage_save === true,
    savedStageNumbers: Array.isArray(body.saved_stage_numbers) ? body.saved_stage_numbers.filter(sn => Number.isInteger(sn) && sn > 0) : [],
    jerseyHunt7855: body.jersey_hunt_7855 === true, // #7855: troejejagtens opgaver kan vaelges
    // #8828: "Angrib paa"-stederne pr. etape ({ [stage]: { fingerprint, places } }), kun naar loebet tager imod dem.
    longAttack7884: body.long_attack_7884 && typeof body.long_attack_7884 === "object" ? /** @type {Record<string, unknown>} */ (body.long_attack_7884) : null,
    // #7417: stederne, hvor motoren skifter opgave, pr. etape. Udeladt i et ældre svar; null = ingen steder at vælge.
    ...("choose_when_7417" in body ? { chooseWhen7417: body.choose_when_7417 && typeof body.choose_when_7417 === "object" ? /** @type {Record<string, unknown>} */ (body.choose_when_7417) : null } : {}),
    breakawayHold6912: body.breakaway_hold_6912 === true, // #6912: løbet kører med udbrudsreglerne
    helperIfCaptainDropped5574: body.helper_if_captain_dropped_5574 === true, // #5574: ordren "Hvis kaptajnen er sat" kan vælges
    // #7884: etaperne, hvor en rytter kan finde på at angribe selv, eller null, når løbet ikke har reglen.
    ownLateAttack7884: Array.isArray(body.own_late_attack_7884) ? /** @type {number[]} */ (body.own_late_attack_7884.filter(Number.isInteger)) : null,
    captainBunchSprint9895: body.captain_bunch_sprint_9895 === true, // #9895: kaptajnen kan køre om sejren i massespurten
  };
}

/**
 * #6462: rollernes standardordre for ÉN etape, som motoren koerer den. Toget er
 * kun standard paa en flad etape, naar serveren siger det for loebet
 * (`context.sprintTrainFlatOnly`: motorens revision, ogsaa foer foerste claim).
 * Ren funktion.
 */
export function defaultOrderForStage(context, profileType) {
  return trainDefaultForStage(context?.defaultOrder ?? null, { profileType, flatOnly: context?.sprintTrainFlatOnly === true });
}

/**
 * Ordren for ÉN etape, udledt af `fetchTeamOrders`-svaret. Har holdet ikke gemt
 * noget for etapen, ER rollernes standardordre svaret (T4 — passivitet straffes
 * aldrig). `profileType` er etapens profil (#6462: toget er kun standard paa en
 * flad etape). Ren funktion: intet netværk, testbar.
 */
export function orderForStage(context, stage, profileType = null) {
  const riderIds = (context?.riders ?? []).map((r) => r.rider_id);
  const stored = (context?.orders ?? []).find((o) => o.stage_number === stage) ?? null;
  // #7855: gaelder troejejagten ikke (laengere), viser og gemmer etaper der ikke er koert planen
  // uden jagt, praecis som motoren koerer den. En koert etape staar som den blev gemt.
  const huntSaved = stored && context?.jerseyHunt7855 !== true && stage > (context?.stagesCompleted ?? 0) ? orderWithoutJerseyHunt(stored) : stored;
  // #8828: samme regel for "Angrib paa": tager loebet ikke imod stederne, vises og gemmes planen uden dem.
  const attackSaved = huntSaved && !context?.longAttack7884 && stage > (context?.stagesCompleted ?? 0) ? orderWithoutAttack7884(huntSaved) : huntSaved;
  // #5574: samme regel for "Hvis kaptajnen er sat".
  const raceSaved = attackSaved && context?.helperIfCaptainDropped5574 !== true && stage > (context?.stagesCompleted ?? 0) ? orderWithoutOwnRace5574(attackSaved) : attackSaved;
  // #7884: samme regel for "Bliv i feltet".
  const saved = raceSaved && !context?.ownLateAttack7884 && stage > (context?.stagesCompleted ?? 0) ? orderWithoutStay7884(raceSaved) : raceSaved;
  const defaultOrder = defaultOrderForStage(context, profileType);
  // #6067: uden gemt ordre er ROLLENS standard svaret. defaultTeamOrder()'s
  // neutrale rytter-rækker (try_break:false) overskrev før rolledefaulten, så
  // en udbrudsjæger viste "ikke Forsøg udbrud", og et gem blev et eksplicit
  // fravalg (#5955: fravær af override og try_break=false er to ting).
  return mergeOrderWithRoster(
    saved ?? (defaultOrder ? { breakaway_stance: defaultOrder.breakaway_stance, riders: [] } : defaultTeamOrder(riderIds)),
    riderIds,
    defaultOrder,
  );
}

/** Kroppen for én etapes ordre: den samme, uanset om den gemmes alene eller sammen med rollerne (#9993). */
export function tacticsCardBody({ order, stagePlan = false }) {
  // #7003: med etapeplanen udledes de gamle felter af kaeden (planen vinder over intentionen).
  return tacticsOrderPayload7864(stagePlan ? withStagePlanFields(order) : order, stagePlan);
}

/** Gem ÉN etapes overlay. Kaster med serverens fejlkode, så kortet kan vise den. */
export async function saveTacticsCard({ raceId, stage, order, stagePlan = false }) {
  const headers = await authHeaders();
  if (!headers) throw new Error("not_authenticated");
  // TacticsCard.handleSave() fanger, rydder loading-tilstanden og viser
  // gem-fejlen ved knappen.
  const res = await apiFetch(`${API}/api/races/${raceId}/team-orders/${stage}`, { // catch-ok: TacticsCard.handleSave()
    method: "PUT",
    headers,
    body: JSON.stringify(tacticsCardBody({ order, stagePlan })),
  });
  if (!res.ok) { // #5242, se fetchTeamOrders()
    const body = res.data || {};
    throw new Error(body.error || `team_orders_save_failed_${res.status}`);
  }
  // #5574: lukkede reglen, mens siden var åben, gemte serveren resten og siger, hvem valget mangler for.
  const { omitted_if_captain_dropped: omitted, omitted_stay_in_bunch: stay } = /** @type {{ omitted_if_captain_dropped?: string[], omitted_stay_in_bunch?: string[] }} */ (res.data ?? {});
  return { ok: true, ownRaceOff: Array.isArray(omitted) && omitted.length > 0, stayOff: Array.isArray(stay) && stay.length > 0 }; // #7884
}
