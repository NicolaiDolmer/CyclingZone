import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import type { SeasonChangeStatus } from "../data/seasonChange.ts";
import { useSeasonChangeStatus } from "../data/useSeasonChange.ts";
import useMinuteNow from "../hooks/useMinuteNow.ts";
import { changeLine } from "../lib/seasonChangeView.ts";
import { ChevronRightIcon } from "./ui/icons";

/** Så længe må kalenderen vente på svaret. Samme loft som forsidens første visning. */
const WAIT_MS = 1_500;

export const SEASON_CHANGE_PATH = "/planning/season-change";

/** #9785 (ejer 23/12): den ene linje til siden "Sæsonskiftet". Står kun, mens der er et skifte at vise. Ventes der på
 * svaret, og husker enheden et skifte (`expected`), holder en usynlig linje pladsen, så intet rykker. */
export default function SeasonChangeLine({ status, expected, nowMs, className = "" }: {
  status: SeasonChangeStatus | null; expected: SeasonChangeStatus | null; nowMs: number; className?: string;
}) {
  const { t, i18n } = useTranslation("banners");
  const shown = status ?? expected;
  if (!shown) return null;
  const line = changeLine(shown, nowMs, i18n.language);
  const box = `group flex min-h-11 w-fit max-w-full flex-wrap content-center items-center gap-x-2 text-[13px] text-cz-2 sm:min-h-0 ${className}`;
  const content = (
    <>
      <span className="tabular-nums">{t(line.key, line.params ?? {})}</span>
      <span className="inline-flex items-center gap-1 font-medium text-cz-accent-t group-hover:underline">
        {t("seasonChangeLine.link")}
        <ChevronRightIcon size={13} aria-hidden="true" />
      </span>
    </>
  );
  return status
    ? <Link to={SEASON_CHANGE_PATH} data-testid="season-change-line" className={box}>{content}</Link>
    : <div aria-hidden="true" className={`${box} invisible`}>{content}</div>;
}

/**
 * Kalenderen med linjen over, både under fanen Kalender og på den nye planlægningsside. Kalenderen kommer frem sammen
 * med linjen og rykker derfor ikke. Er svaret ikke kommet efter WAIT_MS, vises kalenderen uden linjen for denne gang.
 */
export function WithSeasonChangeLine({ children }: { children: (waiting: boolean) => ReactNode }) {
  const { status, settled, expected } = useSeasonChangeStatus();
  const nowMs = useMinuteNow();
  const [late, setLate] = useState(false);
  const waiting = !settled && !expected && !late;
  useEffect(() => {
    if (!waiting) return undefined;
    const id = setTimeout(() => setLate(true), WAIT_MS);
    return () => clearTimeout(id);
  }, [waiting]);
  return (
    <>
      {!late && <SeasonChangeLine status={status} expected={expected} nowMs={nowMs} className="mb-4" />}
      {children(waiting)}
    </>
  );
}
