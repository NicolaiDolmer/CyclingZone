// #7535 · Loebs-arbejdsfladen: loebshoved, ruteprofil og trup-tabellen for ET valgt loeb.
// Alt gemmes gennem det EKSISTERENDE udtagelses-endpoint (PUT /api/races/:id/selection), med
// samme klient-validering og samme serverfejl som udtagelsespanelet. Intet gemmes af sig selv:
// "Suggest squad" og "Copy squad from" fylder en kladde som spilleren gennemgaar og selv gemmer.
//
// #8419 (ejer 26/11): fanerne er Trup · Taktik · Formtop · Startlister (punkt 6). I et etapeloeb har Match en
// vaelger (Hele loebet / Etape N, punkt 7), og ruteprofilen foelger den valgte etape (punkt 8). Ingen
// forklaringstekst over tabellen: kolonnerne forklares med et ?-ikon, resten i Hjaelp (punkt 9).
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Link, useLocation } from "react-router";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import {
  Button,
  Segmented,
  Select,
  EmptyState,
  ErrorState,
  SkeletonLines,
  FlagIcon,
  validateSelectionClient,
  riderBestRole,
  useReloadBlock,
  RELOAD_BLOCK_REASONS,
  partialSquadOutlook,
  rememberSelectionDraft,
  readSelectionDraft,
  forgetSelectionDraft,
  reconcileSelectionDraft,
} from "./primitives.ts";
import RouteProfile from "./RouteProfile.tsx";
import SquadTable, { ColumnHelp } from "./SquadTable.tsx";
import { TacticsLockLine, useTacticsResults } from "./tacticsResults.tsx";
import { useV6TacticsSummaryNote } from "../race/v6/v6TacticsSaved.ts";
import TacticsStageStrip, { useTacticsStages } from "./TacticsStageStrip.tsx";
import RaceDayOverlapRowBase from "../racehub/RaceDayOverlapRow.jsx";
import TacticsView, { type TacticsViewHandle } from "./TacticsView.tsx";
import PeakView, { usePeakBoard, type PeakBoardData } from "./PeakView.tsx";
import StartListsView from "./StartListsView.tsx";
import TrainNowLockBanner from "../racehub/TrainNowLockBanner.tsx";
import { trainNowLockCopy } from "../training/trainNowClock.ts";
import { matchForScope, tacticsStartIndex, PLANNING_VIEWS, type MatchScope, type PlanningView } from "./planningViews.ts";
import { ReadinessMark, formatShortDate } from "./planningUi.tsx";
import { ownRaceRange } from "../../lib/ownRaceDates.ts";
import { intlLocale } from "../../lib/intlLocale.ts";
import { loadRaceSelection, proposeAssistantSquads, saveRaceSelection, setRaceWithdrawal, loadStageProfiles, loadLastStageStart, loadExpectedLoad, type StageProfileRow, type RiderDetail, type SeasonLoad } from "../../lib/planningWorkbenchData.ts";
import { timeoutSignal } from "../../lib/timeoutSignal.ts";
import { planningLinkState } from "../../lib/planningBackLink.ts";
import { raceGameDayLabel } from "../../lib/raceHubLogic.js";
import { leadingTerrain } from "../../lib/stageTerrain.js";
import { deadlineCountdown } from "../../lib/selectionReminder.ts";
import AnchoredPanel from "../ui/AnchoredPanel.tsx";
import {
  EMPTY_SELECTION,
  buildSquadRows,
  clearSquad,
  movableRiders,
  withoutMoved,
  injuredAmong,
  copenhagenToday,
  type HardBindings,
  type TrainNowLocks,
  dropStaleClear,
  copySquadFrom,
  settleBulkSave,
  entriesFromSelection,
  isClearedSquad,
  nextSort,
  isRacePast,
  overlappingRaces,
  nextPeakByRider,
  formMarksForRace,
  toggleMobileColumn,
  MOBILE_COLUMNS,
  selectionDirty,
  selectionFromServer,
  saveSelectionWithReadback,
  writeOutcomeUnknown,
  setRiderRole,
  squadSaveErrors,
  sortSquadRows,
  suggestSquad,
  squadOnTop,
  withCaptain,
  markPageCaptain,
  withoutPageCaptain,
  chooseRole,
  proposalsToDraft,
  selectionFromEntries,
  toPutBody,
  saveLabelKey,
  withLoad,
  workbenchUnsaved,
  type BulkKind,
  type MobileColumn,
  roleOf,
  type RoleKey,
  type Selection,
  type SeasonEntry,
  type SeasonRace,
  type SquadSort,
  type SquadSortKey,
  type WriteGate,
} from "../../lib/planningWorkbench.ts";
import { BulkOpenRaceNote } from "./BulkActions.tsx";
import { UnsavedAskBar } from "./UnsavedBar.tsx";
import WithdrawDialog from "./WithdrawDialog.tsx";

const RaceDayOverlapRow = RaceDayOverlapRowBase as unknown as (props: Record<string, unknown>) => any;

function formatStart(iso: string | null | undefined, language: string): string | null {
  if (!iso) return null;
  try {
    return new Intl.DateTimeFormat(intlLocale(language), {
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return null;
  }
}

/** Timer til start (null naar tidspunktet mangler eller er passeret). Samme enheder som paamindelsen paa /planning. */
function hoursUntil(iso: string | null | undefined, nowMs: number): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms) || ms <= nowMs) return null;
  return (ms - nowMs) / 3_600_000;
}

/** Vent (hoejst et sekund), til fanens kladde har meldt sig: den melder foerst, naar React har tegnet den. */
async function settled(done: () => boolean) {
  for (let i = 0; i < 50 && !done(); i++) await new Promise((resolve) => { setTimeout(resolve, 20); });
}

/** Loebet, som serveren har det efter en genlaesning: truppen og om holdet er meldt fra (#9504). */
export type RereadRace = { entries: SeasonEntry[]; withdrawn: boolean };

export interface RaceWorkbenchHandle {
  save: () => Promise<boolean>;
  /** Gem alt ugemt i loebet: taktikken foerst, saa truppen (spoergsmaalet paa telefonen, #8419). */
  saveAll: () => Promise<boolean>;
  /** Kassér kladden. Fik et gem intet svar, loeses foerst, hvad serveren har; loftet holder, til listen er afstemt. */
  discard: () => Promise<void>;
  /**
   * Sidens Handlinger-kladde er gemt for `raceId` med den SENDTE udtagelse. Svarer true, naar det er
   * fladens eget loeb (fladen styrer saa selv sin huskede kladde); et andet loeb roeres ikke.
   */
  markSaved: (raceId: string, submitted: Selection) => boolean;
  /** Hent rytternes tilgaengelighed (bindinger) igen efter et gem andetsteds; kladden roeres ikke. */
  refreshAvailability: () => Promise<void>;
  /** Hent loebets gemte trup igen, naar et gem kan vaere gaaet igennem uden svar; spillerens egne aendringer bliver. */
  reread: () => Promise<RereadRace | null>;
  /** Har fladen ugemte aendringer lige nu? */
  isDirty: () => boolean;
}

interface RaceWorkbenchProps {
  race: SeasonRace;
  allRaces: SeasonRace[];
  entries: SeasonEntry[];
  withdrawn: Set<string>;
  /** Nation, foedselsdato og skade pr. rytter (tom indtil hentet). */
  riderDetails?: Map<string, RiderDetail>;
  /** Saeson-belastning pr. rytter, samme tal som /planning (tom indtil hentet). */
  seasonLoad?: Record<string, SeasonLoad>;
  /** Saesonens referenceaar til U23 (null = ukendt, intet maerke). */
  seasonYear?: number | null;
  profileHidden: boolean;
  onToggleProfileHidden: () => void;
  /** Formtop-board'et, hentet én gang for siden (formtop i Trup, maerket i listen og Formtop-visningen). */
  peakData: PeakBoardData;
  /** Mobilens valgte tal-kolonner i trup-tabellen (chip-raekken); siden husker valget. */
  mobileColumns?: MobileColumn[];
  onMobileColumns?: (columns: MobileColumn[]) => void;
  /**
   * Spilleren aendrer loebets trup selv paa fladen: loebet forlader sidens Handlinger-kladde (spillerens
   * eget valg vinder; fladen viser altid den gemte trup plus spillerens egne aendringer).
   */
  onEdit?: (raceId: string) => void;
  /** Loebets handling i sidens Handlinger-kladde (null = ingen). */
  draftKind?: BulkKind | null;
  /**
   * Sidens skrive-laas (ét sted ejer "der er et kald i gang"). Fladens gem og afmelding koerer
   * gennem den, og mens den holdes, er fladen laast.
   */
  gate: WriteGate;
  /** Kladdens trup til loebet (Handlinger): vises her, til spilleren selv aendrer den. */
  draftSquad?: Selection | null;
  /** Ryttere, spilleren selv har sat i et loeb; de andre optagede kan flyttes hertil. */
  hardBindings?: HardBindings | null;
  trainNowLocks?: TrainNowLocks;
  onDirtyChange?: (dirty: boolean) => void;
  onSaved?: (raceId: string, entries: SeasonEntry[]) => void;
  /** Loebets trup hentet igen efter Kassér; null = den kunne ikke hentes, saa sidens egne tal er heller ikke sikre. */
  onReread?: (raceId: string, next: RereadRace | null) => void | Promise<void>;
  onWithdrawnChange?: (raceId: string, withdrawn: boolean) => void;
  /** Har loebets taktik-fane en ugemt kladde (ogsaa en, der ikke kan gemmes endnu)? */
  onTacticsDraftChange?: (draft: boolean) => void;
  /** Visningen under ruteprofilen: Trup | Taktik | Formtop | Startlister (siden husker valget). */
  view?: PlanningView;
  onView?: (view: PlanningView) => void;
  /** Dagens nummer i den gamle dags-tavle for loebets foerste dag (Startlister henter dagens startlister). */
  boardDay?: number | null;
  /** I dag (Europe/Copenhagen) og loebets startdato, til Formtop-visningen. */
  today?: string;
  raceStart?: string | null;
  /** Loebets sidste dag; staar i hovedet, naar loebet varer flere dage. */
  raceEnd?: string | null;
  /** Trup-tabellens sortering: siden holder den, saa den foelger med til naeste loeb. */
  sort: SquadSort;
  onSort: (sort: SquadSort) => void;
  /** Aabn et andet loeb (linjen om delte loebsdage). */
  onOpenRace?: (raceId: string) => void;
  /** "Fordel ryttere" paa den foerste faelles dag. Mangler, naar der ingen kommende faelles dag er. */
  onDistribute?: (() => void) | null;
  /** Mobil-arket: hovedet staar i arket selv, saa fladen viser ikke sit eget navn igen. */
  inSheet?: boolean;
  /** Kompakt, men direkte paa siden (telefonens visning Loeb): fanerne ruller med, og gem-linjen staar over bundmenuen. */
  onPage?: boolean;
  /** Spoergsmaalet staar i stedet for fladens gem-linje, mens det vises. */
  ask?: UnsavedAsk | null;
}

/** Telefonens spoergsmaal om ugemte aendringer (#8419): siden ejer valget, fladen tegner det nederst i `host`. */
export interface UnsavedAsk {
  host: HTMLElement | null;
  /** Loebet, spilleren er paa vej til; null, naar arket lukkes. */
  nextName: string | null;
  onStay: () => void;
  onDiscard: () => void;
  onSave: () => void;
}

interface SaveError {
  code: string;
  params: Record<string, unknown>;
}

/** Serverens trup som gemt udtagelse. En tilbagetrukket trup er ikke holdets udtagelse: samme regel som udtagelsespanelet. */
function savedFromResponse(body: SelectionResponse): Selection {
  const server = body.withdrawn && !body.did_not_start ? null : body.selection;
  return selectionFromServer(server, body.cleared === true && !body.withdrawn);
}

// Serverens svar fra GET /api/races/:id/selection; siden laeser kun de felter den kender.
type SelectionResponse = any;

/** Kortets bredde (px), under hvilken tabellerne vises som paa telefon. */
const NARROW_CARD = 600;

const RaceWorkbench = forwardRef<RaceWorkbenchHandle, RaceWorkbenchProps>(function RaceWorkbench(
  {
    race,
    allRaces,
    entries,
    withdrawn,
    riderDetails,
    seasonLoad,
    seasonYear = null,
    profileHidden,
    onToggleProfileHidden,
    peakData,
    mobileColumns,
    onMobileColumns,
    onEdit,
    draftKind = null,
    draftSquad = null,
    hardBindings = null,
    trainNowLocks,
    gate,
    onDirtyChange,
    onSaved,
    onReread,
    onWithdrawnChange,
    onTacticsDraftChange,
    view = "squad",
    onView,
    today = "",
    raceStart = null,
    raceEnd = null,
    sort,
    onSort,
    onOpenRace,
    onDistribute = null,
    inSheet = false,
    onPage = false,
    ask = null,
    boardDay = null,
  },
  ref,
) {
  const { t, i18n } = useTranslation("planning");
  const { t: tr } = useTranslation("races");
  const { search } = useLocation();
  const clearHintId = `planning-clear-hint-${race.id}`;
  const [state, setState] = useState<"loading" | "error" | "ready">("loading");
  const [data, setData] = useState<SelectionResponse>(null);
  const [saved, setSaved] = useState<Selection>(EMPTY_SELECTION);
  const [ownSel, setSel] = useState<Selection>(EMPTY_SELECTION);
  // Truppen, som den blev hentet, gemt eller foreslaaet: den staar samlet oeverst i tabellen.
  const [ownTopIds, setTopIds] = useState<string[]>([]);
  // Kaptajnen, fladen selv har valgt: han skifter til en bedre, indtil spilleren selv vaelger en kaptajn.
  const autoCaptain = useRef<string | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  // #9504: et gem fik intet svar, saa `saved` er maaske ikke laengere det, serveren har. Fladen er ugemt, til
  // et nyt gem lykkes, eller loebet er hentet igen.
  const [unsure, setUnsure] = useState(false);
  // Visningen af sidste gem (besked). "Gemmer" er IKKE en visnings-tilstand: det er sidens skrive-laas,
  // som kun det kald der tog den kan slippe (en anvendt kladde kan derfor aldrig loese noget op).
  const [saveState, setSaveState] = useState<"idle" | "saved" | "error">("idle");
  const writing = useSyncExternalStore(gate.subscribe, gate.current);
  const locked = writing !== null;
  const saving = writing === "save";
  const withdrawBusy = writing === "withdraw";
  const [saveError, setSaveError] = useState<SaveError | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [copyOpen, setCopyOpen] = useState(false);
  // Spoergsmaalet hoerer til den adresse, det blev stillet paa: browserens Tilbage lukker det.
  const [withdrawAsk, setWithdrawAsk] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<StageProfileRow[]>([]);
  const [profilesLoading, setProfilesLoading] = useState(true);
  const [lastStart, setLastStart] = useState<string | null>(null);
  // Ruteprofilens etape (0-baseret); Taktik foelger den, saa der kun er én etapevaelger.
  const [stageIndex, setStageIndex] = useState(0);
  // Har spilleren selv valgt etape? Ellers aabner Taktik paa den naeste, der kan faa taktik (som loebssiden).
  const [stagePicked, setStagePicked] = useState(false);
  // Match-vaelgeren (punkt 7): hele loebet eller én etape. En valgt etape styrer ogsaa profilen og Taktik.
  const [matchScope, setMatchScope] = useState<MatchScope>("race");
  // "Belastning": serverens ord (let/mellem/haard) med motorens model; null = slukket model eller ukendt.
  const [expectedLoad, setExpectedLoad] = useState<Record<string, string> | null>(null);
  // Taktik-visningens gem (fanens eget, trykket af hovedets guld-knap) og om det kan trykkes lige nu.
  const tacticsRef = useRef<TacticsViewHandle>(null);
  // Et smalt kort (fx ved siden af loebslisten paa en lille computerskaerm) faar telefonens tabeller: ellers laa
  // form, rating og rutematch uden for kortet.
  const sectionRef = useRef<HTMLElement>(null);
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const el = sectionRef.current;
    if (!el) return undefined;
    const read = () => setNarrow(el.clientWidth > 0 && el.clientWidth < NARROW_CARD);
    read();
    if (typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Fanens gem kan kun trykkes, naar fanen har en ugemt kladde: det er ogsaa tegnet paa en taktik-kladde.
  const [tacticsCanSave, setTacticsCanSave] = useState(false);
  const tacticsDraftRef = useRef(false);
  tacticsDraftRef.current = tacticsCanSave;
  // Fanens egen kladde, ogsaa naar dens gem ikke kan trykkes (#9504). Kun den taeller: andre
  // genindlaesnings-spaerrer (Saeson, dags-tavlen, en dialog) er ikke denne flades aendringer.
  const tacticsDirtyRef = useRef(false);
  const [tacticsDirty, setTacticsDirtyState] = useState(false);
  const [tacticsUndoShown, setTacticsUndoShown] = useState<"discard" | "reset" | null>(null); // #8419: hvilken Fortryd der staar fremme i Taktik
  const setTacticsDirty = useCallback((value: boolean) => {
    tacticsDirtyRef.current = value;
    setTacticsDirtyState(value);
  }, []);
  const hasTacticsDraft = () => tacticsDraftRef.current || tacticsDirtyRef.current;
  // Siden faar taktik-kladden at vide, saa den ikke afmonterer fladen (arket, layoutet) uden at spoerge (#9504).
  useEffect(() => {
    onTacticsDraftChange?.(tacticsCanSave || tacticsDirty);
  }, [tacticsCanSave, tacticsDirty, onTacticsDraftChange]);
  useEffect(() => () => onTacticsDraftChange?.(false), [onTacticsDraftChange]);
  // Taktik-visningen monteres foerste gang den aabnes og bliver monteret ved visningsskift (kladden overlever).
  const [tacticsMounted, setTacticsMounted] = useState(view === "tactics");
  useEffect(() => {
    if (view === "tactics") setTacticsMounted(true);
  }, [view]);
  // Taeller op ved hvert gemt trup, saa taktik-fanen henter den nye trup.
  const [squadVersion, setSquadVersion] = useState(0);
  // Taeller op ved hvert gem i Taktik, saa etapestriben viser den nye tilstand.
  const [tacticsSaves, setTacticsSaves] = useState(0);
  const onTacticsSaved = useCallback(() => setTacticsSaves((n) => n + 1), []);
  // Er hovedets knapper rullet ud af syne? Saa staar Kassér og Gem fast nederst.
  const [headRow, setHeadRow] = useState<HTMLDivElement | null>(null);
  const [headOut, setHeadOut] = useState(false);
  useEffect(() => {
    if (!headRow || typeof IntersectionObserver === "undefined") return undefined;
    const io = new IntersectionObserver(([entry]) => setHeadOut(entry.intersectionRatio < 0.5), { threshold: [0, 0.5, 1] });
    io.observe(headRow);
    return () => {
      io.disconnect();
      setHeadOut(false);
    };
  }, [headRow]);
  const generation = useRef(0);
  const latest = useRef<{ ready: boolean; unsure: boolean; draft: Selection | null; sel: Selection; saved: Selection; readOnly: boolean; clientErrors: string[]; sprintLeaderAllowed: boolean; size: { min: number; max: number } } | null>(null);

  const dirty = state === "ready" && (unsure || selectionDirty(ownSel, saved));
  // Kladden fra Handlinger staar i tabellen, men er ikke fladens egen aendring; egne ugemte aendringer vinder.
  const draftShown = state === "ready" && !dirty ? draftSquad : null;
  const sel = draftShown ?? ownSel;
  // Det, spilleren ser, er ikke gemt: Gem virker, og maerket staar der.
  const squadUnsaved = dirty || draftShown != null;
  const topIds = draftShown?.riderIds ?? ownTopIds;
  useReloadBlock(dirty || locked, RELOAD_BLOCK_REASONS.DIRTY);

  const load = useCallback(async () => {
    const gen = ++generation.current;
    setState("loading");
    setSaveState("idle");
    setSaveError(null);
    setUnsure(false);
    setNote(null);
    setCopyOpen(false);
    setSel(EMPTY_SELECTION);
    setSaved(EMPTY_SELECTION);
    setTopIds([]);
    autoCaptain.current = null;
    setProfilesLoading(true);
    setStageIndex(0);
    setStagePicked(false);
    setMatchScope("race");
    setExpectedLoad(null);
    loadExpectedLoad(race.id).then((map) => {
      if (gen === generation.current) setExpectedLoad(map);
    });
    setLastStart(null);
    loadLastStageStart(race.id).then((at) => {
      if (gen === generation.current) setLastStart(at);
    });
    loadStageProfiles(race.id).then((rows) => {
      if (gen !== generation.current) return;
      setProfiles(rows);
      setProfilesLoading(false);
    });
    try {
      const res = await loadRaceSelection(race.id);
      if (gen !== generation.current) return;
      if (!res.ok) {
        setState("error");
        return;
      }
      const body = res.data ?? {};
      const initial = savedFromResponse(body);
      // Et ugemt udkast overlever en navigation vaek fra siden (kladden er ikke gemt, men heller ikke tabt).
      const draft = readSelectionDraft(race.id);
      const restored: Selection = draft ? reconcileSelectionDraft(draft, body.riders) : initial;
      const wasRestored = draft != null && selectionDirty(restored, initial);
      setData(body);
      setSaved(initial);
      setSel(wasRestored ? restored : initial);
      setTopIds((wasRestored ? restored : initial).riderIds);
      if (wasRestored) setNote(t("race.restored"));
      setState("ready");
    } catch {
      if (gen === generation.current) setState("error");
    }
  }, [race.id, t]);

  useEffect(() => {
    load();
    return () => {
      generation.current += 1;
    };
  }, [load]);

  // Siden faar ogsaa taktik-kladden at vide, saa luk-advarslen vogter den (#8306).
  useEffect(() => {
    // Codex P1 paa #9507: en taktik-kladde uden aktiv Gem-knap (gemmekonflikt) er stadig ugemt.
    onDirtyChange?.(workbenchUnsaved({ squadDirty: dirty, tacticsDraft: tacticsCanSave || tacticsDirty }));
  }, [dirty, tacticsCanSave, tacticsDirty, onDirtyChange]);

  // Et ugemt udkast huskes (overlever en navigation); en ren flade glemmer det.
  useEffect(() => {
    if (state !== "ready") return;
    if (dirty) rememberSelectionDraft(race.id, ownSel);
    else forgetSelectionDraft(race.id);
  }, [state, dirty, ownSel, race.id]);

  const stageTypes = useMemo(
    () => profiles.map((p) => p.profile_type).filter((type): type is string => typeof type === "string" && type.length > 0),
    [profiles],
  );
  const leadTerrain = useMemo(() => leadingTerrain(profiles), [profiles]);
  // Rutematch for hele loebet: forslag og kaptajn regnes altid paa den, ogsaa naar tabellen viser én etape.
  const movable = useMemo(
    () => (data?.withdrawn === true ? undefined : movableRiders({ race, bound: data?.bound_riders ?? [], races: allRaces, entries, hard: hardBindings, withdrawn, locks: trainNowLocks })),
    [data, race, allRaces, entries, hardBindings, withdrawn, trainNowLocks],
  );
  const raceRows = useMemo(
    () => (data?.riders ? withLoad(buildSquadRows(data, stageTypes, (flat) => riderBestRole(flat), movable), expectedLoad) : []),
    [data, stageTypes, expectedLoad, movable],
  );
  const rows = useMemo(() => {
    if (!data?.riders || matchScope === "race") return raceRows;
    // En etape: rytterens etape-match fra samme svar (stageSuitability), aldrig et gaet.
    const byId = new Map<string, Array<number | null> | null | undefined>(data.riders.map((r: { id: string; stageSuitability?: Array<number | null> | null }) => [r.id, r.stageSuitability]));
    return raceRows.map((row) => ({ ...row, routeMatch: matchForScope(row.routeMatch, byId.get(row.id), matchScope) }));
  }, [data, raceRows, matchScope]);
  const peak = usePeakBoard({ data: peakData, raceId: race.id, today, gate });
  // Hvornaar rytteren formtopper (punkt 7): staar ved Form i Trup, aldrig i Status.
  const peakNext = useMemo(() => nextPeakByRider(peak.rows), [peak.rows]);
  // Topper han her, eller er han i formhul her (ejer 23/12)? Et loeb, holdet ikke koerer, har ingen maerker (#6740).
  const board = peak.board;
  const notRacing = data?.withdrawn === true || data?.did_not_start === true;
  const formMarks = useMemo(
    () => (notRacing || !board ? undefined : formMarksForRace({ riders: board.riders, races: board.races, raceId: race.id, paybackDays: board.paybackDays })),
    [notRacing, board, race.id],
  );
  const sorted = useMemo(() => squadOnTop(sortSquadRows(rows, sort, sel), topIds, sort.key), [rows, sort, sel, topIds]);

  const size = data?.size ?? { min: 1, max: race.sizeMax };
  const sprintLeaderAllowed = data?.sprint_leader_allowed === true;
  const readOnly =
    state !== "ready" ||
    data?.enabled === false ||
    data?.eligible === false ||
    data?.did_not_start === true ||
    data?.lineup_locked === true ||
    data?.race?.status !== "scheduled";
  const clientErrors = state === "ready" && data?.size
    ? squadSaveErrors(sel, () => validateSelectionClient({ ...sel, size: data.size, sprintLeaderAllowed }))
    : [];
  // Skadet ved start: samme regel som ugeoversigten og listen, saa loebets tal aldrig er et andet end deres.
  const injuredPicked = race.lineupLocked ? 0 : injuredAmong(sel.riderIds, raceStart ?? copenhagenToday(), riderDetails);
  const selectedRows = rows.filter((r) => sel.riderIds.includes(r.id));
  const fitSelected = selectedRows.filter((r) => !r.injured).length;
  const freeLeft = rows.filter((r) => r.selectable && !r.movable && !sel.riderIds.includes(r.id)).length;
  // Samme regel og samme tekster som udtagelsespanelet: hvad sker der med de tomme pladser?
  const outlook =
    state === "ready" && !readOnly
      ? partialSquadOutlook({ selected: fitSelected, injured: selectedRows.length - fitSelected, free: freeLeft, fieldMax: size.max })
      : null;
  // #9504: et ryddet loeb siger konsekvensen af rydningen, aldrig at assistenten fylder det.
  const cleared = state === "ready" && !readOnly && data?.withdrawn !== true && isClearedSquad(sel, saved);
  const outlookWarns = cleared || outlook?.kind === "willNotStart" || outlook?.kind === "startsShort";
  // Kunne serveren ikke laese, om et tomt loeb er ryddet, siger fladen det i stedet for at gaette.
  const clearedUnknown = state === "ready" && !readOnly && !cleared && data?.withdrawn !== true && data?.cleared === null &&
    sel.riderIds.length === 0 && saved.riderIds.length === 0;
  // Ligger loebet i Handlinger-kladden, gaelder udsagnet den gamle trup: kladdens egen linje siger, hvad der sker.
  const outlookText = draftKind
    ? null
    : cleared
    ? tr("selection.clearedOutcome", { count: 1 })
    : clearedUnknown
    ? tr("selection.clearedUnknown")
    : !outlook
    ? null
    : outlook.kind === "willNotStart"
      ? tr(outlook.emptySelection ? "selection.willNotStartEmpty" : "selection.willNotStart", { min: outlook.min })
      : outlook.kind === "startsShort"
        ? tr("selection.startsShort", { injured: outlook.injured, starters: outlook.starters })
        : sel.riderIds.length > 0
          ? tr(outlook.kind === "assistantFills" ? "selection.partialHint" : outlook.kind === "assistantFillsToMin" ? "selection.partialHintToMin" : "selection.partialHintStarts", { open: outlook.open, min: outlook.min, starters: outlook.starters })
          : dirty && outlook.kind === "assistantFills"
            ? tr("selection.assistantFillsEmpty") // alle taget ud ét for ét: ikke ryddet, assistenten udtager
            : null;
  // Over pladsen: hvor mange der skal fjernes. Ogsaa skadede taeller med, som i graensen og i telefonens Gem-knap.
  const tooMany = sel.riderIds.length > size.max
    ? t("unsavedBar.tooMany", { picked: sel.riderIds.length, max: size.max, count: sel.riderIds.length - size.max })
    : null;
  const blockReason = squadUnsaved && clientErrors.length ? tooMany ?? tr(`selection.errors.${clientErrors[0]}`, { min: size.min, max: size.max }) : null;

  // Holdet koerer for sprinteren alene: siden siger, at der ikke mangler en kaptajn, mens valget er ugemt.
  const sprinterLeads = view === "squad" && dirty && !readOnly && sprintLeaderAllowed && !!sel.sprintCaptainId && !sel.captainId && !sel.coCaptainId
    ? t("squad.sprinterLeads")
    : null;

  const edit = (next: Selection) => {
    // Mens et kald koerer, aendres kladden ikke: svaret afstemmes altid mod det, der blev sendt.
    if (gate.current()) return;
    onEdit?.(race.id);
    if (draftShown) setTopIds(draftShown.riderIds);
    setSel(dropStaleClear(next));
    setSaveState("idle");
    setSaveError(null);
    setNote(null);
  };

  const toggle = (riderId: string) => {
    const has = sel.riderIds.includes(riderId);
    // Flere end pladserne er en lovlig kladde (som paa den gamle side): Gem venter, og grunden staar ved den.
    const base = has ? setRiderRole(sel, riderId, "rider") : sel;
    const riderIds = has ? base.riderIds.filter((id) => id !== riderId) : [...sel.riderIds, riderId];
    const next = { ...base, riderIds, freeRoleIds: base.freeRoleIds.filter((id) => riderIds.includes(id)) };
    fillCaptain(next.captainId && next.captainId === autoCaptain.current ? { ...next, captainId: null } : next);
  };

  // Truppen har altid en kaptajn, som paa dags-tavlen, saa et gem ikke standses af en rolle, spilleren ikke har rørt.
  const fillCaptain = (next: Selection) => {
    if (gate.current()) return;
    const filled = withCaptain(next, { rows: raceRows, sprintLeaderAllowed, preferId: saved.captainId });
    autoCaptain.current = filled === next ? null : filled.captainId;
    edit(markPageCaptain(next, filled));
  };

  const setRole = (riderId: string, role: RoleKey) => {
    const chosen = chooseRole(sel, riderId, role);
    const next = role === "sprint_captain" ? withoutPageCaptain(chosen, { sprintLeaderAllowed, savedCaptainId: saved.captainId }) : chosen;
    if (!next.captainId) fillCaptain(next);
    else {
      if (role === "captain") autoCaptain.current = null;
      edit(next);
    }
  };

  // Gem koerer gennem sidens skrive-laas: holdes den (et andet gem, en afmelding, sidens masse-gem
  // eller et dobbeltklik), sendes intet. Det SENDTE oejebliksbillede er det, der bliver det gemte.
  const save = useCallback(async () => {
    const current = latest.current;
    if (!current || current.readOnly || current.clientErrors.length > 0) return false;
    // Viser fladen kladden fra Handlinger, er det den trup, spilleren ser og gemmer.
    const target = current.draft ?? current.sel;
    // Kun en taktik-kladde er ugemt: den gemmes med fanens egen knap, aldrig af et trup-gem ("Gem og aabn").
    if (!current.unsure && !current.draft && !selectionDirty(current.sel, current.saved) && (tacticsDraftRef.current || tacticsDirtyRef.current) && !gate.current()) {
      setNote(t("tactics.saveInTab"));
      onView?.("tactics");
      return false;
    }
    // En ugemt taktik-kladde ville gaa tabt, naar et trup-gem henter taktik-fanen paa ny: gem taktikken foerst.
    // Ogsaa en kladde, hvis gem ikke kan trykkes endnu (#9504).
    if (hasTacticsDraft() && !gate.current()) {
      setNote(t("tactics.saveFirst"));
      onView?.("tactics");
      return false;
    }
    const result = await gate.run("save", async () => {
      const gen = generation.current;
      const submitted = toPutBody(target, current.sprintLeaderAllowed);
      setSaveError(null);
      try {
        const write = () => saveRaceSelection(race.id, submitted);
        // #9504: en ryddet trup er kun gemt, naar serveren ogsaa husker loebet som ryddet.
        const res: { ok: boolean; status?: number; data?: any } = await saveSelectionWithReadback(
          submitted,
          write,
          (signal) => gen === generation.current
            ? loadRaceSelection(race.id, { cache: "no-store", signal })
            : Promise.resolve({ ok: false }),
        );
        if (gen !== generation.current) return false;
        if (!res.ok) {
          if (writeOutcomeUnknown(res)) setUnsure(true);
          const body = res.data ?? {};
          const conflict = Array.isArray(body.conflicts) ? body.conflicts[0] : null;
          setSaveState("error");
          setSaveError(
            conflict
              ? { code: "selection_rider_bound_named", params: { rider: conflict.rider_name ?? "", race: conflict.race_name ?? conflict.bound_race_name ?? "" } }
              : { code: body.error || "generic", params: { min: current.size.min, max: current.size.max } },
          );
          return false;
        }
        setSaved(target);
        if (current.draft) setSel(target);
        setTopIds(target.riderIds);
        setUnsure(false);
        setSquadVersion((v) => v + 1);
        // Et gem melder holdet til igen, og de gemte ryttere er flyttet hertil: de er ikke laengere bundet i et andet loeb.
        setData((d: SelectionResponse) => (d ? { ...d, withdrawn: false, cleared: false, bound_riders: withoutMoved(d.bound_riders, target.riderIds) } : d));
        setSaveState("saved");
        setNote(null); // "Gennemgå den og gem" passer ikke laengere, naar truppen er gemt
        onSaved?.(race.id, entriesFromSelection(race.id, target)); // siden tager loebet ud af sin kladde
        return true;
      } catch {
        if (gen !== generation.current) return false;
        setUnsure(true);
        setSaveState("error");
        setSaveError({ code: "generic", params: {} });
        return false;
      }
    });
    return result.ran ? result.value : false;
  }, [gate, race.id, onSaved, onView, t]);

  const fetchSaved = useCallback(async ({ keepEdits }: { keepEdits: boolean }): Promise<RereadRace | null> => {
    const gen = generation.current;
    const deadline = timeoutSignal(4000);
    let body: SelectionResponse = null;
    try {
      const res = await loadRaceSelection(race.id, { cache: "no-store", signal: deadline.signal });
      if (res.ok) body = res.data ?? null;
    } catch {
      // catch-ok: intet svar behandles herunder som "kan ikke hentes"; fladen siger det selv.
    } finally {
      deadline.dispose();
    }
    const server = body ? savedFromResponse(body) : null;
    const current = latest.current;
    if (gen === generation.current && current?.ready) {
      const edited = keepEdits && (current.unsure || selectionDirty(current.sel, current.saved));
      if (server) {
        setData(body);
        setSaved(server);
        if (!edited) {
          setSel(server);
          setTopIds(server.riderIds);
        }
        setUnsure(false);
        if (!hasTacticsDraft()) setSquadVersion((v) => v + 1);
      } else if (edited || (keepEdits && hasTacticsDraft())) setUnsure(true);
      else setState("error"); // den gamle trup maa ikke staa som den gemte
    }
    return server && body ? { entries: entriesFromSelection(race.id, server), withdrawn: body.withdrawn === true } : null;
  }, [race.id]);
  const reread = useCallback(() => fetchSaved({ keepEdits: true }), [fetchSaved]);

  const discard = useCallback(async () => {
    if (!latest.current || gate.current()) return;
    forgetSelectionDraft(race.id);
    setSaveState("idle");
    setSaveError(null);
    setNote(null);
    // Fik gemmet intet svar, hentes loebet, foer fladen viser en gemt trup (#9504).
    // Kassér og aabn/luk venter paa genlaesningen, saa listen er afstemt (trup og afmelding), foer siden gaar videre.
    if (latest.current.unsure) await gate.run("read", async () => { await onReread?.(race.id, await fetchSaved({ keepEdits: false })); });
    else {
      setSel(latest.current.saved);
      setTopIds(latest.current.saved.riderIds);
    }
  }, [gate, race.id, fetchSaved, onReread]);

  // Afstemningen sker mod det SENDTE (loebs-id + udtagelse), ikke mod det fladen viser nu: et andet
  // loeb roeres ikke, og aendringer lavet mens kaldet koerte, forbliver en ugemt kladde.
  const markSaved = useCallback((raceId: string, submitted: Selection) => {
    const current = latest.current;
    if (!current || !current.ready) return false;
    const result = settleBulkSave({ raceId: race.id, sel: current.sel, saved: current.saved }, { raceId, sel: submitted });
    if (!result.mine) return false;
    setSaved(result.saved);
    setUnsure(false);
    setSel(result.sel);
    setTopIds(result.sel.riderIds);
    setSaveError(null);
    if (!result.dirty) {
      forgetSelectionDraft(race.id);
      setSaveState("saved");
      setNote(null);
    }
    return true;
  }, [race.id]);

  // Et gem af andre loeb kan frigive ryttere, der stod som bundet her: hent kun rytterlisten igen.
  const refreshAvailability = useCallback(async () => {
    const gen = generation.current;
    try {
      const res = await loadRaceSelection(race.id);
      if (gen !== generation.current || !res.ok || !res.data) return;
      setData(res.data);
    } catch {
      // catch-ok: tilgaengeligheden er blot den forrige, til fladen hentes igen; intet er tabt.
    }
  }, [race.id]);

  // Ugemt trup ELLER en ugemt taktik-kladde. Taktik-fanen er loebssidens egen og melder selv sin kladde.
  const isDirty = useCallback(() => {
    const current = latest.current;
    // Mens fladen henter, gaelder en husket kladde som ugemt: den saettes ind igen om lidt (#9504).
    if (!current || !current.ready) return readSelectionDraft(race.id) != null;
    return current.unsure || selectionDirty(current.sel, current.saved) || tacticsDraftRef.current || tacticsDirtyRef.current;
  }, [race.id]);

  // Telefonens "Gem og luk" / "Gem og aabn" (#8419): alt ugemt i loebet i ét tryk. Taktikken foerst, for et trup-gem
  // henter fanen paa ny og ville tabe kladden. Staar Taktik paa en laast etape, aabnes den naeste aabne foerst,
  // for fanen gemmer kun fra en aaben etape (alle etaper paa én gang).
  const [tacticsFailed, setTacticsFailed] = useState(false);
  // Fejlen fra trup-gemmet flytter mellem fladen og spoergsmaalet; den laeses kun op det sted, den kom frem.
  const [errorHome, setErrorHome] = useState<{ error: SaveError | null; inAsk: boolean; moved: boolean }>({ error: null, inAsk: false, moved: false });
  if (errorHome.error !== saveError) setErrorHome({ error: saveError, inAsk: ask != null, moved: false });
  else if (saveError && !errorHome.moved && errorHome.inAsk !== (ask != null)) setErrorHome({ ...errorHome, moved: true });
  const errorHeard = errorHome.moved;
  const saveAll = async () => {
    const current = latest.current;
    if (!current?.ready || gate.current()) return false;
    const squadDirty = current.unsure || selectionDirty(current.sel, current.saved);
    if (squadDirty && (current.readOnly || current.clientErrors.length > 0)) return false;
    setTacticsFailed(false);
    if (hasTacticsDraft()) {
      if (tacticsRef.current?.questionHidden()) onView?.("tactics");
      // Kun fra en etape, der er koert: er gem slukket af en anden grund (en konflikt), bliver spilleren paa sin etape.
      const picks = !tacticsDraftRef.current && tacticsStage < openTacticsStage;
      if (picks) {
        pickStage(openTacticsStage);
      }
      let started = false, kept = false;
      await gate.run("save", async () => {
        // Er fanen selv ved at gemme, ventes der paa svaret, hvor langsomt det end er: det samme maa ikke sendes to gange.
        while (tacticsRef.current?.saving()) await new Promise((resolve) => { setTimeout(resolve, 20); });
        if (!hasTacticsDraft()) return;
        // Vent kun paa noget, der er paa vej: fanen kommer frem, eller etapen skifter.
        // Staar der en konflikt, er dens gem slukket, til den er loest, og saa kom ventetiden oven i hvert tryk.
        await settled(() => !tacticsRef.current?.questionHidden() && (tacticsDraftRef.current || !picks));
        const result = await tacticsRef.current?.saveDraft();
        started = result === "stage_started";
        kept = result === "kept"; // kladden forsvinder ikke: der er intet at vente paa
        if (!kept) await settled(() => !hasTacticsDraft());
      });
      if (started) {
        // Etapen gik i gang imens og er laast: den naeste aabne kommer frem, saa grunden kan staa i spoergsmaalet,
        // og et nyt tryk gemmer resten.
        setTacticsSaves((n) => n + 1);
        setStagePicked(false);
      }
      if (started || kept || hasTacticsDraft()) {
        setTacticsFailed(true);
        return false;
      }
    }
    return squadDirty ? save() : true;
  };

  latest.current = { ready: state === "ready", unsure, draft: draftShown, sel: ownSel, saved, readOnly, clientErrors, sprintLeaderAllowed, size };
  useImperativeHandle(ref, () => ({ save, saveAll, discard, markSaved, refreshAvailability, reread, isDirty }));

  // Afmeld / deltag igen: samme endpoint, samme guards og samme tekster som loebstavlen paa /planning.
  // En afmelding smider en ugemt kladde (som tavlen), og fladen genindlaeses fra serveren bagefter.
  // Kaldet holder sidens skrive-laas, til fladen er hentet igen (saa intet anvendes paa en gammel flade).
  // Intet svar paa Afmeld eller Deltag igen: noget kan vaere gemt alligevel. Loebet hentes igen, og listen
  // faar serverens afmelding at vide (#9504). Kun hvis den faktisk skiftede: en uaendret status maa ikke
  // tage loebet ud af Handlinger-kladden og Fortryd.
  const rereadWithdrawal = async (withdraw: boolean) => {
    const next = await fetchSaved({ keepEdits: true });
    if (next && next.withdrawn === withdraw) onWithdrawnChange?.(race.id, next.withdrawn);
  };
  const toggleWithdrawal = (withdraw: boolean) =>
    gate.run("withdraw", async () => {
      setSaveError(null);
      try {
        const res = await setRaceWithdrawal(race.id, withdraw);
        if (!res.ok) {
          const body = res.data ?? {};
          // "Deltag igen" kan afvises fordi en rytter nu koerer et overlappende loeb: vis hvem og hvor (som et gem).
          const conflict = Array.isArray(body.conflicts) ? body.conflicts[0] : null;
          setSaveState("error");
          setSaveError(
            conflict
              ? { code: "selection_rider_bound_named", params: { rider: conflict.rider_name ?? "", race: conflict.race_name ?? conflict.bound_race_name ?? "" } }
              : { code: body.error || "generic", params: { min: size.min, max: size.max } },
          );
          if (writeOutcomeUnknown(res)) await rereadWithdrawal(withdraw);
          return;
        }
        if (withdraw) forgetSelectionDraft(race.id);
        onWithdrawnChange?.(race.id, withdraw);
        await load();
      } catch {
        setSaveState("error");
        setSaveError({ code: "generic", params: {} });
        await rereadWithdrawal(withdraw);
      }
    });

  const clearSelection = () => {
    // Kun en kladde: intet gemmes foer spilleren selv trykker Gem (laaste Train now-ryttere bliver staaende).
    edit(clearSquad(sel, rows.filter((r) => r.trainNowLocked).map((r) => r.id)));
  };

  const overlaps = overlappingRaces(race, allRaces, withdrawn).map((o) => ({
    id: o.id,
    name: o.name,
    sharedStart: Math.max(race.gameDayStart, o.gameDayStart),
    sharedEnd: Math.min(race.gameDayEnd, o.gameDayEnd),
  }));
  const showDistribute = !!onDistribute && overlaps.length > 0;
  const copySources = allRaces
    .filter((r) => r.id !== race.id && !withdrawn.has(r.id))
    .map((r) => ({ race: r, riders: entries.filter((e) => e.raceId === r.id) }))
    .filter((s) => s.riders.length > 0);
  const start = formatStart(data?.race?.scheduled_for, i18n.language);
  const ownDates = ownRaceRange(raceStart, raceEnd, data?.race?.scheduled_for, lastStart);
  // Nedtaelling til start ("om 12 t"), som paamindelsen og loebssiden viser den. Kun for et aabent loeb.
  const hoursLeft = data?.race?.status === "scheduled" && !data?.lineup_locked ? hoursUntil(data?.race?.scheduled_for, Date.now()) : null;
  const countdown = hoursLeft != null ? (() => {
    const { unit, value } = deadlineCountdown(hoursLeft);
    return unit === "past" ? null : tr(`selectionReminder.in.${unit}`, { count: value });
  })() : null;
  const isWithdrawn = data?.withdrawn === true && !data?.lineup_locked && !data?.did_not_start;
  // Meldt fra, og loebet er startet: afmeldingen vinder over laasen (#4306), saa en gemt trup aldrig ligner et hold til start.
  const withdrawnLocked = data?.withdrawn === true && data?.lineup_locked === true && !data?.did_not_start;
  const canWithdraw = state === "ready" && !readOnly && !isWithdrawn && data?.eligible !== false;
  const gameDays = raceGameDayLabel({ start: race.gameDayStart, end: race.gameDayEnd, t: tr });
  const cls = tr(`classOption.${race.raceClass}`, { defaultValue: String(race.raceClass ?? "") });

  // Assistentens forslag (samme som Handlinger): den kender Holdstrategien og fylder de tomme pladser, saa
  // spillerens egne valg bliver. Er truppen fuld, regnes der forfra; kun Train now-laaste ryttere bliver.
  // Kaldet laeser kun. Et afmeldt loeb foreslaar serveren ikke, saa dér regnes der her.
  const suggest = async () => {
    if (gate.current() || suggesting) return;
    const gen = generation.current;
    const keep = sel.riderIds.length >= size.max ? clearSquad(sel, raceRows.filter((r) => r.trainNowLocked).map((r) => r.id)) : sel;
    const own = keep.riderIds.map((id) => {
      const role = roleOf(keep, id);
      return { rider_id: id, race_role: role === "rider" ? null : role };
    });
    let next: Selection | null = null;
    let problem: string | null = null;
    if (data?.withdrawn === true) next = suggestSquad({ rows: raceRows, max: size.max, sprintLeaderAllowed, current: sel });
    else {
      setSuggesting(true);
      const result = await gate
        .run("assist", () => proposeAssistantSquads([race.id], { [race.id]: own }))
        .catch(() => ({ ran: true as const, value: { ok: false, status: 0, data: null } }));
      setSuggesting(false);
      if (!result.ran || gen !== generation.current) return;
      const res = result.value;
      const proposal = proposalsToDraft(res.data?.proposals).get(race.id);
      if (proposal) next = withCaptain(selectionFromEntries(proposal), { rows: raceRows, sprintLeaderAllowed });
      else problem = res.ok ? t("bulk.assistNone") : t("bulk.assistError", { error: tr([`selection.errors.${res.data?.error || "generic"}`, "selection.errors.generic"]) });
    }
    if (next) {
      autoCaptain.current = null;
      // Forslaget er noget, spilleren selv har bedt om: dets kaptajn bliver, ogsaa hvis en Sprinter vaelges.
      edit({ ...next, pageCaptainId: null });
      setTopIds(next.riderIds);
    }
    setNote(problem ?? t("race.suggested"));
  };

  const copyFrom = (source: { race: SeasonRace; riders: SeasonEntry[] }) => {
    const { selection, skipped } = copySquadFrom({ source: source.riders, rows, max: size.max, sprintLeaderAllowed, current: sel });
    setCopyOpen(false);
    autoCaptain.current = null;
    const next = markPageCaptain(selection, withCaptain(selection, { rows: raceRows, sprintLeaderAllowed }));
    edit(next);
    setTopIds(next.riderIds);
    setNote(skipped > 0 ? t("race.copied", { name: source.race.name, skipped }) : t("race.copiedAll", { name: source.race.name }));
  };

  // Ogsaa et loeb, der er tomt uden at vaere ryddet, kan ryddes (#9504). Konsekvensen staar ved knappen, foer
  // spilleren trykker; efter rydningen staar den i beskeden oeverst. En Train now-laast rytter bliver i
  // truppen, saa dér passer saetningen ikke.
  const canClear = canWithdraw && (sel.riderIds.length > 0 || !cleared);
  const clearHint = canClear && !rows.some((r) => r.trainNowLocked && sel.riderIds.includes(r.id));

  // Samme to handlinger som loebstavlens fod paa /planning: ryd udtagelsen og afmeld / deltag igen.
  const raceActions =
    canWithdraw || (isWithdrawn && !readOnly) ? (
      <div className="flex flex-wrap items-center gap-1">
        {canClear && (
          <Button variant="ghost" size="sm" onClick={clearSelection} disabled={locked} aria-describedby={clearHint ? clearHintId : undefined}>
            {tr("racehub.column.clearSelection")}
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          // Afmeld virker med det samme, saa den spoerger foerst (ejervalg 1/1, #8419). Deltag igen koster intet.
          onClick={() => (isWithdrawn ? toggleWithdrawal(false) : setWithdrawAsk(search))}
          loading={withdrawBusy}
          disabled={locked}
          data-testid="planning-withdraw"
        >
          {isWithdrawn ? tr("racehub.column.reenter") : tr("racehub.column.withdraw")}
        </Button>
        <WithdrawDialog
          open={withdrawAsk === search && canWithdraw}
          raceName={race.name}
          // Alt ugemt i loebet gaar tabt: egne valg, taktik og en trup fra Handlinger-kladden.
          unsaved={dirty || tacticsDirty || draftShown != null || (draftKind != null && draftKind !== "withdraw")}
          busy={locked}
          onCancel={() => setWithdrawAsk(null)}
          onConfirm={() => {
            setWithdrawAsk(null);
            void toggleWithdrawal(true);
          }}
        />
      </div>
    ) : null;

  const clearHintLine = (className: string) => clearHint && (
    <p id={clearHintId} className={`text-xs text-cz-3 ${className}`} data-testid="planning-clear-hint">
      {tr("selection.clearHint")}
    </p>
  );
  // Ejervalg 31/12 (#8419): handlingerne staar lige under de udtagne. Er de ikke samlet oeverst, staar de under tabellen.
  const actionsInTable = raceActions != null && sorted.top > 0;

  // Hovedets ENE guld-knap gemmer det, spilleren ser (ejervalg 16/11, punkt 8 B): Trup = "Gem trup";
  // Taktik = "Gem taktik" (fanens eget gem), eller "Gem trup og saet taktik" naar truppen er ugemt (truppen
  // gemmes, og taktikken hentes paa den nye trup); Formtop = "Anvend paa valgte". I mobil-arket staar
  // knappen fast i bunden af arket. Taktikken kan gemmes, ogsaa naar truppen er laast (et etapeloeb i gang:
  // de senere etaper kan stadig planlaegges); fanen afgoer selv, om der er noget at gemme. En ugemt
  // taktik-kladde gemmes altid foer truppen (ellers ville et trup-gem hente fanen paa ny og tabe den).
  const tacticsSquadFirst = view === "tactics" && dirty && !readOnly && !tacticsCanSave;
  const tacticsSavable = data?.eligible !== false && data?.did_not_start !== true && !withdrawnLocked;
  const primaryButton =
    state !== "ready" ? null : view === "tactics" ? (
      !tacticsSavable ? null : (
      <Button
        variant="primary"
        size="sm"
        onClick={tacticsSquadFirst ? save : () => tacticsRef.current?.save()}
        loading={tacticsSquadFirst && saving}
        disabled={locked || (tacticsSquadFirst ? clientErrors.length > 0 : !tacticsCanSave)}
        data-testid="planning-tactics-save"
        className={inSheet ? "w-full" : undefined}
      >
        {t(saveLabelKey("tactics", { squadDirty: tacticsSquadFirst }))}
      </Button>
      )
    ) : readOnly ? null : view === "peak" ? (
      <Button
        variant="primary"
        size="sm"
        onClick={peak.apply}
        loading={writing === "peak"}
        disabled={locked || peak.pairs.length === 0}
        data-testid="planning-peak-apply"
        className={inSheet ? "w-full" : undefined}
      >
        {t(saveLabelKey("peak"), { count: peak.pairs.length })}
      </Button>
    ) : view === "squad" || view === "startlists" ? (
      <Button
        variant="primary"
        size="sm"
        onClick={save}
        loading={saving}
        disabled={!squadUnsaved || locked || clientErrors.length > 0}
        className={inSheet ? "w-full" : undefined}
      >
        {/* Telefonen: antallet foelger med ned i listen. Fylder teksten for meget, staar tallet samlet paa sin egen linje. */}
        {inSheet ? (
          <span className="flex flex-wrap items-center justify-center gap-x-1 leading-tight" data-testid="planning-save-count">
            <span>{t(saveLabelKey("squad"))} ·</span>{" "}
            <span className="whitespace-nowrap tabular-nums">{t("race.saveCount", { picked: sel.riderIds.length, max: size.max })}</span>
          </span>
        ) : (
          t(saveLabelKey("squad"))
        )}
      </Button>
    ) : null;

  const discardButton = dirty ? (
    <Button variant="ghost" size="sm" onClick={() => void discard()} disabled={locked} className="shrink-0">
      {/* #8419: er taktikken ogsaa ugemt, siger hver Kassér, hvad den gaelder. */}
      {t(tacticsDirty ? "race.discardSquad" : "race.discard")}
    </Button>
  ) : null;
  // Paa computer staar Kassér og Gem fast nederst, naar hovedets knapper er rullet ud af syne (der er altid
  // kun ét saet at se). Telefonen har sin egen faste gem-linje.
  const stickyBar = !inSheet && headOut && view !== "peak" && !!primaryButton && ((view === "tactics" ? dirty : squadUnsaved) || tacticsCanSave || (view === "tactics" && (tacticsDirty || tacticsUndoShown === "discard")));
  const squadTools = view === "squad" && !readOnly;
  const headHasActions = squadTools || (!inSheet && !!primaryButton) || (dirty && !readOnly) || (view === "peak" && peak.checked.size > 0);

  // Punkt 7: i et etapeloeb vaelger spilleren, om Match gaelder hele loebet eller én etape. En etape flytter
  // ogsaa profilen (punkt 8) og Taktik dertil; profilens egne pile flytter vaelgeren med, naar den staar paa en etape.
  const pickStage = (index: number) => {
    setStageIndex(index);
    setStagePicked(true);
    if (matchScope !== "race") setMatchScope(index);
  };
  const stageCount = race.stages > 1 ? Math.max(race.stages, profiles.length) : 0;
  const raceFinished = isRacePast(race);
  const stripShown = stageCount > 1 && saved.riderIds.length > 0;
  const tacticsShown = state === "ready" && tacticsMounted && saved.riderIds.length > 0;
  const tacticsStages = useTacticsStages(race.id, tacticsShown, `${squadVersion}:${tacticsSaves}`);
  const openTacticsStage = tacticsStartIndex({
    total: stageCount,
    stagesCompleted: race.stagesCompleted ?? 0,
    raceFinished,
    schedule: tacticsStages?.schedule,
    nowMs: tacticsStages?.loadedAt ?? 0,
  });
  const tacticsStage = stagePicked || stageCount < 2 ? stageIndex : openTacticsStage;
  // Et koert endagsloeb har ingen etapetaeller, men har resultater som et etapeloeb.
  const riddenStages = race.stages > 1 ? race.stagesCompleted ?? 0 : raceFinished ? 1 : 0;
  const tacticsResults = useTacticsResults({
    raceId: race.id,
    enabled: tacticsShown,
    stage: tacticsStage + 1,
    stagesCompleted: riddenStages,
    isStageRace: race.stages > 1,
    stages: tacticsStages,
    profiles,
  });
  const tacticsSummary = useV6TacticsSummaryNote();
  // Status og fejl fra taktikkens gem staar ved den knap, spilleren trykker paa: hovedet, eller den faste bjaelke.
  const [statusSlot, setStatusSlot] = useState<HTMLElement | null>(null);
  // #8419: Kassér taktik staar ved den samme gem-knap. Paa telefonen staar den i panelets egen bjaelke.
  const [undoSlot, setUndoSlot] = useState<HTMLElement | null>(null);
  const undoHost = useMemo(() => ({ slot: undoSlot, inPanel: inSheet, onNote: setTacticsUndoShown }), [inSheet, undoSlot]);
  // Er truppen ogsaa ugemt, bliver Fortryd staaende, selv om taktikken nu er som gemt.
  const undoPlace = view === "tactics" && (tacticsSquadFirst ? tacticsUndoShown === "discard" : !inSheet) ? <span ref={setUndoSlot} className="contents" /> : null;
  // Telefonen: i Taktik er panelets egen bjaelke (med maerket) den ene gem-bjaelke; vores staar kun, naar truppen skal gemmes foerst.
  const panelSaves = inSheet && view === "tactics" && !tacticsSquadFirst;
  const matchSelect =
    stageCount > 1 && view === "squad" ? (
      <label className="flex items-center gap-2 text-xs text-cz-2">
        <span>{t("match.label")}</span>
        <Select
          size="sm"
          value={matchScope === "race" ? "race" : String(matchScope)}
          onChange={(e: { target: { value: string } }) => {
            const v = e.target.value;
            if (v === "race") {
              setMatchScope("race");
              return;
            }
            const i = Number(v);
            setMatchScope(i);
            setStageIndex(i);
            setStagePicked(true);
          }}
          data-testid="planning-match-scope"
          className="min-w-[8.5rem]"
        >
          <option value="race">{t("match.wholeRace")}</option>
          {Array.from({ length: stageCount }, (_, i) => (
            <option key={i} value={String(i)}>
              {t("match.stage", { n: i + 1 })}
            </option>
          ))}
        </Select>
      </label>
    ) : null;

  // Fanerne Trup | Taktik | Formtop | Startlister (den kanoniske Segmented). Paa pc under profilen; i
  // mobil-arket fast oeverst (punkt 2). Ingen forklaringstekst ved fanerne (punkt 9): kun Match-vaelgeren.
  // De faste faner ligger under kladde-bjaelken for Handlinger (z-sticky) og under aabne menuer.
  const viewSwitch = onView ? (
    <div
      className={`flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 ${inSheet ? `${onPage ? "sticky top-0" : "sticky -top-2"} z-dropdown border-b border-cz-border bg-cz-card px-3 py-2` : "sticky top-0 z-dropdown rounded-cz bg-cz-card"}`}
      data-testid="planning-view-switch"
    >
      <Segmented
        arrowKeys
        label={t("views.label")}
        value={view}
        onChange={(next: PlanningView) => onView(next)}
        options={PLANNING_VIEWS.map((v) => ({ value: v, label: t(`views.${v}`) }))}
      />
      {!inSheet && matchSelect}
    </div>
  ) : null;

  // Formtop-advarslens "Udtag til loebet" (punkt 6 B): rytteren kommer i trup-kladden, intet gemmes.
  const canPickRider = (riderId: string) => {
    if (sel.riderIds.includes(riderId) || sel.riderIds.length >= size.max) return false;
    return rows.some((r) => r.id === riderId && r.selectable);
  };
  const pickFromPeak = (riderId: string) => {
    if (canPickRider(riderId)) toggle(riderId);
  };

  // Punkt 6: kun hvem der deltager i DETTE loeb (dags-tavlens startlister for egen pulje), ingen divisionsvaelger, kun et link.
  const startLists = <StartListsView raceId={race.id} day={boardDay} ownRiderIds={new Set(rows.map((r) => r.id))} />;

  let body;
  if (state === "loading") {
    body = (
      // Omtrent trup-fladens hoejde, saa siden ikke klapper sammen ved et loebsskift.
      <div className="min-h-[36rem] p-4">
        <SkeletonLines lines={12} />
      </div>
    );
  } else if (state === "error") {
    body = (
      <div className="p-4">
        <ErrorState
          title={t("error.title")}
          description={t("error.description")}
          action={
            <Button variant="secondary" size="sm" onClick={load}>
              {t("error.retry")}
            </Button>
          }
        />
      </div>
    );
  } else if (data?.eligible === false) {
    body = (
      <div className="p-4">
        <p className="text-sm font-semibold text-cz-1">{tr("selection.wrongPool.title")}</p>
        <p className="mt-0.5 text-xs text-cz-3">{tr("selection.wrongPool.note")}</p>
      </div>
    );
  } else if (view === "startlists" && (withdrawnLocked || data?.did_not_start)) {
    // Ogsaa i et loeb, holdet ikke stillede op i: de andre holds startliste er den samme.
    body = (
      <>
        {!inSheet && viewSwitch}
        {startLists}
      </>
    );
  } else if (withdrawnLocked) {
    const kept = rows.filter((r) => (data?.selection?.rider_ids ?? []).includes(r.id));
    body = (
      <>
        {!inSheet && viewSwitch}
        <div className="p-4" data-testid="planning-withdrawn-locked">
          <p className="text-sm font-semibold text-cz-1">{tr("selection.withdrawnPanel.title")}</p>
          <p className="mt-0.5 text-xs text-cz-3">{tr("selection.errors.selection_withdrawn_locked")}</p>
          {kept.length > 0 && (
            <>
              <p className="mt-3 text-xs text-cz-3">{tr("selection.withdrawnPanel.keptHeading", { count: kept.length })}</p>
              <p className="mt-1 text-xs text-cz-2">{kept.map((r) => r.name).join(", ")}</p>
            </>
          )}
        </div>
      </>
    );
  } else if (data?.did_not_start) {
    body = (
      <>
      {!inSheet && viewSwitch}
      <div className="p-4">
        <p className="text-sm font-semibold text-cz-1">{tr("racehub.status.didNotStart")}</p>
        <p className="mt-0.5 text-xs text-cz-warning">{tr("racehub.column.didNotStartNote", { min: 6 })}</p>
      </div>
      </>
    );
  } else {
    body = (
      <>
        <RouteProfile
          tactics={view === "tactics"}
          showClimbs={inSheet || view !== "squad"}
          raceId={race.id}
          profiles={profiles}
          loading={profilesLoading}
          hidden={profileHidden}
          onToggleHidden={onToggleProfileHidden}
          hasClassifications={race.stages > 1}
          index={view === "tactics" ? tacticsStage : stageIndex}
          onIndex={pickStage}
        />
        {/* Fanerne under profilen (wireframet, punkt 4 D). I mobil-arket staar de fast oeverst i stedet. */}
        {!inSheet && viewSwitch}
        {tacticsMounted && (
          // Monteret fra foerste besoeg; skjult (ikke afmonteret) i de andre visninger, saa kladden bliver.
          <div hidden={view !== "tactics"}>
            {stripShown && (
              <TacticsStageStrip
                profiles={profiles}
                total={stageCount}
                stagesCompleted={race.stagesCompleted ?? 0}
                raceFinished={raceFinished}
                stages={tacticsStages}
                winners={tacticsResults.winners}
                myBest={tacticsResults.myBest}
                selected={tacticsStage}
                onSelect={pickStage}
              />
            )}
            {tacticsShown && (
              <TacticsLockLine
                total={stageCount}
                isStageRace={race.stages > 1}
                stagesCompleted={riddenStages}
                raceFinished={raceFinished}
                stages={tacticsStages}
                assistantNote={tacticsSummary.note}
              />
            )}
            {tacticsShown && tacticsResults.after}
            <TacticsView
              ref={tacticsRef}
              onCanSave={setTacticsCanSave}
              onDirtyChange={setTacticsDirty}
              raceId={race.id}
              profiles={profiles}
              stageIndex={tacticsStage}
              onSaved={onTacticsSaved}
              isStageRace={race.stages > 1}
              // En taktik-kladde holder fanen synlig, saa den kan gemmes foer truppen.
              squadDirty={dirty && !tacticsCanSave && !tacticsUndoShown}
              savedCount={saved.riderIds.length}
              squadVersion={squadVersion}
              onShowSquad={() => onView?.("squad")}
              extras={{ statusSlot, undoHost, ownSaveBar: inSheet, saveBarHidden: ask != null, barAtBottom: inSheet && !onPage, resultsHidden: tacticsResults.hidden, onSummary: tacticsSummary.report }}
            />
          </div>
        )}
        {view === "tactics" ? null : view === "startlists" ? startLists : view === "peak" ? (
          <PeakView
            peak={peak}
            raceName={race.name}
            raceStart={raceStart}
            locked={locked}
            selectedIds={sel.riderIds}
            onPick={pickFromPeak}
            canPick={(riderId: string) => !readOnly && canPickRider(riderId)}
          />
        ) : rows.length === 0 ? (
          <div className="p-4">
            <EmptyState
              icon={<FlagIcon size={26} aria-hidden="true" />}
              title={t("squad.empty.title")}
              description={t("squad.empty.description")}
              action={
                <Button variant="secondary" size="sm" onClick={load}>
                  {t("error.retry")}
                </Button>
              }
            />
            {/* Afmeld / deltag igen er loebets handlinger og staar ogsaa her, selv uden ryttere i tabellen. */}
            {raceActions && <div className="mt-3 flex justify-end">{raceActions}</div>}
          </div>
        ) : (
          <>
            {/* #9504: samme besked som dags-tavlen og udtagelsespanelet, naar Traen nu har laast ryttere. */}
            {data?.trainNowLock?.riderIds?.length > 0 && (
              <TrainNowLockBanner pressedAt={data.trainNowLock.pressedAt} className="mx-4 my-3" />
            )}
            {/* #8419 punkt 9: ingen forklaringstekst over tabellen; hver kolonne har sit ?-ikon. Paa mobil
                staar Match-vaelgeren her (i arket staar fanerne fast oeverst uden plads til den). */}
            {inSheet && matchSelect && <div className="border-t border-cz-border px-3 py-2">{matchSelect}</div>}
            {/* Mobil (punkt 2, kompakt): chip-raekken vaelger op til tre tal-kolonner; valget huskes. */}
            {onMobileColumns && (
              <div className="flex flex-nowrap items-center gap-0.5 overflow-hidden border-t border-cz-border px-2.5 wide-table:hidden" role="group" aria-label={t("squad.columns")} data-testid="planning-column-chips">
                {MOBILE_COLUMNS.filter((c) => c !== "load" || expectedLoad != null).map((c) => {
                  const on = (mobileColumns ?? []).includes(c);
                  return (
                    <button
                      key={c}
                      type="button"
                      aria-pressed={on}
                      onClick={() => onMobileColumns(toggleMobileColumn(mobileColumns ?? [], c))}
                      className="min-h-11 shrink-0 px-0.5 font-data text-2xs font-semibold"
                    >
                      <span className={`inline-flex items-center rounded-cz border px-1.5 py-1 ${on ? "border-cz-1 bg-cz-subtle text-cz-1" : "border-cz-border text-cz-3"}`}>
                        {t(`squad.mobileColumn.${c}`)}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            <SquadTable
              rows={sorted.rows}
              squadRows={sorted.top}
              squadActions={actionsInTable ? <>{raceActions}{clearHintLine("min-w-0 px-2")}</> : null}
              selection={sel}
              sort={sort}
              onSort={(key: SquadSortKey) => onSort(nextSort(sort, key))}
              readOnly={readOnly || locked}
              sprintLeaderAllowed={sprintLeaderAllowed}
              onToggle={toggle}
              onRole={setRole}
              details={riderDetails}
              seasonLoad={seasonLoad}
              seasonYear={seasonYear}
              showLoad={expectedLoad != null}
              peakNext={peakNext}
              formMarks={formMarks}
              mobileColumns={mobileColumns}
              trainNowLabel={trainNowLockCopy(tr, data?.trainNowLock?.pressedAt ?? null, i18n.language).rider}
              matchLabel={matchScope === "race" ? null : t("match.stage", { n: matchScope + 1 })}
              terrain={leadTerrain}
              lead={inSheet ? sprinterLeads : null}
            />
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-cz-border px-4 py-1.5">
              <p className={`py-1 font-data text-xs tabular-nums ${sel.riderIds.length > size.max ? "text-cz-danger" : "text-cz-3"}`}>
                {t("squad.count", { shown: rows.length, selected: sel.riderIds.length - injuredPicked, max: size.max })}
                {injuredPicked > 0 && ` · ${t("status.injured", { count: injuredPicked })}`}
              </p>
              {!actionsInTable && raceActions}
              {!actionsInTable && clearHintLine("w-full pb-1 sm:text-end")}
            </div>
          </>
        )}
      </>
    );
  }

  return (
    <>
    <BulkOpenRaceNote kind={draftKind} own={dirty} />
    <section
      ref={sectionRef}
      data-narrow-table={narrow ? "" : undefined}
      aria-label={race.name}
      data-testid="planning-workbench"
      className="min-w-0 rounded-cz border border-cz-border bg-cz-card"
    >
      {/* Mobil-arket (punkt 2, kompakt): fanerne staar fast oeverst i arket. */}
      {inSheet && viewSwitch}
      <header className="border-b border-cz-border px-4 py-3.5">
        <div className="min-w-0">
          <h2 tabIndex={-1} data-testid="planning-race-heading" className="flex flex-wrap items-center gap-2 text-lg font-semibold text-cz-1">
            {/* I mobil-arket staar navnet i arkets hoved (med pilene); her kun for skaermlaesere. */}
            {inSheet ? (
              <span className="sr-only">{race.name}</span>
            ) : (
              <Link to={`/races/${race.id}`} state={planningLinkState(search, race.id)} className="min-w-0 break-words underline decoration-cz-border-strong underline-offset-4 hover:decoration-current">{race.name}</Link>
            )}
            {squadUnsaved && (
              <span className="inline-flex items-center gap-1.5 font-data text-2xs font-semibold text-cz-warning" data-testid="planning-unsaved-marker">
                <ReadinessMark state="missing" />
                {t("race.unsaved")}
              </span>
            )}
          </h2>
          <p className="mt-0.5 font-data text-xs tabular-nums text-cz-3">
            {[
              start ? t("race.starts", { when: start }) : null,
              countdown,
              ownDates ? ownDates.map((day) => formatShortDate(day, i18n.language, false)).join(" - ") : null,
              cls || null,
              race.stages > 1 ? t("raceList.stages", { count: race.stages }) : t("raceList.oneDay"),
              state === "ready" && !withdrawnLocked ? t("race.picked", { picked: sel.riderIds.length - injuredPicked, max: size.max }) : null,
              state === "ready" && !withdrawnLocked && injuredPicked > 0 ? t("status.injured", { count: injuredPicked }) : null,
            ]
              .filter(Boolean)
              .join(" · ")}
            {gameDays && (
              // Samme dato, forskellige loebsdage: forklaringen fra dags-tavlen staar bag ?-ikonet (punkt 9).
              <span className="whitespace-nowrap">
                {" · "}{gameDays}{" "}
                <span className="inline-flex align-middle">
                  <ColumnHelp text={`${tr("racehub.sameDayNote")} ${tr("racehub.learnReuse.body")}`} column={gameDays} />
                </span>
              </span>
            )}
          </p>
        </div>
        {state === "ready" && headHasActions && (
          // Hovedets knapper under loebets linje, som wireframet: Kopiér trup fra, Foreslaa trup og den ene
          // guld-knap, der gemmer det man ser (punkt 8 B). Formtop har desuden "Ryd valg". En laast trup har
          // kun taktikkens gem tilbage. Kopiér og Foreslaa hoerer til fanen Trup, hvor truppen ses og gemmes.
          <div ref={inSheet ? undefined : setHeadRow} className="relative mt-3 flex flex-wrap items-center gap-2" data-testid="planning-head-actions">
            {squadTools && (
              <>
                <Button variant="secondary" size="sm" onClick={() => setCopyOpen((v) => !v)} aria-expanded={copyOpen} disabled={locked}>
                  {t("race.copyFrom")}
                </Button>
                <Button variant="secondary" size="sm" onClick={() => void suggest()} loading={suggesting} disabled={locked || rows.length === 0}>
                  {t("race.suggest")}
                </Button>
              </>
            )}
            {!inSheet && primaryButton && <span className={stickyBar ? "invisible" : undefined}>{primaryButton}</span>}
            {!stickyBar && undoPlace}
            {/* En rytter udtaget fra Formtop er en ugemt trup: den kan gemmes her, uden at skifte fane. */}
            {view === "peak" && dirty && !readOnly && (
              <Button variant="secondary" size="sm" onClick={save} loading={saving} disabled={locked || clientErrors.length > 0} data-testid="planning-peak-save-squad">
                {t(saveLabelKey("squad"))}
              </Button>
            )}
            {!inSheet || view === "peak" ? discardButton && <span className={stickyBar ? "invisible" : undefined}>{discardButton}</span> : null}
            {view === "peak" && peak.checked.size > 0 && (
              <Button variant="ghost" size="sm" onClick={() => peak.setChecked(new Set())} disabled={locked}>
                {t("peak.clear")}
              </Button>
            )}
            {copyOpen && squadTools && (
              <AnchoredPanel
                role="dialog"
                aria-label={t("copy.title")}
                className="absolute start-0 top-full z-overlay mt-1 w-72 max-w-[calc(100vw-2rem)] rounded-cz border border-cz-border bg-cz-card p-1.5 shadow-overlay"
              >
                {copySources.length === 0 ? (
                  <p className="px-2.5 py-2 text-[13px] text-cz-2">{t("copy.none")}</p>
                ) : (
                  <ul className="max-h-64 overflow-y-auto">
                    {copySources.map((s) => (
                      <li key={s.race.id}>
                        <button
                          type="button"
                          onClick={() => copyFrom(s)}
                          className="flex min-h-11 w-full items-center justify-between gap-3 rounded-cz px-2.5 py-1.5 text-left text-[13px] text-cz-1 hover:bg-cz-subtle sm:min-h-0"
                        >
                          <span className="min-w-0 truncate">{s.race.name}</span>
                          <span className="shrink-0 font-data text-2xs tabular-nums text-cz-3">{t("copy.riders", { count: s.riders.length })}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </AnchoredPanel>
            )}
          </div>
        )}
      </header>

      {/* Linjen staar i tabellen paa telefon; statusfeltet er der altid, saa en skaermlaeser hoerer den komme. */}
      {inSheet && <p className="sr-only" role="status">{sprinterLeads}</p>}
      {(blockReason || note || (!inSheet && sprinterLeads) || outlookText || saveState === "saved" || (saveError && !ask) || (data?.lineup_locked && !withdrawnLocked) || (data?.withdrawn && !data?.lineup_locked && !data?.did_not_start)) && (
        <div className="border-b border-cz-border px-4 py-2 text-xs" role={saveError && errorHeard ? undefined : "status"}>
          {data?.lineup_locked && !withdrawnLocked && <p className="text-cz-2">{t("race.locked")}</p>}
          {data?.withdrawn && !data?.lineup_locked && !data?.did_not_start && <p className="text-cz-2">{t("race.withdrawn")}</p>}
          {blockReason && <p className="text-cz-danger">{blockReason}</p>}
          {outlookText && <p className={outlookWarns ? "text-cz-warning" : "text-cz-2"}>{outlookText}</p>}
          {/* Staar spoergsmaalet nederst, staar fejlen dér: ellers laeses den op to gange. */}
          {saveError && !ask && (
            <p className="text-cz-danger" role={errorHeard ? undefined : "alert"}>
              {tr([`selection.errors.${saveError.code}`, "selection.errors.generic"], saveError.params)}
            </p>
          )}
          {saveState === "saved" && !dirty && <p className="text-cz-success">{t("race.saved")}</p>}
          {note && <p className="text-cz-2">{note}</p>}
          {!inSheet && sprinterLeads && <p className="text-cz-2">{sprinterLeads}</p>}
        </div>
      )}

      {!inSheet && !stickyBar && view === "tactics" && <div ref={setStatusSlot} className="border-b border-cz-border px-4 py-2 empty:hidden" data-testid="planning-tactics-status" />}

      {/* Delte loebsdage: hvilke dage og hvilket loeb; et tryk aabner det (samme linje som paa dags-tavlen). */}
      {onOpenRace && (
        <div data-testid="planning-overlap-row" className={showDistribute ? "flex items-start gap-2 border-b border-cz-border py-1.5 pe-4" : undefined}>
          <div className={`min-w-0 flex-1 ${showDistribute ? "[&_details]:border-b-0 [&>button]:border-b-0 [&_.truncate]:whitespace-normal" : ""} [&_button]:min-h-11 [&_button]:px-4 [&_summary]:min-h-11 [&_summary]:px-4 sm:[&_button]:min-h-8 sm:[&_summary]:min-h-8 `}>
            <RaceDayOverlapRow overlaps={overlaps} onFocusRace={onOpenRace} />
          </div>
          {showDistribute && (
            <Button variant="secondary" size="sm" className="min-h-11 shrink-0 whitespace-nowrap sm:min-h-8" onClick={() => onDistribute?.()} data-testid="planning-distribute-race">
              {t("distribute.action")}
            </Button>
          )}
        </div>
      )}

      {body}
      {stickyBar && (
        <div className="sticky bottom-[var(--cz-mobile-nav-offset,0px)] z-sticky flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-cz-border bg-cz-card px-4 py-2" data-testid="planning-sticky-save">
          {view === "tactics" && !tacticsSquadFirst ? (
            <div ref={setStatusSlot} className="min-w-0" data-testid="planning-tactics-status" />
          ) : (
            <span className={`min-w-0 text-xs ${blockReason ? "text-cz-danger" : "text-cz-1"}`}>
              {blockReason ?? tr("racehub.unsaved", { count: 1 })}
              {sprinterLeads && <span className="block text-cz-2" data-testid="planning-sprinter-leads">{sprinterLeads}</span>}
            </span>
          )}
          <span className="flex items-center gap-2">
            {discardButton}
            {undoPlace}
            {primaryButton}
          </span>
        </div>
      )}
      {ask?.host && createPortal(
        <UnsavedAskBar
          raceName={race.name}
          nextName={ask.nextName}
          busy={locked}
          saving={saving}
          // Samme grund som ved Gem.
          reason={!dirty || clientErrors.length === 0 ? null : tooMany ?? blockReason}
          error={saveError ? tr([`selection.errors.${saveError.code}`, "selection.errors.generic"], saveError.params) : null}
          errorHeard={errorHeard}
          errorSlot={tacticsFailed ? setStatusSlot : null}
          onStay={() => {
            setTacticsFailed(false);
            ask.onStay();
          }}
          onDiscard={ask.onDiscard}
          onSave={ask.onSave}
        />,
        ask.host,
      )}
      {inSheet && !ask && primaryButton && !panelSaves && (
        <div className={`sticky z-sticky ${onPage ? "bottom-[var(--cz-mobile-nav-offset,0px)]" : "bottom-0"} border-t border-cz-border bg-cz-card px-3 py-2`} data-testid="planning-sheet-save">
          {blockReason && <p className="mb-1.5 text-xs text-cz-danger">{blockReason}</p>}
          {undoPlace && <div className="mb-1.5">{undoPlace}</div>}
          <div className="flex items-center gap-2">
            {view !== "peak" && discardButton}
            <div className="min-w-0 flex-1">{primaryButton}</div>
          </div>
        </div>
      )}
    </section>
    </>
  );
});

export default RaceWorkbench;
