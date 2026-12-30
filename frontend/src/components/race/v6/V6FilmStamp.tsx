// #6350 · Linjens sted og tid i referatet. Med gruppens egen tid (film_own_time_6350) er begge løbets: hvor de
// forreste er, når det sker, som filmen selv viser efter et tryk. Uden kontakten står linjen som før.
import { useTranslation } from "react-i18next";
import { formatNumber } from "../../../lib/intl.js";
import type { V6RaceStamp } from "./v6OwnTimeReport.ts";

const oneDecimal = (km: number) => formatNumber(km, { maximumFractionDigits: 1 });
const stampOf = (line: object): V6RaceStamp | null => (line as { race?: V6RaceStamp }).race ?? null;

/** Står linjen samme sted i løbet som den før, står kilometeren kun på den første. Tiden står altid, når den er kendt.
 * Er den ukendt, siger linjen det, så feltet aldrig er tomt. */
export function FilmStamp({ line, label, time }: { line: object; label: string; time: string | null }) {
  const { t } = useTranslation(["races", "raceFilm"]);
  const race = stampOf(line);
  return (
    <span data-film-stamp className="flex flex-col font-data text-xs font-semibold tabular-nums text-cz-1">
      <span className={race?.joined ? "sr-only" : undefined}>{race ? t("stagePageV2.story.kmAt", { km: oneDecimal(race.km) }) : label}</span>
      {time !== null ? <span className="font-normal text-cz-3">{time}</span> : race?.joined && <span className="font-normal text-cz-3">{t("raceFilm:notTimed")}</span>}
    </span>
  );
}

/** Skete det et andet sted end linjens kilometer, siger den hvor. Var det mere end en kilometer bag de forreste, også hvor langt. */
export function FilmPlace({ line }: { line: object }) {
  const { t } = useTranslation("raceFilm");
  const race = stampOf(line);
  if (race?.atKm == null) return null;
  const at = oneDecimal(race.atKm), km = race.behindKm == null ? null : oneDecimal(race.behindKm);
  const text = race.measured ? t(km === null || race.home ? "raceFilm:report.measuredAt" : "raceFilm:report.measuredBehindFront", { at, km }) : km === null ? t("raceFilm:report.happenedAt", { at })
    : race.home ? t("raceFilm:report.beforeFinish", { at, km }) : t("raceFilm:report.behindFront", { at, km });
  return <span data-film-place className="mt-0.5 block text-xs tabular-nums text-cz-2">{text}</span>;
}
