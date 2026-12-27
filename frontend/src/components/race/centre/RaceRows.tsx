// #9723 · Ét løb pr. linje: tid, løb, status og handling. Fire kolonner kræver plads til status og
// resultat, så de kommer først ved 1280 px; under det står status i fuld bredde under løbet.
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { buttonClass } from "../../ui/buttonStyles.js";
import { PlayIcon } from "../../ui/icons/index.jsx";
import RaceLevelBadge from "../RaceLevelBadge.tsx";
import { useStageResults, type CentreDivision } from "../../../data/raceCentreData.ts";
import LiveRowLine, { LiveBadge } from "./LiveProgress.tsx";
import RowResult from "./RowResult.tsx";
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
  const { resultOf, failed, reload } = useStageResults(races);
  return (
    <>
    {failed && (
      <div role="alert" className="mb-3 flex flex-wrap items-center gap-x-3 text-sm text-cz-1">
        <span>{t("detail.loadError.stageMessage")}</span>
        <button type="button" className="min-h-11 underline underline-offset-2" onClick={reload}>{t("raceCentre.error.retry")}</button>
      </div>
    )}
    <ul className="m-0 list-none p-0">
      {races.map((race) => {
        const selection = selections?.get(race.raceId);
        const state = rowState(race, nowMs, t);
        const detail = rowDetail(race, own, selection, t);
        const quiet = isQuiet(race, own);
        const stateMark = race.state === "live" ? <LiveBadge /> : state;
        const action = raceAction(race, own, selection, t);
        const result = race.state === "finished" ? resultOf(race) : null;
        // Løbsfilmen har egen knap på holdets kørte løb, medmindre vi ved, at der intet resultat er.
        const film = race.state === "finished" && race.entered && result?.podium.length !== 0;
        const link = action !== undefined && <Link to={raceHref(race)} aria-label={`${action}: ${race.raceName}`} className={`justify-self-end ${buttonClass({ variant: quiet || race.state === "finished" ? "ghost" : "secondary", size: "sm" })}`}>{race.state === "live" && !quiet && <PlayIcon size={14} aria-hidden="true" />}{action}</Link>;
        return (
          <li
            key={raceKey(race)}
            data-race-row={race.state}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 border-t border-cz-border py-2.5 first:border-t-0 first:pt-0 last:pb-0 xl:grid-cols-[3.5rem_minmax(0,1.4fr)_minmax(0,1fr)_10rem] xl:gap-x-4"
          >
            <time dateTime={new Date(race.scheduledMs).toISOString()} className="hidden font-data text-sm font-semibold tabular-nums text-cz-1 xl:block">{clockTime(race.scheduledMs)}</time>
            <div className="min-w-0">
              <p className="m-0 mb-0.5 flex items-center gap-x-2 text-[13px] tabular-nums xl:hidden">
                <span className="font-data font-semibold text-cz-1">{clockTime(race.scheduledMs)}</span>
                <span className="text-cz-1">{stateMark}</span>
              </p>
              <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold text-cz-1">
                <Link to={raceHref(race)} className={`min-w-0 wrap-anywhere ${NAME_LINK}`}>{race.raceName}</Link>
                <RaceLevelBadge squad={race.squad} />
              </p>
              <p className="m-0 mt-0.5 text-xs text-cz-2">{raceMeta(race, divisions, t)}</p>
            </div>
            {/* Står filmknappen nederst, kommer handlingen før den for tastatur og skærmlæser, som på billedet. */}
            {film && <div className="justify-self-end xl:hidden">{link}</div>}
            {/* På telefon og i smalle vinduer står detaljen under løbet i fuld bredde. */}
            <div data-row-status className="min-w-0 text-[13px] tabular-nums max-xl:order-last max-xl:col-span-2">
              <p className="m-0 hidden text-cz-1 xl:block">{stateMark}</p>
              {detail !== null && <p className="m-0 min-h-5 text-cz-2 max-xl:mt-1">{detail}</p>}
              {race.state === "finished" && (
                // Er der ikke plads til begge dele (fx på fransk), står knappen på sin egen linje.
                <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
                  <RowResult result={result} entered={race.entered} />
                  {film && <Link to={raceHref(race)} aria-label={`${t("raceCentre.action.watchFilm")}: ${race.raceName}`} className={`ms-auto shrink-0 ${buttonClass({ variant: "secondary", size: "sm" })}`}><PlayIcon size={14} aria-hidden="true" />{t("raceCentre.action.watchFilm")}</Link>}
                </div>
              )}
              {race.state === "live" && <LiveRowLine race={race} nowMs={nowMs} />}
            </div>
            {action === undefined
              // Udtagelsen hentes: pladsen holdes, så knappen ikke skifter tekst under fingeren.
              ? <span aria-hidden="true" className={`invisible justify-self-end ${buttonClass({ variant: "secondary", size: "sm" })}`}>{t("raceCentre.action.reviewTactics")}</span>
              : film ? <div className="hidden justify-self-end xl:block">{link}</div> : link}
          </li>
        );
      })}
    </ul>
    </>
  );
}
