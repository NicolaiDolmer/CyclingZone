import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Card, CheckIcon, FlagIcon } from "./ui";
import { buttonClass } from "./ui/buttonStyles.js";
import { formatCountdown } from "../lib/stageScheduleConfig.js";

export type Comeback = {
  division: number;
  squad: { added: number; seniorCount: number } | null;
  nextRace: { id: string; name: string; startsAt: string } | null;
};

export default function ComebackGuideCard({ comeback, nowMs, primary, racePaused }: {
  comeback: Comeback;
  nowMs: number;
  primary: boolean;
  racePaused: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const { t: raceText } = useTranslation("races");
  const { division, squad, nextRace } = comeback;
  const startsAt = nextRace ? Date.parse(nextRace.startsAt) : NaN;
  return (
    <Card className="mb-4 p-4 sm:p-5" data-testid="comeback-guide">
      <h2 className="font-semibold text-cz-1 text-sm">{t("comeback.welcomeTitle")}</h2>
      <ol className="mt-3 divide-y divide-cz-border">
        <li className="flex items-start gap-3 pb-3">
          <span className="mt-0.5 shrink-0 text-cz-accent-t" aria-hidden="true"><CheckIcon size={16} /></span>
          <div>
            <h3 className="text-sm font-semibold tabular-nums">{t("comeback.divisionTitle", { division })}</h3>
            <p className="text-xs text-cz-3">{t("comeback.divisionBody")}</p>
          </div>
        </li>
        <li className="flex flex-col items-start justify-between gap-2 py-3 sm:flex-row sm:items-center">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 shrink-0 text-cz-accent-t" aria-hidden="true"><CheckIcon size={16} /></span>
            <div>
              <h3 className="text-sm font-semibold">{t("comeback.squadTitle")}</h3>
              {!!squad?.added && (
                <p className="text-xs text-cz-3 tabular-nums">{t("comeback.squadAdded", { count: squad.added, total: squad.seniorCount })}</p>
              )}
            </div>
          </div>
          <Link to="/team" className={buttonClass({ variant: "secondary", size: "sm" })}>{t("comeback.viewSquad")}</Link>
        </li>
        <li className="flex flex-col items-start justify-between gap-2 pt-3 sm:flex-row sm:items-center">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 shrink-0 text-cz-3" aria-hidden="true"><FlagIcon size={16} /></span>
            <div>
              <h3 className="text-sm font-semibold">{t("comeback.firstRaceTitle")}</h3>
              {nextRace && !racePaused && <p className="text-xs text-cz-3">{nextRace.name}</p>}
              {nextRace && !racePaused && Number.isFinite(startsAt) && (
                <p className="text-xs text-cz-3 tabular-nums">{formatCountdown(startsAt, nowMs, raceText)}</p>
              )}
              {!nextRace && !racePaused && <p className="text-xs text-cz-3">{t("comeback.noRacesThisSeason")}</p>}
            </div>
          </div>
          {nextRace && !racePaused && (
            <Link to={`/races/${nextRace.id}#selection`}
              className={buttonClass({ variant: primary ? "primary" : "secondary", size: "sm" })}>
              {t("comeback.setLineup")}
            </Link>
          )}
        </li>
      </ol>
    </Card>
  );
}
