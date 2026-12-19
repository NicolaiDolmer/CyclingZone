// backend/lib/seasonDigestText.js
// #9514 · Teksterne til de to beskeder fra sæsonskiftet, der kræver handling, når
// de sendes som push: bestyrelsens årsmøde og hold uden ryttere nok.
// Indbakken viser samme nøgler (frontend/src/lib/inboxDigests.ts), så push og
// indbakke siger det samme. Ren tekst: ingen opslag og ingen skrivning.

import { translate } from "./i18nServer.js";
import { MANDATE_OPENED_MESSAGE_CODES } from "./boardMandateEngine.js";

export const SEASON_DIGEST_FLAG_KEY = "season_digest_9514";
/** Push-typer, hvis tekst kan ændre sig med kontakten (ellers læses den ikke). */
export const SEASON_DIGEST_PUSH_TYPES = new Set(["squad_below_minimum", "board_update"]);

const SQUADS = ["senior", "u23", "junior"];
const MEETING_CODES = new Set(Object.values(MANDATE_OPENED_MESSAGE_CODES));
/**
 * Bestyrelsens beskeder, der hører til skiftet. Samme sæt som Indbakkens
 * SEASON_BOARD_CODES (frontend/src/lib/inboxDigestGroups.ts); i drift findes kun
 * backend/, så det står her, og seasonDigestContract.test.js holder dem ens.
 */
export const SEASON_BOARD_CODES = new Set([
  "notif.divisionPromoted.message",
  "notif.divisionRelegated.message",
  "notif.poolReseeded.message",
  "notif.boardSeasonReport.messageGain",
  "notif.boardSeasonReport.messageLoss",
  "notif.boardMidReview.message",
  "notif.boardPlanExpired.message",
]);

const paramsOf = (notification) => notification?.metadata?.messageParams ?? {};

/**
 * Årsmødet i bunken, eller null. Det går kun forud for skiftets egne beskeder:
 * er den nyeste en anden (fx negativ saldo), vises den som hidtil.
 */
export function boardMeetingText(notifications, language) {
  const newestCode = notifications.at(-1)?.metadata?.messageCode;
  if (!MEETING_CODES.has(newestCode) && !SEASON_BOARD_CODES.has(newestCode)) return null;
  const meeting = [...notifications].reverse().find((n) =>
    MEETING_CODES.has(n?.metadata?.messageCode) && Number.isInteger(paramsOf(n).days) && paramsOf(n).days >= 1);
  if (!meeting) return null;
  return {
    title: translate("notif.digest.boardMeeting.title", {}, { language }),
    body: translate("notif.digest.boardMeeting.message", { days: paramsOf(meeting).days }, { language }),
  };
}

/**
 * Holdene med for få ryttere i den nyeste beskeds sæson. Null, når den nyeste
 * ikke selv er en holdbesked med tal: typen bruges også til hastebeskeden før
 * løbsstart (seniorStartReminder.js), og den må ikke skjules af en ældre, ulæst.
 */
export function missingSquadText(notifications, language) {
  const usable = notifications.filter((n) => {
    const { count, min } = paramsOf(n);
    return SQUADS.includes(n?.metadata?.squad) && Number.isInteger(n.metadata.seasonNumber)
      && Number.isInteger(count) && Number.isInteger(min) && count < min;
  });
  const newest = notifications.at(-1);
  if (!newest || usable.at(-1) !== newest) return null;
  const season = newest.metadata.seasonNumber;
  const squads = SQUADS.flatMap((squad) => {
    const latest = usable.filter((n) => n.metadata.seasonNumber === season && n.metadata.squad === squad).at(-1);
    return latest ? [{ squad, ...paramsOf(latest) }] : [];
  });
  const [{ squad, count, min }] = squads;
  if (squads.length === 1) {
    return {
      title: translate(`notif.digest.squadMissing.title.${squad}`, { missing: min - count }, { language }),
      body: translate("notif.digest.squadMissing.message", { count, min }, { language }),
    };
  }
  const entries = squads.map((s) => translate(`notif.digest.squadMissing.entry.${s.squad}`, { count: s.count }, { language }));
  return {
    title: translate("notif.digest.squadMissing.titleMany", { count: squads.length }, { language }),
    body: translate("notif.digest.squadMissing.messageMany", {
      squads: new Intl.ListFormat(language, { style: "long", type: "conjunction" }).format(entries), min,
    }, { language }),
  };
}
