// #8931 "Deltag": beskeden til et hold, der har ventet i køen og nu har fået sin plads.
// Et hold, der får pladsen med det samme, ser det på siden og får ingen besked.
// Typen er admin_notice, så notifications_type_check ikke skal ændres; metadata.youthSquad giver linket.
import { notifyTeamOwner } from "./notificationService.js";
import { shortRaceDate } from "./i18nServer.js";
import type { YouthSquad } from "./youthSeasonGroups8931.ts";

export interface SeatNotice {
  squad: YouthSquad; group: string;
  /** Gruppens næste løb og dets danske kalenderdag (YYYY-MM-DD); null, når der ikke er flere løb i gruppen. */
  race: { name: string; date: string } | null;
}

const SQUAD_EN: Record<YouthSquad, string> = { junior: "junior", u23: "U23" };
export function buildYouthSeatNotice({ squad, group, race }: SeatNotice) {
  return {
    type: "admin_notice",
    title: `You're in ${SQUAD_EN[squad]} group ${group}`,
    message: race ? `The next race in your group is ${race.name} on ${shortRaceDate(race.date, "en")}.` : "There are no more races in your group this season.",
    metadata: {
      youthSquad: squad,
      titleCode: `notif.youthSeat.title.${squad}`, titleParams: { group },
      ...(race ? { messageCode: "notif.youthSeat.message", messageParams: { race: race.name, raceDate: race.date } }
        : { messageCode: "notif.youthSeat.messageNoRace", messageParams: {} }),
    },
  };
}

export async function notifyYouthSeat({ supabase, teamId, now, notify = notifyTeamOwner, ...notice }: SeatNotice & {
  supabase: unknown; teamId: string; now: Date; notify?: (payload: any) => Promise<unknown>;
}) {
  return notify({ supabase, teamId, now, ...buildYouthSeatNotice(notice) });
}
