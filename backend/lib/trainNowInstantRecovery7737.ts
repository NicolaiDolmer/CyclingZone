// Resume only durable, stamped free slots before the race loads entrant abilities.
// Reuses the registered frozen roster; no flag read, new freeze, or manager request.
// #9248: on a date stamped for race-day order, only free slots before this stage are resumed, and a
// slot between two stages (43 ridden, 44 free, 45 next) settles once the earlier stage has run.
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadTrainNowFrozenDateSlots, loadTrainNowInstantRiderIds } from "./trainNowLock.js";
import { loadStageStart } from "./riderFatigueNow.js";
import { SUPABASE_IN_CHUNK_SIZE } from "./supabasePagination.js";
import { readAll, type PagedQuery } from "./readAll.ts";
import { trainingDateDeadline } from "./trainingDateReadiness.js";
import { isChronologicalDate } from "./trainingRaceSlot9248.ts";

interface FrozenSlot { raceId: string; stageNumber: number; gameDay: number }
interface FrozenRider { rider_id: string; slots: FrozenSlot[] }
interface DateLock { rider_id: string; team_id: string }
interface DateWork {
  status: string; game_days: number[]; expected_rider_ids: string[]; quarantined_rider_ids?: string[] | null;
  chronological_slots_9248?: boolean | null;
}
interface SlotRow { rider_id: string; game_day: number }

async function checked<T>(query: PromiseLike<{ data: unknown; error: { message?: string } | null }>, source: string): Promise<T[]> {
  const { data, error } = await query;
  if (error || !Array.isArray(data)) throw new Error(source + ": " + (error?.message ?? "missing rows"));
  return data;
}

export async function recoverInstantTrainingBeforeStage({ supabase, raceId, stageNumber, seasonId, seasonNumber, now }: {
  supabase: SupabaseClient; raceId: string; stageNumber: number; seasonId: string; seasonNumber: number; now: Date;
}): Promise<void> {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new Error("instant recovery requires now");
  const start = await loadStageStart({ supabase, raceId, stageNumber });
  if (!start) return;
  const frozen: FrozenRider[] = await loadTrainNowFrozenDateSlots({ supabase, seasonId, tickDate: start.tickDate });
  const ids = frozen.filter(row => row.slots.some(slot => slot.raceId === raceId)).map(row => row.rider_id);
  if (!ids.length) return;
  const stamped = new Set<string>();
  for (let i = 0; i < ids.length; i += SUPABASE_IN_CHUNK_SIZE) {
    for (const id of await loadTrainNowInstantRiderIds({ supabase, riderIds: ids.slice(i, i + SUPABASE_IN_CHUNK_SIZE), tickDate: start.tickDate })) stamped.add(id);
  }
  if (!stamped.size) return;
  // One lock per rider on the date: rider_id is the keyset key.
  const locks = await readAll<DateLock>(() => supabase.from("training_train_now_locks")
    .select("rider_id, team_id").eq("season_id", seasonId).eq("tick_date", start.tickDate) as unknown as PagedQuery, { key: "rider_id" });
  const { runTeamTrainingDay } = await import("./dailyTrainingEngine.js");
  for (const teamId of new Set(locks.filter(row => stamped.has(row.rider_id)).map(row => row.team_id))) {
    // pagination-safe: one exact frozen team/season/date work key.
    const workRows = await checked<DateWork>(supabase.from("training_date_work").select("*")
      .eq("team_id", teamId).eq("season_id", seasonId).eq("tick_date", start.tickDate), "instant recovery work");
    const work = workRows[0];
    if (workRows.length !== 1 || !Array.isArray(work.game_days) || work.game_days.length !== 5
      || !Array.isArray(work.expected_rider_ids)) throw new Error("instant recovery requires frozen work");
    if (work.status === "complete" || work.status === "needs_reconciliation") continue;
    const riders = locks.filter(row => row.team_id === teamId && stamped.has(row.rider_id)
      && work.expected_rider_ids.includes(row.rider_id) && !(work.quarantined_rider_ids ?? []).includes(row.rider_id));
    const slots: Record<string, FrozenSlot[]> = Object.fromEntries(riders.map(row =>
      [row.rider_id, frozen.find(f => f.rider_id === row.rider_id)?.slots ?? []]));
    if (Object.values(slots).some(list => list.some(slot => !Number.isInteger(Number(slot.gameDay))
      || !work.game_days.includes(Number(slot.gameDay))))) throw new Error("instant recovery requires known frozen slots");
    // pagination-safe: one frozen team roster times five date slots.
    const receipts = await checked<SlotRow>(supabase.from("training_rider_ticks").select("rider_id, game_day")
      .eq("season_id", seasonId).eq("tick_date", start.tickDate).eq("team_id", teamId), "instant recovery receipts");
    const hasReceipt = (riderId: string, gameDay: number) => receipts.some(row => row.rider_id === riderId && Number(row.game_day) === gameDay);
    const chronological = isChronologicalDate(work);
    const { open, cancelled } = chronological ? await withoutRiddenSlots({ supabase, slots }) : { open: slots, cancelled: new Set<string>() };
    const gameDays = [...work.game_days].sort((a, b) => a - b).filter(day => !chronological || day < Number(start.gameDay));
    for (const gameDay of gameDays) {
      // A race slot is never resumed as training here, ridden or not; the date's own close takes it.
      // A cancelled race holds no slot (#9205), so its slot trains in order like any free one.
      const eligibleRiderIds = riders.filter(row => !slots[row.rider_id].some(slot => Number(slot.gameDay) === gameDay && !cancelled.has(slot.raceId))
        && !hasReceipt(row.rider_id, gameDay)).map(row => row.rider_id);
      if (!eligibleRiderIds.length) continue;
      await runTeamTrainingDay({ supabase, teamId, seasonId, seasonNumber, now,
        tickDateOverride: start.tickDate, gameDay, dateGameDays: work.game_days,
        executedBy: "assistant", eligibleRiderIds, unresolvedSlotsByRider: open, instantPress: true,
        deadlineAt: trainingDateDeadline(start.tickDate).toISOString(), deadlineReached: false });
    }
  }
}

/**
 * The frozen slots whose stage has no recorded start field yet. A stage that has run, or a cancelled race
 * (#9205: it never gets a run row, and readiness already releases it), holds nobody back.
 */
async function withoutRiddenSlots({ supabase, slots }: {
  supabase: SupabaseClient; slots: Record<string, FrozenSlot[]>;
}): Promise<{ open: Record<string, FrozenSlot[]>; cancelled: Set<string> }> {
  const raceIds = [...new Set(Object.values(slots).flat().map(slot => slot.raceId))];
  if (!raceIds.length) return { open: slots, cancelled: new Set() };
  // pagination-safe: a few races on one date, at most 21 stages each.
  const runs = await checked<{ race_id: string; stage_number: number }>(supabase.from("race_simulation_runs")
    .select("race_id, stage_number").in("race_id", raceIds), "instant recovery stages");
  // pagination-safe: the few races on one date.
  // schema-columns-ok: races.cancelled_at comes with database/2026-12-05-9205-race-cancelled-no-field.sql.
  const races = await checked<{ id: string; cancelled_at: string | null }>(supabase.from("races")
    .select("id, cancelled_at").in("id", raceIds), "instant recovery races");
  const cancelled = new Set(races.filter(race => race.cancelled_at).map(race => race.id));
  const ridden = (slot: FrozenSlot) => cancelled.has(slot.raceId)
    || runs.some(run => run.race_id === slot.raceId && Number(run.stage_number) === Number(slot.stageNumber));
  return { open: Object.fromEntries(Object.entries(slots).map(([id, list]) => [id, list.filter(slot => !ridden(slot))])), cancelled };
}
