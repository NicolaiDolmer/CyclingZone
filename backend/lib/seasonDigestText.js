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

const paramsOf = (notification) => notification?.metadata?.messageParams ?? {};

/** Årsmødet i bunken, eller null. Andre bestyrelsesbeskeder ligger i indbakken. */
export function boardMeetingText(notifications, language) {
  const meeting = [...notifications].reverse().find((n) =>
    MEETING_CODES.has(n?.metadata?.messageCode) && Number.isInteger(paramsOf(n).days) && paramsOf(n).days >= 1);
  if (!meeting) return null;
  return {
    title: translate("notif.digest.boardMeeting.title", {}, { language }),
    body: translate("notif.digest.boardMeeting.message", { days: paramsOf(meeting).days }, { language }),
  };
}

/** Nyeste sæsons hold med for få ryttere, eller null når tallene mangler. */
export function missingSquadText(notifications, language) {
  const usable = notifications.filter((n) => {
    const { count, min } = paramsOf(n);
    return SQUADS.includes(n?.metadata?.squad) && Number.isInteger(n.metadata.seasonNumber)
      && Number.isInteger(count) && Number.isInteger(min) && count < min;
  });
  if (!usable.length) return null;
  const season = Math.max(...usable.map((n) => n.metadata.seasonNumber));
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
