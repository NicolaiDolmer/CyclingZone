// #8931 "Deltag": et managerhold uden ungdomsplads får en plads fra et computerhold.
//
// Databasen (2026-12-24-8931-youth-seat-requests.sql) afgør alt, der skal være rigtigt, når flere
// trykker på samme tid: hvem der er først, hvem der viger, og at et løb i gang aldrig røres.
// Her bor det, databasen ikke skal kende: reglernes tal, computerholdenes rækkefølge, køens
// gennemløb og svaret til siden. Reglerne står i docs/YOUTH_RULES.md §2.3.
import { MIN_RACE_ENTRIES } from "./raceAutopick.js";
import { readAll, readAllIn } from "./readAll.ts";
import { isEligibleRider, isWithinRaceAgeLimit, raceAgeBirthdateFloor } from "./riderEligibility.js";
import { copenhagenDateString } from "./copenhagenTime.js";
import { hasScheduledStartPassed } from "./raceStartLock.js";
import { academyPlacementSquad } from "./squads.js";
import { youthSeatColumn } from "./youthSeatPlan.js";
import { groupLetter, YOUTH_GROUP_SIZE, YOUTH_POOL_SQUADS } from "./youthPoolAssignment.js";
import { youthStrengths, type StandingRow, type YouthSquad } from "./youthSeasonGroups8931.ts";
import { isTeamSquadTrainOnly, loadOptedOutKeys, optOutKey } from "./youthRaceOptOut.ts";
import { isYouthJoinOpen } from "./youthJoinFlag.ts";
import { notifyYouthSeat } from "./youthSeatNotice.ts";
import { repairSeatStandings, showSeatInStandings } from "./youthSeatStanding.ts";
import { captureException } from "./sentry.js";

// Samme løse kontrakt som youthRaceOptOut.ts: kun den del af supabase-js, modulet bruger.
type Supabase = { from: (table: string) => any; rpc: (name: string, args: Record<string, unknown>) => any };
export interface SeatRules { groupSize: number }
const RULES: SeatRules = { groupSize: YOUTH_GROUP_SIZE };

export interface SeatAnswer {
  /** withdrawn: fortrudt, eller "Kun træning" valgt, mens holdet ventede. */
  status: "accepted" | "waiting" | "closed" | "withdrawn" | "none";
  /** null: holdet venter i truppens fælles kø på den næste ledige plads, uanset gruppe. */
  groupId?: number | null; replacedAiTeamId?: string | null; already?: boolean; reason?: string;
}
type Skipped = { status: "skipped"; reason: string; missing?: number; already?: undefined };
interface Season { id: string; number: number; status: string }

async function one<T>(query: PromiseLike<{ data: T | null; error: { message?: string } | null }>, what: string): Promise<T | null> {
  const { data, error } = await query;
  if (error) throw new Error(`${what}: ${error.message ?? error}`);
  return data ?? null;
}
const call = async <T>(supabase: Supabase, name: string, args: Record<string, unknown>) => (await one<T>(supabase.rpc(name, args), name)) as T;

const loadSeasons = async (supabase: Supabase) =>
  (await readAll(() => supabase.from("seasons").select("id, number, status"))) as unknown as Season[];
const activeSeason = (seasons: readonly Season[]) =>
  seasons.filter((s) => s.status === "active").sort((a, b) => b.number - a.number)[0] ?? null;
/** Mellem to sæsoner gælder den nyeste, til den næste er i gang (samme valg som request_youth_seat). */
const seatSeason = (seasons: readonly Season[]) => activeSeason(seasons) ?? [...seasons].sort((a, b) => b.number - a.number)[0] ?? null;
/** Reglens tal, som databasen skal kende for at afgøre, om et hold kan få en plads nu. */
const readyRules = (squad: YouthSquad, season: Season) => ({
  p_min_starters: MIN_RACE_ENTRIES, p_birthdate_floor: raceAgeBirthdateFloor({ squad, seasonNumber: season.number }),
});

/**
 * Computerholdene i den rækkefølge, de skal vige: færrest point i sæsonen, så svageste resultater
 * før den, og hold, der aldrig har kørt, før hold med 0. Databasen tager det første, der er frit.
 */
export async function loadAiLeaveOrder(supabase: Supabase, squad: YouthSquad, seasons?: readonly Season[]): Promise<string[]> {
  const column = youthSeatColumn(squad);
  const all = seasons ?? await loadSeasons(supabase);
  const season = activeSeason(all);
  const [teams, rows] = await Promise.all([
    readAll(() => supabase.from("teams").select("id").eq("is_ai", true).not(column, "is", null)),
    readAll(() => supabase.from("youth_season_standings").select("id, team_id, squad, season_id, total_points, races").eq("squad", squad)),
  ]);
  const standings = rows as unknown as StandingRow[];
  const strengths = youthStrengths({
    rows: standings, squad, latestSeason: season?.number ?? 0, seasonNumberById: new Map(all.map((s) => [s.id, s.number])),
  });
  const points = new Map(standings.filter((r) => r.season_id === season?.id).map((r) => [r.team_id, Number(r.total_points ?? 0)]));
  const strength = (id: string) => strengths.get(id) ?? -1;
  return teams.map((t) => String(t.id)).sort((a, b) =>
    (points.get(a) ?? 0) - (points.get(b) ?? 0) || strength(a) - strength(b) || (a < b ? 1 : -1));
}

type Capture = (err: unknown, context?: unknown) => void;
interface SeatCall { teamId: string; squad: YouthSquad; now: Date; rules?: SeatRules; captureExceptionFn?: Capture }

/** Pladsen er givet og gemt. En fejl i stillingen må ikke koste den; næste ungdomsløb regner stillingen ud igen. */
async function putInStandings(supabase: Supabase, answer: SeatAnswer, { teamId, squad, seasonId, captureExceptionFn }: {
  teamId: string; squad: YouthSquad; seasonId: string; captureExceptionFn: Capture;
}) {
  if (answer.status !== "accepted" || answer.groupId == null) return;
  await showSeatInStandings(supabase, { teamId, squad, seasonId, groupId: answer.groupId, replacedAiTeamId: answer.replacedAiTeamId })
    .catch((err) => captureExceptionFn(err, { tags: { lib: "youth-seat-standing" }, extra: { teamId, squad } }));
}

/** Tryk på "Deltag". Tilmeldingen står, til holdet får en plads eller fortryder. Et ekstra tryk giver samme svar. */
export const requestYouthSeat = (supabase: Supabase, seat: SeatCall): Promise<SeatAnswer> => askForSeat<SeatAnswer>(supabase, "request_youth_seat", seat);

async function askForSeat<T extends SeatAnswer | Skipped>(supabase: Supabase, name: string,
  { teamId, squad, now, rules = RULES, captureExceptionFn = captureException }: SeatCall): Promise<T | SeatAnswer> {
  const seasons = await loadSeasons(supabase);
  const season = seatSeason(seasons);
  if (!season) return { status: "closed", reason: "no_season" };
  const answer = await call<T>(supabase, name, {
    p_team_id: teamId, p_squad: squad, p_now: now.toISOString(), ...readyRules(squad, season), p_group_size: rules.groupSize,
    p_ai_order: await loadAiLeaveOrder(supabase, squad, seasons),
  });
  if (answer.status !== "skipped") await putInStandings(supabase, answer, { teamId, squad, seasonId: season.id, captureExceptionFn });
  return answer;
}

/** Fortryd en tilmelding, der venter. Er pladsen lige givet, siger svaret det. */
export async function withdrawYouthSeat(supabase: Supabase, { teamId, squad, now }: SeatCall): Promise<SeatAnswer> {
  return call<SeatAnswer>(supabase, "withdraw_youth_seat", { p_team_id: teamId, p_squad: squad, p_now: now.toISOString() });
}

/** Står holdet i køen? Et nyt hold kan komme i den uden selv at have trykket. */
export async function hasWaitingSeat(supabase: Supabase, { teamId, squad }: { teamId: string; squad: YouthSquad }): Promise<boolean> {
  const rows = await one<{ id: string }[]>(supabase.from("youth_seat_requests").select("id")
    .eq("team_id", teamId).eq("squad", squad).eq("status", "waiting").limit(1), "youth_seat_requests");
  return (rows?.length ?? 0) > 0;
}

/** Hold, databasen ikke tilmelder (samme regel som request_youth_seat). De skal ikke se en knap. */
const TEAM_STATE = "is_ai, is_bank, is_frozen, is_test_account, parked_at, retired_at";
const isActiveTeam = (t: Record<string, unknown>) => t.is_ai !== true && t.is_bank !== true && t.is_frozen !== true
  && t.is_test_account !== true && t.parked_at == null && t.retired_at == null;

/**
 * Køen: prøv hver ventende tilmelding igen, ældste først. Én transaktion pr. tilmelding, så en fejl
 * på ét hold hverken stopper eller ruller de andre tilbage. Kørt to gange giver det samme. Uret læses
 * for hver tilmelding: et løb kan begynde, mens køen gennemløbes.
 */
export async function runYouthSeatQueue({ supabase, clock = () => new Date(), rules = RULES, captureExceptionFn = () => {}, notify }: {
  supabase: Supabase; clock?: () => Date; rules?: SeatRules; captureExceptionFn?: Capture;
  notify?: (payload: any) => Promise<unknown>;
}) {
  if (!(await isYouthJoinOpen(supabase, { engineWrite: true }))) return { skipped: "flag_off" as const };
  const rows = (await readAll(() => supabase.from("youth_seat_requests").select("id, team_id, squad, created_at").eq("status", "waiting"))) as
    unknown as { id: string; team_id: string; squad: YouthSquad; created_at: string }[];
  const queue = rows.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || (a.id < b.id ? -1 : 1));
  const accepted: { teamId: string; squad: YouthSquad; groupId: number | null | undefined }[] = [];
  let closed = 0, failed = 0;
  const orders = new Map<YouthSquad, string[]>();
  const seasons = await loadSeasons(supabase);
  const season = seatSeason(seasons);
  if (!season) return { waiting: queue.length, accepted, closed: 0, failed: 0 };
  // Pladsen er givet og gemt. En fejl i beskeden må hverken tælle som en fejl i køen eller stoppe den.
  const tell = (teamId: string, squad: YouthSquad) => tellSeatedTeam(supabase, { teamId, squad, now: clock(), notify })
    .catch((err) => captureExceptionFn(err, { tags: { cron: "youth-seat-queue" }, extra: { teamId, squad } }));
  // Også når ingen venter: et løb kan være regnet ud, mens den sidste plads blev givet.
  await repairSeatStandings(supabase, { seasonId: season.id })
    .catch((err) => captureExceptionFn(err, { tags: { cron: "youth-seat-queue", lib: "youth-seat-standing" } }));
  for (const row of queue) {
    try {
      if (!orders.has(row.squad)) orders.set(row.squad, await loadAiLeaveOrder(supabase, row.squad, seasons));
      const answer = await call<SeatAnswer>(supabase, "settle_youth_seat", {
        p_request_id: row.id, p_now: clock().toISOString(), p_group_size: rules.groupSize, p_ai_order: orders.get(row.squad), ...readyRules(row.squad, season),
      });
      if (answer.status === "accepted") {
        accepted.push({ teamId: row.team_id, squad: row.squad, groupId: answer.groupId });
        await putInStandings(supabase, answer, { teamId: row.team_id, squad: row.squad, seasonId: season.id, captureExceptionFn });
        await tell(row.team_id, row.squad);
      }
      if (answer.status === "closed") closed += 1;
    } catch (err) {
      failed += 1;
      captureExceptionFn(err, { tags: { cron: "youth-seat-queue" }, extra: { requestId: row.id } });
    }
  }
  // Efter køen, så de, der selv har ventet, er først. Først når Deltag er tændt for alle: ellers fik hold
  // en plads via en side, de ikke kan se.
  if (await isYouthJoinOpen(supabase)) {
    try {
      for (const { teamId, squad } of await loadReadyTeamsWithoutSeat(supabase, season)) {
        try {
          const answer = await joinSquadIfReady(supabase, { teamId, squad, now: clock(), rules, season, captureExceptionFn });
          if (answer.status !== "accepted" || answer.already) continue;
          accepted.push({ teamId, squad, groupId: answer.groupId });
          await tell(teamId, squad);
        } catch (err) {
          failed += 1;
          captureExceptionFn(err, { tags: { cron: "youth-seat-queue" }, extra: { teamId, squad } });
        }
      }
    } catch (err) {
      failed += 1;
      captureExceptionFn(err, { tags: { cron: "youth-seat-queue" } });
    }
  }
  return { waiting: queue.length, accepted, closed, failed };
}

/**
 * Managerhold, der mistede pladsen, da sæsonens grupper blev lagt, og nu har ryttere nok (ejer 25/12).
 * "Kun træning" er et nej. Har holdet haft en tilmelding i sæsonen, bestemmer manageren selv, så et hold,
 * der har fortrudt, ikke tilmeldes igen.
 */
async function loadReadyTeamsWithoutSeat(supabase: Supabase, season: Season): Promise<{ teamId: string; squad: YouthSquad }[]> {
  if (season.status !== "active") return [];
  const runs = await readAll<{ moves: { squad: YouthSquad; teamId: string; to: number | null }[] | null }>(() => supabase
    .from("youth_season_runs").select("id, moves:plan->moves").eq("season_id", season.id).eq("status", "applied"));
  const lost = runs.flatMap((r) => r.moves ?? []).filter((m) => m.to == null);
  if (lost.length === 0) return [];
  const [teams, asked, trainOnly] = await Promise.all([
    readAllIn<Record<string, unknown>>(lost.map((m) => m.teamId), "id", () => supabase.from("teams").select(`id, u23_league_division_id, junior_league_division_id, ${TEAM_STATE}`)),
    readAll<{ team_id: string; squad: YouthSquad }>(() => supabase.from("youth_seat_requests").select("id, team_id, squad").eq("season_id", season.id)),
    loadOptedOutKeys(supabase),
  ]);
  const teamById = new Map(teams.map((t) => [String(t.id), t]));
  const hasAsked = new Set(asked.map((r) => optOutKey(r.team_id, r.squad)));
  // Computerhold står også i planen; de falder fra her, før ryttere læses.
  const open = lost.filter(({ teamId, squad }) => {
    const team = teamById.get(teamId), key = optOutKey(teamId, squad);
    return team != null && isActiveTeam(team) && team[youthSeatColumn(squad)] == null && !hasAsked.has(key) && !trainOnly.has(key);
  });
  const riders = await readAllIn<RiderRow>(open.map((m) => m.teamId), "team_id",
    () => supabase.from("riders").select(RIDER_COLUMNS).in("squad", [...YOUTH_POOL_SQUADS]));
  const ready = new Map<string, number>();
  for (const r of riders) {
    if (!countsForSeat(r, { squad: r.squad as YouthSquad, seasonNumber: season.number })) continue;
    const key = optOutKey(r.team_id, r.squad);
    ready.set(key, (ready.get(key) ?? 0) + 1);
  }
  return open.filter(({ teamId, squad }) => (ready.get(optOutKey(teamId, squad)) ?? 0) >= MIN_RACE_ENTRIES).map(({ teamId, squad }) => ({ teamId, squad }));
}

/** Tilmeld et hold, der ikke selv har trykket: aldrig en trup på "Kun træning" eller en, der mangler ryttere. */
async function joinSquadIfReady(supabase: Supabase, { season, ...seat }: SeatCall & { season: Season | null }): Promise<
  SeatAnswer | Skipped> {
  const { teamId, squad } = seat;
  if (await isTeamSquadTrainOnly(supabase, { teamId, squad })) return { status: "skipped", reason: "train_only" };
  // Et hold, der mangler ryttere, tilmeldes kun, når manageren selv beder om det.
  const missing = season ? MIN_RACE_ENTRIES - (await loadRiders(supabase, { teamId, squad, seasonNumber: season.number })).ids.length : 0;
  if (missing > 0) return { status: "skipped", reason: "not_startable", missing };
  // Databasen ser efter "Kun træning" og en fortrydelse igen under låsen: de kan være gemt siden kontrollen ovenfor.
  return askForSeat<SeatAnswer | Skipped>(supabase, "auto_request_youth_seat", seat);
}

/** Indbakkebeskeden, når ventetiden er slut: gruppen og det næste løb i den. */
async function tellSeatedTeam(supabase: Supabase, { teamId, squad, now, notify }: SeatCall & { notify?: (payload: any) => Promise<unknown> }) {
  const { group, nextRaces } = await loadYouthSeat(supabase, { teamId, squad, now });
  const race = nextRaces[0];
  await notifyYouthSeat({
    supabase, teamId, squad, now, group: group?.letter ?? group?.name ?? "",
    race: race ? { name: race.name, date: copenhagenDateString(new Date(race.startsAt)) } : null, ...(notify ? { notify } : {}),
  });
}

/** Nye hold og comebacks: samme regler og samme kø som "Deltag". En trup på "Train only" lades i fred. */
export async function joinYouthGroupsForTeam({ supabase, team, now, rules = RULES }: {
  supabase: Supabase; team: { id: string } & Record<string, unknown>; now: Date; rules?: SeatRules;
}) {
  const assigned: Record<string, Record<string, unknown>> = {};
  const season = seatSeason(await loadSeasons(supabase));
  for (const squad of YOUTH_POOL_SQUADS as readonly YouthSquad[]) {
    if (team[youthSeatColumn(squad)] != null) { assigned[squad] = { skipped: "already_assigned" }; continue; }
    const a = await joinSquadIfReady(supabase, { teamId: team.id, squad, now, rules, season });
    assigned[squad] = a.status === "skipped" ? { skipped: a.reason, ...(a.missing ? { missing: a.missing } : {}) }
      : a.status === "accepted" ? { leagueDivisionId: a.groupId, evictedAiTeamId: a.replacedAiTeamId ?? null }
      : a.status === "waiting" ? { waiting: true, leagueDivisionId: a.groupId ?? null }
      : { skipped: a.reason ?? a.status };
  }
  return { assigned };
}

type RiderRow = { id: string; firstname: string | null; lastname: string | null; birthdate: string | null; squad: string;
  team_id: string; is_retired: boolean | null; pending_team_id: string | null };

const RIDER_COLUMNS = "id, firstname, lastname, birthdate, squad, team_id, is_retired, pending_team_id";

/** Tæller rytteren med til en plads? Skadede gør (ejer 23/12); samme regel som youth_squad_startable. */
const countsForSeat = (r: RiderRow, on: { squad: YouthSquad; seasonNumber: number }) =>
  r.is_retired !== true && r.pending_team_id == null && isEligibleRider(r, on);

/** Truppens ryttere, der tæller med til "Deltag". */
async function loadRiders(supabase: Supabase, { teamId, squad, seasonNumber }: { teamId: string; squad: YouthSquad; seasonNumber: number }) {
  const riders = (await readAll(() => supabase.from("riders")
    .select(RIDER_COLUMNS)
    .eq("team_id", teamId).eq("squad", squad))) as unknown as RiderRow[];
  const active = riders.filter((r) => r.is_retired !== true);
  const out = active.filter((r) => !countsForSeat(r, { squad, seasonNumber }));
  return {
    ids: active.filter((r) => !out.includes(r)).map((r) => r.id),
    unavailable: out.map((r) => ({
      id: r.id, name: [r.firstname, r.lastname].filter(Boolean).join(" "), reason: r.pending_team_id != null ? "leaving" as const : "too_old" as const,
    })).sort((a, b) => a.name.localeCompare(b.name, "en") || (a.id < b.id ? -1 : 1)),
  };
}

/** Vejene til flere ryttere: egne ryttere på andre trupper og tilbud i akademiet, der er unge nok til truppens løb. */
async function loadWaysToFind(supabase: Supabase, { teamId, squad, seasonNumber }: { teamId: string; squad: YouthSquad; seasonNumber: number }) {
  const [own, offers] = await Promise.all([
    readAll(() => supabase.from("riders").select(RIDER_COLUMNS).eq("team_id", teamId)),
    readAll(() => supabase.from("academy_intake").select("id, rider_id").eq("team_id", teamId).eq("status", "offered")),
  ]);
  const offered = await readAllIn(offers.map((o) => String(o.rider_id)), "id", () => supabase.from("riders").select(RIDER_COLUMNS));
  const youngEnough = (rows: unknown) => (rows as RiderRow[]).filter((r) =>
    r.is_retired !== true && r.pending_team_id == null && isWithinRaceAgeLimit(r, { squad, seasonNumber }));
  const movable = youngEnough(own).filter((r) => r.squad !== squad);
  const on = (from: string) => movable.filter((r) => r.squad === from).length;
  return { junior: on("junior"), u23: on("u23"), senior: on("senior"),
    // Et talent på 18 eller yngre skrives på juniorholdet og hjælper derfor ikke U23.
    offers: youngEnough(offered).filter((r) => academyPlacementSquad(r.birthdate, seasonNumber) === squad).length };
}

async function loadGroup(supabase: Supabase, groupId: number) {
  const division = await one<{ label: string | null; pool_index: number | null }>(
    supabase.from("league_divisions").select("label, pool_index").eq("id", groupId).maybeSingle(), "league_divisions");
  return { id: groupId, name: division?.label ?? null, letter: division?.pool_index != null ? groupLetter(division.pool_index) as string : null };
}

/** Gruppens næste løb, der ikke er begyndt på tidspunktet `after`. */
async function loadNextRaces(supabase: Supabase, { groupId, squad, seasonId, after }: { groupId: number; squad: YouthSquad; seasonId: string; after: Date }) {
  const races = await readAll(() => supabase.from("races").select("id, name, stages, stages_completed")
    .eq("season_id", seasonId).eq("league_division_id", groupId).eq("squad", squad).eq("status", "scheduled"));
  const open = races.filter((r) => !(Number(r.stages_completed) > 0));
  // Unik nøgle: der er kun én etape 1 pr. løb.
  const starts = await readAllIn(open.map((r) => String(r.id)), "race_id",
    () => supabase.from("race_stage_schedule").select("race_id, scheduled_at").eq("stage_number", 1), { key: "race_id" });
  const startOf = new Map(starts.map((s) => [String(s.race_id), s.scheduled_at as string | null]));
  return open.map((r) => ({ id: String(r.id), name: String(r.name), stages: Number(r.stages ?? 1), startsAt: startOf.get(String(r.id)) ?? null }))
    .filter((r): r is { id: string; name: string; stages: number; startsAt: string } => r.startsAt != null && !hasScheduledStartPassed(r.startsAt, after))
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt)).slice(0, 3);
}

/** Alt, siden "Deltag" viser. Kun læsning. */
export async function loadYouthSeat(supabase: Supabase, { teamId, squad, now, rules = RULES }: SeatCall) {
  const column = youthSeatColumn(squad);
  const [team, seasons, trainOnly] = await Promise.all([
    one<Record<string, unknown>>(supabase.from("teams").select(`id, ${column}, ${TEAM_STATE}`).eq("id", teamId).maybeSingle(), "teams"),
    loadSeasons(supabase),
    isTeamSquadTrainOnly(supabase, { teamId, squad }),
  ]);
  const base = {
    squad, required: MIN_RACE_ENTRIES, trainOnly, startsNow: false, group: null as Awaited<ReturnType<typeof loadGroup>> | null,
    nextRaces: [] as Awaited<ReturnType<typeof loadNextRaces>>, wait: null as null | { ahead: number; raceId: string | null; raceName: string | null; until: string | null },
    startable: 0, unavailable: [] as Awaited<ReturnType<typeof loadRiders>>["unavailable"], joinedThisSeason: false, hasRaced: false,
    find: null as Awaited<ReturnType<typeof loadWaysToFind>> | null, waitingFor: null as "riders" | "places" | "groups" | "team" | null,
  };
  const season = seatSeason(seasons);
  if (!team || !season) return { ...base, status: "closed" as const };

  const [riders, requests, standings] = await Promise.all([
    loadRiders(supabase, { teamId, squad, seasonNumber: season.number }),
    readAll(() => supabase.from("youth_seat_requests").select("id, status, season_id, league_division_id")
      .eq("team_id", teamId).eq("squad", squad)),
    readAll(() => supabase.from("youth_season_standings").select("id, races").eq("team_id", teamId).eq("squad", squad).eq("season_id", season.id)),
  ]);
  const seat = (team[column] ?? null) as number | null;
  const open = seat == null ? requests.find((r) => r.status === "waiting") : undefined;
  const { ids, unavailable } = riders;
  const mine = { ...base, startable: ids.length, unavailable, joinedThisSeason: requests.some((r) => r.status === "accepted" && r.season_id === season.id), hasRaced: standings.some((s) => Number(s.races) > 0) };
  const inGroup = async (groupId: number, after = now) => {
    const [group, nextRaces] = await Promise.all([
      loadGroup(supabase, groupId), loadNextRaces(supabase, { groupId, squad, seasonId: season.id, after }),
    ]);
    return { group, nextRaces };
  };
  if (seat != null) return { ...mine, status: "seated" as const, ...await inGroup(seat) };
  if (!isActiveTeam(team)) {
    // Et parkeret eller frosset hold springes over i køen, men beholder sin tilmelding og kan fortryde den.
    const keeps = open && team.is_ai !== true && team.is_bank !== true && team.retired_at == null;
    return keeps ? { ...mine, status: "waiting" as const, waitingFor: "team" as const } : { ...mine, status: "closed" as const };
  }
  const short = ids.length < MIN_RACE_ENTRIES;
  const find = short ? await loadWaysToFind(supabase, { teamId, squad, seasonNumber: season.number }) : null;
  // Mellem to sæsoner og mens grupperne lægges om, gives der ingen pladser, og en gruppe kan ændre sig.
  const preparing = season.status !== "active" || await call<boolean>(supabase, "youth_groups_changing", { p_season_id: season.id });
  const pick = preparing || short ? null : await call<{ groupId: number; openNow: boolean } | null>(supabase, "pick_youth_group", {
    p_squad: squad, p_now: now.toISOString(), p_group_size: rules.groupSize, ...readyRules(squad, season), p_request_id: open?.id ?? null,
  });
  const noPlace = async () => {
    if (preparing) return "groups" as const;
    const race = await one<{ id: string }>(supabase.from("races").select("id").eq("season_id", season.id).eq("squad", squad).limit(1).maybeSingle(), "races");
    return race ? "places" as const : "groups" as const;
  };

  if (open) {
    const wait = await call<typeof base.wait>(supabase, "youth_seat_wait", { p_request_id: open.id, p_now: now.toISOString(), ...readyRules(squad, season) });
    const waiting = { ...mine, status: "waiting" as const, wait, find };
    if (short) return { ...waiting, waitingFor: "riders" as const };
    if (preparing) return { ...waiting, waitingFor: "groups" as const };
    if (open.league_division_id == null || open.season_id !== season.id) {
      // En plads er lige blevet fri: køen giver den ved næste gennemløb.
      return { ...waiting, waitingFor: pick ? null : await noPlace() };
    }
    // Løb, der begynder, mens holdet venter, når det ikke.
    const after = wait?.until ? new Date(Math.max(now.getTime(), Date.parse(wait.until))) : now;
    return { ...waiting, ...await inGroup(Number(open.league_division_id), after) };
  }
  if (short) return { ...mine, status: "short" as const, find };
  if (!pick) return { ...mine, status: await noPlace() === "places" ? "full" as const : "preparing" as const };
  return { ...mine, status: "ready" as const, startsNow: pick.openNow, ...await inGroup(pick.groupId) };
}
