import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import type { SeasonChangeStatus } from "../data/seasonChange.ts";
import { useSeasonChangeStatus } from "../data/useSeasonChange.ts";
import useMinuteNow from "../hooks/useMinuteNow.ts";
import { changeLine } from "../lib/seasonChangeView.ts";
import { ChevronRightIcon } from "./ui/icons";

export const SEASON_CHANGE_PATH = "/planning/season-change";

/** #9785 (ejer 23/12): den ene linje til siden "Sæsonskiftet". Står kun, mens der er et skifte at vise. */
export default function SeasonChangeLine({ status, nowMs, className = "" }: {
  status: SeasonChangeStatus | null; nowMs: number; className?: string;
}) {
  const { t, i18n } = useTranslation("banners");
  if (!status) return null;
  const line = changeLine(status, nowMs, i18n.language);
  return (
    <Link to={SEASON_CHANGE_PATH} data-testid="season-change-line"
      className={`group flex min-h-11 w-fit max-w-full flex-wrap content-center items-center gap-x-2 text-[13px] text-cz-2 sm:min-h-0 ${className}`}>
      <span className="tabular-nums">{t(line.key, line.params ?? {})}</span>
      <span className="inline-flex items-center gap-1 font-medium text-cz-accent-t group-hover:underline">
        {t("seasonChangeLine.link")}
        <ChevronRightIcon size={13} aria-hidden="true" />
      </span>
    </Link>
  );
}

/** Samme linje øverst i kalenderen, både under fanen Kalender og på den nye planlægningsside. */
export function SeasonChangeCalendarLine() {
  const { status } = useSeasonChangeStatus();
  return <SeasonChangeLine status={status} nowMs={useMinuteNow()} className="mb-4" />;
}
