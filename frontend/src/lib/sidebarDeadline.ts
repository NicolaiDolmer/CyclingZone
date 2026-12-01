import type { SelectionReminderRace } from "./selectionReminder.ts";

export type { SelectionReminderRace };

export function pickNextSidebarDeadline(races: readonly SelectionReminderRace[], now: number): SelectionReminderRace | null {
  let next: SelectionReminderRace | null = null;
  let nextAt = Infinity;
  for (const race of races) {
    const at = Date.parse(race.deadline_at);
    if (at > now && at < nextAt) {
      next = race;
      nextAt = at;
    }
  }
  return next;
}
