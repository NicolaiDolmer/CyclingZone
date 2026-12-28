import { formatClock } from "../stagePageV2/raceStoryModel.ts";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { formatNumber } from "../../../lib/intl.js";
import { ChevronDownIcon } from "./v6Ui.ts";
import type { ChaseLine } from "./chaseFilmModel.ts";
import { FilmPlace, FilmStamp } from "./V6FilmStamp.tsx";

export function chaseClock(seconds: number): string {
  const whole = Math.floor(seconds);
  // Samme urformat som i de tilstødende rækker. Bevar hundrededele, når de er målt.
  if (whole === seconds) return formatClock(whole);
  return formatClock(whole) + formatNumber(seconds - whole, { maximumFractionDigits: 2 }).slice(1);
}

function elapsed(seconds: number): string {
  const min = Math.floor(seconds / 60);
  const rest = formatNumber(seconds % 60, { maximumFractionDigits: 2, minimumIntegerDigits: min ? 2 : 1 });
  return min ? min + "′" + rest + "″" : rest + "″";
}

function ChaseText({ line }: { line: ChaseLine }) {
  const { t } = useTranslation("raceFilm");
  const riders = line.names.join(", ");
  const many = line.names.length > 1;
  if (line.role === "reaction") {
    return <>{t(many ? "chase8824.threatMany" : "chase8824.threat", { threats: riders, rider: line.protectedName })}</>;
  }
  const action = line.role === "chase"
    ? t(many ? "chase8824.chaseMany" : "chase8824.chaseOne", { riders })
    : t(many ? "chase8824.defendMany" : "chase8824.defendOne", { riders });
  const gap = line.gap;
  return <>{action}{gap && <span className="mt-1 block font-data text-xs tabular-nums text-cz-2">
    {gap.from === gap.to ? t("chase8824.gapStable", { to: elapsed(gap.to) }) :
      t("chase8824.gapToNext", { from: elapsed(gap.from), to: elapsed(gap.to) })}
  </span>}</>;
}

export function ChaseReportLine({ line, current, onJump }: { line: ChaseLine; current: boolean; onJump: () => void }) {
  const { t } = useTranslation("races");
  return (
    <li data-film-line={"turn-" + line.role}>
      <button type="button" onClick={onJump} aria-current={current ? "step" : undefined}
        className={`grid min-h-11 w-full grid-cols-[72px_minmax(0,1fr)] gap-2.5 border-t border-cz-border px-1 py-2 text-left hover:bg-cz-subtle ${current ? "bg-cz-subtle" : ""}`}>
        <FilmStamp line={line} label={t("stagePageV2.story.kmAt", { km: formatNumber(line.km, { maximumFractionDigits: 2 }) })} time={line.time != null ? formatClock(line.time) : null} />
        <span className="break-words text-sm text-cz-1"><ChaseText line={line} /><FilmPlace line={line} /></span>
      </button>
    </li>
  );
}

const groupClass = "flex min-h-11 items-center gap-2.5 border-t border-cz-border py-1.5";

export function ChaseGroup({ line, marked = "", children, onOpen }: { line: ChaseLine | null; marked?: string; children: ReactNode; onOpen: () => void }) {
  const { t } = useTranslation("raceFilm");
  if (!line || line.frontGap == null || !line.gap) return <li aria-current={marked ? "true" : undefined} className={groupClass + marked}>{children}</li>;
  return (
    <li aria-current={marked ? "true" : undefined} className={marked || undefined}>
      <details key={line.id} data-film-turns className="group/turn" onToggle={e => { if (e.currentTarget.open) onOpen(); }}>
        <summary className={groupClass + " cursor-pointer hover:bg-cz-subtle"}>
          {children}
          <span className="sr-only">{t("chase8824.evidence")}</span>
          <span aria-hidden="true" className="flex-none text-cz-2 group-open/turn:rotate-180"><ChevronDownIcon size={14} /></span>
        </summary>
        <div className="break-words pb-3 text-sm text-cz-1">
          <div className="mb-1 font-data text-xs tabular-nums text-cz-2">
            {t("chase8824.gapAt", { km: formatNumber(line.km, { maximumFractionDigits: 2 }) })} · {t("chase8824.front", { gap: elapsed(line.frontGap) })}
          </div>
          <ChaseText line={line} />
        </div>
      </details>
    </li>
  );
}
