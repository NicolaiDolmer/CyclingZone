// #9723 · Ét løb pr. linje: tid, løb, status og én handling.
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { buttonClass } from "../../ui/buttonStyles.js";
import RaceLevelBadge from "../RaceLevelBadge.tsx";
import type { CentreDivision } from "../../../data/raceCentreData.ts";
import { raceKey, type CentreRace, type SelectionStatus } from "./raceCentreModel.ts";
import { clockTime, raceAction, raceHref, raceMeta, rowStatus } from "./raceCentreText.ts";

export default function RaceRows({ races, divisions, own, selections }: {
  races: readonly CentreRace[];
  divisions: readonly CentreDivision[];
  own: boolean;
  selections?: ReadonlyMap<string, SelectionStatus | null>;
}) {
  const { t } = useTranslation("races");
  return (
    <ul className="m-0 list-none p-0">
      {races.map((race) => {
        const selection = selections?.get(race.raceId);
        const status = rowStatus(race, own, selection, t);
        const tone = race.state === "live" ? "font-semibold text-cz-danger" : "text-cz-2";
        const action = raceAction(race, own, selection, t);
        return (
          <li
            key={raceKey(race)}
            data-race-row={race.state}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 border-t border-cz-border py-2.5 first:border-t-0 first:pt-0 last:pb-0 sm:grid-cols-[3.5rem_minmax(0,1.4fr)_minmax(0,1fr)_10rem] sm:gap-x-4"
          >
            <time dateTime={new Date(race.scheduledMs).toISOString()} className="hidden font-data text-sm font-semibold tabular-nums text-cz-1 sm:block">{clockTime(race.scheduledMs)}</time>
            <div className="min-w-0">
              <p className="m-0 mb-0.5 flex gap-x-2 text-[13px] tabular-nums sm:hidden">
                <span className="font-data font-semibold text-cz-1">{clockTime(race.scheduledMs)}</span>
                <span className={tone}>{status}</span>
              </p>
              <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold text-cz-1">
                <span className="min-w-0 wrap-anywhere">{race.raceName}</span>
                <RaceLevelBadge squad={race.squad} />
              </p>
              <p className="m-0 mt-0.5 text-xs text-cz-2">{raceMeta(race, divisions, t)}</p>
            </div>
            <p className={`m-0 hidden min-w-0 text-[13px] tabular-nums sm:block ${tone}`}>{status}</p>
            <Link to={raceHref(race)} aria-label={`${action}: ${race.raceName}`} className={`justify-self-end ${buttonClass({ variant: "secondary", size: "sm" })}`}>{action}</Link>
          </li>
        );
      })}
    </ul>
  );
}
