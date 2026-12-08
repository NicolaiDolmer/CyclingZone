import { useTranslation } from "react-i18next";
import RaceLink from "../RaceLink.jsx";
import { sessionI18nKey } from "../../lib/trainingDayTypes.js";
import { INJURED, PENDING, STAGE } from "./r5/todayR5Model.ts";
import type { ForecastRaceStages } from "./FatigueForecastModel.ts";

type Props = {
  riderName: string;
  fields: readonly (string | null)[];
  gameDays: readonly number[];
  raceStages?: ForecastRaceStages;
};

export default function TodayGameDayStrip({ riderName, fields, gameDays, raceStages }: Props) {
  const { t } = useTranslation(["training", "races"]);
  return (
    <ol aria-label={riderName} role="list"
      className="grid min-w-0 max-w-2xl grid-cols-5 gap-px rounded-cz border border-cz-border bg-cz-border"
      data-testid="training-game-day-strip">
      {gameDays.map((gameDay, slot) => {
        const field = fields[slot];
        const stage = field === STAGE ? raceStages?.[slot] : undefined;
        const stageLabel = stage ? t("races:detail.tabStage", { number: stage.stageNumber }) : null;
        const fieldLabel = field === STAGE ? t("dailyReceipt.race")
          : field === INJURED ? t("dailyReceipt.injured")
          : field && field !== PENDING
            ? t([sessionI18nKey("dayPanel.session", field), `dayPanel.dayType_${field}`], { defaultValue: field })
            : t("mobile.noDay");
        return (
          <li key={gameDay} data-game-day={gameDay} className="min-w-0 bg-cz-card text-center first:rounded-s-cz last:rounded-e-cz">
            <span className="sr-only">{t("mobile.raceDayShort", { n: gameDay })}</span>
            {stage && stageLabel ? (
              <RaceLink id={stage.raceId} stage={stage.stageNumber} state={undefined} title={stageLabel} aria-label={stageLabel}
                className="flex min-h-11 items-center justify-center rounded-cz font-data text-xs font-semibold tabular-nums text-cz-1 underline decoration-cz-border underline-offset-2 hover:decoration-current focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cz-info sm:min-h-7">
                <span className="text-balance">{stageLabel}</span>
              </RaceLink>
            ) : (
              <span className="flex min-h-11 items-center justify-center break-words px-0.5 font-data text-2xs leading-tight text-cz-2 [overflow-wrap:anywhere] sm:min-h-7">
                <span className="text-balance hyphens-auto [overflow-wrap:anywhere]">{fieldLabel}</span>
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}
