// #7535 · Planlaegningssiden (Planning Workbench), trin 1. Erstatter paa sigt de fire faner
// (Udtagelse, Form, Strategi, Kalender) med én side: loebsliste, ugeoversigt, ruteprofil og
// trup-tabel, med en bjaelke for ugemte aendringer. Runde 3: visningerne Trup | Taktik | Formtop under
// ruteprofilen, kolonnen "Efter loebet" og mobil-arket (loebslisten foerst, loebet som bundark).
//
// Findes KUN bag kontakten planning_workbench (off|beta|on, standard off). Slukket: ruten sender
// videre til den nuvaerende planlaegningsside, som er uroert. Siden henter og gemmer gennem de
// eksisterende endpoints (se lib/planningWorkbenchData.ts). Handlinger-menuen (variant B) har to nye
// kald: assistentens forslag til mange loeb (laeser kun) og afmelding af mange loeb (alt eller intet).
//
// Layout: T2 wide data (cap 1600 px). Spec: docs/superpowers/specs/2026-11-02-planning-workbench-design.md
//
// #8419 (ejerens beslutninger 26/11): sidehovedet har én vaelger Uge · Saeson · Maaned (?mode=) og et stille
// link til Holdstrategi. Uge er loebslisten, ugestriben og loebet; ugestriben og loebslisten slaas til og fra
// med to smaa knapper ved vaelgeren (huskes pr. spiller). Saeson er udtagelsesmatrixen med fire linser
// (#8781, SeasonMatrixView), Maaned den eksisterende kalender. "Fordel ryttere" (?day=) aabner den gamle
// dags-tavle uaendret.
//
// Telefonen (ejer 23/12): én vaelger, Loeb · Liste · Uge · Saeson · Maaned. Siden aabner paa det naeste loeb; pilene
// skifter loeb. Liste og Uge aabner stadig et loeb i arket. Sidst valgte visning huskes paa enheden (?show=).
//
// #8811 (Codex P1): Saeson-matrixen og dags-tavlen melder deres ugemte kladde op hertil. Et skift af
// visning, "Tilbage til ugen" og et loeb aabnet fra Saeson spoerger foerst, ellers forsvandt kladden tavst.
import { startTransition, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import SelectionDeadlineLine from "../components/planning/SelectionDeadlineLine.js";
import { hasHeaderDeadline } from "../lib/selectionReminder.ts";
import { Link, Navigate, useSearchParams } from "react-router";
import { passNextMove, useLeaveGuard } from "../lib/leaveGuard.ts";
import { useTranslation } from "react-i18next";
import { PageHeader, Button, Segmented, EmptyState, ErrorState, SkeletonLines, FlagIcon, ChevronLeftIcon, forgetSelectionDraft } from "../components/planning/primitives.ts";
import { reportLoadFailure } from "../lib/actionTelemetry.js";
import PlanningSkeleton, { PlanningSkeletonBody } from "../components/planning/PlanningSkeleton.tsx";
import TodayLine from "../components/planning/TodayLine.tsx";
import WeekBoard from "../components/planning/WeekBoard.tsx";
import RaceList from "../components/planning/RaceList.tsx";
import RaceWorkbench, { type RaceWorkbenchHandle, type RereadRace } from "../components/planning/RaceWorkbench.tsx";
import UnsavedBar from "../components/planning/UnsavedBar.tsx";
import RaceSheet from "../components/planning/RaceSheet.tsx";
import RaceNav from "../components/planning/RaceNav.tsx";
import { usePeakBoardData } from "../components/planning/PeakView.tsx";
import { BulkMenu, BulkDraftBar, BulkRowMark, CheckedCount, type BulkPlan } from "../components/planning/BulkActions.tsx";
import { formatShortDate } from "../components/planning/planningUi.tsx";
import PlanningHeadLine from "../components/planning/PlanningHeadLine.tsx";
import { WithSeasonChangeLine } from "../components/SeasonChangeLine.tsx"; // #9785
import OnboardingTour from "../components/OnboardingTour.jsx";
import { planningTourSteps } from "../components/planning/planningTour.ts";
import { readTour } from "../lib/onboardingTour.js";
import ClearAllDialogBase from "../components/racehub/ClearAllDialog.jsx";
import { useReloadBlock, RELOAD_BLOCK_REASONS } from "../lib/reloadGate.js";
import { useSelectionReminder, refreshSelectionReminder } from "../hooks/useSelectionReminder.ts";
import { usePlanningWorkbenchFlag } from "../lib/usePlanningWorkbenchFlag.ts";
import { lazyWithRetry } from "../lib/lazyWithRetry.js";
import { timeoutSignal } from "../lib/timeoutSignal.ts";
import I18nReadyGateBase from "../components/I18nReadyGate.jsx";
import {
  boardDayFor,
  embeddedSurface,
  isPlanningView,
  leaveConfirmKey,
  moveConfirmKey,
  paramsForMode,
  paramsForPhoneView,
  phoneViewFrom,
  phoneViewOf,
  planningPlaceFrom,
  firstSharedDate,
  showsDayBoard,
  shownMode,
  PHONE_VIEWS,
  PLANNING_MODES,
  type EmbeddedSurface,
  type PhoneView,
  type PlanningMode,
  type PlanningView,
} from "../components/planning/planningViews.ts";
import { seasonReferenceYear } from "../lib/riderAge.js";
import {
  loadSeasonOverview,
  loadRaceTerrain,
  loadRiderDetails,
  loadDayBoard,
  loadRaceStartTimes,
  saveRaceSelectionsBulk,
  proposeAssistantSquads,
  withdrawRacesBulk,
  SELECTION_BULK_MAX,
  type RiderDetail,
  type SeasonLoad,
} from "../lib/planningWorkbenchData.ts";
import {
  addDays,
  adjacentRace,
  normalizeMobileColumns,
  type MobileColumn,
  actionTargets,
  capToRoom,
  createBulkStore,
  createWriteGate,
  draftSummary,
  entriesFromSelection,
  emptiedRaceCount,
  entriesWithDraft,
  raceSwitchStep,
  scopeRaces,
  draftSelection,
  effectiveBulkScope,
  withdrawnWithDraft,
  BULK_KINDS,
  BULK_SCOPES,
  EMPTY_DRAFT,
  type BulkFailure,
  type BulkKind,
  type BulkScope,
  type BulkStore,
  type TrainNowLocks,
  type WriteGate,
  copenhagenToday,
  dateIndex,
  groupRacesByWeek,
  guardUnload,
  isRacePast,
  mondayOf,
  pickedCounts,
  bindingKey,
  injuredCounts,
  releaseMoved,
  squadNeed,
  raceReadiness,
  normalizeSquadSort,
  raceEndDate,
  raceStartDate,
  replaceRaceEntries,
  visibleRaces,
  type DayDate,
  type RaceScope,
  type SeasonEntry,
  type SeasonRace,
  type SquadSort,
} from "../lib/planningWorkbench.ts";

// Saesonmatrixens svar (GET /api/races/selection/season); siden laeser kun de felter den kender.
interface SeasonResponse {
  enabled?: boolean;
  season?: { number?: number } | null;
  races?: SeasonRace[];
  entries?: SeasonEntry[];
  riders?: { id: string }[];
  dayDates?: DayDate[];
  withdrawnRaceIds?: string[];
  /** Loeb, holdet blev taget af ved start (#6740). Staar ogsaa i withdrawnRaceIds. */
  didNotStartRaceIds?: string[];
  trainNowLockByRace?: TrainNowLocks;
}

// Det spilleren sidst valgte huskes pr. browser (aldrig noget der skal overleve en ny enhed).
function readPref<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(`cz-planning-${key}`);
    return raw === null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}
function writePref(key: string, value: unknown) {
  try {
    localStorage.setItem(`cz-planning-${key}`, JSON.stringify(value));
  } catch {
    // catch-ok: privat tilstand eller blokeret lager; valget gaelder bare for denne session.
  }
}

// Smal skaerm (under lg): loebslisten er foerste skaerm, og loebet aabner som bundark (spec "Mobile").
const NARROW_QUERY = "(max-width: 1023px)";
function subscribeNarrow(cb: () => void) {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const mq = window.matchMedia(NARROW_QUERY);
  mq.addEventListener?.("change", cb);
  return () => mq.removeEventListener?.("change", cb);
}
function readNarrow() {
  return typeof window !== "undefined" && !!window.matchMedia?.(NARROW_QUERY).matches;
}
function useNarrow() {
  return useSyncExternalStore(subscribeNarrow, readNarrow, () => false);
}

// #8419: Saeson (fire linser, #8781), Maaned og "Fordel ryttere" hentes foerst, naar de vises.
type AnyComponent = (props: any) => any;
const ClearAllDialog: AnyComponent = ClearAllDialogBase as any;
const I18nReadyGate: AnyComponent = I18nReadyGateBase as any;
const SeasonMatrixView: AnyComponent = lazyWithRetry(() => import("../components/planning/SeasonMatrixView.tsx")) as any;
const CalendarPage: AnyComponent = lazyWithRetry(() => import("./CalendarPage.jsx")) as any;
const RaceHubBoard: AnyComponent = lazyWithRetry(() => import("../components/racehub/RaceHubBoard.jsx")) as any;

function Toggle({ pressed, onClick, children }: { pressed: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Button variant="secondary" size="sm" aria-pressed={pressed} onClick={onClick} className={pressed ? "border-cz-3 bg-cz-subtle" : ""}>
      {/* Til/fra ses paa knappen selv (wireframets kontakt): udfyldt firkant = vist, tom = skjult. */}
      <span
        aria-hidden="true"
        data-testid="planning-toggle-mark"
        className={`inline-block h-2.5 w-2.5 shrink-0 rounded-[2px] border ${pressed ? "border-cz-1 bg-cz-1" : "border-cz-3 bg-transparent"}`}
      />
      {children}
    </Button>
  );
}

export default function PlanningWorkbenchPage() {
  const flag = usePlanningWorkbenchFlag();
  if (flag === null) return <PlanningSkeleton />;
  if (flag === false) return <Navigate to="/planning" replace />; // kontakten er slukket: den nye rute findes ikke
  return <Workbench />;
}

function Workbench() {
  const { t, i18n } = useTranslation("planning");
  const { t: tr } = useTranslation("races");
  const [searchParams, setSearchParams] = useSearchParams();
  const today = useMemo(() => copenhagenToday(), []);

  const [load, setLoad] = useState<{ state: "loading" | "error" | "ready"; payload: SeasonResponse | null; signedOut?: boolean }>({ state: "loading", payload: null });
  const [entries, setEntries] = useState<SeasonEntry[]>([]);
  const [terrain, setTerrain] = useState<Map<string, string[]>>(() => new Map());
  // Flag, U23 og skadesdato (riders + rider_condition) og saeson-belastningen (samme tal som /planning).
  const [riderDetails, setRiderDetails] = useState<Map<string, RiderDetail>>(() => new Map());
  const [seasonLoad, setSeasonLoad] = useState<Record<string, SeasonLoad>>({});
  const [loadVersion, setLoadVersion] = useState(0);
  // Hvem spilleren selv har sat i et loeb (dags-tavlens regel); null = ukendt, saa alle optagede er laast.
  const [hardBindings, setHardBindings] = useState<Set<string> | null>(null);
  // Ugeoversigten staar fremme som i wireframet (#7535); spillerens eget valg huskes derefter.
  const [showWeek, setShowWeek] = useState(() => readPref("week", true));
  // Rundvisningen peger paa loebslisten og Handlinger: er den i gang, starter siden med listen fremme og i Trup
  // (Taktik skjuler listen). Spillerens huskede valg roeres ikke.
  const [touring] = useState(() => readTour()?.page === "races");
  const [showList, setShowList] = useState<boolean>(() => touring || readPref("list", true));
  // "Skjul profil" huskes for alle loeb (punkt 4 D). Mobil-arket har sit eget valg, foldet som standard
  // (punkt 2, kompakt), saa rytterne staar tidligt paa en lille skaerm.
  const [profileHidden, setProfileHidden] = useState(() => readPref("profileHidden", false));
  const [sheetProfileHidden, setSheetProfileHidden] = useState(() => readPref("sheetProfileHidden", true));
  // I Taktik staar ruten fremme, som paa loebssiden: planen laegges efter den. Et eget valg, saa Trup kan blive kort.
  const [sheetTacticsProfileHidden, setSheetTacticsProfileHidden] = useState(() => readPref("sheetTacticsProfileHidden", false));
  // Mobilens tal-kolonner i trup-tabellen (chip-raekken); spillerens valg huskes.
  const [mobileColumns, setMobileColumns] = useState<MobileColumn[]>(() => normalizeMobileColumns(readPref<unknown>("mobileColumns", null)));
  const changeMobileColumns = useCallback((next: MobileColumn[]) => {
    setMobileColumns(next);
    writePref("mobileColumns", next);
  }, []);
  // Visningen under ruteprofilen (Trup | Taktik | Formtop | Startlister): spillerens sidste valg huskes.
  const [view, setView] = useState<PlanningView>(() => {
    const saved = readPref<unknown>("view", "squad");
    return !touring && isPlanningView(saved) ? saved : "squad";
  });
  const changeView = useCallback((next: PlanningView) => {
    setView(next);
    writePref("view", next);
  }, []);
  const narrow = useNarrow();
  // Har det aabne loebs taktik-fane en ugemt kladde? Fanen lever kun, mens fladen er monteret (#9504).
  const [tacticsDraft, setTacticsDraft] = useState(false);
  // Mobil-arket er aabent, naar spilleren har trykket paa et loeb (aldrig af sig selv ved indlaesning).
  const [sheetOpen, setSheetOpen] = useState(false);
  // Loebsskift taeller op ved trykket; `settledPick` foelger foerst med, naar adressen er skiftet. Er de
  // forskellige, er et skift undervejs, og `selected` er stadig det forrige loeb (#9504).
  const pickSeq = useRef(0);
  const [settledPick, setSettledPick] = useState(0);
  // Telefonens visning. En rundvisning peger paa loebslisten, saa den aabner Liste (uden at det huskes).
  const [remembered, setRemembered] = useState<PhoneView>(() =>
    touring ? "list" : phoneViewOf(readPref<unknown>("phoneView", "race")),
  );
  const phoneView = phoneViewFrom(searchParams, remembered);
  const [dirty, setDirty] = useState(false);
  // Trup-tabellens sortering foelger med fra loeb til loeb og huskes.
  const [squadSort, setSquadSort] = useState(() => normalizeSquadSort(readPref<unknown>("squadSort", null)));
  const changeSquadSort = useCallback((next: SquadSort) => {
    setSquadSort(next);
    writePref("squadSort", next);
  }, []);
  // I Liste og Uge aabner loebet i et ark; i Loeb staar det paa siden. Har loebet paa siden noget ugemt, bliver det
  // staaende (skjult), naar spilleren skifter til en oversigt, og et andet loeb spoerger foerst.
  // Et skift mellem computer og telefon flytter fladen (og genmonterer den): med en taktik-kladde bliver
  // layoutet staaende, til kladden er gemt eller kasseret, saa den ikke forsvinder uden spoergsmaal (#9504).
  const [useSheet, setUseSheet] = useState(narrow && phoneView !== "race");
  const wantSheet = narrow && phoneView !== "race" && (useSheet || !dirty);
  // Dags-tavlen (?day=) ligger oven paa: fladen bagved bliver, som den var, saa et ugemt loeb staar klar igen.
  if (useSheet !== wantSheet && !tacticsDraft && !searchParams.has("day")) setUseSheet(wantSheet);
  // #8350: paa computeren staar Taktik i fuld bredde (wireframe v6c); listen vises igen i Trup og Formtop.
  const listColumn = narrow ? phoneView === "list" : showList && view !== "tactics";
  const weekBoard = narrow ? phoneView === "week" : showWeek;
  const useSheetRef = useRef(useSheet);
  // eslint-disable-next-line react-hooks/refs -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
  useSheetRef.current = useSheet;
  // Sidens skrive-laas: ÉT sted ejer "der er et kald i gang" (fladens gem, afmeld, masse-gem, assistenten).
  // Alle veje der sender eller anvender noget (gem, Handlinger, Fortryd, Gem, loebsskift) laeser den,
  // og kun det kald der tog den, kan slippe den.
  const [gate] = useState<WriteGate>(() => createWriteGate());
  const writing = useSyncExternalStore(gate.subscribe, gate.current);
  // "Handlinger" (ejer 14/11, variant B): kladden over mange loeb, indtil spilleren gemmer eller fortryder.
  const [bulk] = useState<BulkStore>(() =>
    createBulkStore({ gate, api: { propose: proposeAssistantSquads, saveSelections: saveRaceSelectionsBulk, withdraw: withdrawRacesBulk } }),
  );
  const bulkState = useSyncExternalStore(bulk.subscribe, bulk.get);
  const draft = bulkState.stack[bulkState.stack.length - 1] ?? EMPTY_DRAFT;
  // null = spilleren har ikke valgt: menuen peger paa det loeb, der mangler ryttere (ellers naeste loeb).
  const [bulkScopeChoice, setBulkScope] = useState<BulkScope | null>(null);
  // Kvittering efter et gem af kladden (antal loeb), til spilleren goer noget nyt.
  const [bulkSaved, setBulkSaved] = useState<number | null>(null);
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  // Et afmeldt aabent loeb hentes igen (fladen monteres paa ny), naar kladdens afmelding er gemt.
  const [workbenchVersion, setWorkbenchVersion] = useState(0);
  const [scope, setScope] = useState<RaceScope>("next7");
  const [showPast, setShowPast] = useState(false);
  const [weekMonday, setWeekMonday] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  // Et loebsskift, der kom mens et skrivekald koerte: udfoeres, naar kaldet er faerdigt.
  const [queuedId, setQueuedId] = useState<string | null>(null);
  const workbenchRef = useRef<RaceWorkbenchHandle>(null);
  const anchorRef = useRef<HTMLDivElement>(null);
  const userPicked = useRef(false);
  const focusHeading = useRef(false);

  // `quiet`: hent igen uden at rive siden ned (efter Saeson, Maaned eller dags-tavlen, hvor spilleren kan
  // have gemt trupper). En fejl her lader det viste staa; den naeste fulde hentning siger det hoejt.
  // Loeb holdet er meldt til igen ved at gemme en trup, staar ikke laengere som afmeldt.
  const [rejoined, setRejoined] = useState<Set<string>>(() => new Set());
  // Loeb holdet har meldt fra til her paa siden (knappen "Afmeld"), indtil sæsonoversigten hentes igen.
  const [withdrawnHere, setWithdrawnHere] = useState<Set<string>>(() => new Set());
  // #9504: et masse-gem fik intet svar, og saesonen er ikke hentet siden: tallene er maaske de gamle.
  const seasonUnsure = useRef(false);
  // #9504: blandet masse-gem uden svar paa afmeldingerne: er saesonen hentet igen bagefter? Kun saa viser
  // listen serverens status, og kun saa maa teksten sige det.
  const [withdrawReread, setWithdrawReread] = useState(false);
  const fetchSeason = useCallback(async ({ quiet = false, signal }: { quiet?: boolean; signal?: AbortSignal } = {}) => {
    if (!quiet) setLoad({ state: "loading", payload: null });
    try {
      const res = await loadSeasonOverview(signal ? { signal, cache: "no-store" } : undefined);
      if (!res.ok || !res.data) {
        const signedOut = res.status === 401;
        if (!signal?.aborted) reportLoadFailure("planning_workbench", { kind: signedOut ? "auth" : res.status ? "http" : "network", status: res.status || undefined, reason: res.data?.error });
        if (!quiet) setLoad({ state: "error", payload: null, signedOut });
        return;
      }
      setLoad({ state: "ready", payload: res.data });
      setEntries(res.data.entries ?? []);
      setRejoined(new Set());
      setWithdrawnHere(new Set());
      seasonUnsure.current = false;
    } catch (cause) {
      if (!signal?.aborted) reportLoadFailure("planning_workbench", { kind: "network", cause });
      if (!quiet) setLoad({ state: "error", payload: null });
    }
  }, []);

  // #8419 punkt 1: sidehovedets vaelger Uge · Saeson · Maaned staar i adressen (tilbage/frem virker).
  // Paa telefonen kan den huskede visning vaere Saeson eller Maaned, foer adressen er sat.
  const mode = shownMode(searchParams, narrow ? remembered : null);
  // "Fordel ryttere" (punkt 4) og et klik paa en dag i saesonmatrixen aabner den gamle dags-tavle (?day=N).
  const boardDay = Number.parseInt(searchParams.get("day") ?? "", 10);
  const distributing = showsDayBoard(searchParams);
  const weekShown = mode === "week" && !distributing;
  // Dags-tavlen viser andre holds startlister (Min division / Andre divisioner), ikke egne loeb.
  const browsingStartLists = (searchParams.get("scope") ?? "mine") !== "mine";

  useEffect(() => {
    fetchSeason();
  }, [fetchSeason]);

  // Tilbage paa Uge efter Saeson, Maaned eller dags-tavlen: dér kan trupper vaere gemt, saa listen hentes
  // igen, og et aabent loeb uden ugemte aendringer hentes paa ny (en ugemt kladde roeres aldrig).
  const wasWeek = useRef(weekShown);
  useEffect(() => {
    if (weekShown && !wasWeek.current) {
      fetchSeason({ quiet: true });
      setLoadVersion((v) => v + 1);
      if (!workbenchRef.current?.isDirty()) setWorkbenchVersion((v) => v + 1);
    }
    wasWeek.current = weekShown;
  }, [weekShown, fetchSeason]);

  // "Gem plan" i Saeson: linjen "X loeb mangler en trup" (hoved og under matrixen) taelles igen med det samme.
  const onSeasonSaved = useCallback(() => void fetchSeason({ quiet: true }), [fetchSeason]);

  const payload = load.payload;
  const allRaces = useMemo<SeasonRace[]>(() => {
    const out = new Set(payload?.didNotStartRaceIds ?? []);
    return (payload?.races ?? []).map((r) => (out.has(r.id) ? { ...r, didNotStart: true } : r));
  }, [payload]);
  const dates = useMemo(() => dateIndex(payload?.dayDates ?? []), [payload]);
  const withdrawn = useMemo(
    () => new Set<string>([...(payload?.withdrawnRaceIds ?? []), ...withdrawnHere].filter((id) => !rejoined.has(id))),
    [payload, rejoined, withdrawnHere],
  );
  const locks = useMemo<TrainNowLocks>(() => payload?.trainNowLockByRace ?? {}, [payload]);
  // Listen og ugeoversigten viser kladden: et ryddet loeb staar som 0/6, et afmeldt som afmeldt, foer noget er gemt.
  const shownEntries = useMemo(() => entriesWithDraft(entries, draft, locks), [entries, draft, locks]);
  const shownWithdrawn = useMemo(() => withdrawnWithDraft(withdrawn, draft), [withdrawn, draft]);
  const counts = useMemo(() => pickedCounts(shownEntries), [shownEntries]);
  // "Mangler en trup" og ugens optaelling taeller det GEMTE: en kladde er ikke en trup, foer den er gemt.
  const savedCounts = useMemo(() => pickedCounts(entries), [entries]);
  // En udtaget rytter, der stadig er skadet, naar loebet starter, fylder ingen plads.
  const injured = useMemo(() => injuredCounts(shownEntries, allRaces, dates, riderDetails, today), [shownEntries, allRaces, dates, riderDetails, today]);
  const savedInjured = useMemo(() => injuredCounts(entries, allRaces, dates, riderDetails, today), [entries, allRaces, dates, riderDetails, today]);
  // U23 foelger saesonens referenceaar, samme regel som holdsiden (riderAge.js).
  const seasonYear = useMemo(() => seasonReferenceYear(Number(payload?.season?.number)) as number | null, [payload]);

  const riderIdKey = (payload?.riders ?? []).map((r) => r.id).join(",");
  useEffect(() => {
    if (!riderIdKey) return undefined;
    let cancelled = false;
    loadRiderDetails(riderIdKey.split(",")).then((map) => {
      if (!cancelled) setRiderDetails(map);
    });
    return () => {
      cancelled = true;
    };
  }, [riderIdKey]);

  // Belastningen hentes igen efter hvert gem, ligesom dagvisningen henter brættet igen.
  useEffect(() => {
    if (load.state !== "ready") return undefined;
    let cancelled = false;
    loadDayBoard().then(({ load: next, hard }) => {
      if (cancelled) return;
      setSeasonLoad(next);
      setHardBindings(hard);
    });
    return () => {
      cancelled = true;
    };
  }, [load.state, loadVersion]);

  // Etape-striben i listen og ugeoversigten hentes for de kommende loeb (forbi-loeb vises ikke som standard).
  useEffect(() => {
    const ids = allRaces.filter((r) => !isRacePast(r)).map((r) => r.id);
    if (!ids.length) return undefined;
    let cancelled = false;
    loadRaceTerrain(ids).then((map) => {
      if (!cancelled) setTerrain(map);
    });
    return () => {
      cancelled = true;
    };
  }, [allRaces]);

  const listRaces = useMemo(() => visibleRaces(allRaces, dates, { scope, showPast, today }), [allRaces, dates, scope, showPast, today]);
  const boardRaces = useMemo(() => (showPast ? allRaces : allRaces.filter((r) => !isRacePast(r))), [allRaces, showPast]);

  // Det valgte loeb: ?race= i adressen, ellers det foerste kommende loeb der mangler en trup. Paa telefonen er det
  // det naeste loeb, holdet skal koere, og som ikke er startet, ogsaa naar truppen er klar.
  const requestedId = searchParams.get("race");
  const fallback = useMemo(() => {
    const upcoming = listRaces.length ? listRaces : allRaces.filter((r) => !isRacePast(r));
    const open = narrow ? ["missing", "ready"] : ["missing"];
    return upcoming.find((r) => open.includes(raceReadiness(r, counts.get(r.id) ?? 0, shownWithdrawn, injured.get(r.id)).state)) ?? upcoming[0] ?? null;
  }, [allRaces, listRaces, counts, injured, shownWithdrawn, narrow]);
  const selected: SeasonRace | null = allRaces.find((r) => r.id === requestedId) ?? fallback;
  // Foerste gang lander spilleren paa fallback-loebet; derefter staar valget i adressen og hopper aldrig, naar en trup gemmes.
  useEffect(() => {
    if (load.state !== "ready" || requestedId || !fallback) return;
    // Har spilleren allerede trykket paa et loeb, staar det i adressen, foer React har tegnet det: trykket vinder.
    if (new URLSearchParams(window.location.search).has("race")) return;
    setSearchParams(
      (prev) => {
        const next = narrow && !prev.has("day") && !prev.has("mode") ? paramsForPhoneView(prev, phoneViewFrom(prev, remembered)) : new URLSearchParams(prev);
        next.set("race", fallback.id);
        return next;
      },
      { replace: true },
    );
  }, [load.state, requestedId, fallback, setSearchParams, narrow, remembered]);

  // Ugeoversigten starter i ugen for det valgte loeb (ellers dagens uge).
  const weekGroups = useMemo(() => groupRacesByWeek(boardRaces, dates), [boardRaces, dates]);
  const firstMonday = weekGroups[0]?.monday ?? null;
  // Sidste uge man kan bladre til afgoeres af det seneste SLUTDATO (et etapeloeb kan fortsaette ind i en senere uge).
  const lastEnd = boardRaces.map((r) => raceEndDate(r, dates)).filter((d): d is string => !!d).sort().pop();
  const lastMonday = lastEnd ? mondayOf(lastEnd) : null;
  const activeMonday = useMemo(() => {
    if (weekMonday) return weekMonday;
    const start = selected ? raceStartDate(selected, dates) : null;
    return mondayOf(start ?? today);
  }, [weekMonday, selected, dates, today]);

  // `toWeek`: et loeb aabnet fra Saeson skifter til Uge i SAMME adresse-opdatering (to kald i samme
  // omgang ville overskrive hinanden).
  const selectRace = useCallback(
    (id: string, { toWeek = false }: { toWeek?: boolean } = {}) => {
      userPicked.current = true;
      setBulkSaved(null);
      // eslint-disable-next-line react-hooks/immutability -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
      setCloseAsk(false);
      // Routeren skifter adressen (og dermed loebet) i en transition. Arket skal aabne i SAMME opdatering:
      // aabnede det straks, viste det foerst det forrige loeb, og et hurtigt tryk paa "Afmeld" ramte det (#9504).
      pickSeq.current += 1;
      const pick = pickSeq.current;
      startTransition(() => {
        setSheetOpen(!toWeek && narrow && phoneView !== "race");
        setSettledPick(pick);
      });
      setSearchParams(
        (prev) => {
          // Telefonens visning kan vaere husket, foer adressen siger den: uden den her ville trykket skifte til Loeb.
          const keepView = narrow && !prev.has("day") && !prev.has("mode") ? paramsForPhoneView(prev, phoneView) : new URLSearchParams(prev);
          const next = !toWeek ? keepView : narrow ? paramsForPhoneView(prev, "race") : paramsForMode(prev, "week");
          next.set("race", id);
          if (toWeek) next.set("returnView", "season");
          return next;
        },
        { replace: !toWeek }, // aabnet fra Saeson: browserens tilbage foerer til Saeson igen
      );
      const race = allRaces.find((r) => r.id === id);
      const start = race ? raceStartDate(race, dates) : null;
      if (start) setWeekMonday(mondayOf(start));
    },
    [allRaces, dates, setSearchParams, narrow, phoneView],
  );

  // Et klik paa et andet loeb med ugemte aendringer aabner bjaelken i stedet for at miste dem. Mens et
  // skrivekald koerer, saettes skiftet i koe (svaret skal lande paa den flade, der sendte det).
  const selectedId = selected?.id ?? null;
  useEffect(() => {
    if (!focusHeading.current) return;
    focusHeading.current = false;
    document.querySelector<HTMLElement>('[data-testid="planning-race-heading"]')?.focus();
  }, [selectedId]);
  // `toWeek` (loeb aabnet fra Saeson): kun "go" skifter visning sammen med loebet; ellers skifter
  // kalderen selv til Uge, hvor bjaelken for ugemte aendringer eller koeen tager over.
  const requestSelect = useCallback(
    (id: string, { toWeek = false }: { toWeek?: boolean } = {}) => {
      const step = raceSwitchStep({
        // Fortryder spilleren, mens et skift er undervejs, er det viste loeb ikke "det samme": sidste tryk vinder.
        same: id === selectedId && pickSeq.current === settledPick,
        writing: gate.current(),
        dirty: workbenchRef.current?.isDirty() ?? dirty,
      });
      // Paa en smal skaerm aabner et tryk altid arket (ogsaa paa det valgte loeb eller med bjaelken for ugemte aendringer).
      // Skifter loebet ("go"), aabner selectRace arket sammen med det nye loeb.
      // Staar loebet skjult paa siden med noget ugemt, viser et tryk paa det samme loeb det igen.
      if (step === "none" && !toWeek && narrow && phoneView !== "race" && !useSheetRef.current) setSearchParams((prev) => paramsForPhoneView(prev, "race"), { replace: true });
      else if (step !== "go" && useSheetRef.current) setSheetOpen(true);
      if (step === "queue") setQueuedId(id);
      else if (step === "ask") setPendingId(id);
      else if (step === "go") selectRace(id, { toWeek });
      return step;
    },
    [selectedId, settledPick, gate, dirty, selectRace, narrow, phoneView, setSearchParams],
  );
  useEffect(() => {
    if (writing || !queuedId) return;
    setQueuedId(null);
    requestSelect(queuedId);
  }, [writing, queuedId, requestSelect]);

  // På en smal skaerm staar arbejdsfladen under listen: scroll den i syne naar et loeb vaelges.
  useEffect(() => {
    if (!userPicked.current || !selected) return;
    userPicked.current = false;
    if (useSheetRef.current) return; // arket viser loebet; listen bliver staaende bagved
    if (typeof window !== "undefined" && window.matchMedia?.("(max-width: 1023px)").matches) {
      anchorRef.current?.scrollIntoView?.({ block: "start", behavior: "auto" });
    }
  }, [selected]);

  // Browserens egen advarsel ved luk/genindlaes, saa en ugemt trup eller kladde aldrig forsvinder tavst.
  // `dirty` daekker ogsaa en ugemt taktik-kladde (#8306).
  const hasDraft = draft.kinds.size > 0;
  useEffect(() => guardUnload(window, dirty || hasDraft), [dirty, hasDraft]);
  // En ny udgave af spillet genindlaeser aldrig siden, mens en kladde fra Handlinger venter (loebets egen vagt bor i fladen).
  useReloadBlock(hasDraft || writing !== null, RELOAD_BLOCK_REASONS.DIRTY);

  // Mobil-arket lukkes (kryds, Escape, baggrund, stryg ned): en ugemt trup eller taktik-kladde ville
  // forsvinde med fladen, saa spilleren spoerges foerst (Bliv her / Kassér / Gem og luk).
  const [closeAsk, setCloseAsk] = useState(false);
  const requestCloseSheet = () => {
    if (gate.current()) return;
    if (workbenchRef.current?.isDirty()) setCloseAsk(true);
    else setSheetOpen(false);
  };
  const discardAndClose = async () => {
    if (gate.current()) return;
    await workbenchRef.current?.discard();
    setCloseAsk(false);
    setSheetOpen(false);
  };
  const saveAndClose = async () => {
    const ok = await workbenchRef.current?.saveAll();
    if (ok) {
      setCloseAsk(false);
      setSheetOpen(false);
    }
  };

  // Paa telefonen er loebet altid i den kompakte form, i arket og paa siden.
  const compact = narrow || useSheet;
  const [askHost, setAskHost] = useState<HTMLElement | null>(null);
  const pendingRace = pendingId ? allRaces.find((r) => r.id === pendingId) : null;
  const stay = () => {
    focusHeading.current = false; // loebet skiftede ikke: naeste valg i listen maa ikke flytte tastaturet
    setPendingId(null);
  };
  const discardAndOpen = async () => {
    if (gate.current()) return;
    await workbenchRef.current?.discard();
    const id = pendingId;
    setPendingId(null);
    if (id) selectRace(id);
  };
  const saveAndOpen = async () => {
    // Gemmet tager selv sidens skrive-laas: holdes den, sendes intet, og bjaelken bliver staaende.
    // Telefonen gemmer ogsaa taktikken (#8419, tegning 4); computeren er som foer.
    const ok = compact ? await workbenchRef.current?.saveAll() : await workbenchRef.current?.save();
    if (ok && pendingId) {
      const id = pendingId;
      setPendingId(null);
      selectRace(id);
    } else if (narrow && phoneView !== "race" && !useSheetRef.current) {
      // Blev intet gemt, staar grunden paa loebet selv, og det er skjult bag oversigten: vis det (bjaelken bliver).
      setSearchParams((prev) => paramsForPhoneView(prev, "race"), { replace: true });
    }
  };

  // Loebet beder selv om en visning, fx et ubesvaret spoergsmaal i Taktik: staar det bag Liste eller Uge, skal det frem.
  const showView = useCallback((next: PlanningView) => {
    changeView(next);
    if (narrow && phoneView !== "race" && !useSheetRef.current) setSearchParams((prev) => paramsForPhoneView(prev, "race"), { replace: true });
  }, [changeView, narrow, phoneView, setSearchParams]);

  // Spilleren har selv taget over paa fladen (aendret, gemt eller afmeldt): loebet forlader kladden.
  const dropFromDraft = useCallback((raceId: string) => bulk.drop([raceId]), [bulk]);

  const onSaved = useCallback((raceId: string, next: SeasonEntry[]) => {
    const riderIds = next.map((e) => e.riderId);
    // Serveren har flyttet dem, assistenten havde sat i et andet loeb, og truppen er nu spillerens eget valg.
    setEntries((cur) => releaseMoved(replaceRaceEntries(cur, raceId, next), raceId, riderIds, allRaces, withdrawn));
    setHardBindings((cur) => cur && new Set([...cur, ...riderIds.map((id) => bindingKey(id, raceId))]));
    setRejoined((cur) => new Set(cur).add(raceId));
    bulk.drop([raceId]);
    setBulkSaved(null);
    refreshSelectionReminder();
    setLoadVersion((v) => v + 1);
  }, [bulk, allRaces, withdrawn]);

  // Holdet er meldt fra eller til igen i dette loeb, indtil saesonen hentes igen.
  const setRaceWithdrawn = useCallback((raceId: string, isOut: boolean) => {
    setWithdrawnHere((cur) => {
      const next = new Set(cur);
      if (isOut) next.add(raceId);
      else next.delete(raceId);
      return next;
    });
    setRejoined((cur) => {
      const next = new Set(cur);
      if (isOut) next.delete(raceId);
      else next.add(raceId);
      return next;
    });
  }, []);

  // Kassér efter et gem uden svar: listen viser det, serveren har, ogsaa om holdet er meldt fra (et gem melder
  // det til igen). Kan loebet ikke hentes, hentes hele saesonen forfra, saa en gammel trup aldrig staar som gemt (#9504).
  const onReread = useCallback(async (raceId: string, next: RereadRace | null) => {
    if (!next) {
      // Med tidsgraense: Kassér holder sidens laas, til listen er afstemt, og maa aldrig haenge.
      const deadline = timeoutSignal(8000);
      try {
        return await fetchSeason({ signal: deadline.signal });
      } finally {
        deadline.dispose();
      }
    }
    setEntries((cur) => replaceRaceEntries(cur, raceId, next.entries));
    setRaceWithdrawn(raceId, next.withdrawn);
    refreshSelectionReminder();
  }, [fetchSeason, setRaceWithdrawn]);

  // ── Handlinger (variant B) ─────────────────────────────────────────────────
  // Omfanget og hvad hver handling ville aendre lige nu, i kladdens visning og inden for ét gems loft.
  const scopeCtx = useMemo(() => ({ allRaces, listRaces, checked, withdrawn: shownWithdrawn, counts }), [allRaces, listRaces, checked, shownWithdrawn, counts]);
  const scopeCounts = useMemo(
    () => Object.fromEntries(BULK_SCOPES.map((s) => [s, scopeRaces(s, scopeCtx).length])) as Record<BulkScope, number>,
    [scopeCtx],
  );
  const nextName = useMemo(() => scopeRaces("next", scopeCtx)[0]?.name ?? null, [scopeCtx]);
  const missingName = useMemo(() => scopeRaces("missing", scopeCtx)[0]?.name ?? null, [scopeCtx]);
  const bulkScope = effectiveBulkScope(bulkScopeChoice, missingName != null);
  const plans = useMemo(() => {
    const races = scopeRaces(bulkScope, scopeCtx);
    return Object.fromEntries(
      BULK_KINDS.map((kind) => {
        const targets = actionTargets(kind, races, { entries: shownEntries, withdrawn: shownWithdrawn, locks });
        const cap = capToRoom(targets.map((r) => r.id), draft, SELECTION_BULK_MAX);
        const emptied = kind === "clear" ? emptiedRaceCount(cap.ids, shownEntries, locks) : 0;
        return [kind, { ids: cap.ids, count: cap.ids.length, capped: cap.capped, emptied }];
      }),
    ) as Record<BulkKind, BulkPlan & { ids: string[] }>;
  }, [bulkScope, scopeCtx, shownEntries, shownWithdrawn, locks, draft]);

  // En handling lander i kladden; assistenten spoerges gennem sidens skrive-laas (det laeser kun).
  const runBulk = async (kind: BulkKind, ids: string[]) => {
    setBulkSaved(null);
    const outcome = await bulk.run(kind, ids, { entries, locks, withdrawn });
    if (outcome === "done" && bulkScope === "checked") setChecked(new Set());
  };
  // Rydder handlingen flere loeb, staar deres navne og starttider foerst (#3061: to hold ryddede en hel saeson uden at se det).
  const [clearAsk, setClearAsk] = useState<{ races: Array<{ id: string; name: string; startAt?: number }>; now: number } | null>(null);
  const runAction = (kind: BulkKind) => {
    const ids = plans[kind].ids;
    if (kind !== "clear" || ids.length < 2) {
      void runBulk(kind, ids);
      return;
    }
    const names = new Map(allRaces.map((r) => [r.id, r.name]));
    setClearAsk({ races: ids.map((id) => ({ id, name: names.get(id) ?? "" })), now: Date.now() });
    loadRaceStartTimes()
      .then((starts) => setClearAsk((cur) => cur && { ...cur, races: cur.races.map((r) => ({ ...r, startAt: starts.get(r.id) })) }))
      .catch(() => {}); // catch-ok: navnene staar der allerede; kun tiderne mangler
  };
  const clearListed = () => {
    const ids = clearAsk?.races.map((r) => r.id) ?? [];
    setClearAsk(null);
    void runBulk("clear", ids);
  };
  const toggleCheck = useCallback((id: string) => {
    setChecked((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // Gem kladden: trupperne i ét atomisk kald og afmeldingerne i ét (alt eller intet, PLANNING_CENTER_RULES
  // §1). Kaldet holder sidens skrive-laas, til den aabne flade har afstemt og hentet sin tilgaengelighed.
  const saveDraft = async () => {
    setWithdrawReread(false);
    const size = bulk.draft().kinds.size;
    const outcome = await bulk.save({ entries, locks }, async ({ selections, withdrawn: out }) => {
      setEntries((cur) => {
        let next = cur;
        for (const [raceId, sel] of selections) next = releaseMoved(replaceRaceEntries(next, raceId, entriesFromSelection(raceId, sel)), raceId, sel.riderIds, allRaces, withdrawn);
        return next;
      });
      if (out.length) {
        setWithdrawnHere((cur) => new Set([...cur, ...out]));
        setRejoined((cur) => new Set([...cur].filter((id) => !out.includes(id))));
      }
      // Den aabne flade afstemmer selv sit eget loeb mod det sendte; de andre loebs huskede kladder er foraeldede.
      const view = workbenchRef.current;
      for (const [raceId, sel] of selections) if (!view?.markSaved(raceId, sel)) forgetSelectionDraft(raceId);
      for (const raceId of out) forgetSelectionDraft(raceId);
      if (selectedId && out.includes(selectedId)) setWorkbenchVersion((v) => v + 1);
      refreshSelectionReminder();
      setLoadVersion((v) => v + 1);
      // Ryttere bundet i et ryddet loeb er nu fri: den aabne flade henter deres tilgaengelighed igen.
      await view?.refreshAvailability();
    });
    if (outcome === "saved") setBulkSaved(size);
    if (!bulk.get().failure?.unsure) return;
    // Intet svar: noget kan vaere gemt alligevel. Hent, hvad serveren har, saa Fortryd ikke viser de gamle trupper (#9504).
    seasonUnsure.current = true;
    await gate.run("read", async () => {
      const deadline = timeoutSignal(8000);
      await Promise.all([fetchSeason({ quiet: true, signal: deadline.signal }), workbenchRef.current?.reread()]);
      deadline.dispose();
    });
    // Blandet gem, intet svar paa afmeldingerne: trupperne er gemt, og kladden har kun afmeldingerne tilbage.
    // Er saesonen hentet, viser listen serverens status (teksten lover det), ikke kladdens "afmeldt".
    if (bulk.get().failure?.partial && !seasonUnsure.current) {
      bulk.drop([...bulk.draft().kinds].filter(([, k]) => k === "withdraw").map(([id]) => id));
      setWithdrawReread(true);
    }
  };
  const undoDraft = () => {
    if (bulk.undo() && seasonUnsure.current) void fetchSeason();
  };

  const failureText = (failure: BulkFailure): string => {
    const body = failure.body ?? {};
    const conflict = Array.isArray(body.conflicts) ? body.conflicts[0] : null;
    const message = conflict
      ? tr("selection.errors.selection_rider_bound_named", { rider: conflict.rider_name ?? "", race: conflict.race_name ?? conflict.bound_race_name ?? "" })
      : tr([`selection.errors.${body.error || "generic"}`, "selection.errors.generic"]);
    if (failure.step === "assist") return t("bulk.assistError", { error: message });
    // Intet svar paa afmeldingerne: de kan vaere gemt. Genlaesningen viser det, saa teksten maa ikke sige "ikke gemt".
    // Er saesonen ikke hentet (endnu, eller det fejlede), viser listen kladden: saa siger teksten, at det er uvist.
    if (failure.partial && failure.unsure) return t(withdrawReread ? "bulk.draft.errorWithdrawUnsure" : "bulk.draft.errorWithdrawUnknown");
    if (failure.partial) return t("bulk.draft.errorWithdraw", { error: message });
    if (failure.unsure) return message; // intet svar: "Intet blev gemt" ville vaere et gaet
    const failed = allRaces.find((r) => r.id === body.race_id);
    return failed ? t("bulk.draft.errorIn", { race: failed.name, error: message }) : t("bulk.draft.error", { error: message });
  };
  const bulkMessage = bulkState.failure ? failureText(bulkState.failure) : bulkState.emptyAssist ? t("bulk.assistNone") : bulkSaved != null && !hasDraft ? t("bulk.draft.saved", { count: bulkSaved }) : null;

  const onWithdrawnChange = useCallback((raceId: string, isOut: boolean) => {
    bulk.drop([raceId]);
    setRaceWithdrawn(raceId, isOut);
    refreshSelectionReminder();
  }, [bulk, setRaceWithdrawn]);
  // #8339: fristen staar i sidehovedets ene linje (PlanningHeadLine), samme kilde som menuens maerke.
  const { reminder } = useSelectionReminder();
  const toggleWeek = () => {
    setShowWeek(!showWeek);
    writePref("week", !showWeek);
  };
  const toggleList = () => {
    setShowList(!showList);
    writePref("list", !showList);
  };
  const toggleProfile = () => {
    if ((narrow || useSheet) && view === "tactics") {
      setSheetTacticsProfileHidden(!sheetTacticsProfileHidden);
      writePref("sheetTacticsProfileHidden", !sheetTacticsProfileHidden);
      return;
    }
    if (narrow || useSheet) {
      setSheetProfileHidden(!sheetProfileHidden);
      writePref("sheetProfileHidden", !sheetProfileHidden);
      return;
    }
    setProfileHidden(!profileHidden);
    writePref("profileHidden", !profileHidden);
  };
  // Formtop-board'et én gang for siden: formtop i Trup, maerket i loebslisten og Formtop-visningen.
  const peakData = usePeakBoardData(load.state === "ready");
  // Codex P2 (#8871): Saeson -> Form kan oprette, fjerne eller flytte en formtop i en anden planner-instans.
  // Tilbage paa Uge hentes formtop-board'et igen, saa Trup-maerkerne og Formtop-fanen ikke viser de gamle planer.
  const { reload: reloadPeakBoard } = peakData;
  const wasWeekForPeaks = useRef(weekShown);
  useEffect(() => {
    if (weekShown && !wasWeekForPeaks.current) reloadPeakBoard();
    wasWeekForPeaks.current = weekShown;
  }, [weekShown, reloadPeakBoard]);

  const upcoming = squadNeed(allRaces, { counts: savedCounts, injured: savedInjured, withdrawn, dates, until: addDays(today, 8) });
  const subtitle =
    load.state === "ready" ? (
      <PlanningHeadLine seasonNumber={payload?.season?.number ?? null} needCount={upcoming.need} raceCount={upcoming.races} runningCount={upcoming.running} reminder={reminder} />
    ) : load.state === "error" && hasHeaderDeadline(reminder) ? (
      // Fristen hentes for sig og staar der, ogsaa naar saesonens loeb ikke kan hentes.
      <SelectionDeadlineLine reminder={reminder} />
    ) : undefined;
  const tourSteps = useMemo(() => planningTourSteps(t), [t]);

  // Et skift vaek fra Uge lader loebet staa (skjult, saa en ugemt kladde overlever). Dags-tavlen og saeson-
  // matrixens egne parametre hoerer kun til dem og ryddes ved hvert skift.
  const changeMode = useCallback(
    (next: PlanningMode) => {
      setSearchParams((prev) => paramsForMode(prev, next), { replace: true });
    },
    [setSearchParams],
  );
  // Et loeb aabnet fra Saeson, uden at loebet skifter: Uge paa computeren, Loeb paa telefonen. Et nyt trin i
  // historikken, saa browserens tilbage foerer til Saeson, ligesom naar loebet skifter.
  const showWeekRace = () => {
    setSearchParams((prev) => {
      const next = narrow ? paramsForPhoneView(prev, "race") : paramsForMode(prev, "week");
      next.set("returnView", "season");
      return next;
    });
  };

  // #8811 (Codex P1 paa #8790): Saeson-matrixen og dags-tavlen melder deres ugemte kladde hertil. Et skift,
  // der afmonterer fladen, spoerger foerst med fladens eget spoergsmaal; siger spilleren nej, sker intet.
  const [seasonDirty, setSeasonDirty] = useState(false);
  const [boardDirty, setBoardDirty] = useState(false);
  const surface = embeddedSurface(mode, distributing);
  // Siden spoerger selv; et ja gaelder ogsaa vagten for det skift, der foelger, saa der kun spoerges én gang.
  const confirmLeave = (to: EmbeddedSurface) => {
    const key = leaveConfirmKey(surface, to, { season: seasonDirty, board: boardDirty });
    if (!key) return true;
    const ok = window.confirm(tr(key));
    if (ok) passNextMove();
    return ok;
  };
  // Samme spoergsmaal som vagten: ogsaa en taktik-kladde i mobil-arket, der lukker, naar Uge forlades.
  const requestMode = (next: PlanningMode) => {
    if (!mayMove(`?${paramsForMode(searchParams, next).toString()}`)) return;
    passNextMove();
    changeMode(next);
  };
  const requestPhoneView = (next: PhoneView) => {
    if (!mayMove(`?${paramsForPhoneView(searchParams, next).toString()}`)) return;
    passNextMove();
    setSheetOpen(false);
    setRemembered(next);
    writePref("phoneView", next);
    setSearchParams((prev) => paramsForPhoneView(prev, next), { replace: true });
  };
  // Et loeb aabnet fra Saeson: til Uge med loebet valgt. Har det aabne loeb i Uge selv en ugemt trup,
  // staar bjaelken (Bliv her / Kassér / Gem og aabn) klar i Uge i stedet for at kassere den.
  const openRaceFromSeason = (id: string) => {
    if (!confirmLeave(null)) return;
    if (requestSelect(id, { toWeek: true }) !== "go") showWeekRace();
  };
  // "Fordel ryttere" paa en dag med flere loeb: den gamle dags-tavle for den dag. Med en ugemt trup eller
  // taktik paa det aabne loeb spoerges spilleren foerst (samme spoergsmaal som den gamle tavle stiller).
  const raceScroll = useRef<number | null>(null);
  const openDistribute = useCallback(
    (date: string, from: "week" | "race" = "week") => {
      const day = boardDayFor(date, dates);
      if (day == null) return;
      if (workbenchRef.current?.isDirty()) {
        if (!window.confirm(t("distribute.unsaved"))) return;
        passNextMove();
      }
      raceScroll.current = from === "race" ? window.scrollY : null;
      setSearchParams(
        (prev) => {
          const p = new URLSearchParams(prev);
          p.set("day", String(day));
          // Fra loebets egen knap foerer Tilbage til loebet, ikke bare til ugen.
          if (from === "race") p.set("returnView", "race");
          else p.delete("returnView");
          return p;
        },
        { replace: true },
      );
    },
    [dates, setSearchParams, t],
  );
  const fromRace = searchParams.get("returnView") === "race";
  // Knappen staar nede ved loebet: dagen aabner oeverst, og Tilbage lander, hvor spilleren stod.
  useEffect(() => {
    if (raceScroll.current === null) return;
    if (distributing) {
      // Kun turen fra loebets egen knap har en plads at vende tilbage til.
      if (fromRace) window.scrollTo(0, 0);
      else raceScroll.current = null;
    } else {
      if (weekShown) window.scrollTo(0, raceScroll.current);
      raceScroll.current = null;
    }
  }, [distributing, fromRace, weekShown]);
  const sharedDate = selected ? firstSharedDate(selected, allRaces, dates, shownWithdrawn, today) : null;
  // #9504: alle veje vaek fra siden (links, menuen, knapper, browserens tilbage) spoerger foerst, naar noget er
  // ugemt: loebets trup eller taktik, en kladde fra Handlinger, Saeson-planen eller dags-tavlen.
  const mayLeave = () =>
    !(workbenchRef.current?.isDirty() || hasDraft || seasonDirty || boardDirty) || window.confirm(tr("racehub.leaveUnsaved"));
  // Et nyt trin paa selve siden ("Andre divisioner", browserens tilbage og frem) kan skifte flade eller loeb.
  const placeOf = (params: URLSearchParams) =>
    planningPlaceFrom(params, narrow ? remembered : null, (asked) => (allRaces.find((r) => r.id === asked) ?? fallback)?.id ?? null);
  const mayMove = (search: string) => {
    const key = moveConfirmKey(placeOf(searchParams), placeOf(new URLSearchParams(search)), {
      season: seasonDirty,
      board: boardDirty,
      race: workbenchRef.current?.isDirty() ?? false,
      draft: hasDraft,
      sheet: useSheet && sheetOpen && tacticsDraft,
    });
    return !key || window.confirm(tr(key));
  };
  useLeaveGuard(mayLeave, mayMove);
  const closeDistribute = () => {
    const back: PlanningMode = searchParams.get("returnView") === "season" ? "season" : mode;
    requestMode(back);
  };

  // "Handlinger" staar i loebslistens hoved; er listen skjult (Taktik, listen slaaet fra, telefonens Loeb og Uge),
  // staar den i sidehovedet.
  const bulkMenu = (
  <BulkMenu
    scope={bulkScope}
    onScope={setBulkScope}
    scopeCounts={scopeCounts}
    nextName={nextName}
    missingName={missingName}
    plans={plans}
    max={SELECTION_BULK_MAX}
    locked={writing !== null}
    assisting={writing === "assist"}
    onRun={runAction}
      canCheck={listColumn}
  />
  );
  // Holdstrategi og tilbage igen: loebet og visningen foelger med i adressen.
  const strategyParams = new URLSearchParams(searchParams);
  strategyParams.delete("day");
  strategyParams.set("tab", "strategy");
  if (selected && weekShown) strategyParams.set("race", selected.id);

  const actions = (
    <div className="flex flex-wrap items-center gap-2" data-testid="planning-head-controls">
      <div data-tour="planning-modes">
        {narrow ? (
          <Segmented
            arrowKeys
            label={t("mode.label")}
            value={distributing ? null : phoneView}
            onChange={(next: PhoneView) => requestPhoneView(next)}
            options={PHONE_VIEWS.map((m) => ({ value: m, label: t(`mode.${m}`) }))}
          />
        ) : (
          <Segmented
            arrowKeys
            label={t("mode.label")}
            value={distributing ? null : mode}
            onChange={(next: PlanningMode) => requestMode(next)}
            options={PLANNING_MODES.map((m) => ({ value: m, label: t(`mode.${m}`) }))}
          />
        )}
      </div>
      {/* Punkt 2: i Uge kan ugestriben og loebslisten slaas til og fra; valget huskes pr. spiller (kun computer). */}
      {weekShown && !narrow && (
        <>
          <Toggle pressed={showWeek} onClick={toggleWeek}>
            {t("toggles.weekBoard")}
          </Toggle>
          <Toggle pressed={showList} onClick={toggleList}>
            {t("toggles.raceList")}
          </Toggle>
        </>
      )}
      {weekShown && !listColumn && load.state === "ready" && allRaces.length > 0 && bulkMenu}
      <Link to={`/planning?${strategyParams.toString()}`} className="inline-flex min-h-11 items-center px-1 text-xs font-medium text-cz-2 underline-offset-2 sm:min-h-0 hover:text-cz-1 hover:underline" data-testid="planning-strategy-link">
        {t("teamStrategy")}
      </Link>
    </div>
  );

  // Paa telefonen tegner fladen selv spoergsmaalet nederst (UnsavedAsk), i arket eller over bundmenuen.
  const unsavedBar =
    pendingRace && selected && !compact ? (
      <UnsavedBar
        raceName={selected.name}
        nextName={pendingRace.name}
        busy={writing !== null}
        onStay={stay}
        onDiscard={discardAndOpen}
        onSaveAndOpen={saveAndOpen}
      />
    ) : null;

  // Mobil-arkets pile foelger loebslisten, som spilleren ser den (filter og omfang); ellers alle kommende.
  // Staar loebet ikke i listen (et link til et loeb senere paa saesonen), foelger pilene alle kommende loeb.
  const sheetRaces = listRaces.some((r) => r.id === selected?.id) ? listRaces : boardRaces;
  const sheetIndex = sheetRaces.findIndex((r) => r.id === selected?.id);
  const prevRace = adjacentRace(sheetRaces, selected?.id, -1);
  const nextRace = adjacentRace(sheetRaces, selected?.id, 1);

  const racePosition = sheetIndex >= 0 ? t("sheet.position", { n: sheetIndex + 1, total: sheetRaces.length }) : null;
  // Pilene paa siden skifter loeb uden at rulle: spilleren staar allerede ved dem.
  const stepRace = (id: string) => {
    requestSelect(id);
    userPicked.current = false;
  };
  // Linjen "Deler loebsdag" forsvinder med det gamle loeb: tastaturet fortsaetter ved det nye loebs navn.
  const hopToRace = (id: string) => {
    focusHeading.current = true;
    stepRace(id);
  };

  // Kladden fra Handlinger, som den aabne flade viser (en afmelding viser den gemte trup).
  const draftKind = selected ? draft.kinds.get(selected.id) ?? null : null;
  const draftSquad = useMemo(
    () => (selectedId && (draftKind === "auto" || draftKind === "clear") ? draftSelection(shownEntries, selectedId, draftKind) : null),
    [selectedId, draftKind, shownEntries],
  );

  const workbenchPane = (
    <>
      {selected ? (
        <RaceWorkbench
          key={`${selected.id}:${workbenchVersion}`}
          ref={workbenchRef}
          race={selected}
          allRaces={allRaces}
          entries={shownEntries}
          withdrawn={shownWithdrawn}
          riderDetails={riderDetails}
          seasonLoad={seasonLoad}
          seasonYear={seasonYear}
          profileHidden={compact ? (view === "tactics" ? sheetTacticsProfileHidden : sheetProfileHidden) : profileHidden}
          onToggleProfileHidden={toggleProfile}
          peakData={peakData}
          mobileColumns={mobileColumns}
          onMobileColumns={changeMobileColumns}
          hardBindings={hardBindings}
          trainNowLocks={locks}
          onEdit={dropFromDraft}
          draftKind={draftKind}
          draftSquad={draftSquad}
          gate={gate}
          onDirtyChange={setDirty}
          onSaved={onSaved}
          onReread={onReread}
          onWithdrawnChange={onWithdrawnChange}
          onTacticsDraftChange={setTacticsDraft}
          view={view}
          onView={showView}
          today={today}
          raceStart={raceStartDate(selected, dates)}
          raceEnd={raceEndDate(selected, dates)}
          sort={squadSort}
          onSort={changeSquadSort}
          onOpenRace={hopToRace}
          onDistribute={sharedDate ? () => openDistribute(sharedDate, "race") : null}
          inSheet={compact}
          onPage={!useSheet}
          ask={!compact || !(pendingRace || (closeAsk && useSheet)) ? null : {
            host: askHost,
            nextName: pendingRace?.name ?? null,
            onStay: pendingRace ? stay : () => setCloseAsk(false),
            onDiscard: pendingRace ? discardAndOpen : discardAndClose,
            onSave: pendingRace ? saveAndOpen : saveAndClose,
          }}
          boardDay={boardDayFor(raceStartDate(selected, dates) ?? "", dates)}
        />
      ) : (
        <EmptyState
          icon={<FlagIcon size={26} aria-hidden="true" />}
          title={t("noSelection.title")}
          description={t("noSelection.description")}
          action={
            <Button variant="secondary" size="sm" onClick={() => setScope("season")}>
              {t("raceList.scopeSeason")}
            </Button>
          }
        />
      )}
    </>
  );

  // Uden et valgt loeb er her vejen til de andre divisioners startlister (ellers staar den under loebets fane Startlister).
  const otherDivisions = (
    <p className="mt-3 text-center">
      <Link
        to="/planning/workbench?day=auto&scope=others"
        className="inline-flex min-h-11 items-center text-[13px] font-semibold text-cz-accent-t underline-offset-2 hover:underline"
        data-testid="planning-other-divisions"
      >
        {tr("racehub.scope.others")}
      </Link>
    </p>
  );

  let content;
  if (load.state === "loading") {
    content = (
      <div aria-busy="true" data-testid="planning-loading">
        <p role="status" className="sr-only">{t("common:actions.loading")}</p>
        <PlanningSkeletonBody />
      </div>
    );
  } else if (load.state === "error") {
    content = (
      <>
        <ErrorState
          title={t("error.title")}
          description={load.signedOut ? tr("racehub.error.session") : t("error.description")}
          action={
            <Button variant="secondary" size="sm" onClick={() => fetchSeason()}>
              {t("error.retry")}
            </Button>
          }
        />
        {!load.signedOut && otherDivisions}
      </>
    );
  } else if (payload?.enabled === false || !payload?.season) {
    content = (
      <EmptyState
        icon={<FlagIcon size={26} aria-hidden="true" />}
        title={tr("seasonView.empty")}
        description={t("notOpen.description")}
        action={
          <Button variant="secondary" size="sm" onClick={() => changeMode("month")}>
            {t("mode.month")}
          </Button>
        }
      />
    );
  } else if (allRaces.length === 0) {
    content = (
      <>
      <EmptyState
        icon={<FlagIcon size={26} aria-hidden="true" />}
        title={t("noRaces.title")}
        description={t("noRaces.description")}
        action={
          <Button variant="secondary" size="sm" onClick={() => changeMode("month")}>
            {t("mode.month")}
          </Button>
        }
      />
        {otherDivisions}
      </>
    );
  } else {
    content = (
      <>
        {(!narrow || phoneView === "week") && (
          // Telefonens optælling tæller det gemte som sidehovedet; computerens ord pr. løb følger ugeoversigtens kladde.
          <TodayLine
            races={boardRaces}
            dates={dates}
            today={today}
            counts={narrow ? savedCounts : counts}
            withdrawn={narrow ? withdrawn : shownWithdrawn}
            injured={narrow ? savedInjured : injured}
            phone={narrow}
            onSelect={requestSelect}
          />
        )}
        {weekBoard && (
          <WeekBoard
            races={boardRaces}
            dates={dates}
            monday={activeMonday}
            counts={counts}
            injured={injured}
            withdrawn={shownWithdrawn}
            terrain={terrain}
            selectedId={selected?.id}
            onSelect={requestSelect}
            onWeekChange={(dir: -1 | 1) => setWeekMonday(addDays(activeMonday, dir * 7))}
            onDistribute={openDistribute}
            today={today}
            canPrev={firstMonday != null && activeMonday > firstMonday}
            canNext={lastMonday != null && activeMonday < lastMonday}
          />
        )}
        {unsavedBar}
        <BulkDraftBar
          summary={draftSummary(draft, entries, locks)}
          hasDraft={hasDraft}
          busy={writing === "bulk"}
          locked={writing !== null}
          message={bulkMessage}
          messageTone={bulkState.failure ? "danger" : bulkState.emptyAssist ? "neutral" : "success"}
          onUndo={undoDraft}
          onSave={saveDraft}
        />
        {/* #8350: Taktik står i fuld bredde som wireframe v6c (planlaegning-1280): listen ved siden af
            pressede panelet ned i telefon-layoutet. Paa computeren skjules listen, mens Taktik er valgt. */}
        <div className={`grid items-start gap-3.5 ${listColumn ? "lg:grid-cols-[296px_minmax(0,1fr)]" : ""}`}>
          {listColumn && (
            <RaceList
              races={listRaces}
              dates={dates}
              counts={counts}
              withdrawn={shownWithdrawn}
              injured={injured}
              savedInjured={savedInjured}
              savedCounts={savedCounts}
              savedWithdrawn={withdrawn}
              terrain={terrain}
              selectedId={selected?.id}
              onSelect={requestSelect}
              scope={scope}
              onScope={setScope}
              showPast={showPast}
              onShowPast={setShowPast}
              today={today}
              headerAction={
                <>
                  {bulkScope === "checked" && <CheckedCount count={checked.size} onClear={() => setChecked(new Set())} />}
                  {bulkMenu}
                </>
              }
              checks={bulkScope === "checked" ? { checked, onToggle: toggleCheck } : null}
              rowMark={(raceId: string) => <BulkRowMark kind={draft.kinds.get(raceId) ?? null} />}
            />
          )}
          {!useSheet && (
            <div ref={anchorRef} className="min-w-0 scroll-mt-16 lg:scroll-mt-4" hidden={narrow && phoneView !== "race"}>
              {narrow && selected && (
                <RaceNav
                  title={selected.name}
                  raceId={selected.id}
                  position={racePosition}
                  onPrev={prevRace ? () => stepRace(prevRace.id) : null}
                  onNext={nextRace ? () => stepRace(nextRace.id) : null}
                  className="mb-2 rounded-cz border border-cz-border bg-cz-card px-2 pb-2 pt-1"
                />
              )}
              {workbenchPane}
            </div>
          )}
        </div>
        {compact && !useSheet && <div ref={setAskHost} className="sticky bottom-[var(--cz-mobile-nav-offset,0px)] z-sticky" />}
        {useSheet && sheetOpen && selected && weekShown && (
          <RaceSheet
            title={selected.name}
            raceId={selected.id}
            position={racePosition}
            onPrev={prevRace ? () => requestSelect(prevRace.id) : null}
            onNext={nextRace ? () => requestSelect(nextRace.id) : null}
            onClose={requestCloseSheet}
          >
            {workbenchPane}
            <div ref={setAskHost} className="sticky bottom-0 z-sticky" />
          </RaceSheet>
        )}
      </>
    );
  }

  // Uge bliver monteret (skjult) under de andre visninger, saa en ugemt trup eller taktik overlever et skift.
  const loader = <SkeletonLines lines={6} />;
  let other: ReactNode = null;
  if (distributing) {
    const returnView = searchParams.get("returnView");
    const firstDate = [...dates.values()].sort()[0];
    const dayDate = firstDate && Number.isFinite(boardDay) ? addDays(firstDate, boardDay - 1) : null;
    other = (
      <section aria-label={t("distribute.title")} data-testid="planning-distribute">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={closeDistribute} iconLeft={<ChevronLeftIcon size={14} aria-hidden="true" />}>
            {t(returnView === "season" ? "distribute.backSeason" : returnView === "race" ? "distribute.backRace" : "distribute.back")}
          </Button>
          <h2 className="text-[15px] font-semibold text-cz-1">
            {browsingStartLists ? tr("browse.headingGeneric") : dayDate ? t("distribute.titleOn", { date: formatShortDate(dayDate, i18n.language) }) : t("distribute.title")}
          </h2>
        </div>
        <Suspense fallback={loader}>
          <RaceHubBoard onDirtyChange={setBoardDirty} rememberClears countInjuredAsMissing />
        </Suspense>
      </section>
    );
  } else if (mode === "season") {
    other = (
      <Suspense fallback={loader}>
        <SeasonMatrixView onOpenRace={openRaceFromSeason} onDirtyChange={setSeasonDirty} onSaved={onSeasonSaved} riderDetails={riderDetails} />
      </Suspense>
    );
  } else if (mode === "month") {
    other = (
      <WithSeasonChangeLine>
        {(waiting) => (
          <Suspense fallback={loader}>
            <I18nReadyGate ns="calendar">
              <CalendarPage embedded waiting={waiting} />
            </I18nReadyGate>
          </Suspense>
        )}
      </WithSeasonChangeLine>
    );
  }

  return (
    <div className="mx-auto max-w-[1600px]" data-testid="planning-workbench-page" data-mode={distributing ? "distribute" : mode}>
      <PageHeader title={t("title")} subtitle={subtitle || (load.state === "loading" ? "\u00a0" : subtitle)} actions={actions} />
      {/* "Din foerste dag" sender hertil. Ankrene findes kun i Uge med listen fremme, aldrig bag telefonens ark. */}
      {weekShown && load.state === "ready" && allRaces.length > 0 && !(useSheet && sheetOpen) && (
        <OnboardingTour pageKey="races" steps={tourSteps} />
      )}
      {/* Et loeb aabnet fra Saeson har en synlig vej tilbage, som paa den gamle side (#4323). */}
      {weekShown && load.state === "ready" && searchParams.get("returnView") === "season" && (
        <Button variant="secondary" size="sm" className="mb-3" onClick={() => requestMode("season")} iconLeft={<ChevronLeftIcon size={14} aria-hidden="true" />} data-testid="planning-back-to-season">
          {t("distribute.backSeason")}
        </Button>
      )}
      <div hidden={!weekShown}>{content}</div>
      <ClearAllDialog
        open={clearAsk !== null}
        races={clearAsk?.races ?? []}
        now={clearAsk?.now ?? 0}
        busy={writing !== null}
        onKeep={() => setClearAsk(null)}
        onClearAnyway={clearListed}
      />
      {other}
    </div>
  );
}

