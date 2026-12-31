// #8931: læser det, ungdomsgrupperne til en ny sæson bygger på, og regner det om til den sæson.
// Kun læsning. Kan bruges både FØR sæsonskiftet (så regnes oprykning og kontraktudløb frem) og
// EFTER (så er begge dele allerede sket i databasen).
import { copenhagenDateString } from "./copenhagenTime.js";
import { AI_JUNIOR_TARGET } from "./youthSeatPlan.js";
import { PENDING_RELEASES_TABLE } from "./riderReleaseDefer8153.js";
import { MIN_RACE_ENTRIES } from "./raceAutopick.js";
import { CLUB_RIDER_CAP, SQUAD_CAPS, squadForSeason } from "./squads.js";
import { readAll, type PagedQuery } from "./readAll.ts";
import { isYouthJoinOpen } from "./youthJoinFlag.ts";
import { YOUTH_GROUP_SIZE, isEligibleAiTeam, isEligibleManagerTeam } from "./youthPoolAssignment.js";
import { buildYouthSeasonPlan, strengthSpreadPct, youthStrengths } from "./youthSeasonGroups8931.ts";
import type { StandingRow, YouthPool, YouthSeasonPlan, YouthSquad, YouthTeam } from "./youthSeasonGroups8931.ts";

/** Ejer 16/12: "4 juniorgrupper og 5 U23". */
export const YOUTH_GROUP_COUNT_S7: Readonly<Record<YouthSquad, number>> = Object.freeze({ junior: 4, u23: 5 });
/**
 * Så mange raske ryttere fyldes et computerhold op til, hvis det skal bruges. Juniorer: én over
 * minimum. U23: kun minimum, så der kun laves ryttere, når der mangler startklare hold (ejer 22/12).
 */
export const AI_FILL_TARGET: Readonly<Record<YouthSquad, number>> = Object.freeze({ junior: AI_JUNIOR_TARGET, u23: MIN_RACE_ENTRIES });
export const YOUTH_PLAN_SQUADS: readonly YouthSquad[] = Object.freeze(["junior", "u23"]);

export interface TeamRow {
  id: string; is_ai: boolean | null; u23_league_division_id: number | null; junior_league_division_id: number | null;
  [key: string]: unknown;
}
export interface RiderRow {
  id: string; team_id: string; squad: string; birthdate: string | null; is_retired: boolean | null;
  pending_team_id: string | null; contract_end_season: number | null;
}
export interface YouthSeasonState {
  today: string;
  activeSeason: number;
  targetSeason: number;
  seasonNumberById: Map<string, number>;
  pools: YouthPool[];
  teams: TeamRow[];
  riders: RiderRow[];
  injuredIds: Set<string>;
  /** Ryttere, hvis udløb eller pension er afgjort, men som først forlader holdet, når deres løb slutter. */
  leavingIds: Set<string>;
  trainOnly: Set<string>;
  standings: StandingRow[];
  /** Kun til prognosen før skiftet: regn, som om managerne forlænger alle kontrakter, der udløber. */
  allExtended?: boolean;
}

const SEAT_COLUMN = { u23: "u23_league_division_id", junior: "junior_league_division_id" } as const;

/** Truppen rytteren kører for i målsæsonen, eller null, når han ikke er på holdet til den tid. */
function squadInSeason(rider: RiderRow, isAi: boolean, state: Pick<YouthSeasonState, "activeSeason" | "targetSeason" | "allExtended" | "leavingIds">): string | null {
  if (rider.is_retired === true || rider.pending_team_id !== null || state.leavingIds.has(rider.id)) return null;
  // Kontrakten skrives til sidst (youthSeasonRiders8931.ts). Uden den er rytteren kun halvt færdig efter
  // en opgivet kørsel, har måske ingen evner og kan ikke stille op.
  if (rider.contract_end_season === null) return null;
  if (state.activeSeason < state.targetSeason) {
    // Computerholdenes kontrakter forlænges ved skiftet (ai_contract_auto_renewal); managernes gør ikke.
    if (!isAi && !state.allExtended && rider.contract_end_season < state.targetSeason) return null;
  }
  const byAge = squadForSeason(rider.birthdate, state.targetSeason);
  if (rider.squad === "senior" || byAge === "senior") return "senior";
  return rider.squad === "junior" && byAge === "u23" ? "u23" : rider.squad;
}

/**
 * Holdene som planen ser dem. En skade koster ikke en manager pladsen (ejer 21/12), men et
 * computerhold skal kunne stille op med raske ryttere.
 */
export function youthTeamsForSeason(state: YouthSeasonState, squad: YouthSquad): YouthTeam[] {
  const activePools = new Set(state.pools.filter((p) => p.squad === squad).map((p) => p.id));
  const isAi = new Map(state.teams.map((t) => [t.id, t.is_ai === true]));
  const total = new Map<string, number>(), inSquad = new Map<string, number>(), healthy = new Map<string, number>();
  const juniors = new Map<string, number>(), healthyJuniors = new Map<string, number>();
  const add = (map: Map<string, number>, id: string) => map.set(id, (map.get(id) ?? 0) + 1);
  for (const rider of state.riders) {
    if (rider.is_retired !== true) add(total, rider.team_id);
    const next = squadInSeason(rider, isAi.get(rider.team_id) === true, state);
    if (next === "junior") {
      add(juniors, rider.team_id);
      if (!state.injuredIds.has(rider.id)) add(healthyJuniors, rider.team_id);
    }
    if (next !== squad) continue;
    add(inSquad, rider.team_id);
    if (!state.injuredIds.has(rider.id)) add(healthy, rider.team_id);
  }
  return state.teams.filter((t) => isEligibleManagerTeam(t) || isEligibleAiTeam(t)).map((t) => {
    const ai = t.is_ai === true, seat = t[SEAT_COLUMN[squad]];
    const clubRoom = CLUB_RIDER_CAP - (total.get(t.id) ?? 0);
    // Et hold kan få ryttere i begge trupper. Juniorerne regnes først, så klubloftet holder tilsammen.
    // Der sættes plads af til dem, planen højst kan give: en skadet junior fylder i klubben, men tæller
    // ikke med som startklar, så han bliver erstattet.
    const forJuniors = squad === "u23"
      ? Math.max(0, Math.min(clubRoom, SQUAD_CAPS.junior - (juniors.get(t.id) ?? 0), AI_FILL_TARGET.junior - (healthyJuniors.get(t.id) ?? 0)))
      : 0;
    const room = Math.min(SQUAD_CAPS[squad] - (inSquad.get(t.id) ?? 0), clubRoom - forJuniors);
    return {
      id: t.id, isAi: ai, poolId: seat !== null && activePools.has(seat) ? seat : null,
      trainOnly: state.trainOnly.has(`${t.id}|${squad}`),
      riders: (ai ? healthy : inSquad).get(t.id) ?? 0,
      fillable: ai ? Math.max(0, Math.min(room, AI_FILL_TARGET[squad])) : 0,
    };
  });
}

export interface GroupBefore { poolId: number; teams: number; starters: number; trainOnly: number; strength: number }

/** Planen for begge trupper og grupperne, som de står nu (samme måltal, så før og efter kan sammenlignes). */
export function planYouthSeason(state: YouthSeasonState): { plans: YouthSeasonPlan[]; before: Record<YouthSquad, { groups: GroupBefore[]; spreadPct: number }> } {
  const before = {} as Record<YouthSquad, { groups: GroupBefore[]; spreadPct: number }>;
  const plans = YOUTH_PLAN_SQUADS.map((squad) => {
    const teams = youthTeamsForSeason(state, squad);
    const strengths = youthStrengths({ rows: state.standings, seasonNumberById: state.seasonNumberById, squad, latestSeason: state.targetSeason - 1 });
    const groups = state.pools.filter((p) => p.squad === squad).sort((a, b) => a.index - b.index).map((p) => {
      const members = teams.filter((t) => t.poolId === p.id);
      return {
        poolId: p.id, teams: members.length, starters: members.filter((t) => t.riders >= MIN_RACE_ENTRIES).length,
        trainOnly: members.filter((t) => t.trainOnly && t.riders >= MIN_RACE_ENTRIES).length,
        strength: members.reduce((n, t) => n + (strengths.get(t.id) ?? 0), 0),
      };
    });
    const known = new Set(teams.map((t) => t.id)), activePools = new Set(groups.map((g) => g.poolId));
    const ineligibleSeats = state.teams.flatMap((t) => {
      const poolId = t[SEAT_COLUMN[squad]];
      return poolId !== null && activePools.has(poolId) && !known.has(t.id) ? [{ id: t.id, poolId }] : [];
    });
    before[squad] = { groups, spreadPct: strengthSpreadPct(groups) };
    return buildYouthSeasonPlan({
      squad, pools: state.pools, teams, ineligibleSeats, strengths, groupCount: YOUTH_GROUP_COUNT_S7[squad],
      groupSize: YOUTH_GROUP_SIZE, minStarters: MIN_RACE_ENTRIES, aiTarget: AI_FILL_TARGET[squad],
    });
  });
  return { plans, before };
}

type Reader = { from(table: string): unknown };
type Filterable = Omit<PagedQuery, "in"> & {
  select(columns: string): Filterable;
  eq(column: string, value: unknown): Filterable;
  in(column: string, values: readonly unknown[]): Filterable;
  gte(column: string, value: unknown): Filterable;
  is(column: string, value: null): Filterable;
  not(column: string, operator: string, value: null): Filterable;
};

/**
 * Skal køen til "Deltag" med i planen? Til sæson 7 kun, hvis kontakten er tændt: slukket har ingen kunnet
 * tilmelde sig, og omlægningen må ikke afhænge af en tabel, der kan mangle. Fra sæson 8 altid: kontakten er
 * slukket UNDER omlægningen (runbooken), og de hold, der venter, må ikke blive glemt.
 */
const FIRST_SEASON_WITH_QUEUE = 8;

/** Al læsning. */
export async function loadYouthSeasonState({ supabase, targetSeason, now = new Date() }: {
  supabase: Reader; targetSeason: number; now?: Date;
}): Promise<YouthSeasonState> {
  const today: string = copenhagenDateString(now);
  const from = (table: string, columns: string) => (supabase.from(table) as Filterable).select(columns);
  // Et hold kan have valgt "Train only" for begge trupper, så holdet er kun en entydig nøgle pr. trup.
  const optOutsFor = (squad: YouthSquad) => readAll<{ team_id: string; squad: string; created_at: string | null }>(
    () => from("team_youth_race_opt_outs", "team_id, squad, created_at").eq("squad", squad), { key: "team_id" });
  const withQueue = targetSeason >= FIRST_SEASON_WITH_QUEUE || await isYouthJoinOpen(supabase, { engineWrite: true });
  const [seasons, pools, teams, riders, injured, leaving, standings, signUps, ...optOuts] = await Promise.all([
    readAll<{ id: string; number: number; status: string }>(() => from("seasons", "id, number, status")),
    readAll<{ id: number; pool_index: number; squad: YouthSquad }>(() => from("league_divisions", "id, squad, pool_index, retired_at").in("squad", YOUTH_PLAN_SQUADS).is("retired_at", null)),
    readAll<TeamRow>(() => from("teams", "id, is_ai, is_bank, is_frozen, is_test_account, parked_at, retired_at, pending_removal_at, u23_league_division_id, junior_league_division_id")),
    readAll<RiderRow>(() => from("riders", "id, team_id, squad, birthdate, is_retired, pending_team_id, contract_end_season").not("team_id", "is", null)),
    readAll<{ rider_id: string }>(() => from("rider_condition", "rider_id").gte("injured_until", today), { key: "rider_id" }),
    readAll<{ id: string; rider_id: string }>(() => from(PENDING_RELEASES_TABLE, "id, rider_id").eq("status", "pending")),
    readAll<StandingRow>(() => from("youth_season_standings", "id, team_id, squad, season_id, total_points, races")),
    withQueue ? readAll<{ id: string; team_id: string; squad: string; train_only_since: string | null }>(() => from("youth_seat_requests", "id, team_id, squad, train_only_since").eq("status", "waiting")) : [],
    ...YOUTH_PLAN_SQUADS.map(optOutsFor),
  ]);
  const active = seasons.filter((s) => s.status === "active");
  if (active.length !== 1) throw new Error(`Forventede præcis én aktiv sæson, fandt ${active.length}`);
  const activeSeason = Number(active[0].number);
  if (activeSeason !== targetSeason && activeSeason !== targetSeason - 1) {
    throw new Error(`Sæson ${activeSeason} er aktiv; grupper til sæson ${targetSeason} kan kun planlægges lige før eller efter skiftet`);
  }
  // Har manageren trykket "Deltag", vil holdet køre løb, selv om truppen endnu står på "Train only" (ejer 23/12).
  // Er "Train only" valgt efter tilmeldingen, er det et nej, som i settle_youth_seat.
  const signedUp = new Map(signUps.map((r) => [`${r.team_id}|${r.squad}`, r.train_only_since ?? null]));
  const laterYes = (o: { team_id: string; squad: string; created_at: string | null }) => {
    const key = `${o.team_id}|${o.squad}`;
    return signedUp.has(key) && signedUp.get(key) === (o.created_at ?? null);
  };
  return {
    today, activeSeason, targetSeason, teams, riders, standings,
    seasonNumberById: new Map(seasons.map((s) => [s.id, Number(s.number)])),
    pools: pools.map((p) => ({ id: p.id, index: p.pool_index, squad: p.squad })),
    injuredIds: new Set(injured.map((r) => r.rider_id)),
    leavingIds: new Set(leaving.map((r) => r.rider_id)),
    trainOnly: new Set(optOuts.flat().filter((o) => !laterYes(o)).map((o) => `${o.team_id}|${o.squad}`)),
  };
}
