// #7535 · Ugeoversigten (week board): ugen paa tvaers af loebsdage. Loeb der deler loebsdage
// ligger i hver sin bane, saa overlap er synligt med det samme. Hver bar viser loebets korte navn,
// etape-striben og "x/6" valgte; klik vaelger loebet. Et gitter med 7 kolonner; paa mobil scroller
// tidslinjen vandret inde i kortet (wireframet), saa navnene kan laeses uden at siden bliver bredere.
//
// #8419 (ejer 26/11): et etapeloeb er én bjaelke hen over sine dage (punkt 3); fortsaetter det ind i ugen
// foer eller efter, viser en pil i bjaelkens ende det, saa overlap paa tvaers af ugeskiftet ikke skjules.
// Under en dag med mere end ét loeb staar "Fordel ryttere" (punkt 4), som aabner den gamle dags-tavle.
import { useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeftIcon, ChevronRightIcon, Button, STEP_ARROW } from "./primitives.ts";
import { layoutWeek, raceReadiness, isoWeekNumber, addDays, gameDaysOnDate, gameDaySpan, raceDayLabelKey, raceStartDate, raceEndDate, type SeasonRace } from "../../lib/planningWorkbench.ts";
import { canDistributeOn } from "./planningViews.ts";
import { StageStrip, ReadinessMark, useReadinessLabel, formatShortDate, formatDayHeader } from "./planningUi.tsx";

interface WeekBoardProps {
  races: SeasonRace[];
  dates: Map<number, string>;
  monday: string;
  counts: Map<string, number>;
  /** Udtagne pr. loeb, der er skadet ved start. */
  injured?: Map<string, number>;
  withdrawn: Set<string>;
  terrain: Map<string, string[]>;
  selectedId?: string | null;
  onSelect: (id: string) => void;
  onWeekChange: (direction: -1 | 1) => void;
  canPrev: boolean;
  canNext: boolean;
  /** "Fordel ryttere" paa en dag med flere loeb (kalenderdato). Uden den vises knappen ikke. */
  onDistribute?: (date: string) => void;
  /** I dag (Europe/Copenhagen): dagen er markeret i ugens hoved. */
  today?: string;
}

export default function WeekBoard({
  races,
  dates,
  monday,
  counts,
  injured,
  withdrawn,
  terrain,
  selectedId,
  onSelect,
  onWeekChange,
  canPrev,
  canNext,
  onDistribute,
  today,
}: WeekBoardProps) {
  const { t, i18n } = useTranslation("planning");
  const { t: tr } = useTranslation("races");
  const statusLabel = useReadinessLabel();
  const layout = useMemo(() => layoutWeek(races, dates, monday), [races, dates, monday]);
  const week = isoWeekNumber(monday);
  // Paa mobil scroller tidslinjen; det valgte loebs bar bringes i syne, saa ugen ikke aabner paa tomme dage.
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = scrollRef.current;
    if (!box || box.scrollWidth <= box.clientWidth) return;
    const bar = box.querySelector<HTMLElement>('button[aria-pressed="true"]') ?? box.querySelector<HTMLElement>("button");
    box.scrollLeft = bar ? Math.max(0, bar.offsetLeft - 16) : 0;
  }, [selectedId, monday]);
  const range = `${formatShortDate(monday, i18n.language, false)} - ${formatShortDate(addDays(monday, 6), i18n.language, false)}`;

  return (
    <section
      aria-label={t("weekBoard.title")}
      data-testid="planning-week-board"
      className="mb-3.5 rounded-cz border border-cz-border bg-cz-card"
    >
      {/* #8419: pilene staar stille, naar man skifter uge. Teksten har fast plads (to linjer paa telefonen), og raekken brydes aldrig. */}
      <header className="flex items-center justify-between gap-2 border-b border-cz-border px-4 py-2.5">
        <h2 className="min-w-0 text-[15px] font-semibold leading-tight text-cz-1">{t("weekBoard.title")}</h2>
        <div className="inline-flex shrink-0 items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onWeekChange(-1)}
            disabled={!canPrev}
            className={STEP_ARROW}
            aria-label={t("weekBoard.prev")}
            iconLeft={<ChevronLeftIcon size={14} aria-hidden="true" />}
          />
          <b className="min-w-[6.5rem] whitespace-nowrap text-center font-data text-xs font-semibold tabular-nums text-cz-1 sm:min-w-[10.5rem]">
            <span className="block sm:inline">{t("weekBoard.week", { week })}</span>{" "}
            <span className="block font-normal text-cz-3 sm:inline">{range}</span>
          </b>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onWeekChange(1)}
            disabled={!canNext}
            className={STEP_ARROW}
            aria-label={t("weekBoard.next")}
            iconLeft={<ChevronRightIcon size={14} aria-hidden="true" />}
          />
        </div>
      </header>

      {/* Er der under 44 rem til ugen, scroller den vandret inde i kortet, saa et loebsnavn i en bar paa én dag
          kan laeses; siden selv bliver aldrig bredere end skaermen. */}
      <div ref={scrollRef} className="relative overflow-x-auto px-4 pb-4 pt-3" data-testid="planning-week-board-scroll">
        <div
          className="grid min-w-[44rem] gap-x-1 gap-y-1.5"
          style={{ gridTemplateColumns: "repeat(7, minmax(0, 1fr))" }}
        >
          {layout.days.map((day, i) => {
            const span = gameDaysOnDate(dates, day);
            const raceDays = span && t(raceDayLabelKey(span), { day: span, days: span });
            return (
            <div
              key={day}
              style={{ gridColumn: i + 1, gridRow: 1 }}
              aria-current={day === today ? "date" : undefined}
              className={`min-w-0 border-s ps-1.5 leading-tight font-data text-2xs ${day === today ? "border-cz-accent font-semibold text-cz-1" : "border-cz-border text-cz-3"}`}
            >
              <span className="block">
                {formatDayHeader(day, i18n.language).weekday}
                {day === today && <span className="text-cz-accent-t"> · {tr("matrix.timeline.today")}</span>}
              </span>
              <span className="block tabular-nums">{formatDayHeader(day, i18n.language).day}</span>
              {/* Loebsdags-aksen under datoen (PLANNING_CENTER_RULES §3). */}
              {raceDays && (
                <span className="block tabular-nums" title={raceDays}>
                  {/* Smal kolonne paa mobil: kun tallene; titlen siger "Loebsdag(e)". */}
                  <span className="sm:hidden">{span}</span>
                  {/* Linjen brydes mellem ordet og tallet, aldrig inde i "112-115". */}
                  <span className="hidden sm:inline">
                    {raceDays.split(span)[0]}
                    <span className="whitespace-nowrap">{span}</span>
                    {raceDays.split(span)[1]}
                  </span>
                </span>
              )}
            </div>
            );
          })}
          {layout.bars.map(({ race, lane, startCol, endCol }) => {
            const readiness = raceReadiness(race, counts.get(race.id) ?? 0, withdrawn, injured?.get(race.id));
            const selected = race.id === selectedId;
            const raceSpan = gameDaySpan(race.gameDayStart, race.gameDayEnd);
            const types = terrain.get(race.id) ?? [];
            // Loebet fortsaetter i ugen foer eller efter (bjaelken er klippet ved ugens kant).
            const before = (raceStartDate(race, dates) ?? monday) < monday;
            const after = (raceEndDate(race, dates) ?? monday) > addDays(monday, 6);
            const wide = endCol > startCol;
            const open = readiness.state === "ready" || readiness.state === "missing";
            const status = statusLabel(readiness);
            return (
              <button
                key={race.id}
                type="button"
                onClick={() => onSelect(race.id)}
                aria-pressed={selected}
                title={`${race.name} · ${t(raceDayLabelKey(raceSpan), { day: raceSpan, days: raceSpan })} · ${status}`}
                style={{ gridColumn: `${startCol + 1} / ${endCol + 2}`, gridRow: lane + 2 }}
                className={`flex min-w-0 items-center gap-1 overflow-hidden rounded-cz border px-1.5 py-1.5 text-left text-xs transition-colors sm:px-2 ${
                  selected ? "border-cz-3 bg-cz-subtle" : "border-cz-border bg-cz-card hover:bg-cz-subtle"
                }`}
              >
                {before && (
                  <span className="hidden text-cz-3 sm:inline-flex" title={t("weekBoard.continuedFrom")}>
                    <ChevronLeftIcon size={12} aria-hidden="true" />
                    <span className="sr-only">{t("weekBoard.continuedFrom")}</span>
                  </span>
                )}
                {/* Hele navnet staar altid, over flere linjer om noedvendigt (ejer 14/11: ikke "Giro del Pi..."). Paa én dag
                    staar status under navnet; over flere dage ved siden af. */}
                <span className={`flex min-w-0 flex-1 flex-col items-start gap-0.5 ${wide ? "sm:flex-row sm:items-center sm:gap-2" : ""}`}>
                  <span className={`w-full min-w-0 font-semibold leading-tight text-cz-1 [overflow-wrap:anywhere] ${wide ? "sm:w-auto sm:flex-1" : ""}`}>{race.name}</span>
                  {wide && (
                    <span className="hidden sm:inline-flex">
                      <StageStrip types={types} max={4} size={12} />
                    </span>
                  )}
                  {/* Antallet staar kun, mens truppen kan aendres; ellers siger bjaelken hvorfor ikke, i neutral farve. */}
                  <span
                    data-testid="planning-week-status"
                    className={`inline-flex items-center gap-1.5 font-data text-3xs font-semibold tabular-nums ${wide ? "sm:shrink-0" : ""} ${
                      readiness.state === "ready" ? "text-cz-success" : readiness.state === "missing" || readiness.state === "didNotStart" ? "text-cz-warning" : "text-cz-3"
                    }`}
                  >
                    <ReadinessMark state={readiness.state} />
                    {open ? `${readiness.picked}/${readiness.target}` : status}
                  </span>
                </span>
                {after && (
                  <span className="hidden text-cz-3 sm:inline-flex" title={t("weekBoard.continuesNext")}>
                    <ChevronRightIcon size={12} aria-hidden="true" />
                    <span className="sr-only">{t("weekBoard.continuesNext")}</span>
                  </span>
                )}
              </button>
            );
          })}
          {onDistribute &&
            layout.days.map((day, i) =>
              canDistributeOn(day, races, dates, withdrawn) ? (
                <button
                  key={`distribute-${day}`}
                  type="button"
                  onClick={() => onDistribute(day)}
                  style={{ gridColumn: i + 1, gridRow: layout.laneCount + 2 }}
                  className="min-h-11 justify-self-start px-1.5 text-left text-xs font-semibold text-cz-accent-t underline-offset-2 hover:underline sm:min-h-0"
                  data-testid="planning-distribute-day"
                >
                  {t("distribute.action")}
                </button>
              ) : null,
            )}
        </div>
        {layout.bars.length === 0 && (
          <p className="mt-3 text-[13px] text-cz-2">{t("weekBoard.empty")}</p>
        )}
      </div>
    </section>
  );
}
