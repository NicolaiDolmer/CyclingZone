// #6350 · Linjens indhold i referatet, når meldingen følger gruppens egen tid (kontakten film_own_time_6350).
// Ejerens valg 2A: hændelsen, gruppens forklaring, dine ryttere.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { fetchPlayerFeatureFlags } from "../../../lib/playerFeatureFlags.js";
import type { Cast, StoryLine } from "../stagePageV2/raceStoryModel.ts";
import { FilmPlace } from "./V6FilmStamp.tsx";
import type { V6OwnTimeLine } from "./v6OwnTimeReport.ts";

export const FILM_OWN_TIME_6350_FLAG_KEY = "film_own_time_6350";

/** Kun svaret true tænder. Alt andet, også en fejl eller intet svar, er slukket. */
export function filmOwnTimeAnswer6350(flags: unknown): boolean {
  return (flags as Record<string, unknown> | null | undefined)?.[FILM_OWN_TIME_6350_FLAG_KEY] === true;
}

/** Kontakten for viewerens konto. */
export function useFilmOwnTime6350Enabled(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let alive = true;
    fetchPlayerFeatureFlags().then((flags: Record<string, boolean>) => {
      if (alive) setEnabled(filmOwnTimeAnswer6350(flags));
    });
    return () => { alive = false; };
  }, []);
  return enabled;
}

/** Sætningen om en rytter, der bliver sat alene, så forklaringen under den handler om et navn. null = linjens sædvanlige sætning. */
export function aloneText(line: V6OwnTimeLine<StoryLine>, cast: Pick<Cast, "nameOf">, t: TFunction): string | null {
  return line.alone ? t("raceFilm:report.riderDropped", { name: cast.nameOf(line.riderIds[0]) || t("stagePageV2.story.aRider") }) : null;
}

/** Hvorfor gruppen tabte tid, kun når løbsloggen siger det. Om gruppen, aldrig om en enkelt rytter. */
export function splitReasonText(line: Pick<V6OwnTimeLine<StoryLine>, "reason" | "riderIds">, t: TFunction): string | null {
  if (!line.reason) return null;
  if (line.reason === "climb_deficit") return t("raceFilm:report.climbPace");
  return t(`detail.film.split.reason.${line.reason}`, { count: line.riderIds.length });
}

/** Det under hændelsens sætning. note: dine ryttere ("" = sætningen nævner dem allerede, null = ingen med). */
export default function V6OwnTimeDetails({ line, note: names, ownMark }: { line: V6OwnTimeLine<StoryLine>; note: string | null; ownMark: string }) {
  const { t } = useTranslation(["races", "raceFilm"]);
  const told = [splitReasonText(line, t), ...(line.narratives ?? []).map((n) => t("detail.film.event." + n.key, n.params))];
  const note = names && line.alone ? "" : names;
  const mark = <span className={ownMark}>{t("stagePageV2.story.you")}</span>;
  return (
    <>
      {note === "" && <span className="ms-1.5 inline-flex align-middle">{mark}</span>}
      <FilmPlace line={line} />
      {[...new Set(told)].map((message) => message && <span key={message} className="mt-1 block text-sm text-cz-2">{message}</span>)}
      {note && (
        <span data-own-riders className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1">
          {mark}
          <span className="text-xs font-semibold text-cz-1">{note}</span>
        </span>
      )}
    </>
  );
}
