// #8931 "Deltag": beskeden til et hold, der har ventet i køen og nu har fået sin plads.
// Et hold, der får pladsen med det samme, ser det på siden og får ingen besked.
import { notifyTeamOwner } from "./notificationService.js";
import { buildYouthSeatNotice, type SeatNotice } from "./youthSeatNoticeText.ts";

export async function notifyYouthSeat({ supabase, teamId, now, notify = notifyTeamOwner, ...notice }: SeatNotice & {
  supabase: unknown; teamId: string; now: Date; notify?: (payload: any) => Promise<unknown>;
}) {
  return notify({ supabase, teamId, now, ...buildYouthSeatNotice(notice) });
}
