// #8419 (ejer 23/12): tidslinjen fra den gamle Saeson, uden den gule boks med naeste loebsdag.
// Farverne er de samme. Paa computer fylder linjen rammen; paa telefon ruller den i sin egen ramme og
// aabner ved i dag. Navnene maales, saa et baand aldrig er smallere end sit navn (#9798).
import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { copenhagenToday } from "../../lib/planningWorkbench.ts";
import { formatShortDate } from "./planningUi.tsx";
import { buildSeasonTimeline, layoutTimeline, type TimelineKind, type TimelineRace } from "./seasonTimelineModel.ts";

type Snapshot = {
  state: string;
  seasonNumber?: number;
  races?: TimelineRace[];
  dayDates?: Array<{ gameDay: number; date: string }>;
  savedRaceIds?: string[];
};

const LANE = 44; // ogsaa traefladen paa telefon
const LANE_GAP = 4;
const PHONE_WIDTH = 640; // smallere end det faar linjen sin egen bredde og ruller
const SCROLL_WIDTH = 1000;

const BAND: Record<TimelineKind, string> = {
  monument: "bg-cz-sidebar text-cz-accent outline-solid outline-2 -outline-offset-2 outline-cz-accent",
  stageRace: "bg-cz-sidebar text-cz-sidebar-1",
  saved: "border border-cz-accent/50 bg-[color-mix(in_srgb,rgb(var(--accent))_10%,var(--bg-card))] text-cz-1",
  open: "border border-cz-border bg-cz-subtle text-cz-2",
};

/** Rammens bredde og en maaler i navnenes egen skrift. Maaler igen, naar bredden eller skriften skifter. */
function useNameMeasure(frame: RefObject<HTMLDivElement | null>, ready: boolean) {
  const [width, setWidth] = useState(0);
  const [measure, setMeasure] = useState<((text: string) => number) | null>(null);
  useLayoutEffect(() => {
    const el = frame.current;
    if (!ready || !el) return undefined;
    let live = true;
    const readFont = () => {
      const ctx = document.createElement("canvas").getContext("2d");
      if (!live || !ctx) return;
      const { fontFamily, fontSize } = getComputedStyle(el);
      ctx.font = `500 ${fontSize} ${fontFamily}`;
      setMeasure(() => (text: string) => ctx.measureText(text).width);
    };
    readFont();
    void document.fonts?.ready.then(readFont);
    const readWidth = () => setWidth(el.clientWidth);
    readWidth();
    const observer = new ResizeObserver(readWidth);
    observer.observe(el);
    return () => { live = false; observer.disconnect(); };
  }, [frame, ready]);
  return { width, measure };
}

export default function SeasonTimeline({ snapshot, onOpenRace }: { snapshot: Snapshot | undefined; onOpenRace?: (raceId: string) => void }) {
  const { t, i18n } = useTranslation("races");
  const frame = useRef<HTMLDivElement>(null);
  const openedSeason = useRef<number | undefined>(undefined);
  const model = useMemo(
    () => (snapshot?.state === "ready"
      ? buildSeasonTimeline(snapshot.races ?? [], snapshot.dayDates ?? [], snapshot.savedRaceIds ?? [], copenhagenToday())
      : null),
    [snapshot],
  );
  const { width, measure } = useNameMeasure(frame, model != null);
  const lineWidth = width >= PHONE_WIDTH ? width : SCROLL_WIDTH;
  const layout = useMemo(() => (model && width && measure ? layoutTimeline(model, lineWidth, measure) : null), [model, width, lineWidth, measure]);
  const seasonNumber = snapshot?.seasonNumber;
  const todayX = model?.today != null && layout ? (model.today + 0.5) * layout.dayWidth : null;

  // Start ved i dag, med lidt af fortiden synlig. Kun ved en ny saeson, aldrig efter et gem.
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el || todayX == null || openedSeason.current === seasonNumber) return;
    openedSeason.current = seasonNumber;
    el.scrollLeft = todayX - el.clientWidth / 4;
  }, [seasonNumber, todayX]);

  // Pladsen holdes, mens loebene hentes, saa knapperne nedenunder ikke hopper.
  if (snapshot === undefined) return <div aria-hidden="true" className="mb-4 h-60 rounded-cz border border-cz-border bg-cz-card" />;
  if (!model) return null;

  const legend: Array<[TimelineKind, string]> = [
    ["stageRace", t("matrix.timeline.stageRace")],
    ["monument", t("matrix.timeline.monument")],
    ["saved", t("seasonView.legend.selected")],
    ["open", t("seasonView.legend.none")],
  ];
  const kinds = new Set(model.spans.map((b) => b.kind));

  return (
    <section aria-label={t("matrix.timeline.label")} data-testid="season-timeline" className="mb-4 rounded-cz border border-cz-border bg-cz-card p-3 sm:p-4">
      <div ref={frame} className="overflow-x-auto text-xs">
        {layout && (
          <div className="relative" style={{ width: lineWidth }}>
            <div className="relative h-6 border-b border-cz-border" aria-hidden="true">
              {model.ticks.map((tick, i) => (
                <span
                  key={tick.iso}
                  className={`absolute top-0 whitespace-nowrap font-data text-2xs tabular-nums text-cz-3 ${i ? "-translate-x-1/2" : ""}`}
                  style={{ left: i ? Math.min((tick.day + 0.5) * layout.dayWidth, lineWidth - 20) : 0 }}
                >
                  {formatShortDate(tick.iso, i18n.language, false)}
                </span>
              ))}
            </div>
            <div className="relative h-5">
              {todayX != null && (
                <span className="absolute top-0.5 -translate-x-1/2 whitespace-nowrap text-2xs font-semibold text-cz-accent-t" style={{ left: Math.min(Math.max(todayX, 20), lineWidth - 20) }}>
                  {t("matrix.timeline.today")}
                </span>
              )}
            </div>
            <div className="relative" style={{ height: layout.laneCount * (LANE + LANE_GAP) }}>
              {todayX != null && <div className="absolute inset-y-0 w-px bg-cz-accent/60" style={{ left: todayX }} aria-hidden="true" />}
              {layout.bands.map((band) => {
                const stages = band.stages > 1 ? t("seasonView.stagesOnly", { count: band.stages }) : null;
                return (
                  <button
                    key={band.id}
                    type="button"
                    data-kind={band.kind}
                    disabled={!onOpenRace}
                    aria-label={stages ? `${band.name}, ${stages}` : band.name}
                    onClick={() => onOpenRace?.(band.id)}
                    className={`absolute flex flex-col justify-center overflow-hidden whitespace-nowrap rounded-cz px-2 text-left text-xs font-medium leading-4 transition-opacity enabled:hover:opacity-85 ${BAND[band.kind]}`}
                    style={{ left: band.left, width: band.width, top: band.lane * (LANE + LANE_GAP), height: LANE }}
                  >
                    {band.lines.map((line) => <span key={line} className="block">{line}</span>)}
                    {stages && <span className="block font-normal">{stages}</span>}
                  </button>
                );
              })}
            </div>
          </div>
        )}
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
