// #6912 (test-hjaelper): ét stykke paa ti kilometer af en bjergetape, koert gennem breakawayHook, saa en
// proeve kan se praecis hvem der betaler, og hvem der flytter sig. Fire hold (A-D) med en kaptajn (1) i
// klassementets top og fire hjaelpere (2-5), og et udbrud paa fire mand fra andre hold. Uden andet er
// udbryderne langt efter, saa udbruddet er ufarligt. Syntetisk felt, ingen balance-tal.
import { breakawayHook } from "../mechanics/breakaway.ts";
import { chaseWithFollower8828 } from "../mechanics/followWheel8828.ts";
import { breakawayHold6912For, type HoldParts6912 } from "../mechanics/breakawayHold6912.ts";
import { makeHookCtx } from "./makeHookCtx.ts";
import { RACE_V4_TUNING } from "../tuning.ts";
import type { EngineState, Entrant, RaceGroup, RiderState, RouteV2, StageInput } from "../types.ts";

/** Den sidste stigning begynder her. */
export const STRETCH_FOOT_KM = 150;
const FIELD = ["A", "B", "C", "D"].flatMap((t) => [1, 2, 3, 4, 5].map((n) => `${t}${n}`));
const BREAKERS = ["E1", "F1", "G1", "H1"];
const isCaptain = (id: string) => FIELD.includes(id) && id.endsWith("1");

export type Stretch6912Options = {
  /** Udbruddets forspring til feltet, naar stykket begynder. */
  gap?: number;
  from?: number;
  /** Stykket er en stigning, men ikke den sidste. */
  climb?: boolean;
  /** De fire mand i udbruddet. Udeladt = fra fire andre hold end feltets. */
  breakers?: string[];
  /** Udbruddet er delt: de to sidste mand ligger saa mange sekunder efter de to forreste. */
  split?: number;
  /** Ryttere i en gruppe mellem udbruddet og feltet, og hvor langt den er efter udbruddet. Udeladt = midt imellem. */
  between?: string[];
  betweenGap?: number;
  /** Gruppen imellem er et senere angreb og ikke en gruppe, der er sat af fra udbruddet eller feltet. */
  betweenAttacks?: boolean;
  /** Ryttere i en gruppe bag feltet, og hvor langt den er efter feltet. Udeladt = to minutter. */
  late?: string[];
  lateGap?: number;
  /** Klassementet: sekunder efter foereren. Udeladt = kaptajnerne taet foran, alle andre 40 minutter efter. */
  deficits?: Record<string, number>;
  roles?: Record<string, Entrant["role"]>;
  climbing?: Record<string, number>;
  fresh?: Record<string, number>;
  /** Ryttere, manageren har sat til at spare sig. */
  save?: string[];
  /** Managerens eget valg pr. hold. Udeladt = intet valg. */
  stances?: Record<string, "chase" | "neutral" | "let_go">;
  /** Hold uden eget valg, der faar Jag af sig selv, som i dag. */
  automatic?: string[];
  /** Hold der allerede koerte forrest og jagede, da stykket begyndte. */
  chasing?: string[];
  /** En udbryder, der efter managerens ordre foelger et hjul (#8828). */
  follower?: string;
  oneDay?: boolean;
  parts?: Partial<HoldParts6912>;
  /** Kontakten er slukket: motoren faar ingen af reglerne. */
  off?: boolean;
};

export function stretch6912({ gap = 300, from = 60, climb = false, breakers = BREAKERS, split, between = [], betweenGap = gap / 2, betweenAttacks = false, late = [], lateGap = 120, deficits = {}, roles = {}, climbing = {}, fresh = {}, save = [], stances = {}, automatic = [], chasing = [], follower, oneDay = false, parts = {}, off = false }: Stretch6912Options = {}) {
  const groups = [
    { id: "breakaway-0", kind: "breakaway", origin: "breakaway", rider_ids: split === undefined ? breakers : breakers.slice(0, 2), gap_seconds: 0, cohesion: 1 },
    ...(split === undefined ? [] : [{ id: "breakaway-9", kind: "breakaway", origin: "breakaway", rider_ids: breakers.slice(2), gap_seconds: split, cohesion: 1 }]),
    ...(between.length > 0 ? [{ id: "between-0", kind: betweenAttacks ? "breakaway" : "chase", rider_ids: between, gap_seconds: betweenGap, cohesion: 1 }] : []),
    { id: "peloton-0", kind: "peloton", rider_ids: FIELD.filter((id) => !late.includes(id) && !between.includes(id)), gap_seconds: gap, cohesion: 1 },
    ...(late.length > 0 ? [{ id: "late-0", kind: "chase", rider_ids: late, gap_seconds: gap + lateGap, cohesion: 1 }] : []),
  ] as unknown as RaceGroup[];
  const entrants: Record<string, Entrant> = {}, riders: Record<string, RiderState> = {};
  for (const g of groups) for (const id of g.rider_ids) {
    const role = roles[id] ?? (isCaptain(id) ? "captain" : breakers.includes(id) ? "hunter" : "helper");
    entrants[id] = { rider_id: id, team_id: id[0], role, effort: save.includes(id) ? "save" : "normal", condition: 1, abilities: { climbing: climbing[id] ?? (isCaptain(id) ? 80 : 60), sprint: 40, flat: 60, tempo: 60, endurance: 60, time_trial: 60 } } as unknown as Entrant;
    riders[id] = { rider_id: id, group_id: g.id, cp: 0.5, wprimeMax: 0.4, wprime: 0.4, dayform: 0, seconds_over_cp: 0, work_norm: 0, incidents: 0, status: "racing", time_seconds: 0, team_cp_factor: fresh[id] ?? 1 } as unknown as RiderState;
  }
  const route = { distance_km: 170, profile_type: "mountain", finale_type: "long_climb", weather: { kind: "sun", wind_exposure: 0 }, waypoints: [], segments: [
    { kind: "flat", from_km: 0, to_km: 10 }, climb ? { kind: "climb", from_km: from, to_km: from + 10, gradient_pct: 6, category: "1" } : { kind: "flat", from_km: from, to_km: from + 10 }, { kind: "climb", from_km: STRETCH_FOOT_KM, to_km: 170, gradient_pct: 7.5, category: "HC" },
  ] } as unknown as RouteV2;
  const everyone = [...FIELD, ...breakers];
  const deficitOf = (id: string) => deficits[id] ?? (isCaptain(id) ? FIELD.filter(isCaptain).indexOf(id) * 20 : 2400 + everyone.indexOf(id));
  const standings = [...everyone].sort((a, b) => deficitOf(a) - deficitOf(b)).map((rider_id, i) => ({ rider_id, rank: i + 1, gap_seconds: deficitOf(rider_id) }));
  const orders = [
    ...Object.entries(stances).map(([team_id, breakaway_stance]) => ({ team_id, kind: "team_tactics", params: { breakaway_stance, own_stance_6912: true, riders: [] } })),
    ...automatic.map((team_id) => ({ team_id, kind: "team_tactics", params: { breakaway_stance: "chase", riders: [] } })),
  ];
  const gcContext = oneDay ? { status: "one_day" } : { status: "standings", stage_number: 6, leader_id: standings[0].rider_id, standings, threat_model: "s5", stages_remaining: 3 };
  const on = breakawayHold6912For({ rules_revision: "s5_profiles_v3", breakaway_hold_6912: true, route, gc_context: gcContext } as unknown as StageInput).breakawayHold6912!;
  const ctx = { ...makeHookCtx({ segment: route.segments[1], segmentIndex: 1, route, entrants, tuning: RACE_V4_TUNING, orders }), rulesRevision: "orders_gc_v1", ordersGcV3: true, s5ProfilesV1: true, s5ProfilesV2: true, s5ProfilesV3: true,
    ...(off ? {} : { breakawayHold6912: { ...on, ...parts } }), gcContext, sharedGroupTime: { entryGroups: groups, timeModelGeneration: 3 } } as unknown as Parameters<typeof breakawayHook>[1];
  const front_chases = Object.fromEntries(chasing.map((team) => [team, { group_id: "breakaway-0", from_km: from - 10, gap_before: gap, last_km: from, last_gap: gap, front_km: {} }]));
  const hook: typeof breakawayHook = follower ? (state, c) => chaseWithFollower8828(breakawayHook, state, c, follower) : breakawayHook;
  const result = hook({ km: from, groups, riders, virtual_gc: {}, ...(chasing.length > 0 ? { breakaway_hold_6912: { span: null, tired_team_ids: [], front_chases } } : {}) } as unknown as EngineState, ctx);
  const at = (id: string) => result.state.groups.find((g) => g.id === id)!.gap_seconds;
  return {
    field: FIELD,
    /** Udbruddets forspring til feltet efter stykket. */
    gap: at("peloton-0") - at("breakaway-0"),
    /** Det samme for den bageste del af et delt udbrud. */
    gapBack: split === undefined ? null : at("peloton-0") - at("breakaway-9"),
    /** Hvor langt gruppen bagved er efter feltet efter stykket. */
    behind: late.length > 0 ? at("late-0") - at("peloton-0") : null,
    /** Hvor stor en del af sine kraefter rytteren har brugt paa at koere forrest. */
    paid: (id: string) => (fresh[id] ?? 1) - (result.state.riders[id].team_cp_factor as number),
    workers: everyone.filter((id) => (result.state.riders[id].team_cp_factor as number) < (fresh[id] ?? 1)),
    events: result.events,
  };
}
