// #8781 · Saeson-visningen paa den nye planlaegningsside (ejerbeslutning 26/11 punkt 11-12 paa #8419).
// Den gamle udtagelsesmatrix fra /planning (Holdudtagelse > Saeson) med fire linser:
//   Udtagelser  matrixen som i dag (racehub/SeasonMatrix.jsx, samme kladde, popover og "Gem plan")
//   Rutematch   hver rytters rutematch for alle loeb side om side; bedste pr. loeb fremhaevet uden guld
//   Form        formplanen for hele saesonen (planner/): maal, assistentens udkast, formkurven
//   Belastning  matrixen med loebsdage pr. rytter, som i dag
//
// Ingen nye endpoints: matrixen henter GET /api/races/selection/season og deler loeb og ryttere med
// Rutematch (onData); Form og saesonvaelgeren bruger Formplan-fanens board (usePlanner). Matrixen
// forbliver monteret paa tvaers af linserne, saa en ugemt kladde ikke forsvinder ved et linseskift.
// Siden (#8419) monterer komponenten under "Saeson" og giver onOpenRace og onDirtyChange (#8811).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router";
import * as ui from "../ui/index.js";
import SeasonMatrixBase from "../racehub/SeasonMatrix.jsx";
import SeasonChangeoverNoteBase from "../racehub/SeasonChangeoverNote.jsx";
import { intlLocale } from "../../lib/intlLocale.ts";
import { raceGroupTint } from "../../lib/seasonMatrix.js";
import SeasonTimeline from "./SeasonTimeline.tsx";
import type { TimelineRace } from "./seasonTimelineModel.ts";
import I18nReadyGateBase from "../I18nReadyGate.jsx";
import { useSeasonOptions } from "../../lib/useSeasonOptions.ts";
import { usePlanner as usePlannerBase } from "../../lib/usePlanner.js";
import {
  effectivePlannerFilter as effectivePlannerFilterBase,
  plannerDivisions as plannerDivisionsBase,
  defaultPlannerDivision as defaultPlannerDivisionBase,
  plannerBoardRaces as plannerBoardRacesBase,
  dateToOrdinal as dateToOrdinalBase,
  riderFullName as riderFullNameBase,
  nextPlannableSeason as nextPlannableSeasonBase,
} from "../planner/plannerShared.js";
import {
  plannerStatusSummary as plannerStatusSummaryBase,
  pendingSuggestionPairs as pendingSuggestionPairsBase,
  ridersWithSuggestions as ridersWithSuggestionsBase,
} from "../planner/plannerSquadModel.js";
import MasterCanvasBase from "../planner/MasterCanvas.jsx";
import MobileLanesBase from "../planner/MobileLanes.jsx";
import PlannerDrawerBase from "../planner/PlannerDrawer.jsx";
import PlannerStatusLineBase from "../planner/PlannerStatusLine.jsx";
import PlannerAssistantCardBase from "../planner/PlannerAssistantCard.jsx";
import NextSeasonNudge, { type NudgeSeason } from "../planner/NextSeasonNudge.tsx";
import { formatShortDate } from "./planningUi.tsx";
import { injuryFitAgainDate } from "../../lib/injuryExplain.ts";
import type { RiderDetail } from "../../lib/planningWorkbenchData.ts";
import RiderNameCellBase from "../rider/RiderNameCell.jsx";
import { copenhagenToday, injuredAmong, injuredCounts, squadNeed, type SeasonRace } from "../../lib/planningWorkbench.ts";
import {
  firstRaceFromToday,
  SEASON_LENSES,
  buildRouteMatchGrid,
  isSeasonLens,
  lensUsesProblemsFilter,
  matrixLensFor,
  pendingSuggestionCount,
  readStoredLens,
  storeLens,
  activeSeasonNumber,
  viewedSeason,
  firstRaceDate,
  lastRaceDate,
  type RouteGridRace,
  type RouteGridRider,
  type SeasonLens,
  seasonMenu,
} from "./seasonMatrixLenses.ts";
import FormPlanViews from "./FormPlanViews.tsx";
import AcceptAllDialog from "./AcceptAllDialog.tsx";
import { FORM_VIEWS, isFormView, readStoredFormView, storeFormView, suggestionsLockingNow, type FormView } from "./formPlanModel.ts";
import { isPreviousDateSettlingError } from "../../lib/previousDateSettling.ts"; // #9435

// De delte komponenter er .jsx og faar deres prop-typer udledt af default-vaerdier; samme greb som
// primitives.ts: typerne loeses op her, saa denne fil kan vaere strikt.
type AnyComponent = (props: any) => any;
const SeasonMatrix = SeasonMatrixBase as AnyComponent;
const SeasonChangeoverNote = SeasonChangeoverNoteBase as AnyComponent;
const RiderNameCell = RiderNameCellBase as AnyComponent;
const I18nReadyGate = I18nReadyGateBase as AnyComponent;
const MasterCanvas = MasterCanvasBase as AnyComponent;
const MobileLanes = MobileLanesBase as AnyComponent;
const PlannerDrawer = PlannerDrawerBase as AnyComponent;
const PlannerStatusLine = PlannerStatusLineBase as AnyComponent;
const PlannerAssistantCard = PlannerAssistantCardBase as AnyComponent;
const Segmented = ui.Segmented as AnyComponent;
const Spinner = ui.Spinner as AnyComponent;
const EmptyState = ui.EmptyState as AnyComponent;
const ErrorState = ui.ErrorState as AnyComponent;
const Button = ui.Button as AnyComponent;
const Select = ui.Select as AnyComponent;
const Tooltip = ui.Tooltip as AnyComponent;
const InfoIcon = ui.InfoIcon as AnyComponent;
const AlertTriangleIcon = ui.AlertTriangleIcon as AnyComponent;
const LockIcon = ui.LockIcon as AnyComponent;
const FlagIcon = ui.FlagIcon as AnyComponent;
const GripVerticalIcon = ui.GripVerticalIcon as AnyComponent;

const usePlanner = usePlannerBase as (seasonNumber: number | null) => any;
const effectivePlannerFilter = effectivePlannerFilterBase as (filter: string, divisionPending: boolean) => string;
const plannerDivisions = plannerDivisionsBase as (races: unknown[]) => number[];
const defaultPlannerDivision = defaultPlannerDivisionBase as (races: unknown[], opts: Record<string, unknown>) => number | null;
const plannerBoardRaces = plannerBoardRacesBase as (races: unknown[], opts: { division: number | null }) => unknown[];
const nextPlannableSeason = nextPlannableSeasonBase as (seasons: unknown, viewing: number | null) => NudgeSeason | null;
const riderFullName = riderFullNameBase as (rider: unknown) => string;
const dateToOrdinal = dateToOrdinalBase as (date: unknown) => number | null;
const plannerStatusSummary = plannerStatusSummaryBase as (args: Record<string, unknown>) => { peaksPlanned: number; needsAction: number; daysToNextLeadup: number | null };
const pendingSuggestionPairs = pendingSuggestionPairsBase as (riders: unknown[]) => Array<{ riderId: string; raceId: string }>;
const ridersWithSuggestions = ridersWithSuggestionsBase as (riders: unknown[]) => number;

type MatrixSnapshot =
  | { state: "error" }
  | { state: "off" }
  | {
      state: "ready";
      seasonNumber: number;
      readOnly: boolean;
      races: Array<RouteGridRace & TimelineRace>;
      riders: RouteGridRider[];
      pickedByRace: Record<string, number>;
      /** De gemte udtagne ryttere pr. loeb. */
      riderIdsByRace: Record<string, string[]>;
      withdrawnIds: string[];
      dayDates: Array<{ gameDay: number; date: string }>;
    };

/** Matrixens celler til et andet gitter: rolle, farver og vinduet, hvor rytteren udtages. */
interface MatrixCells {
  roleOf: (raceId: string, riderId: string) => string | null;
  roleLetter: (role: string) => string;
  roleLabel: (role: string) => string;
  roleClass: (role: string) => string;
  fitClass: (score: number) => string;
  isDraft: (raceId: string) => boolean;
  /** Antal udtagne ("7/8"), Afmeldt eller Stillede ikke op; null, mens saesonen ikke er aaben. */
  statusOf: (race: any) => string | null;
  hasError: (raceId: string) => boolean;
  /** Ordet for laasen, naar "Traen nu" har laast ryttere i loebet. */
  columnLock: (raceId: string) => string | null;
  /** Hvorfor rytteren er laast, ellers null. */
  riderLock: (raceId: string, riderId: string) => string | null;
  lockStyle: Record<string, string>;
  open: (event: unknown, cell: { kind: "empty" | "filled"; raceId: string; riderId: string }) => void;
  /** Rytterne i gitteret: alle, eller kun dem med problemer. */
  visibleRiderIds: Set<string>;
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export default function SeasonMatrixView({
  onOpenRace,
  onDirtyChange,
  onSaved,
  riderDetails,
}: {
  onOpenRace?: (raceId: string) => void;
  /** #8811: matrixens ugemte kladde meldes til siden, saa et skift af visning kan spoerge foerst. */
  onDirtyChange?: (dirty: boolean) => void;
  /** En saesonplan er gemt: siden taeller loeb uden trup igen. */
  onSaved?: () => void;
  /** Skadesdato pr. rytter, saa en skadet rytters celle siger, hvornaar han er rask igen. */
  riderDetails?: Map<string, RiderDetail>;
}) {
  const { t } = useTranslation(["races", "planner", "common"]);
  const { t: tRider, i18n } = useTranslation("rider");
  const { t: tPlanner, ready: plannerReady } = useTranslation("planner");
  const injuryNote = (riderId: string) => {
    const fitAgain = injuryFitAgainDate(riderDetails?.get(riderId)?.injuredUntil);
    return fitAgain ? tRider("condition.fitAgain", { date: formatShortDate(fitAgain, i18n.language, false) }) : null;
  };
  // null = den aktive saeson (backend-default), ellers valget i adressen (?season=N, som paa den gamle side).
  const [params, setParams] = useSearchParams();
  // Et link kan bede om en linse (?lens=form fra den gamle Formplan); ellers den huskede. Linket aendrer ikke det huskede valg.
  const [lens, setLens] = useState<SeasonLens>(() => {
    const asked = params.get("lens");
    return isSeasonLens(asked) ? asked : readStoredLens(safeLocalStorage());
  });
  const [problemsOnly, setProblemsOnly] = useState(false);
  const problemsButton = useRef<HTMLButtonElement>(null);
  const seasonParam = Number.parseInt(params.get("season") ?? "", 10);
  const seasonChoice = Number.isFinite(seasonParam) ? seasonParam : null;
  const [matrixDirty, setMatrixDirty] = useState(false);
  const [snapshot, setSnapshot] = useState<MatrixSnapshot | undefined>(undefined);
  const planner = usePlanner(seasonChoice);
  // Form bygger paa de gemte trupper (loebsdage, formhul, forslag): hent dem igen efter "Gem plan".
  const { refresh: refreshPlanner } = planner;
  const afterSave = useCallback(() => {
    refreshPlanner();
    onSaved?.();
  }, [refreshPlanner, onSaved]);
  const [dismissedNudge, setDismissedNudge] = useState<number | null>(null);

  const seasons = useSeasonOptions(planner.availableSeasons, planner.loading);
  const activeNumber = activeSeasonNumber(seasons);
  const current = viewedSeason(seasonChoice, seasons);
  const menu = useMemo(() => seasonMenu(seasons, activeNumber, current), [seasons, activeNumber, current]);
  // Form: Trup (rytter for rytter), Loeb (loeb for loeb) og Saeson (kurven), ejer 1/1. Valget huskes som linsen; et link
  // kan bede om én (?form=season fra den gamle Formplan) uden at aendre det huskede valg.
  const [formView, setFormViewState] = useState<FormView>(() => {
    const asked = params.get("form");
    return isFormView(asked) ? asked : readStoredFormView(safeLocalStorage());
  });
  const setFormView = (view: FormView) => {
    setFormViewState(view);
    storeFormView(safeLocalStorage(), view);
    if (params.has("form")) setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("form");
      return next;
    }, { replace: true });
  };
  // Codex P2 (#8871): Uge-visningen henter kun den aktive saeson, saa et loeb fra en anden saeson kan ikke
  // aabnes dér (det ville aabne et forkert loeb). Klik er kun aktive i den aktive saeson.
  const openRace = seasonChoice == null || seasonChoice === activeNumber ? onOpenRace : undefined;

  // #2883: "Saeson X er aaben for planlaegning", som paa den gamle Formplan. Kun set fra den aktive saeson.
  const nextSeason: NudgeSeason | null = current === activeNumber ? nextPlannableSeason(seasons, activeNumber) : null;

  function changeLens(next: SeasonLens) {
    setLens(next);
    storeLens(safeLocalStorage(), next);
    // Spillerens eget valg gaelder nu, ogsaa efter en genindlaesning.
    if (params.has("lens")) setParams((prev) => {
      const p = new URLSearchParams(prev);
      p.delete("lens");
      return p;
    }, { replace: true });
  }

  /** Falsk, naar spilleren beholder sin ugemte plan. */
  function selectSeason(number: number): boolean {
    if (matrixDirty && !window.confirm(t("matrix.leaveUnsaved"))) return false;
    setSnapshot(undefined);
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (activeNumber != null && number === activeNumber) next.delete("season");
      else next.set("season", String(number));
      return next;
    }, { replace: true });
    return true;
  }

  // Siden ejer skiftet vaek fra Saeson (#8811): den faar kladdens tilstand, og en afmonteret visning
  // har ingen kladde tilbage.
  useLayoutEffect(() => {
    onDirtyChange?.(matrixDirty);
  }, [matrixDirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const onData = useCallback((next: MatrixSnapshot) => setSnapshot(next), []);
  const readOnly = snapshot?.state === "ready" && snapshot.readOnly;
  // Udtagne, der er skadet, naar loebet starter: tidslinjen og linjen under matrixen taeller dem ikke med (som listen).
  const injured = useMemo(() => {
    if (snapshot?.state !== "ready") return undefined;
    const entries = Object.entries(snapshot.riderIdsByRace ?? {}).flatMap(([raceId, ids]) => ids.map((riderId) => ({ raceId, riderId, raceRole: null })));
    return injuredCounts(entries, snapshot.races as SeasonRace[], new Map(snapshot.dayDates.map((d) => [d.gameDay, d.date])), riderDetails, copenhagenToday());
  }, [snapshot, riderDetails]);
  const matrixDates = snapshot?.state === "ready" ? snapshot.dayDates : null;
  const injuredIn = useCallback(
    (race: SeasonRace, riderIds: string[]) => (race.lineupLocked ? 0 : injuredAmong(riderIds, matrixDates?.find((d) => d.gameDay === race.gameDayStart)?.date ?? copenhagenToday(), riderDetails)),
    [matrixDates, riderDetails],
  );
  // #8848: alle kommende loeb i den viste saeson, ikke kun de naeste 8 dage. En saeson, der kun kan ses, har intet at rette.
  const needSquad = useMemo(
    () => (snapshot?.state !== "ready" ? 0 : snapshot.readOnly ? null : squadNeed(snapshot.races as SeasonRace[], { counts: new Map(Object.entries(snapshot.pickedByRace)), injured, withdrawn: new Set(snapshot.withdrawnIds) }).need),
    [snapshot, injured],
  );
  // En tidligere saeson bliver aldrig aktiv igen, saa linjen om, at redigering aabner, gaelder kun en kommende.
  const pastSeason = current != null && activeNumber != null && current < activeNumber;
  const readOnlyText = pastSeason ? t("browse.readonly") : t("seasonView.readOnlyHint");
  // En kommende saeson: startdatoen, og at divisionen kun er forventet (samme linjer som paa den gamle side).
  const upcoming = snapshot?.state === "ready" && activeNumber != null && snapshot.seasonNumber > activeNumber ? snapshot : null;
  const upcomingStart = upcoming ? firstRaceDate(upcoming.races, upcoming.dayDates) : null;
  const expectedDivision = upcomingStart && planner.divisionPending ? planner.expectedDivision : null;
  // Den viste saeson i én linje (som paa den gamle side): sidehovedet taler altid om den aktive.
  const shownSeason = snapshot?.state === "ready" && snapshot.races.length > 0 ? snapshot : null;
  const seasonStart = shownSeason ? firstRaceDate(shownSeason.races, shownSeason.dayDates) : null;
  const seasonEnd = shownSeason ? lastRaceDate(shownSeason.races, shownSeason.dayDates) : null;
  const shownDivision = shownSeason && planner.season?.number === shownSeason.seasonNumber
    ? defaultPlannerDivision(planner.races || [], { divisionPending: planner.divisionPending, expectedDivision: planner.expectedDivision })
    : null;
  const metaText = shownSeason && seasonStart && seasonEnd && shownDivision != null
    ? t("seasonView.meta", {
        season: shownSeason.seasonNumber,
        division: planner.divisionPending
          ? t("common:expectedDivision.optionExpected", { n: shownDivision })
          : t("seasonView.divisionLabel", { n: shownDivision }),
        count: shownSeason.races.length,
        start: formatShortDate(seasonStart, i18n.language),
        end: formatShortDate(seasonEnd, i18n.language),
      })
    : null;

  return (
    <div data-testid="season-matrix-view" data-lens={lens}>
      {/* #8419 (ejer 23/12): saesonens loeb paa en linje. Ikke i Form (ejer 1/1): dér staar planen foerst. */}
      {lens !== "form" && <SeasonTimeline snapshot={snapshot} injured={injured} onOpenRace={openRace} />}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented
          arrowKeys
          label={t("matrix.lensLabel")}
          value={lens}
          onChange={changeLens}
          options={SEASON_LENSES.map((key) => ({ value: key, label: t(`matrix.lens.${key}`) }))}
          className="w-full sm:w-auto [&>button]:min-h-11 sm:[&>button]:min-h-8 [&>button]:flex-1 [&>button]:px-1.5 sm:[&>button]:flex-none sm:[&>button]:px-3"
        />
        {lens === "form" && plannerReady && (
          <Segmented
            arrowKeys
            label={t("matrix.lens.form")}
            value={formView}
            onChange={setFormView}
            options={FORM_VIEWS.map((v) => ({ value: v, label: tPlanner(`tabs.${v}`) }))}
            className="[&>button]:min-h-11 sm:[&>button]:min-h-8"
          />
        )}
        {/* Form har sit eget i-ikon ved planen, saa valgene her staar paa samme plads i alle tre visninger. */}
        {lens !== "form" && (
          <Tooltip label={t(`matrix.lensHelp.${lens}`, { max: planner.maxPerRider ?? 2 })}>
            <button
              type="button"
              aria-label={t("matrix.lensHelpAria")}
              className="inline-flex h-11 w-11 items-center justify-center sm:h-8 sm:w-8 rounded-cz text-cz-3 hover:text-cz-1"
            >
              <InfoIcon size={14} aria-hidden="true" />
            </button>
          </Tooltip>
        )}
        {lensUsesProblemsFilter(lens) && (
          <button
            ref={problemsButton}
            type="button"
            aria-pressed={problemsOnly}
            onClick={() => setProblemsOnly((v) => !v)}
            className={`inline-flex min-h-11 items-center gap-1 rounded-cz border px-3 sm:min-h-8 text-xs font-medium transition-colors duration-150 ${
              problemsOnly ? "bg-cz-danger-bg text-cz-danger border-cz-danger/40" : "border-cz-border bg-cz-card text-cz-2 hover:text-cz-1"
            }`}
          >
            <AlertTriangleIcon size={12} aria-hidden="true" />
            {t("matrix.problemsOnly")}
          </button>
        )}
        {menu.length > 1 && current != null && (
          <div className="ms-auto">
            <Select
              size="sm"
              value={current}
              onChange={(e: any) => selectSeason(Number(e.target.value))}
              aria-label={t("seasonView.picker.ariaLabel")}
              className="min-h-11 sm:min-h-0"
            >
              {menu.map(({ number, kind }) => (
                <option key={number} value={number}>
                  {kind === "other" ? t("library.seasonOption", { number }) : t(`seasonView.picker.${kind}`, { number })}
                </option>
              ))}
            </Select>
          </div>
        )}
      </div>
      {/* Linjens plads holdes, til formplanens svar (divisionen) er kommet, saa matrixen ikke hopper. I Form staar den bag i-ikonet. */}
      {lens !== "form" && (snapshot === undefined || shownSeason) && planner.loading && shownDivision == null && <p aria-hidden="true" className="mb-1 text-xs">{"\u00a0"}</p>}
      {lens !== "form" && metaText && <p className="mb-1 text-xs tabular-nums text-cz-2" data-testid="season-meta">{metaText}</p>}
      {upcomingStart && (
        <p className="mb-1 text-xs font-semibold text-cz-1" data-testid="season-starts-on">
          {t("seasonView.startsOn", { date: formatShortDate(upcomingStart, i18n.language) })}
        </p>
      )}
      {/* Form har sin egen samlede besked om en kommende saeson (FormLens), saa de to linjer gentages ikke dér. */}
      {readOnly && !(lens === "form" && planner.divisionPending) && <p className="mb-3 text-xs text-cz-3">{readOnlyText}</p>}
      {upcoming && expectedDivision != null && lens !== "form" && (
        <p className="mb-3 flex items-start gap-1.5 text-[13px] text-cz-2" data-testid="season-expected-division">
          <InfoIcon size={14} aria-hidden="true" className="mt-[3px] shrink-0 text-cz-3" />
          <span>{t("common:expectedDivision.note", { n: expectedDivision, number: upcoming.seasonNumber })}</span>
        </p>
      )}

      {/* Matrixen er altid monteret: kladden overlever et skift til Form. Rutematch er et andet gitter i den samme
          matrix, saa kladde, "Gem plan", fejl og "Proev igen" er ens. */}
      <div hidden={lens === "form"} data-testid="season-matrix-entries">
        <SeasonMatrix
          seasonNumber={seasonChoice ?? undefined}
          lens={matrixLensFor(lens)}
          problemsOnly={problemsOnly}
          noProblemsNote={
            <div data-testid="season-matrix-no-problems">
              <EmptyState
                variant="line"
                title={t("planning:seasonMatrix.noProblems.title")}
                description={t("planning:seasonMatrix.noProblems.description")}
                action={
                  <Button variant="secondary" size="sm" className="min-h-11 sm:min-h-0" onClick={() => { setProblemsOnly(false); problemsButton.current?.focus(); }}>
                    {t("planning:seasonMatrix.noProblems.showAll")}
                  </Button>
                }
              />
            </div>
          }
          embedded
          onOpenRace={openRace}
          onDirtyChange={setMatrixDirty}
          onSaved={afterSave}
          onData={onData}
          needSquadCount={needSquad}
          injuredIn={injuredIn}
          injuryNote={injuryNote}
          readOnlyText={readOnlyText}
          renderGrid={lens === "routeMatch" ? (cells: MatrixCells) => <RouteMatchLens snapshot={snapshot} cells={cells} onOpenRace={openRace} /> : undefined}
        />
      </div>

      {lens === "form" && (
        <I18nReadyGate ns="planner">
          {nextSeason && nextSeason.number !== dismissedNudge && (
            <NextSeasonNudge t={tPlanner as AnyComponent} nextSeason={nextSeason} onSwitch={() => { if (selectSeason(nextSeason.number)) setDismissedNudge(nextSeason.number); }} onDismiss={() => setDismissedNudge(nextSeason.number)} />
          )}
          <FormLens planner={planner} seasonChoice={seasonChoice} view={formView} info={metaText} />
        </I18nReadyGate>
      )}

      {/* #4124: hvad saesonskiftet aendrer, lukket til man aabner den (ejer 23/12). */}
      <SeasonChangeoverNote className="mt-4" />
    </div>
  );
}

const NAME_COL = 148;
// Bred nok til et loebsnavn paa to linjer; et tal pr. loeb (ikke pr. loebsdag), saa hele saesonen
// staar side om side. Paa en telefon scroller gitteret vandret bag den faste navnekolonne (tidsakse).
const RACE_COL = 88;

/** "10.-13. dec." i spillerens sprog: kort nok til én linje i en loebskolonne. */
function shortDateRange(from: string, to: string, lang: string): string {
  // Over et aarsskifte ville formatRange skrive aarstallene med.
  if (from.slice(0, 4) !== to.slice(0, 4)) return `${formatShortDate(from, lang, false)} - ${formatShortDate(to, lang, false)}`;
  const format = new Intl.DateTimeFormat(intlLocale(lang), { day: "numeric", month: "short", timeZone: "UTC" });
  return format.formatRange(new Date(`${from}T00:00:00Z`), new Date(`${to}T00:00:00Z`));
}

export function RouteMatchLens({ snapshot, cells: matrix, onOpenRace }: { snapshot: MatrixSnapshot | undefined; cells: MatrixCells; onOpenRace?: (raceId: string) => void }) {
  const { t, i18n } = useTranslation("races");
  const grid = useMemo(
    () => (snapshot?.state === "ready" ? buildRouteMatchGrid(snapshot.races, snapshot.riders) : null),
    [snapshot],
  );
  const dateByDay = useMemo(
    () => new Map((snapshot?.state === "ready" ? snapshot.dayDates : []).map((d) => [d.gameDay, d.date])),
    [snapshot],
  );

  // Aabner ved det foerste loeb, der ikke er koert, som matrixen i Udtagelser (#8848).
  const frame = useRef<HTMLDivElement>(null);
  const openAt = grid ? grid.races.findIndex((race) => race.id === firstRaceFromToday(grid.races as any[], dateByDay, copenhagenToday())) : -1;
  const seasonNumber = snapshot?.state === "ready" ? snapshot.seasonNumber : null;
  const openedSeason = useRef<number | null>(null);
  useLayoutEffect(() => {
    const box = frame.current;
    if (!box || seasonNumber == null) return undefined;
    // Gitteret kan vaere skjult af "Kun problemer", og saa kan det ikke rulles: proev igen, naar det vises.
    const openAtNextRace = () => {
      if (openedSeason.current === seasonNumber || box.clientWidth === 0) return;
      openedSeason.current = seasonNumber;
      if (openAt > 0) box.scrollLeft = openAt * RACE_COL;
    };
    openAtNextRace();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(openAtNextRace);
    observer.observe(box);
    return () => observer.disconnect();
  }, [seasonNumber, openAt]);

  // Telefonen viser et par loeb ad gangen: menuen springer til et loeb (som i Udtagelser), og ruller man selv, foelger den med.
  const [menuRaceId, setMenuRaceId] = useState<string | null>(null);
  const jumpTo = (raceId: string) => {
    setMenuRaceId(raceId);
    const col = grid?.races.findIndex((race) => race.id === raceId) ?? -1;
    if (frame.current && col >= 0) frame.current.scrollLeft = col * RACE_COL;
  };
  const followScroll = () => {
    const box = frame.current;
    if (!box || !grid || box.clientWidth === 0) return;
    const col = grid.races.findIndex((race) => race.id === (menuRaceId ?? grid.races[Math.max(0, openAt)]?.id));
    const left = col * RACE_COL - box.scrollLeft;
    // Det valgte loeb staar stadig helt i syne (de sidste loeb kan ikke rulles helt til venstre).
    if (col >= 0 && left > -RACE_COL / 2 && left + RACE_COL <= box.clientWidth - NAME_COL + 1) return;
    const first = grid.races[Math.min(grid.races.length - 1, Math.round(box.scrollLeft / RACE_COL))];
    if (first) setMenuRaceId(first.id);
  };

  if (snapshot === undefined) return <div className="flex justify-center py-8"><Spinner size={20} /></div>;
  if (!grid || !grid.races.length) {
    return <EmptyState icon={<FlagIcon size={22} />} title={t("matrix.empty")} />;
  }

  return (
    <div className="rounded-cz border border-cz-border bg-cz-card">
    <div className="space-y-2 border-b border-cz-border px-3 py-3 sm:hidden">
      <label htmlFor="season-route-race" className="block text-2xs text-cz-3">{t("matrix.mobile.raceLabel")}</label>
      <select
        id="season-route-race"
        value={menuRaceId ?? grid.races[Math.max(0, openAt)].id}
        onChange={(e) => jumpTo(e.target.value)}
        className="min-h-11 w-full min-w-0 rounded-cz border border-cz-border bg-cz-card px-2 py-1.5 text-xs text-cz-1"
      >
        {grid.races.map((race) => <option key={race.id} value={race.id}>{race.name}</option>)}
      </select>
    </div>
    <div ref={frame} onScroll={followScroll} data-testid="season-route-grid" className="overflow-x-auto">
      <table
        data-sort-exempt="rytter x loeb-gitter med rutematch, ikke en sorterbar liste"
        className="border-collapse"
        style={{ tableLayout: "fixed", width: `${NAME_COL + grid.races.length * RACE_COL}px` }}
      >
        <colgroup>
          <col style={{ width: NAME_COL }} />
          {grid.races.map((race) => <col key={race.id} style={{ width: RACE_COL }} />)}
        </colgroup>
        <thead>
          <tr>
            <th className="sticky left-0 z-sticky border-b border-r border-cz-border bg-cz-subtle px-3 py-1.5 text-left align-bottom text-2xs font-medium text-cz-3">
              {t("matrix.routeGrid.rider")}
            </th>
            {grid.races.map((race) => {
              const date = race.gameDayStart != null ? dateByDay.get(race.gameDayStart) : null;
              const endDate = race.gameDayEnd != null ? dateByDay.get(race.gameDayEnd) : null;
              const days = !date ? "" : endDate && endDate !== date ? shortDateRange(date, endDate, i18n.language) : formatShortDate(date, i18n.language, false);
              // Grand Tours og monumenter har samme farve som i Udtagelser.
              const tint = raceGroupTint(race);
              const dark = tint.includes("bg-cz-sidebar");
              const quiet = dark ? "text-cz-sidebar-1" : "text-cz-3";
              const inactive = race.withdrawn || race.didNotStart;
              const status = matrix.statusOf(race);
              const failed = matrix.hasError(race.id);
              const locked = matrix.columnLock(race.id);
              return (
                <th key={race.id} data-error={failed ? "true" : undefined} className={`border-b border-l p-0 align-bottom ${failed ? "border-cz-danger bg-cz-danger/10" : `border-cz-border ${tint.includes("bg-") ? tint : "bg-cz-subtle"}`}`} data-race-class={race.raceClass ?? undefined}>
                  <button
                    type="button"
                    disabled={!onOpenRace}
                    onClick={() => onOpenRace?.(race.id)}
                    title={race.name}
                    aria-label={[t("matrix.routeGrid.openRace", { race: race.name }), status, locked].filter(Boolean).join(" · ")}
                    className="w-full px-1.5 py-1.5 text-left enabled:hover:underline disabled:cursor-default"
                  >
                    <span className={`flex min-h-[2.5em] items-start gap-0.5 text-2xs font-medium leading-tight ${failed ? "text-cz-danger" : inactive ? quiet : dark ? "text-cz-sidebar-1" : "text-cz-1"}`}>
                      {failed && <AlertTriangleIcon size={10} className="mt-px shrink-0" aria-hidden="true" />}
                      {inactive && <LockIcon size={9} className="mt-px shrink-0" aria-hidden="true" />}
                      <span className="min-w-0 break-words">{race.name}</span>
                    </span>
                    <span className={`block font-data text-3xs font-normal tabular-nums ${failed ? "text-cz-3" : quiet}`}>{days}</span>
                    <span className={`flex min-h-[1.5em] items-center gap-0.5 font-data text-3xs tabular-nums ${failed ? "text-cz-danger" : quiet}`} data-testid="season-route-status">
                      {status}
                      {locked && <LockIcon size={9} className="shrink-0 text-cz-warning-t" aria-hidden="true" />}
                    </span>
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {grid.rows.filter(({ rider }) => matrix.visibleRiderIds.has(rider.id)).map(({ rider, cells }) => (
            <tr key={rider.id} className="group">
              <td className="sticky left-0 z-sticky border-b border-r border-cz-border bg-cz-card px-3 py-1.5 text-left group-hover:bg-cz-subtle">
                <RiderNameCell id={rider.id} name={rider.name} className="text-xs font-medium text-cz-1 hover:text-cz-accent-t hover:underline" />
              </td>
              {cells.map((cell, col) => {
                const race = grid.races[col];
                const inactive = race.withdrawn || race.didNotStart;
                const role = matrix.roleOf(race.id, rider.id);
                const matchLabel = cell.score == null
                  ? t("matrix.routeGrid.noScore", { rider: rider.name, race: race.name })
                  : t(cell.best ? "matrix.routeGrid.bestAria" : "matrix.routeGrid.cellAria", { rider: rider.name, race: race.name, score: cell.score });
                const lock = matrix.riderLock(race.id, rider.id);
                const label = [matchLabel, role ? matrix.roleLabel(role) : null, lock].filter(Boolean).join(" · ");
                return (
                  <td
                    key={cell.raceId}
                    data-best={cell.best ? "true" : undefined}
                    data-locked={lock ? "true" : undefined}
                    className={`border-b border-l border-cz-border p-0 font-data text-xs tabular-nums ${
                      cell.best ? "bg-cz-subtle font-semibold text-cz-1 ring-1 ring-inset ring-cz-border-strong" : cell.score != null ? matrix.fitClass(cell.score) : "text-cz-2"
                    } ${inactive ? "opacity-50" : ""} ${matrix.isDraft(race.id) && role ? "outline-1 -outline-offset-1 outline-dashed outline-cz-accent-t" : ""}`}
                  >
                    <button
                      type="button"
                      title={label}
                      aria-label={label}
                      onClick={(e) => matrix.open(e, { kind: role ? "filled" : "empty", raceId: race.id, riderId: rider.id })}
                      className="flex min-h-11 w-full items-center justify-end gap-1.5 px-2 py-1.5 hover:bg-cz-subtle sm:min-h-8"
                      style={lock ? matrix.lockStyle : undefined}
                    >
                      {lock && <LockIcon size={10} className="shrink-0 text-cz-warning-t" aria-hidden="true" />}
                      {role && (
                        <span className={`inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-cz px-1 text-3xs font-semibold ${matrix.roleClass(role)}`}>
                          {matrix.roleLetter(role)}
                        </span>
                      )}
                      <span>{cell.score ?? ""}</span>
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    </div>
  );
}

function LegendItem({ children }: { children: any }) {
  return <span className="flex items-center gap-1.5">{children}</span>;
}

const latestDay = (day: string | null) => (day && day < copenhagenToday() ? copenhagenToday() : day);

// Formplanen for hele saesonen: Trup og Loeb er den samme plan i to raekkefoelger (FormPlanViews), Saeson er kurven fra
// den gamle Formplan. Samme data og kald i alle tre.
function FormLens({ planner, seasonChoice, view, info }: { planner: any; seasonChoice: number | null; view: FormView; info: string | null }) {
  const { t } = useTranslation(["planner", "races", "common"]);
  const { enabled, loading, error, season, divisionPending, expectedDivision, riders, races, maxPerRider, today: fetchedToday, leadupDays, paybackDays, busy } = planner;
  // Serveren laaser efter dagen lige nu. Har siden staaet aaben over midnat, er dagen fra sidste hentning for gammel.
  const today = latestDay(fetchedToday);
  const [filter, setFilter] = useState("mine");
  // Valgt rytter og Mine loeb/Alle loeb foelger med til en anden saeson; et divisionsvalg goer aldrig (som Formplan).
  const [divisionChoice, setDivisionChoice] = useState<{ season: number | null; division: number | null } | null>(null);
  const [selected, setSelected] = useState<{ mode: "race" | "rider"; id: string; rowKey?: string } | null>(null);
  const [askAcceptAll, setAskAcceptAll] = useState(false);
  const drawerRef = useRef<HTMLDivElement>(null);
  const [toast, setToast] = useState<{ kind: "error" | "ok"; text: string } | null>(null);

  useEffect(() => {
    if (!toast) return undefined;
    const h = setTimeout(() => setToast(null), 3800);
    return () => clearTimeout(h);
  }, [toast]);

  // Trykkes der paa en rytter i listen, aabner ruden lige under ham, saa linjerne over ikke flytter sig; den rulles i syne.
  const listPick = selected?.rowKey ?? null;
  useEffect(() => {
    if (listPick) drawerRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [listPick]);
  // En raekke findes kun i sin egen visning. Mellem Trup og Saeson foelger rytteren med, som foer.
  useEffect(() => {
    setSelected((prev) => (prev?.mode !== "rider" || view === "race" ? null : { mode: "rider", id: prev.id, ...(view === "squad" && { rowKey: prev.id }) }));
  }, [view]);
  // Forsvinder linjen i Loeb (nulstillet eller fjernet), lukker ruden; ellers aabnede den af sig selv, hvis loebet kom igen.
  useEffect(() => {
    setSelected((prev) => {
      if (!prev?.rowKey || prev.rowKey === prev.id) return prev;
      const peaks = (riders || []).find((r: any) => r.id === prev.id)?.peaks ?? [];
      return peaks.some((p: any) => prev.rowKey === `${p.targetRaceId}:${prev.id}`) ? prev : null;
    });
  }, [riders]);

  const viewFilter = effectivePlannerFilter(filter, divisionPending);
  const defaultDivision = useMemo(
    () => defaultPlannerDivision(races || [], { divisionPending, expectedDivision }),
    [races, divisionPending, expectedDivision],
  );
  const activeDivision = divisionChoice?.season === seasonChoice ? divisionChoice.division : defaultDivision;
  const divisionOptions = useMemo(() => plannerDivisions(races || []), [races]);
  const boardRaces = useMemo(
    () => (viewFilter === "all" ? plannerBoardRaces(races || [], { division: activeDivision }) : races),
    [races, viewFilter, activeDivision],
  );
  const selectedRace = useMemo(() => (selected?.mode === "race" ? (races || []).find((r: any) => r.id === selected.id) : null), [selected, races]);
  const selectedRider = useMemo(() => (selected?.mode === "rider" ? (riders || []).find((r: any) => r.id === selected.id) : null), [selected, riders]);
  const months = t("months", { returnObjects: true });

  if (loading) return <div className="flex justify-center py-8"><Spinner size={20} /></div>;
  if (error) {
    return (
      <ErrorState
        title={t("error.title")}
        description={error === "auth" ? t("error.session") : t("error.description")}
        action={<Button size="sm" variant="secondary" onClick={() => planner.refresh()}>{t("error.retry")}</Button>}
      />
    );
  }
  if (!enabled) return <EmptyState title={t("empty.title")} description={t("empty.description")} />;
  if (seasonChoice != null && !season) {
    return <EmptyState title={t("seasonNotReady.title", { number: seasonChoice })} description={t("seasonNotReady.description")} />;
  }
  const hasRiders = (riders || []).length > 0;
  const pendingSeason = season?.number ?? seasonChoice;
  const pendingNotice = divisionPending ? (
    <p className="mb-3 flex items-start gap-1.5 text-[13px] text-cz-2">
      <InfoIcon size={14} aria-hidden="true" className="mt-[3px] shrink-0 text-cz-3" />
      <span>
        <span className="block font-semibold text-cz-1">{t("divisionPending.title", { number: pendingSeason })}</span>
        {/* Den lange saetning taler om kurven og divisionsvaelgeren, som kun staar i Saeson; Trup viser vej derhen. */}
        {hasRiders && <span className="block">
          {view !== "season"
            ? t("divisionPending.routes")
            : expectedDivision != null
              ? t("planner:expectedDivision.plannerBody", { number: pendingSeason, n: expectedDivision })
              : t("divisionPending.body", { number: pendingSeason })}
        </span>}
        <span className="block text-xs text-cz-3">{t("divisionPending.hint", { number: pendingSeason })}</span>
      </span>
    </p>
  ) : null;
  if (!hasRiders) return <>{pendingNotice}<EmptyState title={t("empty.title")} description={t("empty.description")} /></>;

  const errText = (code: string) => t(`error.${code}`, { max: maxPerRider, defaultValue: t("error.generic") });
  const runMutation = async (fn: () => Promise<any>, okText?: string) => {
    const res = await fn();
    if (!res.ok) { if (!isPreviousDateSettlingError(res)) setToast({ kind: "error", text: errText(res.error) }); } // #9435: kun striben
    else if (okText) setToast({ kind: "ok", text: okText });
    return res;
  };
  const onCreatePeak = (riderId: string, raceId: string) => runMutation(() => planner.createPeak(riderId, raceId));
  // Serveren regner forslagene om efter et eget valg, saa det er ikke sikkert, at netop det forslag, pilen stod ved, forsvinder.
  const onPickInstead = (rider: any, raceId: string) => runMutation(
    () => planner.createPeak(rider.id, raceId),
    t("formPlan.pickedInstead", { name: riderFullName(rider), race: (races || []).find((r: any) => r.id === raceId)?.name ?? "" }),
  );
  const onRetarget = (planId: string, raceId: string) => runMutation(() => planner.retargetPeak(planId, raceId));
  const onRemovePeak = (planId: string) => runMutation(() => planner.deletePeak(planId));
  const onAccept = (planId: string, week: string, rider: any) => runMutation(
    () => planner.acceptTraining(planId, week),
    t("drawer.rider.accepted", { week: week === "build" ? t("drawer.rider.build") : t("drawer.rider.taper"), name: rider?.lastname || "" }),
  );
  const onAcceptSuggestion = (riderId: string, raceId: string) => runMutation(() => planner.acceptSuggestion(riderId, raceId));
  // Nulstil fjerner alle rytterens forslag. Har han flere, siger svaret det: i Loeb staar det andet under et andet loeb.
  const onDismissSuggestion = (riderId: string) => {
    const rider = (riders || []).find((r: any) => r.id === riderId);
    const count = pendingSuggestionCount([rider]);
    return runMutation(
      () => planner.dismissSuggestions(riderId),
      count > 1 ? t("formPlan.resetAllDone", { count, name: riderFullName(rider) }) : t("assistant.resetDone"),
    );
  };
  const lockingNow = () => suggestionsLockingNow({ riders, races, todayOrd: dateToOrdinal(latestDay(today)) });
  const locking = lockingNow();
  const onAcceptAll = () => (lockingNow().count > 0 ? setAskAcceptAll(true) : acceptAll());
  const acceptAll = async () => {
    setAskAcceptAll(false);
    const pairs = pendingSuggestionPairs(riders);
    if (!pairs.length) return;
    const res = await planner.createPeaksBulk(pairs);
    if (!res.ok) { setToast({ kind: "error", text: errText(res.error) }); return; }
    const skipped = (res.skipped || []).length;
    setToast({
      kind: skipped ? "error" : "ok",
      text: skipped ? t("assistant.acceptedPartial", { created: res.created, skipped }) : t("assistant.acceptedAll", { count: res.created }),
    });
  };

  const suggestionCount = pendingSuggestionCount(riders);
  const statusSummary = plannerStatusSummary({ riders, today, leadupDays });

  const selectedRaceId = selected?.mode === "race" ? selected.id : null;
  const selectedRiderId = selected?.mode === "rider" ? selected.id : null;
  const drawer = selectedRace || selectedRider ? (
    <PlannerDrawer
      mode={selectedRace ? "race" : "rider"}
      race={selectedRace} rider={selectedRider}
      riders={riders} races={races} maxPerRider={maxPerRider} months={months} today={today}
      paybackDays={paybackDays}
      busy={busy} divisionPending={divisionPending} showLoad={selected?.rowKey != null}
      onClose={() => setSelected(null)}
      onCreatePeak={onCreatePeak}
      onRemovePeak={onRemovePeak}
      onAccept={onAccept}
      onAcceptSuggestion={onAcceptSuggestion}
      onDismissSuggestion={onDismissSuggestion}
    />
  ) : null;

  return (
    // Samme bredde som den gamle Formplan (ejerens feedback 25/7): kurven bliver ikke forstoerret paa brede skaerme.
    <div data-testid="season-form-lens" className="max-w-6xl">
      {/* Mine loeb/Alle loeb og divisionen vaelger loebene paa kurven; i Trup og Loeb aendrer de intet og staar der derfor ikke. */}
      {view === "season" && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {!divisionPending && (
            <Segmented
              label={t("races:matrix.formRacesLabel")}
              value={filter}
              onChange={setFilter}
              options={["mine", "all"].map((f) => ({ value: f, label: t(`filter.${f}`) }))}
              className="[&>button]:min-h-11 sm:[&>button]:min-h-0"
            />
          )}
          {viewFilter === "all" && divisionOptions.length > 1 && (
            <Select
              size="sm"
              value={activeDivision ?? ""}
              onChange={(e: any) => setDivisionChoice({ season: seasonChoice, division: e.target.value === "" ? null : Number(e.target.value) })}
              aria-label={t("planner:expectedDivision.label")}
              className="min-h-11 w-48 sm:min-h-0"
            >
              <option value="">{t("planner:expectedDivision.all")}</option>
              {divisionOptions.map((d) => (
                <option key={d} value={d}>
                  {divisionPending && d === expectedDivision
                    ? t("planner:expectedDivision.optionExpected", { n: d })
                    : t("planner:expectedDivision.option", { n: d })}
                </option>
              ))}
            </Select>
          )}
          <Tooltip label={<><span className="block">{t("races:matrix.lensHelp.form", { max: maxPerRider ?? 2 })}</span>{info && <span className="mt-1.5 block">{info}</span>}</>}>
            <button type="button" aria-label={t("races:matrix.lensHelpAria")} className="inline-flex h-11 w-11 items-center justify-center rounded-cz text-cz-3 hover:text-cz-1 sm:h-8 sm:w-8">
              <InfoIcon size={14} aria-hidden="true" />
            </button>
          </Tooltip>
        </div>
      )}

      {pendingNotice}

      {/* Svaret foelger med ned ad siden: kurven kan fylde mere end skaermen, foer listen kommer. Uden egen hoejde,
          saa intet flytter sig, naar det kommer og gaar. */}
      <div className="sticky top-2 z-sticky h-0" role="status" data-testid="season-form-toast">
        {toast && (
          <div className={`rounded-cz border bg-cz-card px-3 py-2 text-xs ${toast.kind === "error" ? "border-cz-danger/40 text-cz-danger" : "border-cz-border-strong text-cz-1"}`}>
            {toast.text}
          </div>
        )}
      </div>

      {view === "season" && suggestionCount > 0 && (
        <PlannerAssistantCard
          suggestionCount={suggestionCount}
          riderCount={ridersWithSuggestions(riders)}
          maxPerRider={maxPerRider}
          busy={busy}
          onAcceptAll={onAcceptAll}
        />
      )}

      {view === "season" && (
      <>
      <PlannerStatusLine summary={statusSummary} />

      {/* Formkurven: toppen og formhullet efter den ses paa kurven (ordet staar ikke paa fladen). */}
      <div className="mb-[14px] hidden overflow-hidden rounded-cz border border-cz-border bg-cz-card md:block">
        <div className="flex items-center justify-between gap-3 border-b border-cz-border px-4 py-2.5">
          <span className="text-[13px] font-medium text-cz-1">{t("board.title")}</span>
          <span className="flex items-center gap-1.5 text-3xs text-cz-2">
            <GripVerticalIcon size={13} className="text-cz-accent-t" aria-hidden="true" />{t("legend.drag")}
          </span>
        </div>
        <MasterCanvas
          riders={riders} races={boardRaces} today={today} leadupDays={leadupDays}
          filter={viewFilter}
          selectedRaceId={selectedRaceId}
          selectedRiderId={selectedRiderId}
          onSelectRace={(id: string) => setSelected({ mode: "race", id })}
          onSelectRider={(id: string) => setSelected({ mode: "rider", id })}
          onRetarget={onRetarget}
          onCreatePeak={onCreatePeak}
        />
        <div className="flex flex-wrap gap-x-4 gap-y-1.5 border-t border-cz-border px-4 py-2.5 text-3xs text-cz-2">
          <LegendItem><svg width="22" height="8" aria-hidden="true"><line x1="0" y1="4" x2="22" y2="4" stroke="rgb(var(--accent-t))" strokeWidth="1.5" strokeDasharray="3 2" /></svg>{t("legend.potential")}</LegendItem>
          <LegendItem><svg width="22" height="10" aria-hidden="true"><rect x="0" y="1" width="22" height="8" fill="var(--text-1)" opacity="0.16" /><line x1="0" y1="1.5" x2="22" y2="1.5" stroke="var(--text-1)" strokeWidth="1.5" /></svg>{t("legend.realized")}</LegendItem>
          <LegendItem><svg width="18" height="12" aria-hidden="true"><rect x="2" y="1" width="14" height="10" fill="var(--text-1)" opacity="0.09" /></svg>{t("legend.block")}</LegendItem>
          <LegendItem><span className="h-2 w-2 rounded-full" style={{ background: "rgb(var(--accent))", border: "1px solid rgb(var(--accent-t))" }} />{t("legend.token")}</LegendItem>
        </div>
      </div>
      <div className="mb-[14px] md:hidden">
        <MobileLanes
          riders={riders} races={boardRaces} filter={viewFilter} today={today}
          selectedRaceId={selectedRaceId}
          selectedRiderId={selectedRiderId}
          onSelectRace={(id: string) => setSelected({ mode: "race", id })}
          onSelectRider={(id: string) => setSelected({ mode: "rider", id })}
        />
      </div>

      </>
      )}

      {view !== "season" && (
        <FormPlanViews
          view={view}
          riders={riders} races={races} maxPerRider={maxPerRider} months={months}
          today={today} paybackDays={paybackDays} busy={busy} divisionPending={divisionPending}
          summary={statusSummary} suggestionCount={suggestionCount} riderCount={ridersWithSuggestions(riders)}
          info={info}
          onAcceptAll={onAcceptAll}
          selectedKey={listPick}
          onSelectRider={(id, rowKey) => setSelected((prev) => (prev?.rowKey === rowKey ? null : { mode: "rider", id, rowKey }))}
          drawer={drawer && <div ref={drawerRef} data-testid="season-form-drawer" className="scroll-my-20">{drawer}</div>}
          onCreatePeak={onCreatePeak}
          onRetarget={onRetarget}
          onPickInstead={onPickInstead}
          onRemovePeak={onRemovePeak}
          onAcceptSuggestion={onAcceptSuggestion}
          onDismissSuggestion={onDismissSuggestion}
        />
      )}

      {/* Kurvens detaljer staar lige under den, som paa den gamle Formplan. */}
      {view === "season" && drawer && <div ref={drawerRef} data-testid="season-form-drawer" className="mt-[14px] scroll-my-20">{drawer}</div>}

      <AcceptAllDialog open={askAcceptAll && locking.count > 0} total={suggestionCount} locking={locking} onConfirm={acceptAll} onCancel={() => setAskAcceptAll(false)} />
    </div>
  );
}
