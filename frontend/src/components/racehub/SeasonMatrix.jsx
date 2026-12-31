// Sæsonmatrix — rytter × løbsdag-gitteret i Season-visningen (#1146, ejer-
// godkendt design 27/8). SeasonView.jsx er ejeren af visningen (Z1 v0's
// tidslinje/bånde/legend består urørt) — dette er den udvidelse SeasonView.jsx
// selv annoncerede som P1. Egen data-hentning (GET /races/selection/season),
// egen kladde + "Save plan" (PUT /races/selection/bulk, #4316 — se PR-body for
// afhængighed). Read-only når `enabled && readOnly` (browser en anden sæson).
//
// LÅST KONTRAKT — se seasonMatrix.js's fil-header for de fulde punkter. Al
// geometri/kladde-logik bor DER (ren, testet); denne fil er render + IO.
import { useEffect, useMemo, useState, useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { authHeaders } from "../../lib/supabase"; // #4348: kanonisk kopi
import { apiFetch } from "../../lib/apiFetch.ts"; // #5242: Retry-After-respekt + centraliseret 401-vej
import { reportLoadFailure } from "../../lib/actionTelemetry.js";
import { riderSuitability } from "../../lib/suitability.js";
import { useReloadBlock, RELOAD_BLOCK_REASONS } from "../../lib/reloadGate.js";
import { mobileRaceWindow, shiftMobileRaceWindow } from "../../lib/seasonMatrixMobile.ts";
import { fetchPlayerFeatureFlags } from "../../lib/playerFeatureFlags.js";
import { fitTier, toDisplayRaceDay, trainNowLockSummary } from "../../lib/raceHubLogic.js";
import { MIN_RACE_ENTRIES } from "../../lib/raceSelectionLogic.js"; // #6740
import { intlLocale } from "../../lib/intlLocale.ts"; // #8781
import { copenhagenToday, isRacePast } from "../../lib/planningWorkbench.ts"; // #8848
import { firstColumnFromToday, firstRaceFromToday, matrixFooterParts, rolesInMatrix } from "../planning/seasonMatrixLenses.ts"; // #8848
import TrainNowLockBanner from "./TrainNowLockBanner.tsx"; // #6383
import { trainNowLockCopy } from "../training/trainNowClock.ts";
import { Spinner, EmptyState, ErrorState, Button, Segmented, FlagIcon, LockIcon, AlertTriangleIcon } from "../ui";
import SeasonMatrixCellPopover from "./SeasonMatrixCellPopover.jsx";
import RiderNameCell from "../rider/RiderNameCell.jsx";
import {
  ROLE_LETTER, buildDraftsFromEntries, roleOf, dirtyRaceIds, roleBadgeClass,
  buildDayColumns, buildDateBands, buildRaceHeaderGroups, buildRiderRowSegments, countProblems,
  raceCurrentCount, riderLoadDays, emptyRaceDraft,
  setRiderRole, removeRiderFromRace, conflictingEntryForRace, buildSaveError, buildBulkChange,
  raceGroupTint,
} from "../../lib/seasonMatrix.js";

const API = import.meta.env.VITE_API_URL;
const LENSES = ["entries", "routeMatch", "formPeak", "load"];
const FIT_TEXT = { strong: "text-cz-accent-t", average: "text-cz-2", poor: "text-cz-3" };

// Chunket save (defensivt — bulk-endpointets cap er 60 ændringer/kald, #4316).
const BULK_CHUNK = 60;
const DAY_COL_WIDTH = 30; // px pr. loebsdags-kolonne

// Læses nedefra og op: navnet på et endagsløb over sin smalle kolonne (ejer 23/12, #8419). Gælder også, når den
// fulde tabel vises på en smal skærm: vandret ville navnet løbe ind over nabokolonnerne.
const VERTICAL_TEXT = "whitespace-nowrap rotate-180 [writing-mode:vertical-rl]";

// #6383: skravering af Train now-låste celler (diagonale streger, 6 px).
const LOCK_HATCH_IMAGE = `url("data:image/svg+xml,${encodeURIComponent(
  "<svg xmlns='http://www.w3.org/2000/svg' width='6' height='6'><path d='M-1 1l2-2M0 6l6-6M5 7l2-2' stroke='rgba(128,128,128,0.35)' stroke-width='1.5'/></svg>",
)}")`;

// #8781: den nye planlaegningsside (SeasonMatrixView) styrer linse og "Kun problemer" selv og
// viser matrixen indlejret. Uden de nye props opfoerer matrixen sig praecis som foer.
//   lens / problemsOnly  styret udefra (ellers egen tilstand)
//   embedded             skjuler matrixens egen linse-raekke og overskrift; overskrifter uden versaler
//   onOpenRace(raceId)   loebsdag-knapperne aabner loebet i stedet for dags-boardet
//   renderGrid(cells)    et andet gitter i stedet for matrixen (Rutematch): samme kladde, popover og "Gem plan"
//   noProblemsNote       staar i stedet for gitteret, naar "Kun problemer" ikke har en eneste rytter at vise
//   onData(snapshot)     loeb og ryttere til visningens Rutematch-linse (ingen ekstra hentning)
// #8848 (kun indlejret): gitteret aabner ved i dag, linjen under matrixen naevner sidens "mangler en
// trup" (needSquadCount, samme tal som sidehovedet), og rollebogstaverne forklares paa fladen.
/**
 * @param {{ seasonNumber?: number, onOpenDay?: (date: string) => void, onDirtyChange?: (dirty: boolean) => void, onSaved?: () => void,
 *   lens?: string, problemsOnly?: boolean, embedded?: boolean, onOpenRace?: (raceId: string) => void,
 *   onData?: (snapshot: any) => void, needSquadCount?: number | null, injuredIn?: (race: any, riderIds: string[]) => number, injuryNote?: (riderId: string) => string | null, readOnlyText?: string,
 *   renderGrid?: (cells: any) => any, noProblemsNote?: any }} props
 */
export default function SeasonMatrix({ seasonNumber, onOpenDay, onDirtyChange, onSaved, lens: lensProp, problemsOnly: problemsOnlyProp, embedded = false, onOpenRace, onData, needSquadCount, injuredIn, injuryNote, readOnlyText, renderGrid, noProblemsNote }) {
  const { t, i18n } = useTranslation("races");
  const [data, setData] = useState(/** @type {any} */ (null));
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null); // { kind } | null
  const [draftByRace, setDraftByRace] = useState(new Map());
  const [serverByRace, setServerByRace] = useState(new Map());
  const [lensState, setLens] = useState("entries");
  const [problemsOnlyState, setProblemsOnly] = useState(false);
  const lens = lensProp ?? lensState;
  const problemsOnly = problemsOnlyProp ?? problemsOnlyState;
  // Overskrifter: versaler kun paa den gamle side (TASTE: ingen smaa versaler paa den nye).
  const capsClass = embedded ? "" : "uppercase tracking-wide";
  // Paa planlaegningssiden foerer navnet til rytteren, som i trup-tabellen.
  const riderLabel = (rider) => embedded
    ? <RiderNameCell id={rider.id} name={rider.name} className="text-cz-1 hover:text-cz-accent-t hover:underline" />
    : rider.name;
  const openDayColumn = (raceId, date) => {
    if (onOpenRace) onOpenRace(raceId);
    else if (date) onOpenDay?.(date);
  };
  const [saving, setSaving] = useState(false);
  // saveError: { code, raceId, raceName, params } | null — spillertest-punkt 1
  // (Discord 29/8, begge testere ramte en tavs generisk fejl). buildSaveError
  // (seasonMatrix.js) navngiver ALTID det berørte løb når svaret leverer et
  // race_id, så banneret nedenfor OG den markerede kolonne (errorRaceId) peger
  // på PRÆCIS samme løb — ingen tavse fejl.
  const [saveError, setSaveError] = useState(/** @type {any} */ (null));
  const [peakPlans, setPeakPlans] = useState(null); // Map<riderId, plan[]> | null (lazy, kun formPeak-linsen)
  // Celle-popover (#4323) — erstatter klik-cyklussen. `popover` er `{ kind: "empty",
  // raceId, riderId } | { kind: "filled", raceId, riderId } | null` — akse-
  // konverteringen (kontrakt #7, seasonMatrix.js) gør en kolonne entydig ét løb,
  // så popoveren adresserer raceId direkte i BEGGE grene (ingen "day" længere).
  // `popoverAnchor` holder DEN celleknap der blev klikket, til positionering —
  // state (ikke en ref) fordi den læses under render (JSX'en nedenfor);
  // react-hooks/refs forbyder at læse ref.current under render (#3556-lint).
  // Fokus-retur er useModalA11y's eget ansvar — den fanger document.activeElement,
  // som ER cellen, ved åbning.
  const [popover, setPopover] = useState(null);
  const [popoverAnchor, setPopoverAnchor] = useState(null);
  const [mobileRaceId, setMobileRaceId] = useState(null);
  const [mobileStart, setMobileStart] = useState(0);
  // #5124 (ejer 1/10): mobilvisningen ligger bag stadie-flaget
  // season_matrix_mobile (start: beta). Flag fra eller ikke-beta = den fulde
  // tabel praecis som foer. Fejl i opslaget = off (fetchPlayerFeatureFlags er
  // fail-safe), saa ingen ser den nye visning ved et uheld.
  const [mobileView, setMobileView] = useState(false);
  useEffect(() => {
    let alive = true;
    fetchPlayerFeatureFlags().then((flags) => { if (alive) setMobileView(flags.season_matrix_mobile === true); });
    return () => { alive = false; };
  }, []);

  // #8419: et forsinket svar for en sæson, spilleren har forladt, må ikke lægge sig over den nye.
  const wantedSeason = useRef(seasonNumber);
  const load = useCallback(async () => {
    const stale = () => wantedSeason.current !== seasonNumber;
    const headers = await authHeaders();
    if (stale()) return;
    if (!headers) { setLoadError({ kind: "auth" }); reportLoadFailure("season_matrix", { kind: "auth" }); setLoading(false); return; }
    const qs = Number.isFinite(seasonNumber) ? `?season_number=${seasonNumber}` : "";
    try {
      const res = await fetch(`${API}/api/races/selection/season${qs}`, { headers });
      if (stale()) return;
      if (!res.ok) { setLoadError({ kind: "http", status: res.status }); reportLoadFailure("season_matrix", { kind: "http", status: res.status }); return; }
      let json;
      try { json = await res.json(); } catch (cause) { setLoadError({ kind: "parse" }); reportLoadFailure("season_matrix", { kind: "parse", cause }); return; }
      if (stale()) return;
      setData(json);
      const rejoinIds = (json.withdrawnRaceIds || []).filter((id) => !(json.didNotStartRaceIds || []).includes(id) && !json.races?.find((r) => r.id === id)?.lineupLocked);
      const drafts = buildDraftsFromEntries(json.entries, rejoinIds);
      setDraftByRace(drafts);
      setServerByRace(buildDraftsFromEntries(json.entries, rejoinIds)); // separat kopi — draftByRace muteres, denne er sandheden
      setLoadError(null);
    } catch (cause) {
      if (stale()) return;
      setLoadError({ kind: "network" }); reportLoadFailure("season_matrix", { kind: "network", cause });
    } finally {
      if (!stale()) setLoading(false);
    }
  }, [seasonNumber]);

  useEffect(() => { wantedSeason.current = seasonNumber; setLoading(true); setLoadError(null); load(); }, [load, seasonNumber]);

  // #5301: afmeldingen hænges på selve løbs-objektet, så ÉN kilde fodrer alle
  // forbrugere (conflictingEntryForRace, countProblems, riderLoadDays, cellerne) —
  // samme mønster som Race Hub-kolonnernes `c.withdrawn`. Entries bevares bevidst
  // ved afmelding (#4306), så uden dette flag udleder matrixen "deltager" af
  // entries alene og låser ryttere ude af løb de faktisk må køre.
  // #6740: et løb holdet blev fjernet fra ved start er inaktivt som en afmelding, men
  // hintet må ikke sige "du har meldt fra / deltag igen".
  const withdrawnHintFor = (race) => (race.didNotStart
    ? t("racehub.column.didNotStartNote", { min: MIN_RACE_ENTRIES })
    : race.lineupLocked ? t("selection.errors.selection_withdrawn_locked") : t("matrix.withdrawnHint"));

  const races = useMemo(() => {
    const withdrawn = new Set(data?.withdrawnRaceIds ?? []);
    // #6740: fjernet ved start. Binder ikke (som en afmelding), men hedder "Did not start".
    const didNotStart = new Set(data?.didNotStartRaceIds ?? []);
    if (!withdrawn.size) return data?.races ?? [];
    return (data?.races ?? []).map((r) => (withdrawn.has(r.id) ? { ...r, withdrawn: !draftByRace.get(r.id)?.rider_ids?.length || didNotStart.has(r.id) || r.lineupLocked, rejoining: !!draftByRace.get(r.id)?.rider_ids?.length && !didNotStart.has(r.id) && !r.lineupLocked, didNotStart: didNotStart.has(r.id) } : r));
  }, [data, draftByRace]);
  const riders = useMemo(() => [...(data?.riders ?? [])].sort((a, b) => a.name.localeCompare(b.name)), [data]);
  const raceById = useMemo(() => new Map(races.map((r) => [r.id, r])), [races]);
  // Paa planlaegningssiden aabner dagens knap loebet; i en anden saeson goer den intet og lover intet.
  // Tallet er saesonens loebsdag (som i de andre visninger), ikke etapens nummer i loebet.
  const dayTitle = (raceId, gameDay, date) => {
    if (onOpenRace) return t("matrix.routeGrid.openRace", { race: raceById.get(raceId)?.name ?? "" });
    return onOpenDay ? t("matrix.dayAria", { index: toDisplayRaceDay(gameDay), date: date ?? "?" }) : undefined;
  };
  // #6383: Train now-låsen pr. løb (ryttere der har trænet i dag er afgjort for løbet).
  // Samme kilde og regel som udtagelsespanelet (#6139); kun ryttere med lås er låst.
  const trainNowLocks = useMemo(
    () => new Map(Object.entries(data?.trainNowLockByRace ?? {}).map(([raceId, lock]) => [raceId, new Set(lock?.riderIds ?? [])])),
    [data],
  );
  const trainNowSummary = useMemo(() => trainNowLockSummary(Object.values(data?.trainNowLockByRace ?? {})), [data]);
  const isTrainedToday = (raceId, riderId) => trainNowLocks.get(raceId)?.has(riderId) === true;
  const raceHasTrainNowLock = (raceId) => (trainNowLocks.get(raceId)?.size ?? 0) > 0;
  // Popoveren viser tidspunktet for trykket (mockup: "Trænet i dag kl. 09:12").
  // #7558: teksterne følger dagen trykket faktisk skete (en flerdagsrace viser gårsdagens lås).
  const trainNowCopyFor = (raceId) => trainNowLockCopy(t, data?.trainNowLockByRace?.[raceId]?.pressedAt, i18n.language);
  const trainNowReasonText = (raceId) => trainNowCopyFor(raceId).body;
  // Ejer-godkendt mockup 9/10: låste celler er skraverede (ikke kun grånet).
  // Et lille SVG-mønster (ingen CSS-gradient, anti-slop-guarden #4626); neutral
  // grå med alfa, så skraveringen læses i både lyst og mørkt tema.
  const LOCK_HATCH = { backgroundImage: LOCK_HATCH_IMAGE };
  // Akse-konvertering (kontrakt #7, ejer-låst 27-28/8, spillertest-punkt 6): ÉN
  // kolonne pr. (løb, løbsdag) — se seasonMatrix.js's fil-header for begrundelsen.
  const dayColumns = useMemo(() => buildDayColumns(races), [races]);
  const dayDatesMap = useMemo(() => new Map((data?.dayDates ?? []).map((d) => [d.gameDay, d.date])), [data]);
  const dateBands = useMemo(() => buildDateBands(dayColumns, dayDatesMap), [dayColumns, dayDatesMap]);
  // Race-navn-headeren: efter akse-konverteringen er hver kolonne entydigt ét
  // løb, så en enkelt header-række altid rækker (buildRaceHeaderGroups' egen
  // fil-header forklarer hvorfor den tidligere lane-pakning er fjernet).
  const raceLanes = useMemo(() => buildRaceHeaderGroups(dayColumns), [dayColumns]);
  const problems = useMemo(() => countProblems(races, draftByRace), [races, draftByRace]);
  const dirtyIds = useMemo(() => dirtyRaceIds(draftByRace, serverByRace), [draftByRace, serverByRace]);
  const dirtyIdSet = useMemo(() => new Set(dirtyIds), [dirtyIds]);
  const isDirty = dirtyIds.length > 0;

  // Ugemte ændringer bubbles op til SeasonView, som guarder sæson-skift/view-toggle
  // (samme boardDirty-mønster som RaceHubBoard.jsx, IKKE StrategyPage-mønsteret).
  useEffect(() => { onDirtyChange?.(isDirty); }, [isDirty, onDirtyChange]);
  // #8781: samme loeb og ryttere til Rutematch-linsen, saa den ikke henter endpointet igen.
  useEffect(() => {
    if (!onData || loading) return;
    const d = /** @type {any} */ (data);
    if (loadError) onData({ state: "error" });
    else if (!d?.enabled || !d?.season) onData({ state: "off" });
    else {
      // Tidslinjen (#9798): de gemte ryttere og afmeldinger, aldrig en ugemt kladde.
      const pickedByRace = Object.fromEntries(races.map((r) => [r.id, serverByRace.get(r.id)?.rider_ids?.length ?? 0]));
      const riderIdsByRace = Object.fromEntries(races.map((r) => [r.id, serverByRace.get(r.id)?.rider_ids ?? []]));
      onData({ state: "ready", seasonNumber: d.season.number, readOnly: !!d.readOnly, races, riders, dayDates: d.dayDates ?? [], pickedByRace, riderIdsByRace, withdrawnIds: d.withdrawnRaceIds ?? [] });
    }
  }, [onData, loading, loadError, data, races, riders, serverByRace]);
  useEffect(() => {
    if (!isDirty) return;
    const handler = (e) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [isDirty]);
  // #5159: samme tilstand skal ogsaa lukke reload-porten. Uden det kunne
  // release-watcheren genindlaese oven i en ugemt saeson-matrice - og saa ville
  // spilleren se netop beforeunload-dialogen ovenfor, udloest af appen selv i
  // stedet for af en handling han foretog.
  useReloadBlock(isDirty || saving, RELOAD_BLOCK_REASONS.DIRTY);

  // Form & peak-linsen henter GET /api/peak-plans lazily (kun når linsen vælges
  // første gang) — samme frontend-tilgængelige read Season Planner allerede bruger.
  useEffect(() => {
    if (lens !== "formPeak" || peakPlans != null) return;
    (async () => {
      const headers = await authHeaders();
      if (!headers) return;
      const qs = Number.isFinite(seasonNumber) ? `?season_number=${seasonNumber}` : "";
      try {
        const res = await apiFetch(`${API}/api/peak-plans${qs}`, { headers });
        if (!res.ok) { setPeakPlans(new Map()); return; } // dækker også limited/unauthorized
        const json = res.data;
        const byRider = new Map();
        for (const p of json.plans || []) {
          if (!byRider.has(p.riderId)) byRider.set(p.riderId, []);
          byRider.get(p.riderId).push(p);
        }
        setPeakPlans(byRider);
      } catch {
        setPeakPlans(new Map());
      }
    })();
  }, [lens, peakPlans, seasonNumber]);

  // Form & peak-linsen: tooltip-tekst for en dag inde i rytterens peak-vindue
  // (målløbets navn hvis kendt, ellers en generisk label; +"låst" hvis vinduet
  // rent faktisk er begyndt, #3094-semantikken fra riderPeakPlans.js).
  const peakTitle = useCallback((peak) => {
    if (!peak) return null;
    const raceName = raceById.get(peak.targetRaceId)?.name ?? null;
    const base = raceName ? t("matrix.peakWindow", { race: raceName }) : t("matrix.peakWindowNoTarget");
    return peak.locked ? `${base} (${t("matrix.peakLocked")})` : base;
  }, [raceById, t]);

  // Peak-vindue-dage pr. rytter (kun beregnet når data findes — formPeak-linsen).
  const peakDaysByRider = useMemo(() => {
    if (!peakPlans) return new Map();
    const dateToDay = new Map([...dayDatesMap.entries()].map(([day, date]) => [date, day]));
    const out = new Map();
    for (const [riderId, plans] of peakPlans) {
      const days = new Map(); // day -> plan
      for (const plan of plans) {
        for (const [date, day] of dateToDay) {
          if (date >= plan.windowStart && date <= plan.windowEnd) days.set(day, plan);
        }
      }
      out.set(riderId, days);
    }
    return out;
  }, [peakPlans, dayDatesMap]);

  // #8848: den indlejrede matrix aabner ved i dag. Een gang pr. saeson, og foerst naar gitteret
  // har en bredde (det ligger skjult bag Rutematch/Form, til linsen skiftes tilbage).
  const desktopRef = useRef(/** @type {HTMLDivElement | null} */ (null));
  const scrolledForRef = useRef(/** @type {unknown} */ (null));
  useEffect(() => {
    if (!embedded || loading || !data) return undefined;
    const el = desktopRef.current;
    if (!el) return undefined;
    // Pr. saeson, ikke pr. hentning: et "Gem plan" henter igen og maa ikke flytte spillerens scroll.
    const seasonKey = /** @type {any} */ (data)?.season?.number ?? "none";
    const tryScroll = () => {
      if (scrolledForRef.current === seasonKey || el.clientWidth === 0) return;
      scrolledForRef.current = seasonKey;
      const index = firstColumnFromToday(dayColumns, dayDatesMap, copenhagenToday());
      if (index != null) el.scrollLeft = index * DAY_COL_WIDTH;
    };
    tryScroll();
    if (typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(tryScroll);
    ro.observe(el);
    return () => ro.disconnect();
  }, [embedded, loading, data, dayColumns, dayDatesMap]);

  if (loading) return <div className="flex justify-center py-8"><Spinner size={20} /></div>;
  if (loadError) {
    return (
      <div className="mt-4">
        <ErrorState
          title={t("matrix.errorTitle")}
          description={loadError.kind === "auth" ? t("seasonView.errorSession") : t("seasonView.error")}
          action={<Button size="sm" variant="secondary" onClick={() => { setLoading(true); load(); }}>{t("seasonView.retry")}</Button>}
        />
      </div>
    );
  }
  const saveReason = saveError ? String(t([`selection.errors.${saveError.code}`, "selection.errors.generic"], saveError.params)) : "";
  const emptyNote = (key) => <div className="mt-4"><EmptyState icon={<FlagIcon size={22} />} title={t(key)} /></div>;
  if (!data?.enabled || !data?.season) return embedded ? emptyNote("seasonView.empty") : null;
  if (!races.length) return emptyNote("matrix.empty");

  const readOnly = !!data.readOnly;
  // #8419: et loeb i en kommende saeson beder ikke om ryttere endnu, saa "0/8" staar der ikke (som i tidslinjen).
  const squadCount = (race) => (embedded && readOnly && !isRacePast(race)
    ? null
    : t("matrix.squadCount", { count: raceCurrentCount(draftByRace, race.id) - (injuredIn?.(race, draftByRace.get(race.id)?.rider_ids ?? []) ?? 0), max: race.sizeMax }));
  const selectedMobileRace = raceById.get(mobileRaceId)
    ?? (embedded ? raceById.get(firstRaceFromToday(races, dayDatesMap, copenhagenToday())) : null) // #8848
    ?? races[0];
  const mobileWindow = mobileRaceWindow(dayColumns, selectedMobileRace?.id, mobileStart);
  const visibleRiders = riders.filter((r) => !problemsOnly || problems.affectedRiderIds.has(r.id) || races.some((race) => problems.affectedRaceIds.has(race.id) && roleOf(draftByRace.get(race.id), r.id) != null));

  // Uden noProblemsNote (den gamle side) staar det tomme gitter som foer. Efter en fejlet gemning bliver
  // gitteret ogsaa, saa loebet med fejlen er markeret.
  const noProblemRiders = !!noProblemsNote && problemsOnly && riders.length > 0 && problems.count === 0 && !saveError;

  function setRaceDraft(raceId, updater) {
    setDraftByRace((prev) => {
      const next = new Map(prev);
      next.set(raceId, updater(prev.get(raceId) || emptyRaceDraft()));
      return next;
    });
  }

  // Åbner celle-popoveren i stedet for den fjernede klik-cyklus (#4323). Åbner
  // OGSÅ i read-only tilstand — popoveren viser da kun årsagen (kontrakt 2e).
  function openCellPopover(e, info) {
    setPopoverAnchor(e.currentTarget);
    setSaveError(null);
    setPopover(info);
  }
  function closeCellPopover() {
    setPopover(null);
  }

  // Spillertest-punkt 1 (Discord 29/8, begge testere): en afvist "Gem plan"
  // skal forklare HVORFOR pr. berørt løb, ikke vise en generisk "prøv igen".
  // buildSaveError (seasonMatrix.js) oversætter/navngiver svaret; banneret
  // nedenfor OG den ramte kolonnes header (errorRaceId, i JSX'en) peger begge
  // på PRÆCIS samme løb.
  async function saveAll() {
    setSaving(true);
    setSaveError(null);
    const headers = await authHeaders();
    if (!headers) { setSaving(false); return; }
    // #7239: delt kaptajn / luksushjælper følger med i løb der kender rollerne, så et gem
    // aldrig nulstiller en rolle (buildBulkChange forklarer reglen).
    const changes = dirtyIds.map((raceId) => buildBulkChange(raceId, draftByRace.get(raceId), serverByRace.get(raceId), raceById.get(raceId)?.rolesAllowed === true));
    try {
      for (let i = 0; i < changes.length; i += BULK_CHUNK) {
        const chunk = changes.slice(i, i + BULK_CHUNK);
        const res = await apiFetch(`${API}/api/races/selection/bulk`, {
          method: "PUT", headers, body: JSON.stringify({ changes: chunk }),
        });
        if (!res.ok) {
          const body = res.data || {};
          setSaveError(buildSaveError(body, races, riders));
          setSaving(false);
          return;
        }
      }
      await load();
      onSaved?.();
    } catch {
      setSaveError({ code: "generic", raceId: null, raceName: null, params: {} });
    } finally {
      setSaving(false);
    }
  }

  const colWidth = DAY_COL_WIDTH;
  // #8848: forklaringen af cellerne (kun indlejret): de roller der faktisk staar i matrixen.
  const legendRoles = embedded
    ? rolesInMatrix(races.flatMap((race) => visibleRiders.map((r) => roleOf(draftByRace.get(race.id), r.id))), Object.keys(ROLE_LETTER))
    : [];
  const phoneLegend = mobileView && !renderGrid && !noProblemRiders && !readOnly && !selectedMobileRace?.lineupLocked;
  // #8419: i en saeson, der kun kan ses, og i et laast loeb lover cellerne ikke, at man kan tilfoeje eller skifte.
  const isFixed = (race) => readOnly || !!race.lineupLocked;
  const cellTitle = (rider, race, role) => (isFixed(race)
    ? `${rider.name}, ${race.name}${role ? `: ${t(`tacticsOrders.roleLabel.${role}`)}` : ""}`
    : role ? t("matrix.cellFilledAria", { rider: rider.name, race: race.name, role: t(`tacticsOrders.roleLabel.${role}`) }) : t("matrix.cellEmptyAria", { rider: rider.name, race: race.name }));
  // null: saesonen kan kun ses, saa linjen siger intet om problemer.
  const footerParts = embedded && needSquadCount !== undefined ? matrixFooterParts(problems.count, needSquadCount) : null;

  return (
    <div className="mt-5">
      {races.some((r) => (r.withdrawn || r.rejoining) && !r.didNotStart && !r.lineupLocked) && <p className="mb-2 text-xs text-cz-warning">{t("selection.rejoinNote")}</p>}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        {embedded ? <div /> : (
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="font-data text-sm font-semibold text-cz-1">{t("matrix.heading")}</h2>
          {/* #5124 AI-slop-tjek (ejer 1/10: "nogle knapper er maerkeligt store"):
              linserne var runde versal-piller med fyldt guld paa den aktive, dvs.
              en anden guld-flade ved siden af "Gem plan". Linsevalg er en
              visningsskifter, saa den bruger den kanoniske Segmented (hairline,
              5px, 12px/500 sentence case, aktiv = guld-tekst paa 10% guld).
              Paa mobil fylder gruppen bredden og hvert segment deler den lige;
              min-h-8 = 32px tryk-maal. */}
          <Segmented
            label={t("matrix.heading")}
            value={lens}
            onChange={setLens}
            options={LENSES.map((key) => ({ value: key, label: t(`matrix.lens.${key}`) }))}
            className="w-full sm:w-auto [&>button]:min-h-8 [&>button]:flex-1 [&>button]:px-1.5 sm:[&>button]:flex-none sm:[&>button]:px-3"
          />
          <button
            type="button"
            aria-pressed={problemsOnly}
            onClick={() => setProblemsOnly((v) => !v)}
            className={`inline-flex min-h-8 items-center gap-1 rounded-cz border px-3 text-xs font-medium transition-colors duration-150 ${
              problemsOnly ? "bg-cz-danger-bg text-cz-danger border-cz-danger/40" : "border-cz-border bg-cz-card text-cz-2 hover:text-cz-1"
            }`}
          >
            <AlertTriangleIcon size={12} />
            {t("matrix.problemsOnly")}
          </button>
        </div>
        )}
        {!readOnly && (
          <div className="flex items-center gap-2">
            {saveError && (
              <span className="text-2xs text-cz-danger">
                {saveError.raceName
                  ? t("matrix.saveErrorNamed", {
                      race: saveError.raceName,
                      reason: saveReason,
                    })
                  : saveReason}
              </span>
            )}
            {isDirty && (
              <Button size="sm" variant="primary" loading={saving} onClick={saveAll}>
                {t("matrix.saveCount", { count: dirtyIds.length })}
              </Button>
            )}
          </div>
        )}
      </div>

      {/* #6383: låsen står FØR man prøver at gemme (samme banner som udtagelsespanelet). */}
      {!readOnly && trainNowSummary.count > 0 && (
        <TrainNowLockBanner pressedAt={trainNowSummary.pressedAt} testId="season-matrix-train-now-lock" />
      )}

      {/* #5124, ejerens A-go 28/9: mobil beholder rytter × løbsdag, men ét løb
          og tre løbsdage ad gangen. Dato og game_day vises hver for sig.
          Samme draft, popover og Save plan bruges på begge layouts. */}
      {/* Skjult og ikke fjernet, saa Rutematch beholder sin plads og sit valgte loeb. */}
      {renderGrid && <div hidden={noProblemRiders}>{renderGrid({
        roleOf: (raceId, riderId) => roleOf(draftByRace.get(raceId), riderId),
        roleLetter: (role) => ROLE_LETTER[role],
        roleLabel: (role) => t(`tacticsOrders.roleLabel.${role}`),
        roleClass: roleBadgeClass,
        fitClass: (score) => FIT_TEXT[fitTier(score)],
        isDraft: (raceId) => dirtyIdSet.has(raceId),
        // #8419: loebets status, gemmefejl og Traen nu-laasen staar ogsaa i Rutematch, som paa den gamle side.
        statusOf: (race) => (race.withdrawn ? t(race.didNotStart ? "racehub.status.didNotStart" : "racehub.status.withdrawn") : squadCount(race)),
        hasError: (raceId) => saveError?.raceId === raceId,
        columnLock: (raceId) => (!readOnly && raceHasTrainNowLock(raceId) ? t("selection.trainNowLock.columnLocked") : null),
        riderLock: (raceId, riderId) => (isTrainedToday(raceId, riderId) ? trainNowCopyFor(raceId).rider : null),
        lockStyle: LOCK_HATCH,
        open: openCellPopover,
        // "Kun problemer": de samme ryttere som i matrixen.
        visibleRiderIds: new Set(visibleRiders.map((r) => r.id)),
      })}</div>}
      {noProblemRiders && noProblemsNote}
      {mobileView && !renderGrid && !noProblemRiders && (
      <div data-testid="season-matrix-mobile" className="sm:hidden rounded-cz border border-cz-border bg-cz-card min-w-0">
        <div className="px-3 py-3 border-b border-cz-border space-y-2">
          <label htmlFor="season-matrix-mobile-race" className={`block text-2xs ${capsClass} text-cz-3`}>
            {t("matrix.mobile.raceLabel")}
          </label>
          <select
            id="season-matrix-mobile-race"
            value={selectedMobileRace.id}
            onChange={(e) => { setMobileRaceId(e.target.value); setMobileStart(0); }}
            className="w-full min-w-0 rounded-cz border border-cz-border bg-cz-card min-h-11 px-2 py-1.5 text-xs text-cz-1"
          >
            {races.map((race) => <option key={race.id} value={race.id}>{race.name}</option>)}
          </select>
          {/* AI-slop-tjek: et loeb med <=3 loebsdage har intet at bladre i; to
              doede knapper og "Dage 1-1 af 1" er stoej, saa raekken vises kun naar
              vinduet faktisk kan flytte sig. */}
          {(mobileWindow.canEarlier || mobileWindow.canLater) && (
          <div className="flex items-center justify-between gap-2 text-2xs text-cz-2">
            <button type="button" disabled={!mobileWindow.canEarlier} onClick={() => setMobileStart((start) => shiftMobileRaceWindow(start, -1, mobileWindow.total))} className="min-h-11 rounded-cz border border-cz-border bg-cz-card px-3 text-xs font-medium text-cz-2 transition-colors duration-150 hover:text-cz-1 disabled:cursor-not-allowed disabled:opacity-40">
              {t("matrix.mobile.earlier")}
            </button>
            <span className="tabular-nums text-center">{t("matrix.mobile.windowStatus", { first: mobileWindow.start + 1, last: mobileWindow.start + mobileWindow.days.length, total: mobileWindow.total })}</span>
            <button type="button" disabled={!mobileWindow.canLater} onClick={() => setMobileStart((start) => shiftMobileRaceWindow(start, 1, mobileWindow.total))} className="min-h-11 rounded-cz border border-cz-border bg-cz-card px-3 text-xs font-medium text-cz-2 transition-colors duration-150 hover:text-cz-1 disabled:cursor-not-allowed disabled:opacity-40">
              {t("matrix.mobile.later")}
            </button>
          </div>
          )}
          <div className="text-2xs tabular-nums text-cz-3">
            {selectedMobileRace.withdrawn ? t(selectedMobileRace.didNotStart ? "racehub.status.didNotStart" : "racehub.status.withdrawn") : squadCount(selectedMobileRace)}
          </div>
        </div>
        <table data-sort-exempt="mobile rytter x loebsdag-gitter" className="w-full table-fixed border-collapse">
          <colgroup><col style={{ width: "40%" }} />{mobileWindow.days.map((day) => <col key={day.key} style={{ width: `${60 / mobileWindow.days.length}%` }} />)}</colgroup>
          <thead><tr>
            <th className={`border-b border-r border-cz-border bg-cz-subtle px-2 py-2 text-left text-2xs ${capsClass} text-cz-3`}>{t("matrix.mobile.riderLabel")}</th>
            {mobileWindow.days.map((day) => {
              const date = dayDatesMap.get(day.gameDay);
              return <th key={day.key} className={`border-b border-cz-border bg-cz-subtle px-1 py-1 text-center text-2xs ${capsClass} text-cz-3`}>
                <button type="button" disabled={!onOpenRace && !(onOpenDay && date)} onClick={() => openDayColumn(selectedMobileRace.id, date)} title={dayTitle(selectedMobileRace.id, day.gameDay, date)} className="w-full leading-tight disabled:cursor-default">
                  <span className="block font-semibold">{date ? formatBandDate(date, embedded ? i18n.language : null) : "—"}</span>
                  <span className="block tabular-nums">{t("racehub.raceDay", { day: toDisplayRaceDay(day.gameDay) })}</span>
                  {!readOnly && raceHasTrainNowLock(selectedMobileRace.id) && (
                    <span className="flex items-center justify-center gap-0.5 normal-case text-cz-warning"><LockIcon size={9} aria-hidden="true" />{t("selection.trainNowLock.columnLocked")}</span>
                  )}
                </button>
              </th>;
            })}
          </tr></thead>
          <tbody>{visibleRiders.map((rider) => {
            const role = roleOf(draftByRace.get(selectedMobileRace.id), rider.id);
            const fit = lens === "routeMatch" && rider.abilities ? riderSuitability(rider.abilities, selectedMobileRace.demandVector).score : null;
            const loadDays = lens === "load" ? riderLoadDays(races, draftByRace, rider.id) : null;
            return <tr key={rider.id}>
              <td className="border-b border-r border-cz-border px-2 py-2 align-middle text-xs font-medium text-cz-1 wrap-break-word">
                {riderLabel(rider)}
                {isTrainedToday(selectedMobileRace.id, rider.id) && (
                  <span className="mt-0.5 flex items-center gap-1 text-2xs font-normal text-cz-3">
                    <LockIcon size={9} aria-hidden="true" />{trainNowCopyFor(selectedMobileRace.id).rider}
                  </span>
                )}
                {loadDays != null && <span className="block text-2xs font-normal tabular-nums text-cz-3">{t("matrix.loadSuffix", { count: loadDays })}</span>}
              </td>
              {mobileWindow.days.map((day) => {
                const peak = peakDaysByRider.get(rider.id)?.get(day.gameDay);
                const hasError = saveError?.raceId === selectedMobileRace.id;
                const isDraftCell = dirtyIdSet.has(selectedMobileRace.id);
                const trainedToday = isTrainedToday(selectedMobileRace.id, rider.id); // #6383
                return <td key={day.key} className={`border-b border-cz-border p-0 text-center ${peak ? "bg-cz-accent/10" : ""} ${hasError ? "outline-solid outline-1 -outline-offset-1 outline-cz-danger" : isDraftCell ? "outline-1 -outline-offset-1 outline-dashed outline-cz-accent-t" : ""}`}>
                  <button
                    type="button"
                    disabled={readOnly && role == null}
                    onClick={(e) => openCellPopover(e, { kind: role == null ? "empty" : "filled", raceId: selectedMobileRace.id, riderId: rider.id })}
                    title={[
                      cellTitle(rider, selectedMobileRace, role),
                      trainedToday ? trainNowCopyFor(selectedMobileRace.id).rider : null,
                    ].filter(Boolean).join(" · ")}
                    className={`block w-full min-h-11 px-1 text-xs tabular-nums ${role == null ? "text-cz-3" : roleBadgeClass(role)} ${selectedMobileRace.withdrawn ? "opacity-40" : ""} ${trainedToday ? "text-cz-3" : ""}`}
                    style={trainedToday ? LOCK_HATCH : undefined}
                  >
                    {role == null ? (trainedToday ? <LockIcon size={11} className="mx-auto" aria-hidden="true" /> : (fit ?? (isFixed(selectedMobileRace) ? "" : "+"))) : (selectedMobileRace.restGameDays?.includes(day.gameDay) ? <LockIcon size={11} className="mx-auto" /> : <>{ROLE_LETTER[role]}{fit != null && <span className={`ms-1 ${FIT_TEXT[fitTier(fit)]}`}>{fit}</span>}</>)}
                  </button>
                </td>;
              })}
            </tr>;
          })}</tbody>
        </table>
      </div>
      )}

      {/* Flag off/ikke-beta: den fulde tabel paa ALLE bredder, praecis som foer
          #5124 (sticky navnekolonne + kontaineret vandret scroll, #1146). */}
      <div ref={desktopRef} hidden={!!renderGrid || noProblemRiders} data-testid="season-matrix-desktop" className={`${noProblemRiders ? "hidden " : mobileView ? "hidden sm:block " : ""}rounded-cz border border-cz-border bg-cz-card overflow-x-auto`}>
        <table
          data-sort-exempt="rytter x loebsdag-gitter, ikke en sorterbar liste"
          className="border-collapse"
          style={{ tableLayout: "fixed", width: `${148 + dayColumns.length * colWidth}px` }}
        >
          {/* table-layout:fixed uden en colgroup ville lade race-navn-headeren (lange
              tekster) auto-udvide dag-kolonnerne — colgroup låser hver kolonnes bredde
              UANSET indhold, så en lang overskrift trunkerer i stedet for at sprænge
              gitteret. */}
          <colgroup>
            <col style={{ width: 148 }} />
            {dayColumns.map((col) => <col key={col.key} style={{ width: colWidth }} />)}
          </colgroup>
          <thead>
            <tr>
              <th rowSpan={raceLanes.laneCount + 2} className="sticky left-0 z-sticky bg-cz-subtle border-b border-r border-cz-border px-3 py-1.5 text-left align-bottom" style={{ minWidth: 148 }}>
                <span className={`text-2xs ${capsClass} text-cz-3`}>{t("matrix.heading")}</span>
              </th>
              {dateBands.map((band, i) => (
                <th
                  key={`${band.date}-${i}`}
                  colSpan={band.days.length}
                  title={band.date ?? undefined}
                  className={`border-b border-cz-border bg-cz-subtle px-1 py-1 text-2xs ${capsClass} text-cz-3 font-semibold ${embedded ? "whitespace-normal leading-tight align-bottom" : "whitespace-nowrap overflow-hidden text-ellipsis"}`}
                >
                  {band.date ? formatBandDate(band.date, embedded ? i18n.language : null) : "—"}
                </th>
              ))}
            </tr>
            {raceLanes.map((laneGroups, laneIdx) => (
              <tr key={`lane-${laneIdx}`}>
                {laneGroups.map((g) => {
                  const race = raceById.get(g.raceId);
                  // Spillertest-punkt 1: den kolonne "Gem plan" afviste for, markeret
                  // direkte i gitteret — ikke kun i banneret ovenfor.
                  const hasError = saveError?.raceId === g.raceId;
                  return (
                    <th
                      key={g.raceId}
                      colSpan={g.colSpan}
                      title={race?.withdrawn ? `${race.name} · ${t(race.didNotStart ? "racehub.status.didNotStart" : "racehub.status.withdrawn")}` : race?.name}
                      className={`border-b px-1 py-1 text-3xs font-medium overflow-hidden ${!embedded ? "whitespace-nowrap" : g.colSpan > 1 ? "whitespace-normal align-top" : "whitespace-nowrap sm:pt-2 sm:align-bottom"} ${
                        hasError ? "border-cz-danger bg-cz-danger/10 text-cz-danger" : `border-cz-border ${race ? raceGroupTint(race) : ""}`
                      }`}
                    >
                      {race ? (
                        // Ejer 27/11 (#8826): paa den nye planlaegningsside bryder datoer og navne paa loeb over flere
                        // dage over linjer i stedet for at blive skaaret af. Ejer 23/12 (#8419): et endagsloeb har sit fulde
                        // navn lodret over kolonnen; raekken vokser med det laengste navn.
                        <span className={!embedded ? "relative flex items-center justify-between gap-1" : g.colSpan > 1 ? "flex flex-col items-start gap-0.5 leading-tight" : "relative flex flex-col items-center gap-1 leading-tight"}>
                          {hasError && <AlertTriangleIcon size={10} className="shrink-0" aria-hidden="true" />}
                          {/* #5301: afmeldt løb bærer sit eget mærke i headeren, så
                              spilleren ser det uden at klikke en celle op — og ser
                              HVORFOR den bevarede opstilling står tonet ned. Samme
                              ord som Race Hub-kolonnen (selection.status.withdrawn). */}
                          {race.withdrawn && <LockIcon size={9} className="shrink-0 text-cz-3" aria-hidden="true" />}
                          <span className={!embedded ? "truncate" : g.colSpan > 1 ? "break-words" : VERTICAL_TEXT}>{race.name}</span>
                          <span className={`tabular-nums text-cz-3 shrink-0 ${g.colSpan === 1 && race.withdrawn ? (embedded ? VERTICAL_TEXT : "sr-only") : ""}`}>
                            {race.withdrawn
                              ? t(race.didNotStart ? "racehub.status.didNotStart" : "racehub.status.withdrawn")
                              : squadCount(race)}
                          </span>
                        </span>
                      ) : null}
                    </th>
                  );
                })}
              </tr>
            ))}
            <tr>
              {dayColumns.map((col) => {
                // Etape-nummer INDEN i løbet, 1-baseret (kontrakt #7: col.stageIndex
                // er allerede udledt entydigt af KOLONNENS EGET løb — ingen races.find()-
                // opslag her længere, så tallet kan ikke længere tilhøre "det forkerte"
                // af flere løb der deler en kalenderdag).
                return (
                  <th key={col.key} className="border-b border-cz-border p-0" style={{ width: colWidth, minWidth: colWidth }}>
                    <button
                      type="button"
                      onClick={() => openDayColumn(col.raceId, dayDatesMap.get(col.gameDay))}
                      disabled={!onOpenRace && !onOpenDay}
                      title={dayTitle(col.raceId, col.gameDay, dayDatesMap.get(col.gameDay))}
                      className="w-full h-6 flex items-center justify-center text-3xs font-mono tabular-nums text-cz-3 enabled:hover:text-cz-accent-t enabled:hover:bg-cz-subtle"
                    >
                      {col.stageIndex}
                      {!readOnly && raceHasTrainNowLock(col.raceId) && (
                        <LockIcon size={8} className="ms-0.5 text-cz-warning" aria-label={t("selection.trainNowLock.columnLocked")} />
                      )}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {visibleRiders.map((rider) => {
                const segments = buildRiderRowSegments(dayColumns, races, draftByRace, rider.id);
                const loadDays = lens === "load" ? riderLoadDays(races, draftByRace, rider.id) : null;
                const peakDays = peakDaysByRider.get(rider.id);
                return (
                  <tr key={rider.id} className="group">
                    <td className="sticky left-0 z-sticky bg-cz-card group-hover:bg-cz-subtle border-r border-b border-cz-border px-3 py-1 text-left">
                      <span className="block text-xs font-medium text-cz-1 truncate">{riderLabel(rider)}</span>
                      {loadDays != null && (
                        <span className="block font-data text-3xs tabular-nums text-cz-3">{t("matrix.loadSuffix", { count: loadDays })}</span>
                      )}
                    </td>
                    {segments.map((seg) => {
                      if (seg.kind === "empty") {
                        // Kontrakt #7: kolonnen er entydigt ét løb (seg.raceId), intet
                        // races.find()-opslag nødvendigt længere.
                        const race = raceById.get(seg.raceId);
                        const peak = peakDays?.get(seg.day);
                        const fit = lens === "routeMatch" && race && rider.abilities ? riderSuitability(rider.abilities, race.demandVector).score : null;
                        const isDraftCell = race && dirtyIdSet.has(race.id);
                        const hasError = race && saveError?.raceId === race.id;
                        const trainedToday = race ? isTrainedToday(race.id, rider.id) : false; // #6383
                        return (
                          <td
                            key={seg.key}
                            className={`border-b p-0 ${peak ? "bg-cz-accent/10" : ""} ${
                              hasError ? "border-cz-danger outline-solid outline-1 -outline-offset-1 outline-cz-danger"
                                : isDraftCell ? "border-cz-border outline-1 -outline-offset-1 outline-dashed outline-cz-accent-t" : "border-cz-border"
                            }`}
                            style={{ width: colWidth }}
                          >
                            <button
                              type="button"
                              disabled={!race || readOnly}
                              onClick={(e) => race && openCellPopover(e, { kind: "empty", raceId: race.id, riderId: rider.id })}
                              title={[race ? cellTitle(rider, race, null) : null, trainedToday ? trainNowCopyFor(race.id).rider : null, peakTitle(peak)].filter(Boolean).join(" · ") || undefined}
                              className={`w-full h-7 flex items-center justify-center text-3xs tabular-nums ${race && !readOnly ? "hover:bg-cz-subtle cursor-pointer" : ""} ${trainedToday ? "text-cz-warning" : fit != null ? FIT_TEXT[fitTier(fit)] : "text-transparent"}`}
                              style={trainedToday ? LOCK_HATCH : undefined}
                            >
                              {trainedToday ? <LockIcon size={10} aria-hidden="true" /> : fit != null ? fit : "·"}
                            </button>
                          </td>
                        );
                      }
                      const { race, role, days } = seg;
                      const fit = lens === "routeMatch" && rider.abilities ? riderSuitability(rider.abilities, race.demandVector).score : null;
                      const restSet = new Set(race.restGameDays || []);
                      const peakHit = days.find((d) => peakDays?.has(d));
                      const peakInfo = peakHit ? peakTitle(peakDays.get(peakHit)) : null;
                      const isDraftCell = dirtyIdSet.has(race.id);
                      const hasError = saveError?.raceId === race.id;
                      const trainedToday = isTrainedToday(race.id, rider.id); // #6383
                      return (
                        <td
                          key={seg.key}
                          colSpan={seg.colSpan}
                          className={`border-b p-0 ${peakInfo ? "ring-1 ring-inset ring-cz-accent/60" : ""} ${
                            hasError ? "border-cz-danger outline-solid outline-1 -outline-offset-1 outline-cz-danger"
                              : isDraftCell ? "border-cz-border outline-1 -outline-offset-1 outline-dashed outline-cz-accent-t" : "border-cz-border"
                          }`}
                          style={{ width: colWidth * seg.colSpan }}
                        >
                          <button
                            type="button"
                            onClick={(e) => openCellPopover(e, { kind: "filled", raceId: race.id, riderId: rider.id })}
                            // #5301: den bevarede opstilling i et afmeldt løb (#4306) skal
                            // LÆSES som "gemt, men kører ikke" — ikke som en normal udtagelse.
                            // Tonet ned + afmeldt-teksten i tooltippen; klik åbner stadig
                            // popoveren, der forklarer låsen.
                            title={[
                              cellTitle(rider, race, role),
                              race.withdrawn ? withdrawnHintFor(race) : null,
                              trainedToday ? trainNowCopyFor(race.id).rider : null,
                              peakInfo,
                            ].filter(Boolean).join(" · ")}
                            className={`w-full h-7 flex cursor-pointer hover:opacity-90 ${race.withdrawn ? "opacity-40 saturate-50" : trainedToday ? "opacity-70 saturate-50" : ""}`}
                            style={trainedToday ? LOCK_HATCH : undefined}
                          >
                            {lens === "routeMatch" ? (
                              <span className={`flex-1 flex items-center justify-center gap-1 text-3xs font-semibold ${roleBadgeClass(role)}`}>
                                <span>{ROLE_LETTER[role]}</span>
                                {fit != null && <span className={`tabular-nums font-normal ${FIT_TEXT[fitTier(fit)]}`}>{fit}</span>}
                              </span>
                            ) : (
                              days.map((d, i) => (
                                <span key={d} className={`flex-1 flex items-center justify-center ${roleBadgeClass(role)} ${i === 0 ? "" : "border-l border-cz-card/40"}`}>
                                  {restSet.has(d) ? <LockIcon size={10} className="opacity-70" /> : (i === 0 ? <span className="text-3xs font-semibold">{ROLE_LETTER[role]}</span> : null)}
                                </span>
                              ))
                            )}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
          </tbody>
        </table>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 font-data text-3xs" data-testid="season-matrix-footer">
        {footerParts ? (
          footerParts === "hidden" ? null : footerParts === "none" ? (
            <span className="text-cz-success">{t("matrix.noProblems")}</span>
          ) : (
            footerParts.map((part, i) => (
              <span key={part} className="text-cz-danger">
                {i > 0 && <span className="me-1.5 text-cz-3" aria-hidden="true">·</span>}
                {part === "needSquad" ? t("planning:subtitle.needSquadSeason", { count: needSquadCount }) : t("matrix.problemsCount", { count: problems.count })}
              </span>
            ))
          )
        ) : problems.count === 0 ? (
          <span className="text-cz-success">{t("matrix.noProblems")}</span>
        ) : (
          <span className="text-cz-danger">{t("matrix.problemsCount", { count: problems.count })}</span>
        )}
      </div>

      {/* #8848: cellernes bogstaver og "+" forklaret paa fladen med fuld tekst (ogsaa paa mobil, hvor
          der ingen tooltip er). Kun de roller der staar i matrixen. */}
      {embedded && (legendRoles.length > 0 || phoneLegend) && (
        <div data-testid="season-matrix-legend" className={`${legendRoles.length ? "" : "sm:hidden "}mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-2xs text-cz-2`}>
          <span className="text-cz-3">{t("planning:seasonMatrix.legendLabel")}</span>
          {legendRoles.map((role) => (
            <span key={role} className="inline-flex items-center gap-1.5">
              <span className={`inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-cz px-1 text-3xs font-semibold ${roleBadgeClass(role)}`}>{ROLE_LETTER[role]}</span>
              {t(`tacticsOrders.roleLabel.${role}`)}
            </span>
          ))}
          {phoneLegend && (
            <span className="inline-flex items-center gap-1.5 sm:hidden">
              <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-cz border border-cz-border px-1 text-3xs text-cz-3">+</span>
              {t("planning:seasonMatrix.legendEmpty")}
            </span>
          )}
        </div>
      )}

      {popover && (() => {
        const rider = riders.find((r) => r.id === popover.riderId);
        const race = raceById.get(popover.raceId);
        if (!rider || !race) return null;
        const fixed = popover.kind === "filled";
        const currentRole = roleOf(draftByRace.get(race.id), rider.id);
        // Akse-konvertering (kontrakt #7): popoveren adresserer raceId direkte —
        // ingen "hvilket løb"-vælger/candidates-liste længere (seasonMatrix.js's
        // fil-header forklarer hvorfor en kolonne nu entydigt er ét løb).
        // Fixed celle = rytterens EGET løb — samme løb er altid lovligt
        // (rolle-skift), ingen konflikt mulig her (conflictingEntryForRace
        // udelader eksplicit `race` selv). blocked-guarden kaldes alligevel,
        // så onSelectRole altid går gennem samme kode-sti som empty-cellen.
        // Refutations-fund #4323 (27/8, spillertest-punkt 2+3): for en TOM
        // celle vises løbet LÅST med navngivet årsag i stedet for tavst at
        // kunne vælges, hvis det overlapper rytterens eksisterende udtagelse
        // et andet sted (kontrakt #6).
        const conflict = !fixed ? conflictingEntryForRace(rider.id, race, races, draftByRace) : null;
        // #7153: voluntary withdrawal is editable before lock; DNS remains read-only.
        // #6383: trænet i dag (Train now) — cellen er afgjort og viser kun årsagen, som
        // udtagelsespanelet; serveren afviser både tilføjelse og fjernelse af en låst rytter.
        const lockedReasonText = readOnly
          ? readOnlyText ?? t("seasonView.readOnlyHint")
          : race.withdrawn && (race.didNotStart || race.lineupLocked) ? withdrawnHintFor(race)
            : race.lineupLocked ? t("selection.errors.selection_race_started")
            : isTrainedToday(race.id, rider.id) ? trainNowReasonText(race.id) : null;
        return (
          <SeasonMatrixCellPopover
            anchorEl={popoverAnchor}
            onClose={closeCellPopover}
            rider={rider}
            race={race}
            fixed={fixed}
            currentRole={currentRole}
            lockedReasonText={lockedReasonText}
            conflict={conflict}
            injuredText={rider.injured ? [t("selection.errors.selection_rider_injured"), injuryNote?.(rider.id)].filter(Boolean).join(" ") : null}
            coCaptainNeedsCaptain={!draftByRace.get(race.id)?.captain_id || draftByRace.get(race.id)?.captain_id === rider.id}
            onSelectRole={(role) => {
              setRaceDraft(race.id, (d) => setRiderRole(d, rider.id, role, !!conflict || !!race.lineupLocked || !!race.didNotStart, race.rolesAllowed === true));
              closeCellPopover();
            }}
            onRemove={fixed && !race.lineupLocked && !race.didNotStart ? () => { setRaceDraft(race.id, (d) => removeRiderFromRace(d, rider.id)); closeCellPopover(); } : undefined}
          />
        );
      })()}
    </div>
  );
}

// "27 Aug"-datobånd-label, sprog-neutral kort form (samme mønster som SeasonView's fmt.range).
// #8781: med `plainLanguage` (den nye side) i spillerens sprog og uden versaler.
/** @param {string} iso @param {string | null} [plainLanguage] */
function formatBandDate(iso, plainLanguage = null) {
  const d = new Date(`${iso}T00:00:00Z`);
  if (plainLanguage) {
    return new Intl.DateTimeFormat(intlLocale(plainLanguage), { day: "numeric", month: "short", timeZone: "UTC" }).format(d).replace(/\./g, "");
  }
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(d).replace(/\./g, "").toUpperCase();
}
