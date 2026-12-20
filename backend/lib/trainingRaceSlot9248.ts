// #9248 (ejer 8/12, M1): én loebsdag bruges hoejst én gang pr. rytter, og traening og loeb afregnes i
// loebsdagsraekkefoelge. Reglerne her er rene funktioner: hvilke felter maa afregnes nu, og hvilke
// venter paa rytterens naeste uafviklede etape. Databasens vaern staar i
// database/2026-12-17-9248-race-slot-guard.sql.
//
// `chronological` kommer fra datoens stempel (training_date_work.chronological_slots_9248), aldrig fra
// kontakten. Uden stemplet er hver funktion her praecis reglen fra #7737: et stemplet Traen nu-tryk
// tager alle frie felter paa én gang, ogsaa dem efter etapen.

export interface RaceSlot { gameDay?: number | string | null }
export type SlotsByRider = Map<string, RaceSlot[]> | Record<string, RaceSlot[] | undefined> | null | undefined;
interface DateWorkStamp { chronological_slots_9248?: boolean | null }

/** Datoens stempel. Mangler kolonnen (foer migrationen), er det den gamle raekkefoelge. */
export function isChronologicalDate(work: DateWorkStamp | null | undefined): boolean {
  return work?.chronological_slots_9248 === true;
}

export function slotsOf(map: SlotsByRider, riderId: string): RaceSlot[] {
  return (map instanceof Map ? map.get(riderId) : map?.[riderId]) ?? [];
}

const hasUnknownDay = (slots: readonly RaceSlot[]): boolean =>
  slots.some((slot) => slot?.gameDay == null || !Number.isInteger(Number(slot.gameDay)));

/** Rytterens foerste aabne loebsfelt. Uden aabne felter +Infinity; et felt uden kendt loebsdag: -Infinity. */
export function firstOpenRaceDay(slots: readonly RaceSlot[]): number {
  if (hasUnknownDay(slots)) return -Infinity;
  return slots.reduce((first, slot) => Math.min(first, Number(slot.gameDay)), Infinity);
}

/** Foer fristen venter en rytter med et aabent loebsfelt, medmindre han er stemplet og feltet er frit nu. */
export function notWaitingRiders<R extends { id: string }>({ riders, instantRiderIds, unresolvedSlotsByRider, deadlineReached, raceDay, chronological = false }: {
  riders: R[]; instantRiderIds: Set<string>; unresolvedSlotsByRider: SlotsByRider; deadlineReached: boolean; raceDay: number; chronological?: boolean;
}): R[] {
  if (deadlineReached) return riders;
  return riders.filter((rider) => {
    const open = slotsOf(unresolvedSlotsByRider, rider.id);
    if (!open.length) return true;
    if (!instantRiderIds.has(rider.id)) return false;
    return chronological ? raceDay < firstOpenRaceDay(open)
      : !open.some((slot) => slot?.gameDay == null || Number(slot.gameDay) === raceDay);
  });
}

/**
 * #7982: loebets session afregnes efter etapen. I raekkefoelge kan den foerst skrives, naar datoens
 * tidligere felter har en kvittering; ellers tager aftenkoerslen hele datoen i orden.
 */
export function hasEarlierReceipts({ riderId, raceDay, dateDays, receipts }: {
  riderId: string; raceDay: number; dateDays: readonly number[]; receipts: ReadonlyArray<{ rider_id: string; game_day: number }>;
}): boolean {
  return dateDays.every((day) => day >= raceDay || receipts.some((row) => row.rider_id === riderId && row.game_day === day));
}

/**
 * Trykket regner form og traethed foreloebigt paa rytterens sidste frie felt. Alle andre felter har
 * en kvittering, er et aabent loebsfelt eller venter (i raekkefoelge) paa et loebsfelt foer dem.
 */
export function countsProvisionalNow({ instantRider, instantPress, settlesCondition, dateDays, raceDay, dateReceiptOn, unresolvedSlots, chronological = false }: {
  instantRider: boolean; instantPress: boolean; settlesCondition: boolean; dateDays: readonly number[]; raceDay: number;
  dateReceiptOn: (day: number) => unknown; unresolvedSlots: readonly RaceSlot[]; chronological?: boolean;
}): boolean {
  if (!instantRider || !instantPress || settlesCondition) return false;
  const firstOpen = chronological ? firstOpenRaceDay(unresolvedSlots) : Infinity;
  return dateDays.every((day) => day === raceDay || !!dateReceiptOn(day)
    || unresolvedSlots.some((slot) => Number(slot.gameDay) === day) || (firstOpen > raceDay && day > firstOpen));
}

/**
 * Laeserne af den foreloebige dato: et frit felt uden kvittering efter rytterens foerste reserverede
 * loebsfelt er ikke en afbrudt dag. Det venter paa etapen og giver hverken belastning eller restitution endnu.
 */
export function waitsForEarlierStage({ day, reserved, chronological }: {
  day: number; reserved: ReadonlySet<number>; chronological: boolean;
}): boolean {
  return chronological && !reserved.has(day) && [...reserved].some((raceDay) => raceDay < day);
}

// #7737: a race day is free when no open slot sits on it. A slot without a known race day cannot be
// placed, so that rider keeps waiting for his race as before.
function freeDaysOf(days: number[], slots: RaceSlot[], chronological: boolean): number[] {
  if (hasUnknownDay(slots)) return [];
  if (chronological) return days.filter((day) => day < firstOpenRaceDay(slots));
  const taken = new Set(slots.map((slot) => Number(slot.gameDay)));
  return days.filter((day) => !taken.has(day));
}

export interface WholeDayPressPlan {
  daysByRider: Record<string, number[]>;
  wholeDateRiderIds: string[];
  waitingRiderIds: string[];
  runs: Array<{ gameDay: number; riderIds: string[] }>;
  instantRiderIds?: string[];
}

/**
 * PURE: which race days does the press settle for which rider?
 * `instant` (#7737): a rider with an open race slot also settles his free race days now; with
 * `chronological` (#9248) only those before his first open race slot.
 * Without `instant` the plan is exactly the #6461 plan: he waits for his whole date.
 */
export function planWholeDayPress({ gameDays, riderIds, unresolvedSlotsByRider = {}, instant = false, chronological = false }: {
  gameDays: number[] | null | undefined; riderIds: string[] | null | undefined; unresolvedSlotsByRider?: SlotsByRider; instant?: boolean; chronological?: boolean;
}): WholeDayPressPlan {
  const days = [...new Set(gameDays ?? [])].filter(Number.isInteger).sort((a, b) => a - b);
  const daysByRider: Record<string, number[]> = {};
  const wholeDateRiderIds: string[] = [];
  const waitingRiderIds: string[] = [];
  for (const id of riderIds ?? []) {
    const slots = slotsOf(unresolvedSlotsByRider, id);
    const open = slots.length > 0;
    daysByRider[id] = open ? (instant ? freeDaysOf(days, slots, chronological) : []) : [...days];
    (open ? waitingRiderIds : wholeDateRiderIds).push(id);
  }
  if (instant) {
    // #9248 (Codex P1): in race-day order a rider whose first stage is on the date's first slot has
    // nothing to settle now, but he still needs the stamp: the resume before his next stage only takes
    // stamped riders, and the slots between his stages train there. Without the order, unchanged.
    const instantRiderIds = waitingRiderIds.filter((id) => daysByRider[id].length > 0
      || (chronological && !hasUnknownDay(slotsOf(unresolvedSlotsByRider, id))));
    const runs = days
      .map((gameDay) => ({ gameDay, riderIds: [...wholeDateRiderIds, ...instantRiderIds.filter((id) => daysByRider[id].includes(gameDay))] }))
      .filter((run) => run.riderIds.length > 0);
    return { daysByRider, wholeDateRiderIds, waitingRiderIds, runs, instantRiderIds };
  }
  const runs = wholeDateRiderIds.length ? days.map((gameDay) => ({ gameDay, riderIds: [...wholeDateRiderIds] })) : [];
  return { daysByRider, wholeDateRiderIds, waitingRiderIds, runs };
}

/**
 * Hvad svarede databasens vaern paa en afregning? Intet er skrevet i nogen af tilfaeldene.
 * "busy": startlisten skrives netop nu. "reserved": et loeb ejer feltet, saa laesningen var for gammel.
 */
export function raceSlotRejection(error: { code?: string; message?: string } | null | undefined): "busy" | "reserved" | null {
  const message = String(error?.message ?? "");
  if (message.includes("selection_save_busy:")) return "busy";
  if (message.includes("training_race_slot_reserved:")) return "reserved";
  return null;
}
