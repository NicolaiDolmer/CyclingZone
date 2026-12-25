// #8419 (ejer 23/12): tidslinjen fra den gamle Saeson, uden den gule boks med naeste loebsdag.
// Farven foelger truppen med loebslistens regel, ogsaa paa etapeloeb (ejer 23/12). Paa computer fylder linjen rammen; paa telefon ruller den i sin egen ramme og
// aabner ved i dag. Navnene maales, saa et baand aldrig er smallere end sit navn (#9798).
import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { copenhagenToday, type Readiness } from "../../lib/planningWorkbench.ts";
import { formatShortDate, useReadinessLabel } from "./planningUi.tsx";
import { buildSeasonTimeline, layoutTimeline, squadCount, COUNT_GAP, type TimelineRace, type TimelineSpan, type TimelineState } from "./seasonTimelineModel.ts";

type Snapshot = {
  state: string;
  seasonNumber?: number;
  races?: TimelineRace[];
  dayDates?: Array<{ gameDay: number; date: string }>;
  pickedByRace?: Record<string, number>;
  withdrawnIds?: string[];
  readOnly?: boolean;
};

const LANE = 44; // ogsaa traefladen paa telefon
const LANE_GAP = 4;
const PHONE_WIDTH = 640; // smallere end det faar linjen sin egen bredde og ruller
const SCROLL_WIDTH = 1000;

const CLOSED = "border border-cz-border bg-cz-subtle text-cz-2";
const BAND: Record<TimelineState, string> = {
  ready: "border border-cz-success/50 bg-[color-mix(in_srgb,rgb(var(--success))_14%,var(--bg-card))] text-cz-1",
  missing: "border border-cz-warning/50 bg-[color-mix(in_srgb,rgb(var(--warning))_14%,var(--bg-card))] text-cz-1",
  locked: CLOSED,
  withdrawn: CLOSED,
  didNotStart: CLOSED,
  planned: CLOSED,
};
const COUNT: Record<TimelineState, string> = { ready: "text-cz-success-t", missing: "text-cz-warning-t", locked: "text-cz-2", withdrawn: "text-cz-2", didNotStart: "text-cz-2", planned: "text-cz-2" };
const MONUMENT = "outline-solid outline-2 -outline-offset-2 outline-cz-accent";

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

export default function SeasonTimeline({ snapshot, injured, onOpenRace }: { snapshot: Snapshot | undefined; injured?: Map<string, number>; onOpenRace?: (raceId: string) => void }) {
  const { t, i18n } = useTranslation("races");
  const { t: tp } = useTranslation("planning");
  const statusLabel = useReadinessLabel();
  const frame = useRef<HTMLDivElement>(null);
  const opened = useRef<{ frame: HTMLElement; season: number | undefined } | null>(null);
  const model = useMemo(
    () => (snapshot?.state === "ready"
      ? buildSeasonTimeline(snapshot.races ?? [], snapshot.dayDates ?? [], snapshot.pickedByRace ?? {}, copenhagenToday(), { withdrawn: snapshot.withdrawnIds, injured, readOnly: snapshot.readOnly })
      : null),
    [snapshot, injured],
  );
  const { width, measure } = useNameMeasure(frame, model != null);
  const lineWidth = width >= PHONE_WIDTH ? width : SCROLL_WIDTH;
  const layout = useMemo(() => (model && width && measure ? layoutTimeline(model, lineWidth, measure, (count, gt) => t(gt ? "seasonView.stagesGt" : "seasonView.stagesOnly", { count })) : null), [model, width, lineWidth, measure, t]);
  const seasonNumber = snapshot?.seasonNumber;
  const todayX = model?.today != null && layout ? (model.today + 0.5) * layout.dayWidth : null;

  // Start ved i dag, med lidt af fortiden synlig. Kun ved en ny saeson eller en ny ramme (saesonen blev skiftet frem
  // og tilbage, og linjen er tegnet forfra), aldrig efter et gem.
  useLayoutEffect(() => {
    const el = frame.current;
    // Den kommende saeson har intet "i dag": rammen er den samme, men rullet tilbage til start. Glem den, saa linjen
    // igen aabner ved i dag, naar spilleren skifter tilbage.
    if (todayX == null) opened.current = null;
    if (!el || todayX == null || (opened.current?.frame === el && opened.current.season === seasonNumber)) return;
    opened.current = { frame: el, season: seasonNumber };
    el.scrollLeft = todayX - el.clientWidth / 4;
  }, [seasonNumber, todayX]);

  // Pladsen holdes, mens loebene hentes, saa knapperne nedenunder ikke hopper.
  if (snapshot === undefined) return <div aria-hidden="true" className="mb-4 h-60 rounded-cz border border-cz-border bg-cz-card" />;
  if (!model) return null;

  // Skaermlaeseren faar loebets plads i saesonen, som paa den gamle side.
  const dayOf = ({ seasonDay }: TimelineSpan) => t("seasonView.dayPanel.title", { day: seasonDay, total: model.seasonDays, date: formatShortDate(model.dateOf(seasonDay), i18n.language, false) });
  const states = new Set(model.spans.map((b) => b.readiness.state));
  const legend: Array<[string, string]> = [
    ...([["ready", tp("status.ready")], ["missing", t("racehub.popover.understaffed")], ["locked", tp("status.locked")], ["planned", t("status.scheduled")], ["withdrawn", tp("status.withdrawn")], ["didNotStart", t("racehub.status.didNotStart")]] as Array<[TimelineState, string]>)
      .filter(([state]) => states.has(state))
      .map(([state, label]): [string, string] => [BAND[state], label]),
    ...(model.spans.some((b) => b.monument) ? [[MONUMENT, t("seasonView.monument")] as [string, string]] : []),
    ...(model.spans.some((b) => b.gt) ? [["", t("seasonView.legend.gt")] as [string, string]] : []),
  ];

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
                const stages = band.stages > 1 ? t(band.gt ? "seasonView.stagesGt" : "seasonView.stagesOnly", { count: band.stages }) : null;
                const { state } = band.readiness;
                const count = squadCount(band);
                const status = state === "planned" ? null : statusLabel(band.readiness as Readiness);
                const countMark = count && <span className={COUNT[state]} style={band.countInline || stages ? { marginInlineStart: COUNT_GAP } : undefined}>{count}</span>;
                return (
                  <button
                    key={band.id}
                    type="button"
                    data-state={state}
                    title={band.readiness.injured ? `${band.name} · ${tp("status.injured", { count: band.readiness.injured })}` : undefined}
                    disabled={!onOpenRace}
                    aria-label={[band.name, dayOf(band), stages, count, status, band.monument && t("seasonView.monument")].filter(Boolean).join(", ")}
                    onClick={() => onOpenRace?.(band.id)}
                    className={`absolute flex flex-col justify-center overflow-hidden whitespace-nowrap rounded-cz px-2 text-left text-xs font-medium leading-4 transition-opacity enabled:hover:opacity-85 ${BAND[state]} ${band.monument ? MONUMENT : ""}`}
                    style={{ left: band.left, width: band.width, top: band.lane * (LANE + LANE_GAP), height: LANE }}
                  >
                    {band.lines.map((line, i) => <span key={line} className="block">{line}{i > 0 && countMark}</span>)}
                    {!band.countInline && (stages || countMark) && <span className="block font-normal">{stages}{countMark}</span>}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
      {legend.length > 0 && <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5 border-t border-cz-border pt-2.5 text-xs text-cz-2">
        {legend.map(([look, label]) => (
          <li key={label} className="flex items-center gap-1.5">
            {look ? <span aria-hidden="true" className={`inline-block h-3 w-3 rounded-cz ${look}`} /> : <span aria-hidden="true" className="font-data text-2xs font-semibold text-cz-1">GT</span>}
            {label.charAt(0).toLocaleUpperCase(i18n.language) + label.slice(1)}
          </li>
        ))}
      </ul>}
    </section>
  );
}
