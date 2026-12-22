// "Train now" without bonus (#4847, owner design 29/9:
// docs/superpowers/specs/2026-09-29-traen-nu-og-prognose-design.md, decisions 1-4).
//
// The press settles the date NOW, in both directions:
//   - training: every training race day of the date that can be settled today is
//     committed through the SAME engine and the SAME atomic date commit as the
//     evening sweep (runTeamTrainingDay -> commit_training_date_tick). There is no
//     second formula here. The result is computed from the rider's condition at the
//     start of the date (training_date_work.opening_conditions), so a press at 06:00
//     and the automatic settlement give the same result (I1).
//   - entries: the riders the press froze (its lock rows) are decided for the date
//     (#6139: per rider). A locked rider who was not entered cannot be entered into a
//     race on this date afterwards; a locked rider who was entered stays in his race.
//     A rider without a lock row (bought or moved after the press) is free. The press
//     itself never writes race_entries/race_entry_days (I3).
//
// #6461 B (always on since the switch was removed 2/11): a rider without an open
// race slot gets the WHOLE known date, all race days including the date's one
// condition write (fatigue/form), still written once per rider per date.
// What the press deliberately does NOT settle:
//   - riders with an unresolved race slot (entered, or an autopick candidate). Their
//     race result is not known yet; they settle after their stage, as before, with
//     today's locked plan, so the evening result is the one the player locked in
//     the morning.
//
// Idempotency (I2): the lock is keyed per rider + date (training_train_now_locks),
// and every settled race day is keyed per rider + race day (training_rider_ticks).
// A double press, a retry and the evening sweep can never credit a race day twice.
//
// Gate: stage flag `training_train_now` (off | beta | on). The registry block is
// added after merge (flags fail CI until the key exists in prod).

import { copenhagenDateString, copenhagenWeekdayKey } from "./copenhagenTime.js";
import { evaluateFlagStage, readFlagStage } from "./featureStage.js";
import { isTrainingConditionPerDateEnabled } from "./trainingDateConditionFlag.js";
import {
  resolveTrainingDateReadiness, trainingDateBounds, loadSeasonBridgeBounds, nextCivilDate, isTrainingDateTeam,
} from "./trainingDateReadiness.js";
import { registerTrainingDateWork } from "./trainingDateClose.js";
import { runTeamTrainingDay } from "./dailyTrainingEngine.js";
import { stripProgramFromWeekDays } from "./trainingPrograms.js";
import { teamPoolIdForSquad } from "./raceBinding.js";
import { TRAIN_NOW_LOCK_TABLE, isMissingTable, loadTeamTrainNowLocks } from "./trainNowLock.js";
import { MIN_RACE_ENTRIES } from "./raceAutopick.js"; // #6740
import { isRiderInjured, raceSquadOf, applyRosterVisibilityFilter } from "./riderEligibility.js"; // #6740, #7505
import { loadEligibleEntries } from "./raceEntriesLoader.js"; // #6740
import { loadSpentRaceDays } from "./raceSpentDays.js"; // #6740
import { loadWithdrawnRaceIdsForTeam } from "./raceWithdrawal.js"; // #6740
import { settleWholeDayPress } from "./trainNowWholeDay.js"; // #6461 B
import { TRAIN_NOW_BONUS_FLAG_KEY } from './trainNowBonus7737.ts';
import { loadTrainNowDateContext } from "./trainNowDateContext.js"; // #7982
import { loadTrainNowStartFloor } from "./trainNowStartFloor.js"; // #8933 (status only)
import { CACHE_OWNER_CLIENT } from "./privateConfig.ts"; // #7982 step 2
import { evaluateTrainNowInstantFlag, TRAIN_NOW_INSTANT_FLAG_KEY } from "./trainNowFlagStages.js";
import { isPreviousDateSettling, PREVIOUS_DATE_SETTLING } from "./trainingMidnightSaveGuard.js"; // #9435
import { isOutgoingSeasonOpen, isTrainingLockedByCutover } from "./trainingCutoverState9704.ts"; // #9704
import { randomUUID } from "node:crypto";

export { evaluateTrainNowInstantFlag, TRAIN_NOW_INSTANT_FLAG_KEY } from "./trainNowFlagStages.js";

export const TRAIN_NOW_FLAG_KEY = "training_train_now";
// #7737: the press trains a race rider's free race days straight away. "on" turns it on for
// everyone; "beta" (owner 10/11) only for beta testers' own presses. A failed read is off.
// Read fresh, not from the flag cache, because it changes training results. The engine and
// readers follow the durable stamp of each press, so a beta press is settled the same way
// for every viewer. The owner flips it.
export async function isTrainNowInstantEnabled(supabase, { isBetaTester = false } = {}) {
  return evaluateTrainNowInstantFlag(await readFlagStage(supabase, TRAIN_NOW_INSTANT_FLAG_KEY, { fresh: true }), { isBetaTester });
}
// #7741 (owner 16/11): the bonus switch follows the same rule as the instant switch above.
export async function isTrainNowBonusEnabled(supabase, { isBetaTester = false } = {}) {
  return evaluateTrainNowInstantFlag(await readFlagStage(supabase, TRAIN_NOW_BONUS_FLAG_KEY, { fresh: true }), { isBetaTester });
}
export { TRAIN_NOW_LOCK_TABLE, isMissingTable, loadTeamTrainNowLocks };
const SETTLED_STATUSES = new Set(["complete", "needs_reconciliation"]);
const OPEN_STATUSES = ["pending", "partial"];

export async function isTrainNowEnabled(supabase, { isBetaTester = false } = {}) {
  return evaluateFlagStage(await readFlagStage(supabase, TRAIN_NOW_FLAG_KEY), { isBetaTester });
}

async function checked(query, label) {
  const { data, error } = await query;
  if (error) throw new Error(`${label}: ${error.message ?? error}`);
  return data;
}

/**
 * #7982 step 3: a group of the press's reads that do not depend on each other. All are
 * sent at once and the group waits for every one of them, so no promise is left without
 * an owner. Each answer comes back as a getter that throws that read's failure where the
 * press uses it, so the checks keep their order and a failed read stops the press before
 * its next write.
 */
async function settleTogether(reads) {
  const settled = await Promise.allSettled(reads.map((read) => (async () => read())()));
  return settled.map((result) => () => {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  });
}


async function loadTeamDateWork({ supabase, teamId, seasonId, tickDate }) {
  const rows = await checked(supabase.from("training_date_work")
    // "*": chronological_slots_9248 may not exist yet when the backend deploys (#9248).
    .select("*")
    .eq("team_id", teamId).eq("season_id", seasonId).eq("tick_date", tickDate).limit(2), "training date work");
  if ((rows ?? []).length > 1) throw new Error("training date work: duplicate primary key rows");
  return rows?.[0] ?? null;
}

// The opening condition is snapshotted when the date is registered. Registering
// today before the previous date has written its one condition update would freeze
// a stale opening, so the press waits for the previous date to be settled.
async function hasUnregisteredEarlierBridgeDate({ supabase, team, season, tickDate, context }) {
  const { previousEndDate, firstRaceDate } = await loadSeasonBridgeBounds(supabase, season);
  if (!previousEndDate || !firstRaceDate) return false;
  // Only the bridge itself (after the previous season, before the first race date), and
  // only dates the sweep would register for this team: the same team rule
  // (isTrainingDateTeam: created/comeback/parked) and roster rule (a rider owned before
  // the date ends) as trainingDateClose.js. Other dates never get a row.
  const end = [tickDate, String(firstRaceDate).slice(0, 10)].sort()[0];
  const teamRow = (context?.teams ?? []).find((row) => row.id === team.id) ?? team;
  const earlier = [];
  for (let date = nextCivilDate(String(previousEndDate).slice(0, 10)); date < end; date = nextCivilDate(date)) {
    const dateEnd = trainingDateBounds(date).end;
    const owned = (context?.riders ?? []).some((rider) => rider.team_id === team.id
      && (!rider.created_at || new Date(rider.created_at) < dateEnd)
      && (!rider.acquired_at || new Date(rider.acquired_at) < dateEnd));
    if (owned && isTrainingDateTeam(teamRow, new Set(), dateEnd)) earlier.push(date);
  }
  if (!earlier.length) return false;
  const { data, error } = await supabase.from("training_date_work").select("tick_date")
    .eq("team_id", team.id).eq("season_id", season.id).in("tick_date", earlier).limit(earlier.length);
  if (error) throw new Error(`earlier bridge dates: ${error.message}`);
  return (data ?? []).length < earlier.length;
}

// #9435: is the team's midnight-settled day before still open? The database decides
// (training_previous_date_open), so the panel shows exactly the rule that makes
// register_training_date_work refuse the press. Before auto-migrate has created the
// function, the answer is no, as before #9435. Other errors throw (fail closed).
async function isMidnightYesterdayOpen({ supabase, teamId, tickDate }) {
  return isPreviousDateSettling(supabase, { teamId, now: trainingDateBounds(tickDate).start });
}

async function hasOpenEarlierDate({ supabase, teamId, seasonId, tickDate }) {
  const rows = await checked(supabase.from("training_date_work")
    .select("tick_date").eq("team_id", teamId).eq("season_id", seasonId)
      .lt("tick_date", tickDate).in("status", OPEN_STATUSES).limit(1),
  "earlier training date work");
  return (rows ?? []).length > 0;
}

// #7505: drop the races the team cannot be in. Throws on a read error (the caller
// decides between best-effort and fail closed).
async function filterRacesTeamCanJoin({ supabase, team, races, together = false }) {
  if (!races.length) return [];
  const started = races.filter((race) => (Number(race.stages_completed) || 0) > 0);
  const enteredStartedIds = new Set();
  const readStartedEntries = async () => {
    if (!started.length) return;
    // pagination-safe: one team's entries in today's started races (a few squads of <= 9).
    const entries = await checked(supabase.from("race_entries").select("race_id")
      .eq("team_id", team.id).in("race_id", started.map((race) => race.id)), "today's started race entries");
    for (const row of entries ?? []) enteredStartedIds.add(row.race_id);
  };
  // One existence read per squad that still matters (no roster scan). A started race is
  // never asked about, so these reads do not depend on the entries read above.
  const squads = [...new Set(races.filter((race) => !started.includes(race)).map(raceSquadOf))];
  const squadHasRiders = new Map();
  const readSquad = async (squad) => {
    const riders = await checked(applyRosterVisibilityFilter(
      supabase.from("riders").select("id").eq("team_id", team.id), { squad },
    ).limit(1), "squad riders");
    squadHasRiders.set(squad, (riders ?? []).length > 0);
  };
  // #7982 step 3: the press (`together`) sends them at once; the status reads them one by one, as before.
  if (together) {
    await Promise.all([readStartedEntries(), ...squads.map(readSquad)]);
  } else {
    await readStartedEntries();
    for (const squad of squads) await readSquad(squad);
  }
  return races.filter((race) => {
    if (started.includes(race)) return enteredStartedIds.has(race.id);
    return squadHasRiders.get(raceSquadOf(race)) === true;
  });
}

/**
 * #6139: the team's races with a stage today (any of its squads' pools), so the
 * button can name the race selection a press locks. Decoration only: a failed read
 * gives an empty list, never a failed status.
 * #7505: only races the team can actually be in. A race that has already started
 * where the team has no entries cannot be joined any more, and a race for a squad
 * where the team has no riders cannot be filled. A race not yet started that the
 * team is entered in, or can still enter, is always kept (the short-race warning
 * below depends on that).
 */
export async function loadTodayRacesForTeam({ supabase, team, tickDate, strict = false, together = false }) {
  try {
    const { start, end } = trainingDateBounds(tickDate);
    const stages = await checked(supabase.from("race_stage_schedule").select("race_id, stage_number")
      // pagination-safe: one date's stages across all pools (low hundreds at most).
      .gte("scheduled_at", start.toISOString()).lt("scheduled_at", end.toISOString()), "today's stages");
    const raceIds = [...new Set((stages ?? []).map((row) => row.race_id).filter(Boolean))];
    // #7737: a race whose stage(s) today already ran (stage number within stages_completed) is marked
    // `stageRun`, so the Train now dialog does not warn about a race that can no longer carry fatigue.
    const stageNumbersByRace = new Map();
    for (const row of stages ?? []) stageNumbersByRace.set(row.race_id, [...(stageNumbersByRace.get(row.race_id) ?? []), Number(row.stage_number)]);
    if (!raceIds.length) return [];
    const races = await checked(supabase.from("races").select("id, name, squad, league_division_id, stages_completed")
      .in("id", raceIds), "today's races");
    const inPool = (races ?? []).filter((race) => race.league_division_id != null
      && race.league_division_id === teamPoolIdForSquad(team, race.squad ?? "senior"));
    const reachable = await filterRacesTeamCanJoin({ supabase, team, races: inPool, together });
    return reachable
      .map((race) => ({
        id: race.id, name: race.name ?? null,
        ...((stageNumbersByRace.get(race.id) ?? []).every((n) => Number.isFinite(n) && n <= (Number(race.stages_completed) || 0)) ? { stageRun: true } : {}),
      }))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  } catch (err) {
    // best-effort for the GET: the race names only decorate the button line, a failed
    // read must never fail the status. `strict` (#6740, the press's re-check) fails closed.
    if (strict) throw err;
    return [];
  }
}

/**
 * PURE (#6740): today's races where a press leaves the team below the start floor.
 * After a press every rider is locked, so nobody can be added and the assistant
 * cannot top up (raceRunner skips locked riders). The team then starts with its
 * fit entered riders only. Started, withdrawn and cleared races are not warned about.
 * Rule B (#6740, owner 16/10): when the team had the floor and only injuries took it
 * below, it still starts with its fit riders (at least 1): `startsShort` says so.
 */
export function trainNowShortRaces({ races, entries, injuredIds = new Set(), withdrawnIds = new Set(), clearedIds = new Set(), min = MIN_RACE_ENTRIES }) {
  const out = [];
  for (const race of races ?? []) {
    if ((Number(race.stages_completed) || 0) > 0 || race.status === "completed") continue;
    if (withdrawnIds.has(race.id)) continue;
    const raceEntries = (entries ?? []).filter((e) => e.race_id === race.id);
    if (clearedIds.has(race.id) && !raceEntries.length) continue; // #9504: kun en tom trup er ryddet
    const fit = raceEntries.filter((e) => !injuredIds.has(e.rider_id)).length;
    // `entered` skelner "ingen udtaget" fra "udtaget, men skadet" i advarslens tekst.
    if (fit >= min) continue;
    const entered = raceEntries.length;
    out.push({ id: race.id, name: race.name ?? null, fit, entered, min, startsShort: entered >= min && fit >= 1 });
  }
  return out;
}

/**
 * #6740: the warning under the button. Best-effort for the GET: a failed read gives no
 * warning, never a failed status. `strict` is the press's re-check: it fails closed
 * (throws), so a press never writes locks without an established list (review #6742).
 */
export async function loadTrainNowShortRaces({ supabase, team, todayRaces, tickDate, strict = false }) {
  try {
    const raceIds = (todayRaces ?? []).map((r) => r.id);
    if (!raceIds.length) return [];
    const [races, withdrawnIds, cleared] = await Promise.all([
      checked(supabase.from("races").select("id, name, stages_completed, status, squad").in("id", raceIds), "short races"),
      loadWithdrawnRaceIdsForTeam({ supabase, teamId: team.id, raceIds }),
      checked(supabase.from("race_entry_clears").select("race_id").eq("team_id", team.id).in("race_id", raceIds), "short race clears"),
    ]);
    // Only entries the engine would keep: loadEntrantsForRace drops ghosts (sold, retired,
    // academy, other squad) before the floor, so a stale 6/6 must not hide the warning.
    // Grouped per squad, the same shared loader and filter as the engine (review #6742).
    const idsBySquad = new Map();
    for (const race of races ?? []) {
      const squad = raceSquadOf(race);
      if (!idsBySquad.has(squad)) idsBySquad.set(squad, []);
      idsBySquad.get(squad).push(race.id);
    }
    const entries = (await Promise.all([...idsBySquad].map(async ([squad, ids]) => {
      const { data, error } = await loadEligibleEntries({
        supabase, squad,
        // pagination-safe: one team's entries in today's races (a few squads of ≤ 9).
        baseQuery: () => supabase.from("race_entries").select("race_id, rider_id, team_id").eq("team_id", team.id).in("race_id", ids),
      });
      if (error) throw new Error(`short race entries: ${error.message ?? error}`);
      return data ?? [];
    }))).flat();
    // A rider who already rode this race day in another race is removed by the engine
    // before the floor (loadSpentRaceDays, raceRunner #5860); he is not one of the 6.
    const spentPairs = new Set();
    for (const raceId of [...new Set(entries.map((e) => e.race_id))]) {
      const ids = entries.filter((e) => e.race_id === raceId).map((e) => e.rider_id);
      for (const row of await loadSpentRaceDays({ supabase, raceId, riderIds: ids })) spentPairs.add(`${raceId}:${row.rider_id}`);
    }
    const keptEntries = entries.filter((e) => !spentPairs.has(`${e.race_id}:${e.rider_id}`));
    const riderIds = [...new Set(keptEntries.map((e) => e.rider_id))];
    const conditions = riderIds.length
      ? await checked(supabase.from("rider_condition").select("rider_id, injured_until").in("rider_id", riderIds), "short race injuries")
      : [];
    const injuredIds = new Set((conditions ?? []).filter((c) => isRiderInjured(c.injured_until ?? null, tickDate)).map((c) => c.rider_id));
    return trainNowShortRaces({
      races: races ?? [], entries: keptEntries, injuredIds, withdrawnIds,
      clearedIds: new Set((cleared ?? []).map((c) => c.race_id)),
    }).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  } catch (err) {
    // best-effort for the GET: the warning only decorates the button; a failed read
    // must never fail the status. The press's re-check (`strict`) fails closed.
    if (strict) throw err;
    return [];
  }
}

/**
 * #6740: the press's re-check. Strict: a failed read throws before any lock is written,
 * and the route answers 500 train_now_failed (logged). Never fail open here (review #6742).
 */
async function defaultLoadShortRaces({ supabase, team, tickDate }) {
  const todayRaces = await loadTodayRacesForTeam({ supabase, team, tickDate, strict: true, together: true });
  return loadTrainNowShortRaces({ supabase, team, todayRaces, tickDate, strict: true });
}

/**
 * Read-only state for the panel. Cheap: no roster scan; one small read of today's races.
 * #9704: `openingSeasonNumber` = the season cutover is running and training is closed until that
 * season is open. `afterCutover` = this season was opened by a cutover, so its first date may still
 * wait for the outgoing season's training. Both come from resolveTrainNowSeason.
 * @returns {Promise<{enabled:boolean, available:boolean, reason:string|null, tickDate:string, locked:boolean, lockedAt:string|null, settled:boolean, todayRaces:Array<{id:string,name:string|null}>, cannotStartRaceIds?:string[], instant:boolean, openingSeason?:number}>}
 */
export async function loadTrainNowStatus({ supabase, team, seasonId, isBetaTester = false, now = new Date(), openingSeasonNumber = null, afterCutover = false }) {
  const tickDate = copenhagenDateString(now);
  const base = { enabled: false, available: false, reason: "flag_off", tickDate, locked: false, lockedAt: null, settled: false, instant: false };
  if (!await isTrainNowEnabled(supabase, { isBetaTester })) return base;
  if (!await isTrainingConditionPerDateEnabled(supabase)) return base;
  const enabled = { ...base, enabled: true, reason: null };
  if (!seasonId) return { ...enabled, reason: "no_active_season" };
  if (!team?.league_division_id) return { ...enabled, reason: "no_race_day_today" };
  const [locks, work, earlierOpen, yesterdayOpen, todayRaces, instant, outgoingOpen] = await Promise.all([
    loadTeamTrainNowLocks({ supabase, teamId: team.id, tickDate }),
    loadTeamDateWork({ supabase, teamId: team.id, seasonId, tickDate }),
    hasOpenEarlierDate({ supabase, teamId: team.id, seasonId, tickDate }),
    isMidnightYesterdayOpen({ supabase, teamId: team.id, tickDate }), // #9435
    loadTodayRacesForTeam({ supabase, team, tickDate }),
    isTrainNowInstantEnabled(supabase, { isBetaTester }), // #7737 part 3: the screen copy follows the switch
    afterCutover ? isOutgoingSeasonOpen({ supabase, teamId: team.id, seasonId, tickDate }) : false, // #9704
  ]);
  const locked = locks.length > 0;
  const lockedAt = locked ? locks.map((row) => row.pressed_at).filter(Boolean).sort()[0] ?? null : null;
  const settled = SETTLED_STATUSES.has(work?.status);
  // #9435: a registered date is past the wait; only an unregistered date waits for yesterday.
  const reason = settled ? "date_settled" : locked ? "locked" : openingSeasonNumber != null ? "season_opening"
    : (earlierOpen || (!work && (yesterdayOpen || outgoingOpen))) ? "previous_date_open" : null;
  // #6740: only while the press is still possible; afterwards there is nothing to warn about.
  const belowFloor = reason === null ? await loadTrainNowShortRaces({ supabase, team, todayRaces, tickDate }) : [];
  // #8933: a youth race the squad can never field is not the press's doing: no warning, and the
  // page sends it with its yes (cannotStartRaceIds). Read-only, here only, never in the press.
  const { shortRaces, cannotStartRaceIds } = await loadTrainNowStartFloor({ supabase, team, shortRaces: belowFloor, tickDate });
  return { ...enabled, available: reason === null, reason, locked, lockedAt, settled, todayRaces, shortRaces, cannotStartRaceIds, instant,
    ...(reason === "season_opening" ? { openingSeason: openingSeasonNumber } : {}) };
}

/**
 * #7982 part 1: wall time of every step of one press, for the private server log. The
 * line carries a random request id, step names and milliseconds only: no token, no
 * team or rider id, no payload. Nothing is switched on for it (no tracing, no flag).
 */
export function createTrainNowTiming({ clock = () => performance.now(), requestId = randomUUID().slice(0, 8) } = {}) {
  const startedAt = clock();
  const steps = [];
  const notes = [];
  return {
    async step(name, fn) {
      const at = clock();
      try {
        return await fn();
      } finally {
        steps.push([name, Math.round(clock() - at)]);
      }
    },
    note(name, value) { notes.push([name, value]); },
    line(status) {
      const parts = [`req=${requestId}`, `status=${status}`, `total_ms=${Math.round(clock() - startedAt)}`,
        ...notes.map(([name, value]) => `${name}=${value}`), ...steps.map(([name, ms]) => `${name}_ms=${ms}`)];
      return `[train-now-timing] ${parts.join(" ")}`;
    },
  };
}

// A no-op stand-in so the settle step can time itself without knowing whether it is timed.
export const NO_TRAIN_NOW_TIMING = Object.freeze({ step: (_name, fn) => fn(), note: () => {}, line: () => "" });

// #7982 step 2: the tables one press never writes, neither itself nor through the database
// functions it calls. Switches, private parameters, the team, its facilities, staff and
// training rules, the plans (locked by the press itself, createTrainNowPlanLock) and the
// season's race list (the only races query a press repeats; a stage that runs reaches the
// press through results and the date context, never through this list).
// Everything a day field writes (abilities, condition, receipts, runs, the date, the race
// loads, the locks), the race bindings and results, and the riders (a release during the
// press must still show) are read fresh every time, exactly as before.
export const PRESS_CACHED_TABLES = Object.freeze(new Set([
  "app_config", "private_config", "teams", "team_facilities", "team_staff",
  "team_training_rules", "training_groups", "training_plans", "training_week_plans", "races",
]));
// The database functions a press calls. None of them writes a cached table (checked
// against their SQL); any other function call empties the cache, to be safe.
const PRESS_FUNCTIONS_WITHOUT_CACHED_WRITES = new Set([
  "train_now_date_context", "find_spent_race_days", "register_training_date_work",
  "quarantine_training_date_riders", "depart_training_date_riders", "freeze_train_now_date_entries",
  "publish_train_now_bonus_press", "commit_training_date_tick",
]);
const PRESS_READ_METHODS = new Set([
  "select", "eq", "neq", "is", "in", "gt", "gte", "lt", "lte", "not", "or", "contains", "overlaps",
  "match", "filter", "like", "ilike", "order", "limit", "range", "maybeSingle", "single",
]);
const plainArg = (value) => value == null || ["string", "number", "boolean"].includes(typeof value)
  || (Array.isArray(value) ? value.every(plainArg)
    : typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype && Object.values(value).every(plainArg));

/**
 * #7982 step 2: one read cache per press. A query on a cached table is sent once per
 * press; the five day fields and the checks before them get a copy of that answer.
 * Every other table, every write and every database function goes straight to the
 * database as before. A failed read is never reused. A write to a cached table, or a
 * database function the press does not normally call, empties the cache.
 * The cache dies with the press, so a switch read for one press never reaches the next.
 * #7982 step 3, now that a press sends reads at once: a write empties the cache again when
 * it is done (a read sent while it was on its way may hold the old value); a query keeps
 * the values it was asked with, as the client does; and, as on the client, a query has no
 * `catch` or `finally` (they never count as a write).
 */
export function createPressReadCache(supabase) {
  const answers = new Map();
  const clearWhenDone = (pending) => Promise.resolve(pending).then((result) => {
    answers.clear();
    return result;
  }, (err) => {
    answers.clear();
    throw err;
  });
  const cachedFrom = (table) => {
    const ops = [];
    const replay = () => ops.reduce((query, [name, args]) => query[name](...args), supabase.from(table));
    const run = () => {
      const isRead = ops.every(([name, args]) => PRESS_READ_METHODS.has(name) && args.every(plainArg));
      if (!isRead) {
        if (!ops.some(([name]) => !PRESS_READ_METHODS.has(name))) return Promise.resolve(replay());
        answers.clear();
        return clearWhenDone(replay());
      }
      const key = JSON.stringify([table, ops]);
      let answer = answers.get(key);
      if (!answer) {
        const forget = () => { if (answers.get(key) === answer) answers.delete(key); };
        answer = Promise.resolve(replay()).then((result) => {
          if (result?.error) forget();
          return result;
        }, (err) => {
          forget();
          throw err;
        });
        answers.set(key, answer);
      }
      return answer.then((result) => (result?.error ? result : structuredClone(result)));
    };
    const query = new Proxy({}, {
      get(_target, prop) {
        if (prop === "then") return (resolve, reject) => run().then(resolve, reject);
        if (typeof prop === "symbol" || prop === "catch" || prop === "finally") return undefined;
        return (...args) => { ops.push([prop, args.every(plainArg) ? structuredClone(args) : args]); return query; };
      },
    });
    return query;
  };
  // A database function the press does not normally call: empty the cache when it is sent and when it is done.
  const clearAroundCall = (call) => {
    if (call === null || (typeof call !== "object" && typeof call !== "function")) return clearWhenDone(call);
    const wrapped = new Proxy(call, {
      get(target, prop) {
        if (prop === "then") return (resolve, reject) => clearWhenDone(target).then(resolve, reject);
        const value = Reflect.get(target, prop, target);
        if (typeof value !== "function") return value;
        return (...args) => { const next = value.apply(target, args); return next === target ? wrapped : next; };
      },
    });
    return wrapped;
  };
  return new Proxy(supabase, {
    get(target, prop) {
      // The server's own private-parameter cache stays on the real client (privateConfig.ts).
      if (prop === CACHE_OWNER_CLIENT) return target;
      if (prop === "from") return (table) => (PRESS_CACHED_TABLES.has(table) ? cachedFrom(table) : target.from(table));
      if (prop === "rpc" && typeof target.rpc === "function") {
        return (name, ...rest) => {
          if (PRESS_FUNCTIONS_WITHOUT_CACHED_WRITES.has(String(name).replace(/^try_/, ""))) return target.rpc(name, ...rest);
          answers.clear();
          return clearAroundCall(target.rpc(name, ...rest));
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/**
 * The press. Returns { status, body } so the route stays a thin adapter.
 * DI hooks keep it testable without Postgres; defaults are the sweep's own functions,
 * except the context reader (#7982: the press's own one-team reader).
 */
export async function runTrainNow({ timing = createTrainNowTiming(), logger = console, ...args }) {
  let status = "error";
  try {
    const result = await runTrainNowSteps({ ...args, timing });
    status = result?.status ?? "error";
    return result;
  } catch (error) {
    // #9704: the season cutover started during the press. The database refused the write; what the
    // press had already stored stays, and the player (or the night) finishes the date afterwards.
    if (!isTrainingLockedByCutover(error)) throw error;
    status = 409;
    return seasonOpening(args.openingSeasonNumber ?? Number(args.season?.number) + 1);
  } finally {
    // Logging must never change the press's answer.
    try { logger?.info?.(timing.line(status)); } catch { /* best-effort: a log line never fails a press */ }
  }
}

const seasonOpening = (openingSeason) => ({ status: 409, body: { error: "season_opening", openingSeason } });

async function runTrainNowSteps({
  supabase: client, team, season, now = new Date(), isBetaTester = false,
  runDay = runTeamTrainingDay,
  loadContext = loadTrainNowDateContext,
  registerWork = registerTrainingDateWork,
  loadDaySpans,
  // #6740 (review #6742): the warning is re-checked HERE on every first press, not only
  // on the page's GET. `confirmedShortRaceIds` is the page's explicit yes, bound to the
  // races it showed: a race that fell below the floor since then is asked about again.
  confirmedShortRaceIds = [],
  loadShortRaces = defaultLoadShortRaces,
  // #9704 (resolveTrainNowSeason): the season being opened right now, and where the plans live
  // when the date belongs to the season that just ended.
  // `rosterCutoff`: riders created after it belong to the new season, not to that date.
  openingSeasonNumber = null, planSeasonId = null, rosterCutoff = null,
  timing,
}) {
  if (!team?.id) return { status: 400, body: { error: "no_team" } };
  // #7982 step 2: from here every read and write of the press goes through its own read
  // cache. The stage gate alone keeps the server's short flag cache on the real client.
  const supabase = createPressReadCache(client);
  const gate = await timing.step("gates", async () => {
    if (!await isTrainNowEnabled(client, { isBetaTester })) return { status: 404, body: { error: "not_found" } };
    if (!await isTrainingConditionPerDateEnabled(supabase)) return { status: 409, body: { error: "train_now_requires_date_settlement" } };
    return null;
  });
  if (gate) return gate;
  if (!season?.id) return { status: 409, body: { error: "no_active_season" } };
  if (openingSeasonNumber != null) return seasonOpening(openingSeasonNumber);
  // #6536 (Codex): et parkeret hold traener ikke, heller ikke paa managerens tryk.
  if (team.parked_at != null) return { status: 409, body: { error: "team_parked" } };
  if (!team.league_division_id) return { status: 409, body: { error: "no_race_day_today" } };
  if (typeof loadDaySpans !== "function") throw new Error("loadDaySpans required");

  const tickDate = copenhagenDateString(now);
  // #7982: the three fresh reads stay three reads, each timed; the reader says which one answered.
  let reads = 0;
  const readContext = () => {
    const n = ++reads;
    return timing.step(`context_${n}`, () => loadContext({
      supabase, season, tickDate, loadDaySpans, registeredTeamIds: [team.id],
      onReader: (reader) => timing.note(`reader_${n}`, reader),
    }));
  };
  // #7982 step 3: the reads every press past the first checks makes are sent at once
  // (settleTogether) and decided below in the same order as before.
  const [workOf, earlierOf, locksOf, contextOf, instantOf] = await settleTogether([
    () => timing.step("date_work", () => loadTeamDateWork({ supabase, teamId: team.id, seasonId: season.id, tickDate })),
    () => timing.step("earlier_date", () => hasOpenEarlierDate({ supabase, teamId: team.id, seasonId: season.id, tickDate })),
    () => timing.step("locks_read", () => loadTeamTrainNowLocks({ supabase, teamId: team.id, tickDate })),
    () => readContext(),
    () => timing.step("instant_flags", () => isTrainNowInstantEnabled(supabase, { isBetaTester })),
  ]);
  const existingWork = workOf();
  if (SETTLED_STATUSES.has(existingWork?.status)) {
    return { status: 409, body: { error: "date_settled", tickDate } };
  }
  if (earlierOf()) {
    return { status: 409, body: { error: "previous_date_open", tickDate } };
  }
  const existingLocks = locksOf();
  const instant = instantOf();
  // Second group: the short-race warning (a first press only), the bridge dates (a date
  // not registered yet) and the bonus switch (only with instant training on).
  const [shortRacesOf, bridgeOf, bonusOf] = await settleTogether([
    () => (existingLocks.length ? [] : timing.step("short_races", () => loadShortRaces({ supabase, team, tickDate }))),
    () => (existingWork ? false : timing.step("bridge_check", () => hasUnregisteredEarlierBridgeDate({ supabase, team, season, tickDate, context: contextOf() }))),
    () => (instant ? timing.step("bonus_flag", () => isTrainNowBonusEnabled(supabase, { isBetaTester })) : false),
  ]);

  // #6740: a first press with a race below the floor needs the explicit yes for exactly
  // the races below the floor NOW. A repeated press (locks already written) decides
  // nothing new and is never asked again.
  if (!existingLocks.length) {
    const shortRaces = shortRacesOf();
    const confirmed = new Set(Array.isArray(confirmedShortRaceIds) ? confirmedShortRaceIds : []);
    if (shortRaces.some((race) => !confirmed.has(race.id))) {
      return { status: 409, body: { error: "short_races_confirm", tickDate, shortRaces } };
    }
  }

  const context = contextOf();
  const days = existingWork?.game_days ?? context.gameDaysByDivision.get(team.league_division_id);
  if (!days?.length) return { status: 409, body: { error: "no_race_day_today", tickDate } };
  // #7282: an earlier bridge date without registered work is still to be caught up by
  // the sweep. Registering any later date first (a bridge date or a race date) would stop
  // it keeping that date's opening snapshot.
  if (!existingWork && bridgeOf()) {
    return { status: 409, body: { error: "previous_date_open", tickDate } };
  }

  // Same roster rule as the evening sweep (trainingDateClose.js): riders owned
  // before the date ends. Registration freezes it; the press never widens it.
  const dateEnd = trainingDateBounds(tickDate).end;
  const createdBy = rosterCutoff ?? dateEnd;
  const currentIds = context.riders.filter((rider) => rider.team_id === team.id
    && (!rider.created_at || new Date(rider.created_at) < createdBy)
    && (!rider.acquired_at || new Date(rider.acquired_at) < dateEnd)).map((rider) => rider.id);
  if (!(existingWork?.expected_rider_ids ?? currentIds).length) {
    return { status: 409, body: { error: "no_riders", tickDate } };
  }

  // 1) Register the date exactly as the sweep does (frozen roster + opening
  //    condition). Before the lock, so a failed registration leaves no lock behind.
  let work;
  try {
    work = existingWork ?? await timing.step("register", () => registerWork({
      supabase, teamId: team.id, seasonId: season.id, tickDate, gameDays: days, riderIds: currentIds, now, nonBlocking: true,
    }));
  } catch (error) {
    // #9435: the team's midnight-settled yesterday is still open; nothing was registered.
    if (String(error?.message ?? "").includes("training_previous_date_open")) {
      return { status: 409, body: { error: "previous_date_open", tickDate } };
    }
    throw error;
  }

  if (work?.held === true) {
    return { status: 409, body: { error: "training_in_progress", tickDate, settledGameDays: [], locked: false } };
  }

  // 2) Lock the registered roster: from here these riders' entries on the date
  //    are frozen (#6139: per rider). Idempotent per rider + date (I2); a repeated
  //    press keeps the first time. A failure after this point keeps the lock; a retry resumes.
  const pressedAt = now.toISOString();
  const bonusChoice = instant && bonusOf();
  await timing.step("lock_write", () => writePressLocks({ supabase, team, season, tickDate, work, currentIds, pressedAt, bonusChoice, existingLocks }));

  // 3) Who can settle now? Read the entries AGAIN after the lock, so a selection
  //    saved during the press cannot make an entered rider look free. Then the
  //    sweep's own readiness rule, before the deadline.
  const locked = await readContext();
  const lockedIds = new Set(locked.riders.filter((rider) => rider.team_id === team.id).map((rider) => rider.id));
  const quarantined = new Set(work.quarantined_rider_ids ?? []);
  const available = work.expected_rider_ids.filter((id) => !quarantined.has(id)
    && currentIds.includes(id) && lockedIds.has(id)
    && (work.opening_conditions === undefined || work.opening_conditions?.[id]));
  const readiness = resolveTrainingDateReadiness({ ...locked, tickDate, now, riderIds: available });
  // #6461 B: the press always settles the whole known date per rider.
  // #7737: with the switch on, a race rider's free race days settle now as well.
  return settleWholeDayPress({ supabase, team, season, now, tickDate, work, available, readiness, pressedAt, instant, timing,
    runDay: planSeasonId == null ? runDay : (dayArgs) => runDay({ ...dayArgs, planSeasonId, racesByDate: true }),
    readReadiness: async () => resolveTrainingDateReadiness({ ...await readContext(), tickDate, now, riderIds: available }) });
}

// 2) of the press, unchanged (#7982 only moved it out to time it as one step).
async function writePressLocks({ supabase, team, season, tickDate, work, currentIds, pressedAt, bonusChoice, existingLocks }) {
  if (bonusChoice && !existingLocks.length) {
    const quarantined = new Set(work.quarantined_rider_ids ?? []);
    const initialAvailable = work.expected_rider_ids.filter(id => currentIds.includes(id)
      && !quarantined.has(id) && (work.opening_conditions === undefined || work.opening_conditions?.[id]));
    const { data, error } = await supabase.rpc('publish_train_now_bonus_press', {
      p_team_id: team.id, p_season_id: season.id, p_tick_date: tickDate,
      p_rider_ids: work.expected_rider_ids, p_eligible_rider_ids: initialAvailable, p_now: pressedAt,
    });
    if (error || data?.published !== true) throw new Error(`train-now bonus publication: ${error?.message ?? 'publication not confirmed'}`);
  } else {
  const { error: lockError } = await supabase.from(TRAIN_NOW_LOCK_TABLE).upsert(
    work.expected_rider_ids.map((riderId) => ({
      rider_id: riderId, tick_date: tickDate, season_id: season.id, team_id: team.id, pressed_at: pressedAt,
    })),
    { onConflict: "rider_id,tick_date", ignoreDuplicates: true },
  );
  if (lockError) throw new Error(`train-now lock: ${lockError.message ?? lockError}`);
  }
}

// Stable comparison of one weekday cell (key order independent).
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value ?? null;
}
export function sameWeekdayCell(a, b) {
  return JSON.stringify(canonical(a ?? null)) === JSON.stringify(canonical(b ?? null));
}

/**
 * Is today's plan locked for the team? Only while the press exists and the date is
 * not yet settled by the evening. Fails open when the table is not migrated.
 */
export async function isTodayPlanLocked({ supabase, teamId, now = new Date() }) {
  const tickDate = copenhagenDateString(now);
  const locks = await loadTeamTrainNowLocks({ supabase, teamId, tickDate });
  if (!locks.length) return false;
  const rows = await checked(supabase.from("training_date_work").select("status")
    .eq("team_id", teamId).eq("tick_date", tickDate), "training date work");
  return !(rows ?? []).some((row) => SETTLED_STATUSES.has(row.status));
}

/**
 * Express middleware factory: today's training fields are locked after a press;
 * tomorrow's plan stays editable. `kind` names the edit:
 *   "plan"          focus/intensity (training_plans) - always touches today
 *   "weekPlan"      PUT a week plan - allowed when today's weekday cell is unchanged
 *   "weekPlanClear" DELETE a week plan - touches today
 *   "programCell"   one program cell - allowed for any other weekday
 *   "programApply"  apply a program - touches today
 */
export function createTrainNowPlanLock({ supabase, now = () => new Date(), captureExceptionFn = () => {} }) {
  return (kind) => async (req, res, next) => {
    try {
      if (!req.team?.id) return next();
      const at = now();
      // #9435 (ejer 18/12, valg A): while the team's midnight-settled yesterday is being
      // counted, no plan is saved; it would change yesterday's training.
      if (await isPreviousDateSettling(supabase, { teamId: req.team.id, now: at })) {
        return res.status(409).json({ error: PREVIOUS_DATE_SETTLING, errorCode: PREVIOUS_DATE_SETTLING });
      }
      if (!await isTodayPlanLocked({ supabase, teamId: req.team.id, now: at })) return next();
      const todayKey = copenhagenWeekdayKey(copenhagenDateString(at));
      if (kind === "programCell" && req.body?.weekday !== todayKey) return next();
      if (kind === "weekPlan") {
        // Compare what WILL be stored (the routes strip program fields) with what
        // is stored now. A rider without his own row follows the team's row today.
        const riderId = req.params?.riderId ?? null;
        const rows = await checked(supabase.from("training_week_plans").select("rider_id, days")
          .eq("team_id", req.team.id), "week plan");
        const own = (rows ?? []).find((row) => (riderId ? row.rider_id === riderId : row.rider_id == null));
        const teamRow = (rows ?? []).find((row) => row.rider_id == null);
        const current = (own ?? (riderId ? teamRow : null))?.days?.[todayKey];
        const incoming = stripProgramFromWeekDays(req.body?.days)?.[todayKey];
        if (sameWeekdayCell(current, incoming)) return next();
      }
      return res.status(409).json({ error: "train_now_locked" });
    } catch (err) {
      captureExceptionFn(err);
      return res.status(500).json({ error: "train_now_lock_check_failed" });
    }
  };
}
