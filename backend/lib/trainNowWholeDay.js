// #6461 "Train now" variant B, phase 1 (owner choice 23/10 + 24/10). The stage flag
// `training_train_now_whole_day` is removed (krav 5, 1/11): this is the only press path. Design:
// docs/superpowers/specs/2026-10-23-6461-train-now-design.md + PR body (#6461).
//
// The press settles every rider whose date is KNOWN at the press for the whole date:
// a rider without an open race slot (no race today, or his race has already run) gets
// all five race days, including the date's one condition settlement (fatigue/form/
// injury roll). Same engine, same atomic RPC, same inputs as the evening run, so the
// result is the same whenever the press happens (I1).
//
// A rider with an open race slot still waits for his race, as before: settling any of
// his training slots before the race would commit ability growth the race then reads
// (a press-time advantage, I1), and his date's one condition write must follow the
// race (decision 3, no #3461 trick). Training slots around the race are phase 2,
// together with the chronological day model of the combined #6984 design (owner 24/10).
// #7737 (owner 9/11, solution A) lifts this behind `training_train_now_instant`: training
// gives form, fatigue and development at the press, and a race gives its share when it
// runs. A stamped rider settles his free race days at the press, gets a provisional form
// and fatigue, and closes his date (with the one injury and illness roll) after his race.
// #9248: newly registered dates can settle free fields only before the next open race field.
//
// The shared lock (§7 of the design): a whole-date rider's lock row is marked
// (`whole_day_at`) BEFORE his date is settled, and the entries are read again after
// the mark. The database (migration 2026-10-25-6461) serialises the mark and every
// race_entries insert on the same advisory key per rider + date, and skips an insert
// for a marked rider into a race with a stage still to run on that date.
import { TRAIN_NOW_LOCK_TABLE, loadTrainNowFrozenDateEntries } from "./trainNowLock.js";
import { isTrainingReservationHeldError } from "./dailyTrainingEngine.js";
import { loadTrainNowBonusRiderIds } from './trainNowBonus7737.ts';
import { createTrainNowPressMemory } from "./trainNowPressMemory.js";
import { firstUnresolvedRaceDay } from "./trainingDateReadiness.js";


// #7982: the press times its steps; without a timer every step just runs.
const UNTIMED = { step: (_name, fn) => fn(), note: () => {} };

/**
 * #7982 trin 4a: milliseconds of the parts of one day field (fetch, count, save), for the
 * press's private timing line. The engine calls `lap(part)` when a part ends. Only numbers.
 */
export function createDayPartTimer({ clock = () => performance.now() } = {}) {
  let at = clock();
  const laps = [];
  return {
    laps,
    lap(part) {
      const now = clock();
      laps.push([part, Math.round(now - at)]);
      at = now;
    },
  };
}

const sortedDays = (gameDays) => [...new Set(gameDays ?? [])].filter(Number.isInteger).sort((a, b) => a - b);
const slotsOf = (map, id) => (map instanceof Map ? map.get(id) : map?.[id]) ?? [];

// An instant press can train up to, but cannot go past, the first unknown race load.
function freeDaysOf(days, slots, chronologicalSlots) {
  const nextRaceDay = firstUnresolvedRaceDay(slots);
  if (chronologicalSlots || nextRaceDay === -Infinity) return days.filter((day) => day < nextRaceDay);
  const taken = new Set(slots.map((slot) => Number(slot.gameDay)));
  return days.filter((day) => !taken.has(day));
}

/**
 * PURE: which race days does the press settle for which rider?
 * An instant press settles a race rider’s free fields before the first unresolved race field.
 * Without it the plan is exactly the #6461 plan: he waits for his whole date.
 * @returns {{ daysByRider: Record<string, number[]>, wholeDateRiderIds: string[],
 *   waitingRiderIds: string[], runs: Array<{ gameDay: number, riderIds: string[] }>,
 *   instantRiderIds?: string[] }}
 */
export function planWholeDayPress({ gameDays, riderIds, unresolvedSlotsByRider = {}, instant = false, chronologicalSlots = false }) {
  const days = sortedDays(gameDays);
  const daysByRider = {};
  const wholeDateRiderIds = [];
  const waitingRiderIds = [];
  for (const id of riderIds ?? []) {
    const slots = slotsOf(unresolvedSlotsByRider, id);
    const open = slots.length > 0;
    daysByRider[id] = open ? (instant ? freeDaysOf(days, slots, chronologicalSlots) : []) : [...days];
    (open ? waitingRiderIds : wholeDateRiderIds).push(id);
  }
  if (instant) {
    const instantRiderIds = waitingRiderIds.filter((id) => daysByRider[id].length > 0);
    const runs = days
      .map((gameDay) => ({ gameDay, riderIds: [...wholeDateRiderIds, ...instantRiderIds.filter((id) => daysByRider[id].includes(gameDay))] }))
      .filter((run) => run.riderIds.length > 0);
    return { daysByRider, wholeDateRiderIds, waitingRiderIds, runs, instantRiderIds };
  }
  const runs = wholeDateRiderIds.length ? days.map((gameDay) => ({ gameDay, riderIds: [...wholeDateRiderIds] })) : [];
  return { daysByRider, wholeDateRiderIds, waitingRiderIds, runs };
}

// #7737: stamped per rider, first press wins. It goes on before any of his race days
// settles, because the stamp is what lets the database take them out of order.
async function setInstantStamp({ supabase, tickDate, riderIds, at }) {
  if (!riderIds?.length) return;
  const { error } = await supabase.from(TRAIN_NOW_LOCK_TABLE).update({ instant_at: at })
    .eq("tick_date", tickDate).is("instant_at", null).in("rider_id", riderIds);
  if (error) throw new Error(`train-now instant stamp: ${error.message ?? error}`);
}

async function setWholeDayMark({ supabase, tickDate, riderIds, at }) {
  if (!riderIds.length) return;
  const { error } = await supabase.from(TRAIN_NOW_LOCK_TABLE).update({ whole_day_at: at })
    .eq("tick_date", tickDate).in("rider_id", riderIds);
  if (error) throw new Error(`train-now whole-day mark: ${error.message ?? error}`);
}

/**
 * The B press after the locks are written. `readReadiness()` re-reads the entries
 * (loadTrainingDateContext + resolveTrainingDateReadiness for `available`).
 * Returns { status, body } like runTrainNow.
 */
export async function settleWholeDayPress({
  supabase, team, season, now, tickDate, work, available, readiness, pressedAt, runDay, readReadiness, instant = false,
  timing = UNTIMED,
}) {
  const frozenRetry = instant ? [] : await timing.step("frozen_retry", () => loadTrainNowFrozenDateEntries({
    supabase, teamId: team.id, seasonId: season.id, tickDate, riderIds: available,
  }));
  if (frozenRetry.length) {
    const frozenIds = new Set(frozenRetry.map(row => row.rider_id));
    available = available.filter(id => frozenIds.has(id));
    instant = true;
  }
  const chronologicalSlots = work.chronological_slots_9248 === true;
  let plan = planWholeDayPress({ chronologicalSlots, gameDays: work.game_days, riderIds: available, unresolvedSlotsByRider: readiness.unresolvedSlotsByRider, instant });

  if (instant) {
    const { data, error } = frozenRetry.length ? { data: frozenRetry, error: null } : await timing.step("freeze", () => supabase.rpc("freeze_train_now_date_entries", {
      p_team_id: team.id, p_season_id: season.id, p_tick_date: tickDate,
      p_rider_ids: available, p_now: now.toISOString(),
    }));
    if (error || !Array.isArray(data) || data.length !== available.length
      || new Set(data.map((row) => row.rider_id)).size !== available.length
      || data.some((row) => !available.includes(row.rider_id) || !Array.isArray(row.slots))) {
      throw new Error(`train-now date eligibility: ${error?.message ?? "incomplete frozen roster"}`);
    }
    const after = await readReadiness();
    const frozenSlots = Object.fromEntries(data.map((row) => [row.rider_id, row.slots.filter(slot =>
      !(after.resolvedFrozenSlotsByRider?.[row.rider_id] ?? []).some(resolved => resolved.raceId === slot.raceId
        && Number(resolved.stageNumber) === Number(slot.stageNumber)))]));
    readiness = { ...after, unresolvedSlotsByRider: frozenSlots };
    plan = planWholeDayPress({ chronologicalSlots, gameDays: work.game_days, riderIds: available, unresolvedSlotsByRider: frozenSlots, instant });
  }
  // Shared lock: mark first, then read the entries again. An entry committed before
  // the mark is visible now; any later insert is skipped by the database guard.
  await timing.step("whole_day_mark", () => setWholeDayMark({ supabase, tickDate, riderIds: plan.wholeDateRiderIds, at: now.toISOString() }));
  const after = instant ? readiness : await readReadiness();
  const slipped = plan.wholeDateRiderIds.filter((id) => slotsOf(after.unresolvedSlotsByRider, id).length);
  const unresolvedSlotsByRider = { ...readiness.unresolvedSlotsByRider };
  if (slipped.length) {
    // Entered in the window: he is a race rider now and waits for his race.
    for (const id of slipped) unresolvedSlotsByRider[id] = slotsOf(after.unresolvedSlotsByRider, id);
    plan = planWholeDayPress({ chronologicalSlots, gameDays: work.game_days, riderIds: available, unresolvedSlotsByRider, instant });
  }
  // Every waiting rider is unmarked, not only the ones caught in this reread: a press
  // that marked a rider and then failed (reread or unmark) leaves a stale mark, and the
  // retry already sees him as a race rider. A marked race rider would be skipped by the
  // database on his next race save (Codex P1 on PR #7191). Only a waiting rider is
  // unmarked: no press settles a day for him before his race, so the mark protects nothing.
  if (plan.waitingRiderIds.length) {
    const { error } = await supabase.from(TRAIN_NOW_LOCK_TABLE).update({ whole_day_at: null })
      .eq("tick_date", tickDate).in("rider_id", plan.waitingRiderIds);
    if (error) throw new Error(`train-now whole-day unmark: ${error.message ?? error}`);
  }
  if (instant) {
    await timing.step("instant_stamp", async () => {
      const bonusIds = await loadTrainNowBonusRiderIds({ supabase, teamId: team.id, seasonId: season.id, tickDate, riderIds: available });
      await setInstantStamp({ supabase, tickDate, riderIds: [...new Set([...plan.instantRiderIds, ...bonusIds])], at: now.toISOString() });
    });
  }

  const settledDays = [];
  // #7982 trin 4a: what this press remembers between its day fields. It lives as long as this
  // call: a new press, another team or the evening run never sees it.
  const pressMemory = createTrainNowPressMemory();
  for (const [index, { gameDay, riderIds }] of plan.runs.entries()) {
    const parts = createDayPartTimer();
    try {
      await timing.step(`run_day_${index + 1}`, () => runDay({
        supabase, teamId: team.id, seasonId: season.id, seasonNumber: season.number,
        now, tickDateOverride: tickDate, gameDay, dateGameDays: work.game_days, executedBy: "manager",
        eligibleRiderIds: riderIds, unresolvedSlotsByRider,
        deadlineAt: readiness.deadlineAt.toISOString(), deadlineReached: false,
        // #7982 trin 3: the engine sends its independent reads at once for the press only.
        pressReads: true,
        ...(instant ? { instantPress: true } : {}),
        // #7982 trin 4a: fetch once, count every day field in the server, save as before.
        pressMemory, pressRuns: plan.runs, pressTimer: parts,
      }));
    } catch (err) {
      // #6839: the evening run holds this race day; it settles the rest.
      if (isTrainingReservationHeldError(err)) {
        return { status: 409, body: { error: "training_in_progress", tickDate, settledGameDays: settledDays, locked: true } };
      }
      throw err;
    } finally {
      // #7982 trin 4a: fetch, count and save inside the day field, in the same timing line.
      for (const [part, ms] of parts.laps) timing.note?.(`run_day_${index + 1}_${part}_ms`, ms);
    }
    settledDays.push(gameDay);
  }
  return {
    status: 200,
    body: {
      ok: true, tickDate, lockedAt: pressedAt, wholeDay: true,
      settledRiderIds: plan.wholeDateRiderIds, wholeDayRiderIds: plan.wholeDateRiderIds,
      afterRaceRiderIds: plan.waitingRiderIds,
      settledGameDays: settledDays, gameDays: work.game_days,
      ...(instant ? { instantRiderIds: plan.instantRiderIds } : {}),
    },
  };
}
