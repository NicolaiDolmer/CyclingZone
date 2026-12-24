// Roadmap-hub (#5387, spor 2 #6150): /roadmap i fem faner (Plan, Beta, Vote,
// Known issues, Done). Denne fil er en tynd skal: sidehoved, faner, hentning og
// filter-tilstand. Fanerne i components/roadmap/ er rene visningskomponenter
// uden egen hentning; al afledt logik bor i lib/roadmapModel.ts.
//
// Uændrede beslutninger: spillere ser kun deres egen stemme (11/6, #1599),
// EN først og DA under. #7666 (ejer 4/11): planen står nu pr. horisont med
// datoer på ugerne, og en søgning går på tværs af alle fem faner (#6203). Admin-kontrollerne (markér
// bygget, opret-formular) er flyttet til /admin/growth?tab=roadmap (spor 3),
// så den offentlige side ikke bærer admin-kode og ikke kalder is_admin().
//
// Ruten er offentlig: udloggede kan læse alt, men ser ingen skalaer og ingen
// "Affects me too"-knapper.

import { useCallback, useEffect, useMemo, useRef, useState, Suspense } from "react";
import { Link, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import { supabase, authHeaders } from "../lib/supabase";
import { useTitlesTabCounts } from "../lib/useTitlesTabCounts.ts"; // #9447
import { TabCount } from "../components/ui/Tabs.jsx";
import { apiFetch } from "../lib/apiFetch.ts";
import { lazyWithRetry } from "../lib/lazyWithRetry.js";
import { useDocumentHead } from "../hooks/useDocumentHead.js";
import { documentLang } from "../i18n/languages.js";
import {
  ROADMAP_ITEM_COLUMNS,
  PUBLIC_ROADMAP_CATEGORY_FILTER,
  resolveRoadmapCategory,
  mergeSecondaryCategories,
  isValidScore,
  buildVotePayload,
  buildImportancePayload,
  buildDontKnowPayload,
  votesByItemId,
} from "../lib/roadmapVoting.js";
import {
  parseTab,
  partitionItems,
  planRanks,
  isRated,
  countUnrated,
  headerCounts,
  splitIssues,
  buildDoneList,
  splitRecentDone,
  latestIssueUpdates,
  patchNotesByIssue,
  searchRoadmap,
  normalizeSearch,
  roadmapRowId,
  SEARCH_MIN_CHARS,
} from "../lib/roadmapModel.ts";
import { loadPatches, PATCH_NOTES_BY_ISSUE_URL } from "../lib/patchNotes.js";
import {
  isRoadmapItemNew, latestRoadmapCreatedAt, readLastSeenRoadmap, writeLastSeenRoadmap,
} from "../lib/roadmapUnread.ts"; // #5673: gul prik ved nye punkter
import { useSeenMarkersSynced } from "../lib/seenMarkers6515.ts"; // #6515
import { PageHeader, Checkbox, Input, SearchIcon, Tabs, TabList, Tab, TabPanel } from "../components/ui";
import { buttonClass } from "../components/ui/buttonStyles.js";
import PlanTab from "../components/roadmap/PlanTab.tsx";
import BetaTab from "../components/roadmap/BetaTab.tsx";
import VoteTab from "../components/roadmap/VoteTab.tsx";
import KnownIssuesTab from "../components/roadmap/KnownIssuesTab.tsx";
import DoneTab from "../components/roadmap/DoneTab.tsx";
import { PlayerIdeasProvider, PlayerIdeasPanel, PlayerIdeasTab, PlayerIdeasTabGuard } from "../components/roadmap/PlayerIdeas.tsx";
import SearchResults from "../components/roadmap/SearchResults.tsx";

// Feedback-fladen (samme modal som sidebarens "Kontakt") til Known issues'
// tomme tilstand. Lazy: de fleste besøg åbner den aldrig.
const FeedbackModal = lazyWithRetry(() => import("../components/FeedbackModal.jsx"));

const API = import.meta.env.VITE_API_URL;
export const ONLY_UNRATED_KEY = "cz_roadmap_only_unrated";
// #7666: issue_ref kobler et færdigt punkt til sin patch note.
const ITEM_COLUMNS = `${ROADMAP_ITEM_COLUMNS}, issue_ref`;
const KNOWN_ISSUE_BASE_COLUMNS = "id, area, status, title_en, title_da, sort_order, created_at, updated_at, closed_at, issue_ref";
// confirmed_at/fixing_at kommer med #7666-migrationen. Indtil den er applied,
// fejler querien med dem, og så hentes uden (tidslinjen viser trinnet uden dato).
const KNOWN_ISSUE_COLUMNS = `${KNOWN_ISSUE_BASE_COLUMNS}, confirmed_at, fixing_at`;

/** @returns {Promise<{ data: import("../lib/roadmapModel.ts").KnownIssue[] | null }>} */
async function fetchKnownIssues() {
  /** @param {string} columns */
  const query = (columns) => supabase.from("known_issues").select(columns).eq("published", true).order("sort_order");
  const result = await query(KNOWN_ISSUE_COLUMNS);
  // Kolonnelisten er en skabelonstreng, så supabase-js kan ikke udlede rækketypen.
  return /** @type {any} */ (result.error ? await query(KNOWN_ISSUE_BASE_COLUMNS) : result);
}

function readOnlyUnrated() {
  try {
    return localStorage.getItem(ONLY_UNRATED_KEY) !== "0";
  } catch {
    return true;
  }
}

function writeOnlyUnrated(value) {
  try {
    localStorage.setItem(ONLY_UNRATED_KEY, value ? "1" : "0");
  } catch {
    /* ignore: valget huskes bare ikke */
  }
}

// #9447: bag titles_tabcounts_9447 viser kun Plan og Stem et tal (det, du mangler at bedømme).
/** @param {{ label: string, count: number, waiting?: boolean }} props */
function TabLabel({ label, count, waiting = false }) {
  const on = useTitlesTabCounts();
  if (on) return <span>{label}{waiting && count > 0 && <TabCount value={count} />}</span>;
  return (
    <span className="inline-flex items-center gap-1.5">
      {label}
      {count > 0 && <span className="font-data tabular-nums text-cz-3">{count}</span>}
    </span>
  );
}

/** @param {{ isGuest: boolean }} props */
export default function RoadmapPage({ isGuest }) {
  const { t, i18n } = useTranslation("roadmap");
  // Per-route head (#5494). Ruten ligger bag <I18nReadyGate ns="roadmap">.
  useDocumentHead({
    title: t("meta.title"),
    description: t("meta.description"),
    canonical: "https://cyclingzone.org/roadmap",
    lang: documentLang(i18n.language),
  });

  const [searchParams, setSearchParams] = useSearchParams();
  const tab = parseTab(searchParams.get("tab"));
  const linkedIdea = tab === "vote" ? searchParams.get("idea") : null;
  const setTab = (next) => setSearchParams({ tab: next }, { replace: true });
  // #6923: ?tab=ideas uden adgang til fanen (kontakt slukket, gæst) viser Plan.
  const fallbackToPlan = useCallback(() => setSearchParams({ tab: "plan" }, { replace: true }), [setSearchParams]);

  const [userId, setUserId] = useState(null);
  // #6923: Ideas-fanens tilbagefald til Plan venter, til vi ved om viewer er logget ind.
  const [authResolved, setAuthResolved] = useState(false);
  const [items, setItems] = useState(/** @type {import("../lib/roadmapModel.ts").RoadmapItem[] | null} */ (null)); // null = ikke hentet endnu (skeleton)
  const [issues, setIssues] = useState([]);
  const [updates, setUpdates] = useState([]);
  const [betaState, setBetaState] = useState(/** @type {import("../components/roadmap/BetaTab.tsx").BetaState} */ (null));
  // #5673: lastSeen SOM DEN VAR ved ankomst, fanget ÉN gang ved mount, FØR
  // hentningen nedenfor overskriver nøglen. Prikkerne bliver stående dette besøg.
  const [lastSeenBeforeVisit, setLastSeenBeforeVisit] = useState(() => readLastSeenRoadmap());
  useSeenMarkersSynced("roadmap", setLastSeenBeforeVisit); // #6515: set paa en anden enhed = ingen prik
  const [onlyUnratedPref, setOnlyUnratedPref] = useState(() => readOnlyUnrated());
  const [votes, setVotes] = useState(() => new Map());
  const [votesLoaded, setVotesLoaded] = useState(false);
  const [drafts, setDrafts] = useState({}); // item_id → { idea, importance } (Vote-fanen)
  const voteSavesInFlight = useRef(new Set());
  const [saveState, setSaveState] = useState({}); // item_id → "saving" | "saved" | "error"
  // Hold Planens svar og eksplicit åbnede søge-/linkhits synlige i dette besøg.
  // Stem-fanens kø afgør selv ud fra gemte svar, hvornår et punkt ryger ud.
  const [ratedThisVisit, setRatedThisVisit] = useState(() => new Set());
  const [reports, setReports] = useState(() => new Set());
  const [reportError, setReportError] = useState(() => new Set());
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  // ?q= åbner siden med en søgning (et link fra Discord eller Hjælp kan pege på et emne).
  const [voteSearchOpen, setVoteSearchOpen] = useState(false);
  const roadmapSearchInput = useRef(/** @type {HTMLInputElement | null} */ (null));
  const voteSearchToggle = useRef(/** @type {HTMLButtonElement | null} */ (null));
  const [query, setQuery] = useState(() => searchParams.get("q") ?? "");
  // Det hit spilleren sidst åbnede. Bliver stående, så en fold ikke lukker ved
  // næste render; revealedNonce sørger for, at der kun scrolles én gang pr. tryk.
  const [reveal, setReveal] = useState(/** @type {import("../lib/roadmapModel.ts").RoadmapReveal | null} */ (null));
  useEffect(() => {
    if (voteSearchOpen && tab === "vote") roadmapSearchInput.current?.focus();
  }, [voteSearchOpen, tab]);
  const revealedNonce = useRef(0);
  const followedIdeaLink = useRef(/** @type {string | null} */ (null));
  // #7666: patch notes pr. GitHub-issue. Hentes først når Done åbnes (filen er
  // stor og caches af CDN'en); null = ikke hentet, tomt Map = fejlede.
  // Stemmer pr. punkt (kun antal). null = ukendt, og så skjules ingen idéer.
  const [voteCounts, setVoteCounts] = useState(/** @type {Map<string, number> | null} */ (null));
  const [patchIndex, setPatchIndex] = useState(
    /** @type {Map<number, import("../lib/roadmapModel.ts").PatchNoteRef[]> | null} */ (null),
  );

  useEffect(() => {
    if (tab !== "done" || patchIndex) return;
    let cancelled = false;
    loadPatches(PATCH_NOTES_BY_ISSUE_URL)
      .then((data) => { if (!cancelled) setPatchIndex(patchNotesByIssue(data)); })
      .catch(() => { if (!cancelled) setPatchIndex(new Map()); });
    return () => {
      cancelled = true;
    };
  }, [tab, patchIndex]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      // Fejl på known_issues behandles som tom liste, så en manglende tabel
      // aldrig vælter Plan/Vote.
      const [{ data: itemData }, { data: issueData }, { data: updateData }, { data: auth }, { data: extraData }] = await Promise.all([
        supabase.from("roadmap_items").select(ITEM_COLUMNS)
          .eq("approved", true).or(PUBLIC_ROADMAP_CATEGORY_FILTER).in("status", ["active", "planned", "in_progress", "shipped"]).order("sort_order"),
        fetchKnownIssues(),
        supabase.from("known_issue_updates")
          .select("id, issue_id, body_en, body_da, created_at").order("created_at", { ascending: false }),
        supabase.auth.getUser(),
        // Egen forespørgsel: svigter den, vises punkterne blot uden ekstra kategorier.
        // pagination-safe: kun punkter med ekstra kategorier, en lille del af tabellen.
        /** @type {any} */ (supabase).from("roadmap_items").select("id, secondary_categories").eq("approved", true).neq("secondary_categories", "{}"),
      ]);
      if (cancelled) return;
      // The generated schema predates the existing roadmap_items.category column.
      const fetchedItems = /** @type {import("../lib/roadmapModel.ts").RoadmapItem[]} */ (/** @type {unknown} */ (itemData ?? []));
      const publicItems = mergeSecondaryCategories(fetchedItems, /** @type {any[] | null} */ (/** @type {unknown} */ (extraData)))
        .filter((item) => resolveRoadmapCategory(item) !== "growth");
      const all = [...publicItems, ...(issueData ?? [])];
      setItems(publicItems);
      setIssues(issueData ?? []);
      setUpdates(updateData ?? []);
      // #5673: besøg nulstiller nav-prikken (Layout.jsx genberegner den).
      writeLastSeenRoadmap(latestRoadmapCreatedAt(all));
      // Ikke awaited: egne stemmer skal ikke vente på tallene. Funktionen er nyere
      // end de genererede databasetyper.
      /** @type {any} */ (supabase).rpc("roadmap_vote_counts").then(({ data: countData, error: countError }) => {
        if (cancelled || countError || !Array.isArray(countData)) return;
        setVoteCounts(new Map(countData.map((row) => [row.item_id, Number(row.votes)])));
      });
      const uid = auth?.user?.id ?? null;
      setUserId(uid);
      setAuthResolved(true);

      // Privacy (#1599): hent KUN egne stemmer og egne reports. Anonyme har ingen.
      // .eq filtrerer i querien; votesByItemId(uid) er forsvars-lag 2 mod
      // en evt. admin-RLS-undtagelse der returnerer andres rows.
      if (!uid) return;
      const [{ data: voteData }, { data: reportData }] = await Promise.all([
        supabase.from("roadmap_votes").select("item_id, idea_score, importance_score, user_id").eq("user_id", uid),
        supabase.from("known_issue_reports").select("issue_id, user_id").eq("user_id", uid),
      ]);
      if (cancelled) return;
      const byItem = votesByItemId(voteData, uid);
      setVotes(byItem);
      setDrafts(Object.fromEntries(
        [...byItem].map(([itemId, vote]) => [itemId, { idea: vote.idea_score, importance: vote.importance_score }]),
      ));
      setVotesLoaded(true);
      setReports(new Set((reportData ?? []).filter((r) => r.user_id === uid).map((r) => r.issue_id)));
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Beta-fanens knap (#5259): samme udledning som Indstillinger. Fejler kaldet,
  // står knappen "Join the beta", og ansøgningen viser den rigtige tilstand.
  useEffect(() => {
    if (!userId || !API) return;
    let cancelled = false;
    (async () => {
      try {
        const headers = await authHeaders({ json: false });
        if (!headers) return;
        const res = await apiFetch(`${API}/api/me/beta-access`, { headers }, { source: "roadmap-beta-access" });
        const betaAccess = /** @type {{ state?: import("../components/roadmap/BetaTab.tsx").BetaState } | null} */ (res.data);
        if (!cancelled && res.ok && betaAccess?.state) setBetaState(betaAccess.state);
      } catch {
        /* best-effort */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [userId]);

  const loading = items === null;
  const canVote = !!userId;
  const showVoteCounts = canVote && votesLoaded;
  const votingLoading = loading || (canVote && !votesLoaded);
  const onlyUnrated = canVote && onlyUnratedPref;

  const parts = useMemo(() => partitionItems(items), [items]);
  const issueParts = useMemo(() => splitIssues(issues), [issues]);
  const updatesByIssue = useMemo(() => latestIssueUpdates(updates), [updates]);
  const doneEntries = useMemo(() => buildDoneList(parts.shipped, issues, Infinity), [parts.shipped, issues]);
  const recentDoneCount = useMemo(() => splitRecentDone(doneEntries).recent.length, [doneEntries]);
  const counts = countUnrated(items ?? [], votes);
  const ideaCounts = countUnrated(parts.ideas, votes);
  const shownCounts = headerCounts(items ?? [], parts.ideas, votes, tab);
  const rankById = useMemo(() => planRanks(parts.planGroups), [parts.planGroups]);
  const searching = normalizeSearch(query).length >= SEARCH_MIN_CHARS;
  const hits = useMemo(
    () => (searching ? searchRoadmap(query, items, issues) : []),
    [searching, query, items, issues],
  );

  const visible = (list) => (onlyUnrated
    ? list.filter((it) => ratedThisVisit.has(it.id) || !isRated(it, votes.get(it.id)))
    : list);
  // Filteret rammer kun planlagte punkter; det der er i gang, har ingen skala.
  const planGroups = parts.planGroups
    .map((g) => ({ ...g, items: g.items.filter((it) => it.status !== "planned" || visible([it]).length > 0) }))
    .filter((g) => g.items.length > 0);
  const decidedTotal = parts.planGroups.reduce((n, g) => n + g.items.length, 0);
  const plannedTotal = parts.planGroups.reduce((n, g) => n + g.items.filter((it) => it.status === "planned").length, 0);

  // Et hit skal kunne findes på fanen: et punkt spilleren allerede har bedømt,
  // holdes synligt trods "kun ubedømte" (samme greb som et punkt bedømt i dette besøg).
  // Fanen får id'et og monteres på ny (se revealKey), så dens områdefilter står
  // på "alle", den rigtige fold er åben, og Done viser langt nok ned.
  function openFromSearch(hit) {
    if (hit.where === "planned" || hit.where === "idea") markRated(hit.id);
    setReveal((prev) => ({ id: hit.id, tab: hit.tab, nonce: (prev?.nonce ?? 0) + 1 }));
    setQuery("");
    setVoteSearchOpen(false);
    setTab(hit.tab);
  }

  useEffect(() => {
    if (!linkedIdea) { followedIdeaLink.current = null; return; }
    if (followedIdeaLink.current === linkedIdea || !parts.ideas.some((item) => item.id === linkedIdea)) return;
    followedIdeaLink.current = linkedIdea;
    setRatedThisVisit((prev) => new Set(prev).add(linkedIdea));
    setReveal((prev) => ({ id: linkedIdea, tab: "vote", nonce: (prev?.nonce ?? 0) + 1 }));
  }, [linkedIdea, parts.ideas]);

  const revealId = (panel) => (reveal && reveal.tab === panel ? reveal.id : null);
  const revealKey = (panel) => (reveal && reveal.tab === panel ? reveal.nonce : panel);

  // Fanen skifter via routeren og kan lande en render senere end reveal, så
  // effekten venter, til hit'ets fane er den aktive.
  useEffect(() => {
    if (!reveal || reveal.tab !== tab || reveal.nonce === revealedNonce.current) return;
    if (votingLoading && (tab === "plan" || tab === "vote")) return;
    revealedNonce.current = reveal.nonce;
    document.getElementById(roadmapRowId(reveal.id))?.scrollIntoView({ block: "center" });
  }, [reveal, tab, votingLoading]);

  const isNew = (item) => isRoadmapItemNew(item.created_at, lastSeenBeforeVisit);

  function setOnlyUnrated(value) {
    setOnlyUnratedPref(value);
    setRatedThisVisit(new Set());
    writeOnlyUnrated(value);
  }

  function markRated(itemId) {
    setRatedThisVisit((prev) => (prev.has(itemId) ? prev : new Set(prev).add(itemId)));
  }

  // Plan og Stem: gem først, når begge akser er valgt (#954, ejer 30/11).
  async function handleScore(item, axis, value) {
    if (voteSavesInFlight.current.has(item.id)) return;
    const draft = { idea: null, importance: null, ...(drafts[item.id] ?? {}), [axis]: value };
    setDrafts((prev) => ({ ...prev, [item.id]: draft }));
    markRated(item.id);
    if (!userId) return;
    // En gammel plan-stemme har kun "vigtig for dig". Rettes den, gemmes den
    // alene, så svaret ikke forsvinder, fordi "God idé?" endnu er tom.
    const importanceOnly = axis === "importance" && !isValidScore(draft.idea)
      && isValidScore(votes.get(item.id)?.importance_score);
    if (!importanceOnly && (!isValidScore(draft.idea) || !isValidScore(draft.importance))) return;
    voteSavesInFlight.current.add(item.id);
    try {
      if (importanceOnly) {
        setSaveState((prev) => ({ ...prev, [item.id]: "saving" }));
        const { error: onlyError } = await supabase.from("roadmap_votes")
          .upsert(buildImportancePayload({ itemId: item.id, userId, importanceScore: value }), { onConflict: "user_id,item_id" });
        if (!onlyError) {
          setVotes((prev) => new Map(prev).set(item.id, { item_id: item.id, idea_score: null, importance_score: value }));
        }
        setSaveState((prev) => ({ ...prev, [item.id]: onlyError ? "error" : "saved" }));
        return;
      }

      setSaveState((prev) => ({ ...prev, [item.id]: "saving" }));
      const { error } = await supabase.from("roadmap_votes").upsert(
        buildVotePayload({ itemId: item.id, userId, ideaScore: draft.idea, importanceScore: draft.importance }),
        { onConflict: "user_id,item_id" }
      );
      if (!error) {
        setVotes((prev) => new Map(prev).set(item.id, { item_id: item.id, idea_score: draft.idea, importance_score: draft.importance }));
      }
      setSaveState((prev) => ({ ...prev, [item.id]: error ? "error" : "saved" }));
    } catch {
      setSaveState((prev) => ({ ...prev, [item.id]: "error" }));
    } finally {
      voteSavesInFlight.current.delete(item.id);
    }
  }

  // #7788: Ved ikke gælder hele punktet og gemmes straks, på begge faner.
  async function markDontKnow(item) {
    if (!userId || voteSavesInFlight.current.has(item.id)) return;
    voteSavesInFlight.current.add(item.id);
    try {
      markRated(item.id);
      setSaveState((prev) => ({ ...prev, [item.id]: "saving" }));
      const { error } = await supabase.from("roadmap_votes")
        .upsert(buildDontKnowPayload({ itemId: item.id, userId, now: new Date() }), { onConflict: "user_id,item_id" });
      if (!error) {
        setVotes((prev) => new Map(prev).set(item.id, { item_id: item.id, idea_score: null, importance_score: null }));
        setDrafts((prev) => ({ ...prev, [item.id]: { idea: null, importance: null } }));
      }
      setSaveState((prev) => ({ ...prev, [item.id]: error ? "error" : "saved" }));
    } catch {
      setSaveState((prev) => ({ ...prev, [item.id]: "error" }));
    } finally {
      voteSavesInFlight.current.delete(item.id);
    }
  }

  // Known issues: "Affects me too" / "I see this too". Et nyt tryk fortryder.
  async function toggleReport(issue) {
    if (!userId) return;
    const has = reports.has(issue.id);
    const flip = (set, add) => {
      const next = new Set(set);
      if (add) next.add(issue.id); else next.delete(issue.id);
      return next;
    };
    setReports((prev) => flip(prev, !has));
    setReportError((prev) => flip(prev, false));
    const q = supabase.from("known_issue_reports");
    const { error } = has
      ? await q.delete().eq("issue_id", issue.id).eq("user_id", userId)
      : await q.insert({ issue_id: issue.id, user_id: userId });
    if (error) {
      setReports((prev) => flip(prev, has));
      setReportError((prev) => flip(prev, true));
    }
  }

  const voteCountControls = showVoteCounts ? (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <Checkbox
        id="roadmap-only-unrated"
        label={t("filter.onlyUnrated")}
        checked={onlyUnratedPref}
        onChange={(e) => setOnlyUnrated(e.target.checked)}
      />
      <span className="font-data tabular-nums text-xs text-cz-3">
        {t("filter.rated", { rated: shownCounts.rated, total: shownCounts.total })}
      </span>
    </div>
  ) : null;

  const issuesEmptyAction = canVote ? (
    <button type="button" onClick={() => setFeedbackOpen(true)} className={buttonClass({ variant: "secondary", size: "sm" })}>
      {t("empty.issues.action")}
    </button>
  ) : (
    <Link to="/login" className={buttonClass({ variant: "secondary", size: "sm" })}>{t("empty.issues.loginAction")}</Link>
  );

  return (
    <PlayerIdeasProvider userId={userId} authResolved={authResolved || isGuest}>
    <div className="max-w-4xl mx-auto">
      <PageHeader
        title={t("page.title")}
        className={tab === "vote" ? "max-sm:mb-2 max-sm:gap-1" : undefined}
        subtitle={t("page.subtitle")}
        actions={import.meta.env.DEV && import.meta.env.VITE_LOCAL_ROADMAP_CONTRIBUTIONS === "1" ? (
          <div className="flex flex-wrap items-center gap-x-4">
            <Link to="/roadmap/contributions" className="inline-flex min-h-11 items-center font-medium text-sm text-cz-accent-t underline">
              {t("contributions.title")}
            </Link>
            {voteCountControls}
          </div>
        ) : voteCountControls}
      />

      <PlayerIdeasTabGuard tab={tab} onFallback={fallbackToPlan} />

      {!canVote && (isGuest || !loading) && (
        <p className={`mb-4 text-cz-2 text-sm${loading ? " invisible" : ""}`}>
          {t("loginToVote.text")}{" "}
          <Link to="/login" className="font-medium text-cz-accent-t hover:underline">{t("loginToVote.link")}</Link>
        </p>
      )}

      {/* #6203: én søgning på tværs af fanerne, som på Patch notes. Fanerne
          står skjult (ikke afmonteret) mens der søges, så deres tilstand bevares. */}
      <div id="roadmap-search" className={tab === "vote" ? `mb-2 sm:mb-4 ${!voteSearchOpen && !query ? "max-sm:hidden" : ""}` : "mb-4"}>
        <Input
          ref={roadmapSearchInput}
          type="search"
          size="sm"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label={t("search.ariaLabel")}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || tab !== "vote" || !voteSearchOpen) return;
            setQuery("");
            setVoteSearchOpen(false);
            requestAnimationFrame(() => voteSearchToggle.current?.focus());
          }}
          placeholder={t("search.placeholder")}
          className="w-full sm:max-w-sm"
        />
      </div>

      {searching && (
        <SearchResults query={query} hits={hits} onOpen={openFromSearch} onClear={() => setQuery("")} />
      )}

      <div className={searching ? "hidden" : undefined}>
      <Tabs value={tab} onChange={setTab}>
        <div className="relative min-w-0">
          <div className={tab === "vote" ? "max-sm:pe-12" : undefined}>
            <TabList label={t("tabs.label")} className={tab === "vote" ? "mb-1 sm:mb-4" : "mb-4"}>
              <Tab value="plan"><TabLabel label={t("tabs.plan")} count={showVoteCounts ? counts.plan : 0} waiting /></Tab>
              <Tab value="beta"><TabLabel label={t("tabs.beta")} count={parts.inBeta.length} /></Tab>
              <Tab value="vote"><TabLabel label={t("tabs.vote")} count={showVoteCounts ? counts.vote : 0} waiting /></Tab>
              <PlayerIdeasTab label={t("tabs.ideas")} />
              <Tab value="issues"><TabLabel label={t("tabs.issues")} count={issueParts.confirmed.length} /></Tab>
              <Tab value="done"><TabLabel label={t("tabs.done")} count={recentDoneCount} /></Tab>
            </TabList>
          </div>
          {tab === "vote" && (
            <button type="button" ref={voteSearchToggle} aria-label={t("search.ariaLabel")} aria-expanded={voteSearchOpen || !!query} aria-controls="roadmap-search" onClick={() => setVoteSearchOpen((open) => !open)} className="absolute inset-y-0 end-0 flex min-h-[44px] w-11 items-center justify-center rounded-cz text-cz-2 sm:hidden">
              <SearchIcon size={18} aria-hidden="true" />
            </button>
          )}
        </div>

        <TabPanel value="plan">
          <PlanTab
            key={revealKey("plan")}
            revealId={revealId("plan")}
            loading={votingLoading}
            groups={planGroups}
            decidedTotal={decidedTotal}
            plannedTotal={plannedTotal}
            rankById={rankById}
            onlyUnrated={onlyUnrated}
            votes={votes}
            saveState={saveState}
            canVote={canVote}
            isNew={isNew}
            drafts={drafts}
            onScore={handleScore}
            onDontKnow={markDontKnow}
            onShowAll={() => setOnlyUnrated(false)}
            onGoVote={() => setTab("vote")}
          />
        </TabPanel>
        <TabPanel value="beta">
          <BetaTab
            loading={loading}
            inBeta={parts.inBeta}
            comingToBeta={parts.comingToBeta}
            betaState={betaState}
            isLoggedIn={canVote}
            isNew={isNew}
            onGoPlan={() => setTab("plan")}
          />
        </TabPanel>
        <TabPanel value="vote">
          <VoteTab
            key={revealKey("vote")}
            voteCounts={voteCounts}
            revealId={revealId("vote")}
            loading={votingLoading}
            ideas={parts.ideas}
            ideasTotal={ideaCounts.total}
            unrated={ideaCounts.vote}
            onlyUnrated={onlyUnrated}
            drafts={drafts}
            votes={votes}
            saveState={saveState}
            canVote={canVote}
            isNew={isNew}
            onScore={handleScore}
            onDontKnow={markDontKnow}
            onShowAll={() => setOnlyUnrated(false)}
          />
        </TabPanel>
        <TabPanel value="ideas">
          <PlayerIdeasPanel items={items ?? []} openMine={searchParams.get("myIdeas") === "1"} />
        </TabPanel>
        <TabPanel value="issues">
          <KnownIssuesTab
            key={revealKey("issues")}
            revealId={revealId("issues")}
            loading={loading}
            confirmed={issueParts.confirmed}
            checking={issueParts.checking}
            recentlyFixed={issueParts.recentlyFixed}
            recentlyDismissed={issueParts.recentlyDismissed}
            updatesByIssue={updatesByIssue}
            reports={reports}
            reportError={reportError}
            canReport={canVote}
            onToggleReport={toggleReport}
            emptyAction={issuesEmptyAction}
          />
        </TabPanel>
        <TabPanel value="done">
          <DoneTab
            key={revealKey("done")}
            revealId={revealId("done")}
            loading={loading}
            entries={doneEntries}
            patchIndex={patchIndex}
            onGoPlan={() => setTab("plan")}
            votes={votes}
          />
        </TabPanel>
      </Tabs>
      </div>

      {feedbackOpen && (
        <Suspense fallback={null}>
          <FeedbackModal open={feedbackOpen} onClose={() => setFeedbackOpen(false)} />
        </Suspense>
      )}
    </div>
    </PlayerIdeasProvider>
  );
}
