// #8419 (ejer 23/12): tidslinjen fra den gamle Saeson, uden den gule boks med naeste loebsdag.
// Farverne er de samme. Paa telefon scroller linjen vandret i sin egen ramme og aabner ved i dag.
import { useLayoutEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { copenhagenToday } from "../../lib/planningWorkbench.ts";
import { formatShortDate } from "./planningUi.tsx";
import { buildSeasonTimeline, type TimelineKind, type TimelineRace } from "./seasonTimelineModel.ts";

type Snapshot = {
  state: string;
  seasonNumber?: number;
  races?: TimelineRace[];
  dayDates?: Array<{ gameDay: number; date: string }>;
  savedRaceIds?: string[];
};

const LANE = 44; // ogsaa traefladen paa telefon
const LANE_GAP = 4;

const BAND: Record<TimelineKind, string> = {
  monument: "bg-cz-sidebar text-cz-accent outline-solid outline-2 -outline-offset-2 outline-cz-accent",
  stageRace: "bg-cz-sidebar text-cz-sidebar-1",
  saved: "border border-cz-accent/50 bg-cz-accent/10 text-cz-1",
  open: "border border-cz-border bg-cz-subtle text-cz-2",
};

export default function SeasonTimeline({ snapshot, onOpenRace }: { snapshot: Snapshot | undefined; onOpenRace?: (raceId: string) => void }) {
  const { t, i18n } = useTranslation("races");
  const scroller = useRef<HTMLDivElement>(null);
  const model = useMemo(
    () => (snapshot?.state === "ready"
      ? buildSeasonTimeline(snapshot.races ?? [], snapshot.dayDates ?? [], snapshot.savedRaceIds ?? [], copenhagenToday())
      : null),
    [snapshot],
  );
  const todayPct = model?.todayPct ?? null;
  const seasonNumber = snapshot?.seasonNumber;

  // Start ved i dag, med lidt af fortiden synlig. Kun ved en ny saeson, aldrig efter et gem.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || todayPct == null) return;
    el.scrollLeft = (todayPct / 100) * el.scrollWidth - el.clientWidth / 4;
  }, [seasonNumber, todayPct]);

  // Pladsen holdes, mens loebene hentes, saa knapperne nedenunder ikke hopper.
  if (snapshot === undefined) return <div aria-hidden="true" className="mb-4 h-60 rounded-cz border border-cz-border bg-cz-card" />;
  if (!model) return null;

  const legend: Array<[TimelineKind, string]> = [
    ["stageRace", t("matrix.timeline.stageRace")],
    ["monument", t("matrix.timeline.monument")],
    ["saved", t("seasonView.legend.selected")],
    ["open", t("seasonView.legend.none")],
  ];
  const kinds = new Set(model.bands.map((b) => b.kind));

  return (
    <section aria-label={t("matrix.timeline.label")} data-testid="season-timeline" className="mb-4 rounded-cz border border-cz-border bg-cz-card p-3 sm:p-4">
      <div ref={scroller} className="overflow-x-auto">
        <div className="relative min-w-[1000px]">
          <div className="relative h-6 border-b border-cz-border" aria-hidden="true">
            {model.ticks.map((tick) => (
              <span
                key={tick.iso}
                className="absolute top-0 whitespace-nowrap font-data text-2xs tabular-nums text-cz-3"
                style={{ left: `${tick.pct}%`, transform: tick.edge === "start" ? "none" : "translateX(-50%)" }}
              >
                {formatShortDate(tick.iso, i18n.language, false)}
              </span>
            ))}
          </div>
          <div className="relative h-5">
            {todayPct != null && (
              <span className="absolute top-0.5 -translate-x-1/2 text-2xs font-semibold text-cz-accent-t" style={{ left: `${todayPct}%` }}>
                {t("matrix.timeline.today")}
              </span>
            )}
          </div>
          <div className="relative" style={{ height: model.laneCount * (LANE + LANE_GAP) }}>
            {todayPct != null && <div className="absolute inset-y-0 w-px bg-cz-accent/60" style={{ left: `${todayPct}%` }} aria-hidden="true" />}
            {model.bands.map((band) => (
              <button
                key={band.id}
                type="button"
                data-kind={band.kind}
                disabled={!onOpenRace}
                onClick={() => onOpenRace?.(band.id)}
                title={band.name}
                className={`absolute flex items-center overflow-hidden rounded-cz px-2 text-left text-xs font-medium leading-4 transition-opacity enabled:hover:opacity-85 ${BAND[band.kind]}`}
                style={{ left: `${band.leftPct}%`, width: `calc(${band.widthPct}% - 2px)`, top: band.lane * (LANE + LANE_GAP), height: LANE }}
              >
                <span className="line-clamp-2 break-words">
                  {band.name}
                  {band.stages > 1 && <span className="font-normal"> · {t("seasonView.stagesOnly", { count: band.stages })}</span>}
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5 border-t border-cz-border pt-2.5 text-xs text-cz-2">
        {legend.filter(([kind]) => kinds.has(kind)).map(([kind, label]) => (
          <li key={kind} className="flex items-center gap-1.5">
            <span aria-hidden="true" className={`inline-block h-3 w-3 rounded-cz ${BAND[kind]}`} />
            {label}
          </li>
        ))}
      </ul>
    </section>
  );
}
