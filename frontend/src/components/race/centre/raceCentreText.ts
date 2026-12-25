// #9723 · Små fælles tekster til Løbscenterets rækker og det øverste løb.
import type { TFunction } from "i18next";
import { formatClock24 } from "../../../lib/intlLocale.ts";
import { divisionLabel } from "../../../lib/divisionLabel.ts";
import { formatDate } from "../../../lib/intl.js";
import { relativeDayKey } from "../../../lib/stageScheduleConfig.js";
import type { CentreDivision } from "../../../data/raceCentreData.ts";
import type { CentreRace, SelectionStatus } from "./raceCentreModel.ts";

export const raceHref = (race: CentreRace) => `/races/${race.raceId}?stage=${race.stageNumber}`;
/** Klokkeslæt i spillerens egen tid, som på Dashboard (#9090). */
export const clockTime = (ms: number) => formatClock24(ms);

/** "Etape 5 af 8 · Division 2 A" */
export function raceMeta(race: CentreRace, divisions: readonly CentreDivision[], t: TFunction): string {
  const division = divisions.find((d) => d.id === race.divisionId);
  return [
    race.totalStages > 1 ? t("raceCentre.stageLabel", { number: race.stageNumber, total: race.totalStages }) : t("raceCentre.oneDayLabel"),
    divisionLabel(division?.label),
  ].filter(Boolean).join(" · ");
}

const ownDayKey = (ms: number, nowMs: number) =>
  relativeDayKey(new Date(ms), new Date(nowMs), new Intl.DateTimeFormat().resolvedOptions().timeZone);
/** Er løbet i dag på spillerens eget ur? Spillets dag kan være en anden langt fra Danmark. */
export const startsOnOwnToday = (ms: number, nowMs: number) => ownDayKey(ms, nowMs) === "today";

/** "I dag kl. 19:00", "I morgen kl. 12:00" eller "lørdag 24. december kl. 12:00" */
export function startText(ms: number, nowMs: number, t: TFunction): string {
  const relative = ownDayKey(ms, nowMs);
  const day = relative
    ? t(`detail.stageSchedule.${relative}`)
    : formatDate(new Date(ms), null as unknown as string, { weekday: "long", day: "numeric", month: "long" });
  return t("raceCentre.v2.startsAt", { day: day.charAt(0).toUpperCase() + day.slice(1), time: clockTime(ms) });
}

/** Linjens status. undefined = udtagelsen hentes stadig. */
export function rowStatus(race: CentreRace, own: boolean, selection: SelectionStatus | null | undefined, t: TFunction): string | undefined {
  if (race.state === "cancelled") return t("detail.cancelledStatus");
  const absence = own ? race.absence ?? selection?.absence : null;
  if (absence) return t(`racehub.status.${absence}`);
  if (own && !race.riding && race.state !== "upcoming") return t("raceCentre.v2.notRiding");
  if (!own || race.state !== "upcoming") return t(`raceCentre.state.${race.state}`);
  if (selection === undefined) return undefined;
  if (selection === null) return t("raceCentre.state.upcoming");
  return t(selection.complete ? "racehub.status.full" : "racehub.status.understaffed", { selected: selection.selected, target: selection.max });
}

/** Præcis én handling pr. løb. Alle fører til løbets egen side. */
export function raceAction(race: CentreRace, own: boolean, selection: SelectionStatus | null | undefined, t: TFunction): string {
  if (race.state === "live") return t("raceCentre.action.watchLive");
  if (race.state === "finished") return t("raceCentre.action.fullResult");
  if (race.state === "cancelled" || !own || race.absence || selection?.absence) return t("raceCentre.action.viewRace");
  return selection && !selection.complete ? t("raceCentre.v2.pickRiders") : t("raceCentre.action.reviewTactics");
}
