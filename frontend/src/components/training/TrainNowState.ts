// "Train now" (#4847, design 29/9) - pure state for the training page.
//
// The server decides whether the press exists for the viewer (stage flag
// `training_train_now`, evaluated against beta status). When it does, the page's
// ONE gold button becomes "Train now": it is available the whole date until the
// press or the evening settlement, not only after the last race.

import { isPreviousDateSettlingError } from "../../lib/previousDateSettling.ts";

export type TrainNowStatus = {
  enabled: boolean;
  available: boolean;
  reason: string | null;
  tickDate: string | null;
  locked: boolean;
  lockedAt: string | null;
  settled: boolean;
  // #6139: the team's races with a stage today, so the button can say which race selection it locks.
  // #7737: stageRun = today's stage already ran, so the race can no longer carry fatigue from a press.
  todayRaces: Array<{ id: string; name: string | null; stageRun?: boolean }>;
  // #6740: today's races where a press leaves the team below the start floor (fit = fit riders selected).
  shortRaces: TrainNowShortRace[];
  // #8933: today's youth races the squad can never field (below the start floor whatever the press
  // does). Not warned about; the page sends them with its yes so the press does not ask about them.
  cannotStartRaceIds: string[];
  // #7737 part 3: the instant switch is on, so the press trains now and the copy says so.
  instant: boolean;
  // #9704: the season cutover is running and opens this season; training is closed for a few minutes.
  openingSeason?: number;
};

// startsShort (#6740 rule B): the team had the floor, injuries took it below; it still starts with `fit`.
export type TrainNowShortRace = { id: string; name: string | null; fit: number; entered: number; min: number; startsShort?: boolean };

export type TrainNowPressResult = {
  settledRiderIds: string[];
  afterRaceRiderIds: string[];
  settledGameDays?: number[];
  // #7737: with instant on, racing riders who also trained their free fields now.
  instantRiderIds?: string[];
};

/**
 * #6006: the press's immediate effect, for "X riders trained now, Y waiting for
 * their race". Null when nothing could settle now (a date with one race day keeps
 * that day for the evening, I4), so the line never claims training that did not run.
 * #7737: with instant on, a racing rider who trained his free fields counts as trained,
 * and "waiting" is only those trained riders who still race today.
 */
export function trainNowPressCounts(
  result: TrainNowPressResult | null,
  instant = false,
): { trained: number; waiting: number } | null {
  if (!result) return null;
  if (Array.isArray(result.settledGameDays) && result.settledGameDays.length === 0) return null;
  if (instant && Array.isArray(result.instantRiderIds)) {
    const racing = new Set(result.afterRaceRiderIds);
    const trainedNow = new Set([...result.settledRiderIds, ...result.instantRiderIds]);
    if (!trainedNow.size) return null;
    return { trained: trainedNow.size, waiting: result.instantRiderIds.filter((id) => racing.has(id)).length };
  }
  const trained = result.settledRiderIds.length;
  if (!trained) return null;
  return { trained, waiting: result.afterRaceRiderIds.length };
}

export const TRAIN_NOW_OFF: TrainNowStatus = {
  enabled: false, available: false, reason: "flag_off", tickDate: null, locked: false, lockedAt: null, settled: false,
  todayRaces: [], shortRaces: [], cannotStartRaceIds: [], instant: false,
};

// `=== true` everywhere: an older backend without the route gives the old page.
export function parseTrainNowStatus(data: unknown): TrainNowStatus {
  if (!data || typeof data !== "object") return TRAIN_NOW_OFF;
  const d = data as Record<string, unknown>;
  if (d.enabled !== true) return TRAIN_NOW_OFF;
  return {
    enabled: true,
    available: d.available === true,
    reason: typeof d.reason === "string" ? d.reason : null,
    tickDate: typeof d.tickDate === "string" ? d.tickDate : null,
    locked: d.locked === true,
    lockedAt: typeof d.lockedAt === "string" ? d.lockedAt : null,
    settled: d.settled === true,
    todayRaces: Array.isArray(d.todayRaces)
      ? d.todayRaces.filter((r): r is { id: string; name: string | null; stageRun?: boolean } =>
        !!r && typeof (r as { id?: unknown }).id === "string")
        .map((r) => ({ id: r.id, name: typeof r.name === "string" ? r.name : null, ...(r.stageRun === true ? { stageRun: true } : {}) }))
      : [],
    shortRaces: parseShortRaces(d.shortRaces),
    cannotStartRaceIds: Array.isArray(d.cannotStartRaceIds)
      ? d.cannotStartRaceIds.filter((id): id is string => typeof id === "string")
      : [],
    instant: d.instant === true,
    ...(Number.isInteger(d.openingSeason) ? { openingSeason: Number(d.openingSeason) } : {}),
  };
}

export function parseShortRaces(value: unknown): TrainNowShortRace[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((r): r is Record<string, unknown> => !!r && typeof (r as { id?: unknown }).id === "string")
    .map((r) => ({
      id: r.id as string,
      name: typeof r.name === "string" ? r.name : null,
      fit: Number.isFinite(r.fit) ? Number(r.fit) : 0,
      // Ældre backend uden `entered`: antag at de raske er de udtagne.
      entered: Number.isFinite(r.entered) ? Number(r.entered) : (Number.isFinite(r.fit) ? Number(r.fit) : 0),
      min: Number.isFinite(r.min) ? Number(r.min) : 6,
      startsShort: r.startsShort === true,
    }));
}

/**
 * #6740: the warning lines under the button, one per race the press would leave below
 * the floor. Only while the press is possible; never after it (nothing to decide then).
 */
export function trainNowWarnings(status: TrainNowStatus): Array<{ key: string; params: Record<string, string | number> }> {
  if (!status.enabled || !status.available) return [];
  return status.shortRaces.map((r) => ({
    key: r.startsShort ? "trainNow.shortRaceStarts" : r.entered > 0 ? "trainNow.shortRace" : "trainNow.shortRaceEmpty",
    params: { race: r.name ?? "", fit: r.fit, min: r.min },
  }));
}

/** #6740: ask before pressing when the press costs a race start. */
export function trainNowNeedsConfirm(status: TrainNowStatus): boolean {
  return trainNowWarnings(status).length > 0 || trainNowInstantConfirm(status);
}

/** #7737 part 3: an instant press with a race still to run today: its fatigue carries into that race, so ask once. */
export function trainNowInstantConfirm(status: TrainNowStatus): boolean {
  return status.enabled && status.available && status.instant && status.todayRaces.some((r) => !r.stageRun);
}

type DayClose = { open?: boolean | null; opensAtHour?: number } | null | undefined;

/**
 * The inputs the page's existing gold-button logic (primaryActionFor/canRunToday)
 * reads. With the press enabled, "trained today" means "the date is decided"
 * and the gate is the press's own availability, not the evening window.
 */
export function trainNowRunGate(
  status: TrainNowStatus,
  fallback: { trainedToday: boolean; dayClose: DayClose },
): { trainedToday: boolean; dayClose: DayClose } {
  if (!status.enabled) return fallback;
  return {
    trainedToday: status.locked || status.settled,
    dayClose: { ...(fallback.dayClose ?? {}), open: status.available },
  };
}

/**
 * #7982: did the press get lost on the way back? A press takes ~20 s on the server
 * and a phone can give up (tab in background, connection dropped) while the server
 * finishes. Then there is no HTTP answer at all, or no error code from our backend.
 */
export function trainNowPressDropped(res: { networkError?: boolean; status: number; data: unknown }): boolean {
  if (res.networkError || res.status === 0) return true;
  const code = (res.data as { error?: unknown } | null)?.error;
  return res.status >= 500 && typeof code !== "string";
}

/** #7982: after a dropped press, the fresh status says whether it landed (the lock is written early). */
export function trainNowPressLanded(next: TrainNowStatus | null): boolean {
  return next?.locked === true || next?.settled === true;
}

/** Which short line sits under the button. Keys live in training.json `trainNow.*`. */
export function trainNowNoteKeys(
  status: TrainNowStatus,
  result: TrainNowPressResult | null,
  error: string | null,
  bonusOn = false,
  showExplanation = true,
): string[] {
  if (!status.enabled) return [];
  if (error) {
    if (error === "previous_date_open") return ["trainNow.previousOpen"];
    if (error === "no_race_day_today") return ["trainNow.noRaceDay"];
    if (error === "date_settled") return ["trainNow.settled"];
    // #7982: "could not be locked" is the old lock model; the instant press trains.
    return [status.instant ? "trainNow.errorInstant" : "trainNow.error"];
  }
  if (status.settled) return ["trainNow.settled"];
  if (status.locked) {
    const counts = trainNowPressCounts(result, status.instant);
    const lockedKey = status.instant ? "trainNow.lockedInstant" : "trainNow.locked";
    if (counts) {
      const resultKey = status.instant ? "trainNow.pressResultInstant" : counts.waiting > 0 ? "trainNow.pressResult" : "trainNow.pressResultAll";
      return [resultKey, lockedKey];
    }
    return result && result.afterRaceRiderIds.length > 0
      ? [lockedKey, ...(status.instant ? [] : ["trainNow.afterRace"])]
      : [lockedKey];
  }
  if (status.reason === "previous_date_open") return ["trainNow.previousOpen"];
  if (status.reason === "season_opening") return ["trainNow.seasonOpening"];
  if (status.reason === "no_race_day_today") return ["trainNow.noRaceDay"];
  if (!showExplanation) return [];
  // #8430: with the Train now bonus on, the line before the press names the one reason to press.
  if (status.instant) return [bonusOn ? "trainNow.helperInstantBonus" : "trainNow.helperInstant"];
  return [status.todayRaces.some((r) => r.name) ? "trainNow.helperRace" : "trainNow.helper"];
}

/** #6139: the race names a press locks today, for the helper line ("Tour A, Tour B"). */
export function trainNowRaceNames(status: TrainNowStatus): string {
  return status.todayRaces.map((r) => r.name).filter(Boolean).join(", ");
}

/**
 * #6139: a save refused by the Train now plan lock says so ("today's fields are locked,
 * you can still change tomorrow") instead of the generic "could not save".
 */
export function trainNowSaveErrorKey(error: string | null | undefined, fallbackKey: string): string | null {
  if (error === "train_now_locked") return "trainNow.planLocked";
  // #9435 ("Én besked øverst"): the stripe at the top says it; the surface shows nothing.
  if (isPreviousDateSettlingError(error)) return null;
  return fallbackKey;
}

/**
 * #8933: the ids a press sends as already answered: the races the page asked about (the
 * player's yes) plus the races the squad can never field (nothing for the player to decide).
 */
export function trainNowConfirmIds(confirmed: string[], cannotStartRaceIds: string[]): string[] {
  return [...new Set([...(confirmed ?? []), ...(cannotStartRaceIds ?? [])])];
}

/**
 * #8933: the press's own re-check lists every race below the floor. Drop the ones the fresh
 * read-only check says the squad can never field; what is left is for the player to decide.
 */
export function trainNowShortRacesToAsk(serverShortRaces: TrainNowShortRace[], cannotStartRaceIds: string[]): TrainNowShortRace[] {
  const cannot = new Set(cannotStartRaceIds ?? []);
  return (serverShortRaces ?? []).filter((race) => !cannot.has(race.id));
}
