// #6912 (test-hjaelper): testportens frosne felt (ti hold af seks) koert som en SENERE etape af et
// etapeloeb, hvor kaptajnerne er klassementet, og alle andre er langt efter. Saa er et udbrud uden
// en kaptajn ufarligt, og holdreglen faar noget at virke paa. Med `oneDay` koeres samme etape som et
// endagsloeb. Holdenes ordrer gaar gennem produktions-adapteren. Syntetisk felt, faste seeds, ingen balance-tal.
import { simulateStageV4 } from "../index.ts";
import { RACE_V4_TUNING } from "../tuning.ts";
import { routeFromStageProfileRow } from "../adapters/routeAdapter.ts";
import { buildStageOrderPlan, type TeamOrderRow } from "../orders/teamOrdersAdapter.ts";
import { normalizeGcContext } from "../mechanics/gcThreat.ts";
import { frozenField, frozenStages } from "./oldRevisionDigests6199.ts";
import type { HoldEventParams6912, HoldParts6912 } from "../mechanics/breakawayHold6912.ts";
import type { LateCatchTuning } from "../mechanics/lateCatch6912.ts";
import type { StageInput, StageOutput } from "../types.ts";

/** Reglerne uden den, hvor et hold koerer forrest og jager (ownChase6912.ts), hverken paa Jag eller af sig selv. */
export const NO_FRONT_CHASE_6912: HoldParts6912 = Object.freeze({ hold: true, lastHelper: true, assess: true, ownChase: false });

const STAGE = 9;
const FIELD_6912 = frozenField();
export const TEAMS_6912 = [...new Set(FIELD_6912.map((r) => r.team_id as string))].sort();
const isCaptain = (role: string) => role === "captain" || role === "co_captain";
/** Klassementet: kaptajnerne foerst med faa sekunder imellem, resten langt efter. */
const RANKED = [...FIELD_6912].sort((a, b) => Number(isCaptain(b.role)) - Number(isCaptain(a.role)) || (a.rider_id < b.rider_id ? -1 : 1));
const CAPTAINS = RANKED.filter((r) => isCaptain(r.role)).length;

/**
 * Feltet hvor kun de foerste `breakers` frie ryttere koerer deres eget loeb (resten er hjaelpere). Et udbrud
 * dannes kun af dem, saa det bliver lille.
 */
function fieldWith(breakers: number | undefined): typeof FIELD_6912 {
  if (breakers === undefined) return FIELD_6912;
  let free = 0;
  return FIELD_6912.map((r) => (r.role === "free_role" && ++free > breakers ? { ...r, role: "helper" as const } : r));
}

export type HoldRunOptions = {
  seed: string; profileType?: "mountain" | "high_mountain" | "hilly" | "flat"; rows?: Array<Omit<TeamOrderRow, "stage_number">>; hold?: true | false | HoldParts6912; revision?: string;
  /** Etapens laengde. Udeladt = mindst 190 kilometer. */
  distanceKm?: number;
  /** Antal frie ryttere (se fieldWith). Udeladt = feltets egne. */
  breakers?: number;
  oneDay?: boolean;
  /** Ungdomsloeb. Udeladt = seniorloeb. */
  squad?: "u23" | "junior";
  /** Udbruddet holdes paa afstand og hentes sent (lateCatch6912.ts). Udeladt = uden. */
  late?: LateCatchTuning;
};

/** Runde proevetal, ikke spillets. */
export const LATE_TEST_6912: LateCatchTuning = Object.freeze({
  profiles: ["flat", "hilly", "mountain", "high_mountain"] as const, catchKm: 20, startSeconds: 120, secondsPerKm: 4, capSeconds: 400, easePerKm: 10, climbLoss: 0,
  dangerFloor: 60, dangerExtraKm: 10, roomShare: 1, minRoom: 30, controlPerKm: 8, orderTeamsFull: 2, orderCut: 0.5, orderFloor: 60, orderLoad: 0.5,
  floorPull: 10, forceSize: 5, forceSizeExp: 0.5, forceTeamMax: 1.5, forceBounds: [0.5, 2] as const, nearlyCaughtSeconds: 20, maxClosePerKm: 25,
  attackChase: { secondsPerKm: 10, climbShare: 0.5, fullForce: 2 },
});

export function holdStageInput6912({ seed, profileType = "mountain", rows = [], hold = true, revision = "s5_profiles_v3", distanceKm, breakers, oneDay = false, squad, late }: HoldRunOptions): StageInput {
  const row = frozenStages().find((r) => r.profile_type === profileType)!;
  const field = fieldWith(breakers);
  const route = routeFromStageProfileRow({ ...row, distance_km: distanceKm ?? Math.max(Number(row.distance_km), 190) } as Parameters<typeof routeFromStageProfileRow>[0]);
  const gc_context = normalizeGcContext(oneDay ? { status: "one_day" } : {
    status: "standings", stage_number: STAGE, leader_id: RANKED[0].rider_id, threat_model: "s5", stages_remaining: 8,
    standings: RANKED.map((r, i) => ({ rider_id: r.rider_id, rank: i + 1, gap_seconds: i < CAPTAINS ? i * 15 : 3600 + i * 30 })),
  });
  const plan = buildStageOrderPlan({
    rows: rows.map((r) => ({ ...r, stage_number: STAGE })),
    stageNumber: STAGE,
    roster: field.map((r) => ({ team_id: r.team_id as string, rider_id: r.rider_id, role: r.role, is_ai: false, abilities: r.abilities })),
    context: { route: { profile_type: route.profile_type, finale_type: route.finale_type ?? null }, race: { is_stage_race: !oneDay, later_stages: [] }, ...(oneDay ? { gc_context } : {}), rules_revision: revision, ...(hold ? { breakaway_hold_6912: true } : {}), ...(late ? { late_catch_6912: true } : {}) },
  } as Parameters<typeof buildStageOrderPlan>[0]);
  return { route, startlist: field, orders: plan.orders, seed, tuning: RACE_V4_TUNING, rules_revision: revision, gc_context, ...(hold ? { breakaway_hold_6912: hold } : {}), ...(squad ? { squad } : {}), ...(late ? { late_catch_6912: late } : {}) } as StageInput;
}

export function runHoldStage6912(options: HoldRunOptions): StageOutput {
  return simulateStageV4(holdStageInput6912(options));
}

export type HoldEvent6912 = { km: number; params: HoldEventParams6912 };
export function holdEvents6912(output: StageOutput): HoldEvent6912[] {
  return output.timeline.events.filter((e) => e.type === "breakaway_hold_6912") as unknown as HoldEvent6912[];
}
