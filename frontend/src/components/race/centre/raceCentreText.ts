// #9723 · Små fælles tekster til Løbscenterets rækker og det øverste løb.
import type { TFunction } from "i18next";
import { formatClock24 } from "../../../lib/intlLocale.ts";
import { divisionLabel } from "../../../lib/divisionLabel.ts";
import { formatDate } from "../../../lib/intl.js";
import { formatCountdown, relativeDayKey } from "../../../lib/stageScheduleConfig.js";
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

/** Løbets tilstand: altid synlig. Et kommende løb viser nedtællingen, som på det øverste løb. */
export function rowState(race: CentreRace, nowMs: number, t: TFunction): string {
  if (race.state === "cancelled") return t("detail.cancelledStatus");
  if (race.state === "upcoming") return formatCountdown(race.scheduledMs, nowMs, t);
  return t(`raceCentre.state.${race.state}`);
}

/** Holdets egen status under tilstanden. undefined = udtagelsen hentes stadig, null = intet at sige. */
export function rowDetail(race: CentreRace, own: boolean, selection: SelectionStatus | null | undefined, t: TFunction): string | null | undefined {
  if (!own || race.state === "cancelled") return null;
  const absence = race.absence ?? selection?.absence;
  if (absence) return t(`racehub.status.${absence}`);
  if (race.state !== "upcoming") return race.riding ? null : t("raceCentre.v2.notRiding");
  if (selection === undefined) return undefined;
  if (selection === null) return t("raceCentre.card.lineupUnknown");
  return t(selection.complete ? "raceCentre.card.lineupReady" : "raceCentre.card.lineupIncomplete", { selected: selection.selected, max: selection.max });
}

/** Løb uden egne ryttere har en stille indgang (ejer-valg 1A). */
export const isQuiet = (race: CentreRace, own: boolean): boolean => !own || (race.state !== "upcoming" && race.riderIds.length === 0);

/** Løbets navn er et link som på det gamle Løbscenter; mindst 44 px højt på touch uden at fylde mere. */
export const NAME_LINK = "hover:text-cz-accent-t pointer-coarse:-my-3 pointer-coarse:py-3";

/** Præcis én handling pr. løb. Alle fører til løbets egen side. undefined = udtagelsen hentes stadig. */
export function raceAction(race: CentreRace, own: boolean, selection: SelectionStatus | null | undefined, t: TFunction): string | undefined {
  if (race.state === "finished") return t("raceCentre.action.fullResult");
  if (race.state === "live") return t(isQuiet(race, own) ? "raceCentre.action.viewRace" : "raceCentre.action.watchLive");
  if (race.state === "cancelled" || !own || race.absence || selection?.absence) return t("raceCentre.action.viewRace");
  if (selection === undefined) return undefined;
  return t(selection && !selection.complete ? "raceCentre.v2.pickRiders" : "raceCentre.action.reviewTactics");
}
