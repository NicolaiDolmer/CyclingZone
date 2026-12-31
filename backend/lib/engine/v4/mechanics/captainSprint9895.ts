// backend/lib/engine/v4/mechanics/captainSprint9895.ts
// #9895 (KUN s5_profiles_v3 + kontakten captain_bunch_sprint_9895, SLUKKET): kaptajnen koerer om
// sejren, naar etapen passer ham.
//
// #2757 lader enhver klassementskaptajn rulle i maal i et etapeloebs flade massespurt. Det gjorde
// ogsaa kaptajner, der er blandt feltets hurtigste, og det overhoerte spillerens egen ordre for de
// sidste kilometer. Med kontakten afgoeres det i denne raekkefoelge (ejer 25/12):
//   1. Spillerens ordre for de sidste kilometer: koer for resultatet, angreb eller fuld indsats =
//      han spurter; rul i maal, spar eller grupetto = han ruller.
//   2. Sidder holdets Sprinter i samme spurt, er det Sprinterens dag: kaptajnen ruller.
//   3. Er spurt kaptajnens staerkeste side (hasSprinterProfile), spurter han.
//   4. Er han blandt de hurtigste til dagens finale og ikke blandt loebets klassementsfavoritter,
//      spurter han.
//   5. Ellers ruller han sikkert i maal paa feltets tid, som i dag (pointsJersey2757.ts).
//
// Reglen svarer kun paa HVEM der ruller. Spurtens score, indrulningens placering og alle
// lodtraekninger er uroerte, og et endagsloeb laeser den aldrig (gcCaptainRollInApplies).
//
// REN: ingen IO, ingen rng, intet input muteres.

import type { Entrant, GcContext, StageInput, TeamOrder } from "../types.ts";
import type { StagePlanTask } from "../../../stagePlan.ts";
import { compareIds } from "../../../compareIds.ts";
import { isS5ProfilesV3OrLater } from "../../../raceEngineRulesRevision.ts";
import { projectedGcFavourites } from "./gcBreakawayLeash7258.ts";
import { isSyntheticFirstStage, raceGcAbilityModel } from "./gcThreat.ts";
import { hasSprinterProfile } from "./leadout.ts";

/** Private arbejdsvalg (AGENTS regel 17): aendres kun med en ny maaling. */
export const CAPTAIN_SPRINT_9895_TUNING = Object.freeze({ finaleTopN: 5, gcFavouriteTopN: 5 });

/** Spillerens gemte indsats som en mening om spurten (kun ryttere uden etapeplan). */
export const CAPTAIN_FINISH_9895_ORDER_KIND = "captain_finish_9895";
export type CaptainFinish9895 = "sprint" | "roll";

export function captainBunchSprint9895On(input: Pick<StageInput, "rules_revision" | "captain_bunch_sprint_9895">): boolean {
  return input.captain_bunch_sprint_9895 === true && isS5ProfilesV3OrLater(input.rules_revision);
}

/** Trin 1 med etapeplan: opgaven ved maalstregen. null = opgaven siger intet om spurten. */
export function captainFinishFromTask9895(task: StagePlanTask | undefined): CaptainFinish9895 | null {
  if (task === "ride_for_result" || task === "attack") return "sprint";
  return task === "ride_in" || task === "grupetto" ? "roll" : null;
}

/** Trin 1 uden etapeplan: den gemte indsats. */
export function captainFinishFromEffort9895(effort: unknown): CaptainFinish9895 | null {
  if (effort === "all_out") return "sprint";
  return effort === "save" || effort === "grupetto" ? "roll" : null;
}

/**
 * Ordre-adapterens side: kun spillerens egen gemte raekke. Rollens eller et computerholds
 * standardindsats er ikke en ordre. Har rytteren en etapeplan, taeller planen, og indsatsen ved
 * siden af er kun afledt af den.
 */
export function captainFinishOrderFromRow9895(teamId: string, row: { riders?: unknown } | undefined): TeamOrder | null {
  if (!Array.isArray(row?.riders)) return null;
  const riders: Array<{ rider_id: string; finish: CaptainFinish9895 }> = [];
  for (const raw of row.riders) {
    if (!raw || typeof raw !== "object") continue;
    const { rider_id, effort, plan } = raw as Record<string, unknown>;
    const finish = captainFinishFromEffort9895(effort);
    if (typeof rider_id === "string" && !Array.isArray(plan) && finish) riders.push({ rider_id, finish });
  }
  return riders.length ? { team_id: teamId, kind: CAPTAIN_FINISH_9895_ORDER_KIND, params: { riders } } : null;
}

function savedFinishes(orders: readonly TeamOrder[], entrants: Readonly<Record<string, Entrant>>): Map<string, CaptainFinish9895> {
  const out = new Map<string, CaptainFinish9895>();
  for (const order of orders) {
    const riders = order.kind === CAPTAIN_FINISH_9895_ORDER_KIND ? order.params?.["riders"] : null;
    if (!Array.isArray(riders)) continue;
    for (const { rider_id, finish } of riders as Array<{ rider_id: string; finish: CaptainFinish9895 }>) {
      // Kun holdets egne ryttere: en ordre kan aldrig styre et andet holds kaptajn.
      if (String(entrants[rider_id]?.team_id ?? "") === String(order.team_id)) out.set(rider_id, finish);
    }
  }
  return out;
}

/**
 * Dommen for etapens finale: spurter kaptajnen `riderId` i maalpuljen `poolIds`? Samme dom bruges
 * for feltets spurt om sejren og for feltet bag et overlevende udbrud.
 */
export function captainSprintJudge9895(args: {
  tasks: Readonly<Record<string, StagePlanTask>>;
  orders: readonly TeamOrder[];
  entrants: Readonly<Record<string, Entrant>>;
  gc: GcContext | null | undefined;
  /** Alle der er med i dagens finale, og deres rene evne til den. */
  finaleIds: readonly string[];
  finaleAbilityOf: (riderId: string) => number;
}): (riderId: string, poolIds: readonly string[]) => boolean {
  const { tasks, orders, entrants, gc, finaleIds, finaleAbilityOf } = args;
  const saved = savedFinishes(orders, entrants);
  let fastest: Set<string> | undefined;
  let favourites: Set<string> | undefined;
  const isFast = (id: string) => (fastest ??= new Set([...finaleIds]
    .sort((a, b) => finaleAbilityOf(b) - finaleAbilityOf(a) || compareIds(a, b))
    .slice(0, CAPTAIN_SPRINT_9895_TUNING.finaleTopN))).has(id);
  // Kan favoritterne ikke fremskrives (intet klassement at regne paa), ruller han som i dag.
  const isGcFavourite = (id: string) => {
    favourites ??= projectedGcFavourites({
      gc, entrants, racingRiderIds: new Set(finaleIds), abilityOf: raceGcAbilityModel(gc),
      topN: CAPTAIN_SPRINT_9895_TUNING.gcFavouriteTopN, syntheticFirstStage: !!gc && isSyntheticFirstStage(gc),
    });
    return favourites.size === 0 || favourites.has(id);
  };
  return (riderId, poolIds) => {
    const order = riderId in tasks ? captainFinishFromTask9895(tasks[riderId]) : saved.get(riderId) ?? null;
    if (order) return order === "sprint";
    const captain = entrants[riderId];
    if (!captain) return false;
    if (captain.team_id != null && poolIds.some((id) => entrants[id]?.role === "sprint_captain" && entrants[id].team_id === captain.team_id)) return false;
    if (hasSprinterProfile(captain.abilities)) return true;
    return isFast(riderId) && !isGcFavourite(riderId);
  };
}
