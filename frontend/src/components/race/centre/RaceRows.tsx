// #9723 · Ét løb pr. linje: tid, løb, status og én handling.
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { buttonClass } from "../../ui/buttonStyles.js";
import { PlayIcon } from "../../ui/icons/index.jsx";
import RaceLevelBadge from "../RaceLevelBadge.tsx";
import type { CentreDivision } from "../../../data/raceCentreData.ts";
import LiveRowLine, { LiveBadge } from "./LiveProgress.tsx";
import { raceKey, type CentreRace, type SelectionStatus } from "./raceCentreModel.ts";
import { clockTime, isQuiet, NAME_LINK, raceAction, raceHref, raceMeta, rowDetail, rowState } from "./raceCentreText.ts";

export default function RaceRows({ races, divisions, own, selections, nowMs }: {
  races: readonly CentreRace[];
  divisions: readonly CentreDivision[];
  own: boolean;
  selections?: ReadonlyMap<string, SelectionStatus | null>;
  nowMs: number;
}) {
  const { t } = useTranslation("races");
  return (
    <ul className="m-0 list-none p-0">
      {races.map((race) => {
        const selection = selections?.get(race.raceId);
        const state = rowState(race, nowMs, t);
        const detail = rowDetail(race, own, selection, t);
        const quiet = isQuiet(race, own);
        const stateMark = race.state === "live" ? <LiveBadge /> : state;
        const action = raceAction(race, own, selection, t);
        return (
          <li
            key={raceKey(race)}
            data-race-row={race.state}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 border-t border-cz-border py-2.5 first:border-t-0 first:pt-0 last:pb-0 sm:grid-cols-[3.5rem_minmax(0,1.4fr)_minmax(0,1fr)_10rem] sm:gap-x-4"
          >
            <time dateTime={new Date(race.scheduledMs).toISOString()} className="hidden font-data text-sm font-semibold tabular-nums text-cz-1 sm:block">{clockTime(race.scheduledMs)}</time>
            <div className="min-w-0">
              <p className="m-0 mb-0.5 flex items-center gap-x-2 text-[13px] tabular-nums sm:hidden">
                <span className="font-data font-semibold text-cz-1">{clockTime(race.scheduledMs)}</span>
                <span className="text-cz-1">{stateMark}</span>
              </p>
              <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold text-cz-1">
                <Link to={raceHref(race)} className={`min-w-0 wrap-anywhere ${NAME_LINK}`}>{race.raceName}</Link>
                <RaceLevelBadge squad={race.squad} />
              </p>
              <p className="m-0 mt-0.5 text-xs text-cz-2">{raceMeta(race, divisions, t)}</p>
            </div>
            {/* På telefon står detaljen under løbet i fuld bredde. */}
            <div data-row-status className="min-w-0 text-[13px] tabular-nums max-sm:order-last max-sm:col-span-2">
              <p className="m-0 hidden text-cz-1 sm:block">{stateMark}</p>
              {detail !== null && <p className="m-0 min-h-5 text-cz-2 max-sm:mt-1">{detail}</p>}
              {race.state === "live" && <LiveRowLine race={race} nowMs={nowMs} />}
            </div>
            {action === undefined
              // Udtagelsen hentes: pladsen holdes, så knappen ikke skifter tekst under fingeren.
              ? <span aria-hidden="true" className={`invisible justify-self-end ${buttonClass({ variant: "secondary", size: "sm" })}`}>{t("raceCentre.action.reviewTactics")}</span>
              : <Link to={raceHref(race)} aria-label={`${action}: ${race.raceName}`} className={`justify-self-end ${buttonClass({ variant: quiet ? "ghost" : "secondary", size: "sm" })}`}>{race.state === "live" && !quiet && <PlayIcon size={14} aria-hidden="true" />}{action}</Link>}
          </li>
        );
      })}
    </ul>
  );
}
