import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { supabase } from "../lib/supabase";
import { Link, useParams, useSearchParams } from "react-router";
import RiderLink from "../components/RiderLink";
import TeamLink from "../components/TeamLink";
import { Flag } from "../components/Flag";
import { formatNumber } from "../lib/intl";
import { getCountryName } from "../lib/countryUtils";
import { raceHasYouthClassification } from "../lib/youthClassification.ts";
import { groupLetter } from "../lib/youthRankingsClient.ts";
import { divisionLabel } from "../lib/divisionLabel.ts";
import {
  FlagIcon, ChevronRightIcon, ChevronLeftIcon, Button,
  PageHeader, Section, SectionStack, SectionHeader, Segmented,
  EmptyState, ErrorState, SkeletonLines, JerseyDot,
} from "../components/ui";
import RaceLevelBadge from "../components/race/RaceLevelBadge.tsx"; // #8853
import {
  normalizeSummary, editionRows, editionHasResults, awardedJerseys, raceRecords, riderKey, riderIdFromKey, stageRows, lastStageByRace, normalizeTabs, EMPTY_TABS, divisionsByRace,
} from "../lib/raceHistorySummary.ts";

// #6514 trin 2 (ejerens valg 8/12: B + A's tabel). Løbssiden læser ét
// RPC-svar (race_history_summary, ~10 KB) i stedet for alle race_results for
// løbet (Giro della Penisola: 86.903 rækker, ~40 MB). Rekordlinje og
// palmarès-matrix fra B, vindere pr. sæson fra A, "mest succesfulde" med
// rettede tal (kun etaper tæller som etape-top-3, kun kørte udgaver).

const JERSEY_COLOR = {
  gc: "rgb(var(--jersey-leader-bg))",
  points: "rgb(var(--jersey-points-bg))",
  mountain: "rgb(var(--jersey-mountain-bg))",
  young: "rgb(var(--jersey-young-bg))",
};

/** Rytternavn med flag og profil-link. Sæson 1-2 mangler ofte rider_id: så kun navnet. */
function RiderName({ f, hoverKey, onHover, className = "" }) {
  if (!f) return <span className="text-cz-3">–</span>;
  const key = riderKey(f);
  const lit = hoverKey === key;
  return (
    <span
      data-rider-key={key}
      onMouseEnter={() => onHover(key)}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onHover(key)}
      onBlur={() => onHover(null)}
      className={`inline-flex min-w-0 items-center gap-1 rounded-cz-sm ${lit ? "bg-cz-accent/10 text-cz-accent-t" : ""} ${className}`}
    >
      {f.nat && <Flag code={f.nat} title={undefined} />}
      {f.riderId ? (
        <RiderLink id={f.riderId} className="truncate hover:text-cz-accent-t transition-colors">{f.name}</RiderLink>
      ) : (
        <span className="truncate">{f.name}</span>
      )}
    </span>
  );
}

/**
 * Vandret scroll til brede tabeller på mobil. Scrollbaren er tynd og altid
 * synlig, og en linje under tabellen viser på mobil, at der er flere
 * kolonner, indtil man har scrollet til enden. Navnekolonnen er sticky i selve tabellen.
 */
function ScrollX({ children, hint }) {
  const ref = useRef(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const update = () => setMore(el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(update) : null;
    ro?.observe(el);
    return () => { el.removeEventListener("scroll", update); ro?.disconnect(); };
  }, []);
  return (
    <div>
      <div
        ref={ref}
        data-scroll-x
        className="overflow-x-auto pb-1.5 [scrollbar-color:var(--border-strong)_transparent] [scrollbar-width:thin] [&::-webkit-scrollbar]:h-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-cz-border-strong"
      >
        {children}
      </div>
      {more && (
        <p data-scroll-hint className="mt-1 flex items-center justify-end gap-0.5 text-xs text-cz-3 md:hidden">
          {hint}<ChevronRightIcon size={12} aria-hidden="true" />
        </p>
      )}
    </div>
  );
}

function RecordCell({ label, value, children }) {
  return (
    <div className="min-w-0 border-cz-border py-3 sm:px-4 sm:first:ps-0 sm:[&:not(:first-child)]:border-s">
      <div className="text-2xs uppercase tracking-[.04em] text-cz-3">{label}</div>
      <div className="mt-1 font-data text-[20px] font-semibold tabular-nums text-cz-1">{value}</div>
      <div className="mt-0.5 text-[12.5px] text-cz-2">{children}</div>
    </div>
  );
}

function holderLine(holders, t, manyKey = "history.records.shared") {
  if (holders.length > 3) return t(manyKey, { count: holders.length });
  // Ét navn pr. linje, så navn nummer to aldrig klippes i en smal boks.
  return holders.map((h) => (
    <span key={h.key} className="block [overflow-wrap:anywhere]">
      {h.nat && <Flag code={h.nat} className="me-1" title={undefined} />}
      {h.name}
    </span>
  ));
}

export default function RaceHistoryPage() {
  const { t, i18n } = useTranslation("races");
  const { raceSlug } = useParams();
  const raceName = decodeURIComponent(raceSlug);
  // #6514: Løbshistorikken linker med ?type= og ?pool=, så samme navn i to
  // løbstyper eller divisioner ikke blandes. Uden param (ældre links): alle.
  const [searchParams] = useSearchParams();
  const raceTypeFilter = searchParams.get("type");
  const poolFilter = searchParams.get("pool");
  const poolId = poolFilter && Number.isFinite(Number(poolFilter)) ? Number(poolFilter) : null;

  const [meta, setMeta] = useState(null);
  const [summary, setSummary] = useState(() => normalizeSummary(null));
  const [divisions, setDivisions] = useState(() => divisionsByRace([]));
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [view, setView] = useState("palmares");
  const [hoverKey, setHoverKey] = useState(null);
  // Fanerne Hold og Etapevindere har egen RPC (race_history_tabs), der først
  // hentes, når en fane åbnes, og caches pr. løb/type/division, så skift frem
  // og tilbage ikke henter igen. Fejl caches ikke (Prøv igen henter på ny).
  const tabsKey = `${raceName}|${raceTypeFilter ?? ""}|${poolId ?? ""}`;
  const tabsCache = useRef(new Map());
  // Bladringen på telefon hører til ét løb og én division: skifter de, starter
  // den forfra på den nyeste udgave.
  const [stageStep, setStageStep] = useState({ key: tabsKey, idx: 0 });
  const stageSeasonIdx = stageStep.key === tabsKey ? stageStep.idx : 0;
  const loadSeq = useRef(0);
  const [tabsState, setTabsState] = useState(/** @type {{ key: string | null, status: string, data: typeof EMPTY_TABS }} */ ({ key: null, status: "idle", data: EMPTY_TABS }));

  const loadAll = useCallback(async () => {
    // Kun svaret på den nyeste forespørgsel må vises: et langsomt svar for det
    // forrige løb må ikke stå under det nye løbs navn.
    loadSeq.current += 1;
    const seq = loadSeq.current;
    const stale = () => loadSeq.current !== seq;
    setLoading(true);
    setLoadError(false);
    try {
      // Budget (#6514): højst 2 requests. Metadata for overskriften (nyeste
      // udgave) og selve historikken fra RPC'en, parallelt. Uden valgt division
      // henter den samme forespørgsel alle udgaver med deres division (højst 36
      // rækker i prod 16/12), så ens sæsoner kan skelnes uden et ekstra kald.
      let metaQuery = supabase
        .from("races")
        .select("id, race_type, stages, squad, division:league_division_id(tier, pool_index, label)")
        .ilike("name", raceName);
      if (raceTypeFilter) metaQuery = metaQuery.eq("race_type", raceTypeFilter);
      if (poolId != null) metaQuery = metaQuery.eq("league_division_id", poolId);
      const [metaRes, sumRes] = await Promise.all([
        // edition_year er ens for alle udgaver i prod (2026), så created_at
        // afgør, hvilken udgave der er nyest (ellers vises fx 21 etaper, hvor
        // den nyeste udgave kun havde 17).
        metaQuery
          .order("edition_year", { ascending: false, nullsFirst: false })
          .order("created_at", { ascending: false })
          .limit(poolId != null ? 1 : 1000),
        supabase.rpc("race_history_summary", { p_name: raceName, p_race_type: raceTypeFilter, p_pool: poolId }),
      ]);
      if (stale()) return;
      if (metaRes.error || sumRes.error) { setLoadError(true); return; }
      setDivisions(divisionsByRace(poolId != null ? [] : metaRes.data ?? []));
      setMeta(metaRes.data?.[0] ?? null);
      setSummary(normalizeSummary(sumRes.data));
    } catch (e) {
      console.error("Race history load failed:", e);
      if (!stale()) setLoadError(true);
    } finally {
      if (!stale()) setLoading(false);
    }
  }, [raceName, raceTypeFilter, poolId]);

  useEffect(() => { loadAll(); }, [loadAll]);

  const loadTabs = useCallback(async () => {
    const cached = tabsCache.current.get(tabsKey);
    if (cached) { setTabsState({ key: tabsKey, status: "ready", data: cached }); return; }
    setTabsState({ key: tabsKey, status: "loading", data: EMPTY_TABS });
    try {
      const res = await supabase.rpc(/** @type {any} */ ("race_history_tabs"), { p_name: raceName, p_race_type: raceTypeFilter, p_pool: poolId });
      if (res.error) throw res.error;
      const data = normalizeTabs(res.data);
      tabsCache.current.set(tabsKey, data);
      setTabsState((cur) => (cur.key === tabsKey ? { key: tabsKey, status: "ready", data } : cur));
    } catch (e) {
      console.error("Race history tabs load failed:", e);
      setTabsState((cur) => (cur.key === tabsKey ? { key: tabsKey, status: "error", data: EMPTY_TABS } : cur));
    }
  }, [tabsKey, raceName, raceTypeFilter, poolId]);

  const tabOpen = view === "teams" || view === "stages";
  const tabs = tabsState.key === tabsKey ? tabsState : { key: tabsKey, status: "idle", data: EMPTY_TABS };
  useEffect(() => {
    if (tabOpen && tabs.status === "idle") loadTabs();
  }, [tabOpen, tabs.status, loadTabs]);

  const rows = useMemo(() => editionRows(summary, divisions), [summary, divisions]);
  // #7031: ingen ungdomstrøje i U23-/juniorløb (RPC'en filtrerer også).
  const jerseys = useMemo(
    () => awardedJerseys(rows).filter((type) => type !== "young" || raceHasYouthClassification(meta?.squad)),
    [rows, meta],
  );
  const records = useMemo(() => raceRecords(summary, rows), [summary, rows]);
  const hasRecords = Object.values(records).some(Boolean);
  const noResults = <span className="font-normal text-cz-3">{t("history.noResults")}</span>;
  const isStageRace = (meta?.race_type ?? raceTypeFilter) === "stage_race";
  const riders = summary.riders;
  const pointRiders = useMemo(
    () => [...riders].filter((r) => r.points > 0).sort((a, b) => b.points - a.points).slice(0, 10),
    [riders],
  );
  const maxPoints = pointRiders[0]?.points || 1;
  // Trin 3: fanerne Hold og Etapevindere. Mobil har ingen matrix, så
  // "palmares" vises som vindere pr. sæson der.
  const stages = useMemo(() => stageRows(tabs.data), [tabs.data]);
  // Mobil viser én sæson ad gangen: kun den udgaves kørte etaper (matrixen på
  // desktop viser "–" for kortere udgaver, som i wireframet).
  const lastStage = useMemo(() => lastStageByRace(tabs.data), [tabs.data]);
  const teams = tabs.data.teams;
  const showStages = isStageRace;
  const mobileView = view === "palmares" ? "table" : view;
  const viewTitle = (v) => ({
    palmares: t("history.palmares"),
    table: t("history.winnersBySeason"),
    teams: t("history.teams"),
    stages: t("history.stageWinners"),
  })[v];
  const viewOptions = [
    { value: "palmares", label: t("history.palmares") },
    { value: "table", label: t("history.winnersBySeason") },
    { value: "teams", label: t("history.teams") },
    ...(showStages ? [{ value: "stages", label: t("history.stageWinners") }] : []),
  ];
  const mobileOptions = [
    { value: "table", label: t("history.winnersShort") },
    ...viewOptions.slice(2),
  ];
  const stageSeason = rows[Math.min(stageSeasonIdx, Math.max(rows.length - 1, 0))];

  // Samme divisionsnavn som i løbshistorikkens divisionsvælger; ungdomsgrupper
  // hedder "Gruppe A" som på ungdomssiderne.
  const divisionName = (d) => {
    const letter = d.youth ? groupLetter(d.poolIndex) : null;
    return letter ? t("history.group", { letter }) : divisionLabel(d.label);
  };
  const stepStage = (delta) => setStageStep({ key: tabsKey, idx: Math.min(Math.max(stageSeasonIdx + delta, 0), rows.length - 1) });
  const jerseyLabel = (type) => t(`history.jersey.${type}`);
  const podiumLabel = (i) => t(`history.podium.${i}`);
  const finalLink = (raceId, children) => (
    <Link to={`/races/${raceId}`} className="group inline-flex items-center gap-0.5 hover:text-cz-accent-t transition-colors">
      {children}
      <ChevronRightIcon size={12} aria-hidden="true" className="text-cz-3 group-hover:text-cz-accent-t" />
    </Link>
  );
  // Uden valgt division har samme sæson flere udgaver: vis divisionen under sæsonen.
  const editionLink = (r) => finalLink(r.raceId, (
    <span>
      {t("history.season", { number: r.season })}
      {r.division && divisionName(r.division) && <>{" "}<span data-edition-division className="block text-2xs font-normal normal-case tracking-normal text-cz-3">{divisionName(r.division)}</span></>}
    </span>
  ));

  return (
    <div className="max-w-5xl mx-auto">
      <Link to="/resultater?tab=archive" className="mb-4 inline-flex items-center gap-0.5 text-xs text-cz-accent-t hover:underline">
        <ChevronLeftIcon size={13} aria-hidden="true" />
        {t("history.backToLibrary")}
      </Link>

      <PageHeader
        title={raceName}
        subtitle={meta ? (
          <>
            <RaceLevelBadge squad={meta.squad} className="me-2" />{/* #8853 */}
            {meta.race_type === "stage_race"
              ? t("raceType.stageRaceWithStages", { count: meta.stages })
              : t("raceType.oneDay")}
            {" · "}{t("history.editionsCount", { count: rows.length })}
          </>
        ) : undefined}
      />

      {loading ? (
        <Section><SkeletonLines lines={6} /></Section>
      ) : loadError ? (
        <Section>
          <ErrorState
            description={t("history.loadError.message")}
            action={<Button size="sm" variant="secondary" onClick={loadAll}>{t("history.loadError.retry")}</Button>}
          />
        </Section>
      ) : rows.length === 0 ? (
        <EmptyState icon={<FlagIcon size={26} aria-hidden="true" />} title={t("empty.noHistory", { name: raceName })} />
      ) : (
        <SectionStack>
          {/* Rekordlinje (wireframe B) */}
          {hasRecords && <Section data-testid="race-history-records">
            <div className="grid grid-cols-2 gap-x-4 sm:grid-cols-4 sm:gap-x-0">
              {records.mostWins && (
                <RecordCell label={t("history.records.mostWins")} value={formatNumber(records.mostWins.count)}>
                  {holderLine(records.mostWins.holders, t)}
                </RecordCell>
              )}
              {isStageRace && records.mostStageWins && (
                <RecordCell label={t("history.records.mostStageWins")} value={formatNumber(records.mostStageWins.count)}>
                  {holderLine(records.mostStageWins.holders, t)}
                </RecordCell>
              )}
              {records.overallAndYouth && (
                <RecordCell label={t("history.records.overallAndYouth")} value={t("history.records.times", { count: records.overallAndYouth.count })}>
                  {holderLine(records.overallAndYouth.holders, t, "history.records.riders")}
                </RecordCell>
              )}
              {records.strongestNation && (
                <RecordCell
                  label={t("history.records.strongestNation")}
                  value={<><Flag code={records.strongestNation.nat} className="me-1.5" title={undefined} />{getCountryName(records.strongestNation.nat, i18n.language)}</>}
                >
                  {t("history.records.nationLine", { podiums: records.strongestNation.podiums, jerseys: records.strongestNation.jerseys })}
                  {/* Ryttere uden id (sæson 1-2) har ingen nationalitet: sig, hvad tallet bygger på. */}
                  {records.strongestNation.knownPodiums < records.strongestNation.totalPodiums && (
                    <span className="block text-cz-3">
                      {t("history.records.nationBasis", { known: records.strongestNation.knownPodiums, total: records.strongestNation.totalPodiums })}
                    </span>
                  )}
                </RecordCell>
              )}
            </div>
          </Section>}

          {/* Palmarès (B), vindere pr. sæson (A), hold og etapevindere (trin 3) */}
          <Section data-testid="race-history-views">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <SectionHeader
                className="mb-0"
                title={(
                  <>
                    {/* Mobil har ingen matrix; desktop følger kontrollen. */}
                    <span className="md:hidden">{viewTitle(mobileView)}</span>
                    <span className="hidden md:inline">{viewTitle(view)}</span>
                  </>
                )}
              />
              <div className="hidden md:block" data-testid="race-history-view-desktop">
                <Segmented label={t("history.viewLabel")} value={view} onChange={setView} options={viewOptions} />
              </div>
              {mobileOptions.length > 1 && (
                <div className="w-full md:hidden" data-testid="race-history-view-mobile">
                  <Segmented label={t("history.viewLabel")} value={mobileView} onChange={setView} options={mobileOptions} />
                </div>
              )}
            </div>

            {/* Palmarès-matrix: sæson = tidsakse, nyeste først. Kun desktop. */}
            {view === "palmares" && (
              <div className="hidden overflow-x-auto md:block" data-testid="race-history-matrix">
                <table data-sort-exempt="Palmares-matrix; tidsakse" className="border-collapse text-[13px]" aria-label={t("history.palmares")}>
                  <thead>
                    <tr>
                      <td className="sticky left-0 z-table-col bg-cz-card" />
                      {rows.map((r) => (
                        <th key={r.raceId} scope="col" className="whitespace-nowrap border-b border-cz-border px-3 py-2 text-left text-2xs font-medium uppercase tracking-[.04em] text-cz-3">
                          {editionLink(r)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {[0, 1, 2].map((i) => (
                      <tr key={`p${i}`}>
                        <th scope="row" className="sticky left-0 z-table-col whitespace-nowrap border-b border-cz-border bg-cz-card py-2 pe-3 text-left text-[12.5px] font-medium text-cz-2">
                          {i === 0 && <JerseyDot color={JERSEY_COLOR.gc} className="me-1.5 align-[-1px]" title={undefined} />}
                          {podiumLabel(i + 1)}
                        </th>
                        {rows.map((r) => (
                          <td key={r.raceId} className="whitespace-nowrap border-b border-cz-border px-3 py-2">
                            {i === 0 && !editionHasResults(r)
                              ? noResults
                              : <RiderName f={r.podium[i]} hoverKey={hoverKey} onHover={setHoverKey} />}
                          </td>
                        ))}
                      </tr>
                    ))}
                    {jerseys.map((type) => (
                      <tr key={type}>
                        <th scope="row" className="sticky left-0 z-table-col whitespace-nowrap border-b border-cz-border bg-cz-card py-2 pe-3 text-left text-[12.5px] font-medium text-cz-2">
                          <JerseyDot color={JERSEY_COLOR[type]} className="me-1.5 align-[-1px]" title={undefined} />
                          {jerseyLabel(type)}
                        </th>
                        {rows.map((r) => (
                          <td key={r.raceId} className="whitespace-nowrap border-b border-cz-border px-3 py-2">
                            <RiderName f={r.jerseys[type]} hoverKey={hoverKey} onHover={setHoverKey} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {hasRecords && <p className="mt-2 text-[12px] text-cz-3">{t("history.matrixHint")}</p>}
              </div>
            )}

            {/* Vindere pr. sæson (A). Altid på mobil; på desktop via "Vindere pr. sæson". */}
            <div className={`${mobileView === "table" ? "" : "hidden"} ${view === "table" ? "md:block" : "md:hidden"}`} data-testid="race-history-winners">
              <ScrollX hint={t("history.scrollHint")}>
                <table data-sort-exempt="Udgave-tabel; kronologisk" className="w-full border-collapse text-[13px]" aria-label={t("history.winnersBySeason")}>
                  <thead>
                    <tr className="text-left text-2xs uppercase tracking-[.04em] text-cz-3">
                      <th scope="col" aria-sort="descending" className="sticky left-0 z-table-col whitespace-nowrap border-b border-cz-border bg-cz-card py-2 pe-3 font-medium">{t("history.col.season")}</th>
                      <th scope="col" className="border-b border-cz-border px-3 py-2 font-medium">{podiumLabel(1)}</th>
                      <th scope="col" className="hidden border-b border-cz-border px-3 py-2 font-medium md:table-cell">{t("history.col.team")}</th>
                      <th scope="col" className="border-b border-cz-border px-3 py-2 font-medium">{podiumLabel(2)}</th>
                      <th scope="col" className="border-b border-cz-border px-3 py-2 font-medium">{podiumLabel(3)}</th>
                      {jerseys.map((type) => (
                        <th key={type} scope="col" className="hidden whitespace-nowrap border-b border-cz-border px-3 py-2 font-medium md:table-cell">
                          <JerseyDot color={JERSEY_COLOR[type]} className="me-1.5 align-[-1px]" title={undefined} />{jerseyLabel(type)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.raceId} className="group hover:bg-cz-subtle">
                        <td className="sticky left-0 z-table-col whitespace-nowrap border-b border-cz-border bg-cz-card py-2 pe-3 font-medium tabular-nums text-cz-1 group-hover:bg-cz-subtle">
                          {editionLink(r)}
                        </td>
                        <td className="border-b border-cz-border px-3 py-2 font-medium">
                          {editionHasResults(r) ? <RiderName f={r.podium[0]} hoverKey={hoverKey} onHover={setHoverKey} /> : noResults}
                        </td>
                        <td className="hidden border-b border-cz-border px-3 py-2 text-cz-2 md:table-cell">
                          {r.podium[0]?.team
                            ? <TeamLink id={r.podium[0].teamId} tab={undefined} className="hover:text-cz-accent-t transition-colors">{r.podium[0].team}</TeamLink>
                            : "–"}
                        </td>
                        <td className="border-b border-cz-border px-3 py-2"><RiderName f={r.podium[1]} hoverKey={hoverKey} onHover={setHoverKey} /></td>
                        <td className="border-b border-cz-border px-3 py-2"><RiderName f={r.podium[2]} hoverKey={hoverKey} onHover={setHoverKey} /></td>
                        {jerseys.map((type) => (
                          <td key={type} className="hidden border-b border-cz-border px-3 py-2 md:table-cell">
                            <RiderName f={r.jerseys[type]} hoverKey={hoverKey} onHover={setHoverKey} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ScrollX>
            </div>

            {/* Hold (trin 3): hold med top-3 i løbet, på tværs af udgaver. */}
            {tabOpen && tabs.status !== "ready" && (
              <div data-testid="race-history-tab-state">
                {tabs.status === "error" ? (
                  <ErrorState
                    description={t("history.tabsError")}
                    action={<Button size="sm" variant="secondary" onClick={loadTabs}>{t("history.loadError.retry")}</Button>}
                  />
                ) : (
                  <SkeletonLines lines={8} />
                )}
              </div>
            )}

            {tabOpen && tabs.status === "ready" && (view === "teams" ? teams.length === 0 : stages.length === 0) && (
              <EmptyState
                icon={<FlagIcon size={26} aria-hidden="true" />}
                title={viewTitle(view)}
                description={t(view === "teams" ? "history.tabsEmpty.teams" : "history.tabsEmpty.stages")}
                action={<Button size="sm" variant="secondary" onClick={() => setView("table")}>{t("history.winnersBySeason")}</Button>}
              />
            )}

            {view === "teams" && tabs.status === "ready" && teams.length > 0 && (
              <div data-testid="race-history-teams">
                {/* Mange hold har kun tal i sidste kolonne: sig, hvad en top-3 er. */}
                <p className="mb-2 text-[12px] text-cz-3">{t(isStageRace ? "history.teamsTop3.stageRace" : "history.teamsTop3.oneDay")}</p>
                <ScrollX hint={t("history.scrollHint")}>
                  <table data-sort-exempt="Hold-rangliste; server-ordnet efter sejre" className="w-full border-collapse text-[13px]" aria-label={t("history.teams")}>
                    <thead>
                      <tr className="text-2xs uppercase tracking-[.04em] text-cz-3">
                        <th scope="col" className="sticky left-0 z-table-col border-b border-cz-border bg-cz-card py-2 pe-3 text-left font-medium">{t("history.col.team")}</th>
                        <th scope="col" aria-sort="descending" className="border-b border-cz-border px-3 py-2 text-right font-medium">{t("history.col.wins")}</th>
                        <th scope="col" className="border-b border-cz-border px-3 py-2 text-right font-medium">{t("history.col.podiums")}</th>
                        {isStageRace && <th scope="col" className="border-b border-cz-border px-3 py-2 text-right font-medium">{t("history.col.stageWins")}</th>}
                        {jerseys.length > 0 && <th scope="col" className="border-b border-cz-border px-3 py-2 text-right font-medium">{t("history.col.jerseys")}</th>}
                        <th scope="col" className="border-b border-cz-border px-3 py-2 text-right font-medium">{t("history.col.teamWins")}</th>
                        <th scope="col" className="border-b border-cz-border px-3 py-2 text-right font-medium">{t("history.col.seasonsTop3")}</th>
                      </tr>
                    </thead>
                    <tbody className="tabular-nums">
                      {teams.map((tm) => (
                        <tr key={tm.key} className="group hover:bg-cz-subtle">
                          <td className="sticky left-0 z-table-col min-w-[168px] max-w-[180px] border-b border-cz-border bg-cz-card py-2 pe-3 font-medium text-cz-1 [overflow-wrap:anywhere] group-hover:bg-cz-subtle sm:max-w-[260px] sm:truncate">
                            {/* Telefon: lange holdnavne brydes over to linjer i stedet for at blive klippet. */}
                            <TeamLink id={tm.teamId} tab={undefined} className="hover:text-cz-accent-t transition-colors">{tm.team ?? "–"}</TeamLink>
                          </td>
                          <td className="border-b border-cz-border px-3 py-2 text-right font-data">{formatNumber(tm.wins)}</td>
                          <td className="border-b border-cz-border px-3 py-2 text-right font-data">{formatNumber(tm.podiums)}</td>
                          {isStageRace && <td className="border-b border-cz-border px-3 py-2 text-right font-data">{formatNumber(tm.stageWins)}</td>}
                          {jerseys.length > 0 && <td className="border-b border-cz-border px-3 py-2 text-right font-data">{formatNumber(tm.jerseys)}</td>}
                          <td className="border-b border-cz-border px-3 py-2 text-right font-data">{formatNumber(tm.teamWins)}</td>
                          <td className="border-b border-cz-border px-3 py-2 text-right font-data">{formatNumber(tm.editions)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </ScrollX>
                <p className="mt-2 text-[12px] text-cz-3">{t("history.teamsHint")}</p>
              </div>
            )}

            {/* Etapevindere (trin 3): etape × sæson på desktop, én sæson ad gangen på mobil. */}
            {view === "stages" && showStages && tabs.status === "ready" && stages.length > 0 && (
              <div data-testid="race-history-stages">
                <div className="hidden overflow-x-auto md:block" data-testid="race-history-stage-matrix">
                  <table data-sort-exempt="Etape x udgave-matrix; tidsakse" className="border-collapse text-[13px]" aria-label={t("history.stageWinners")}>
                    <thead>
                      <tr>
                        <td className="sticky left-0 z-table-col bg-cz-card" />
                        {rows.map((r) => (
                          <th key={r.raceId} scope="col" className="whitespace-nowrap border-b border-cz-border px-3 py-2 text-left text-2xs font-medium uppercase tracking-[.04em] text-cz-3">
                            {editionLink(r)}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {stages.map((st) => (
                        <tr key={st.stage}>
                          <th scope="row" className="sticky left-0 z-table-col whitespace-nowrap border-b border-cz-border bg-cz-card py-2 pe-3 text-left text-[12.5px] font-medium text-cz-2">
                            {t("history.stage", { number: st.stage })}
                          </th>
                          {rows.map((r) => (
                            <td key={r.raceId} className="whitespace-nowrap border-b border-cz-border px-3 py-2">
                              <RiderName f={st.byRace.get(r.raceId) ?? null} hoverKey={hoverKey} onHover={setHoverKey} />
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className="mt-2 text-[12px] text-cz-3">{t("history.matrixHint")}</p>
                </div>

                {stageSeason && (
                  <div className="md:hidden" data-testid="race-history-stage-list">
                    <div className="mb-2 flex items-center justify-between">
                      <Button
                        variant="ghost" size="sm" aria-label={t(stageSeason.division ? "history.prevEdition" : "history.prevSeason")}
                        disabled={stageSeasonIdx >= rows.length - 1}
                        onClick={() => stepStage(1)}
                      >
                        <ChevronLeftIcon size={14} aria-hidden="true" />
                      </Button>
                      <span className="text-center text-[13px] font-medium text-cz-1">{editionLink(stageSeason)}</span>
                      <Button
                        variant="ghost" size="sm" aria-label={t(stageSeason.division ? "history.nextEdition" : "history.nextSeason")}
                        disabled={stageSeasonIdx <= 0}
                        onClick={() => stepStage(-1)}
                      >
                        <ChevronRightIcon size={14} aria-hidden="true" />
                      </Button>
                    </div>
                    <table data-sort-exempt="Etapeliste; etapeorden" className="w-full table-fixed border-collapse text-[13px]" aria-label={t("history.stageWinners")}>
                      <thead>
                        <tr className="text-left text-2xs uppercase tracking-[.04em] text-cz-3">
                          <th scope="col" className="w-11 border-b border-cz-border py-2 pe-2 font-medium">{t("history.col.stage")}</th>
                          <th scope="col" className="border-b border-cz-border px-2 py-2 font-medium">{podiumLabel(1)}</th>
                          <th scope="col" className="w-[37%] border-b border-cz-border py-2 ps-2 font-medium">{t("history.col.team")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {stages.filter((st) => st.stage <= (lastStage.get(stageSeason.raceId) ?? 0)).map((st) => {
                          const w = st.byRace.get(stageSeason.raceId) ?? null;
                          return (
                            <tr key={st.stage}>
                              <td className="border-b border-cz-border py-2 pe-2 tabular-nums text-cz-2">{formatNumber(st.stage)}</td>
                              <td className="border-b border-cz-border py-2 pe-1 ps-2"><RiderName f={w} hoverKey={hoverKey} onHover={setHoverKey} className="[&_.truncate]:whitespace-normal" /></td>
                              <td className="border-b border-cz-border py-2 ps-2 text-cz-2 [overflow-wrap:anywhere]">
                                {w?.team ? <TeamLink id={w.teamId} tab={undefined} className="hover:text-cz-accent-t transition-colors">{w.team}</TeamLink> : "–"}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </Section>

          {/* Mest succesfulde (A) med rettede tal */}
          <Section data-testid="race-history-best">
            <SectionHeader title={t("history.bestRiders")} className="mb-1" />
            <p className="mb-3 text-[13px] text-cz-2">{t("history.bestRidersAcross", { count: rows.length })}</p>
            {riders.length === 0 ? (
              <p className="py-4 text-center text-sm text-cz-3">{t("history.noResultsYet")}</p>
            ) : (
              <ScrollX hint={t("history.scrollHint")}>
                <table data-sort-exempt="Top-25-rangliste; server-ordnet (kolonnesort giver forkert top-udsnit)" className="w-full border-collapse text-[13px]" aria-label={t("history.bestRiders")}>
                  <thead>
                    <tr className="text-2xs uppercase tracking-[.04em] text-cz-3">
                      <th scope="col" className="sticky left-0 z-table-col border-b border-cz-border bg-cz-card py-2 pe-3 text-left font-medium">{t("history.col.rider")}</th>
                      <th scope="col" aria-sort="descending" className="border-b border-cz-border px-3 py-2 text-right font-medium">{t("history.col.wins")}</th>
                      <th scope="col" className="border-b border-cz-border px-3 py-2 text-right font-medium">{t("history.col.podiums")}</th>
                      {isStageRace && <th scope="col" className="border-b border-cz-border px-3 py-2 text-right font-medium">{t("history.col.stageWins")}</th>}
                      {isStageRace && <th scope="col" className="hidden border-b border-cz-border px-3 py-2 text-right font-medium md:table-cell">{t("history.col.stageTop3")}</th>}
                      {jerseys.length > 0 && <th scope="col" className="hidden border-b border-cz-border px-3 py-2 text-right font-medium md:table-cell">{t("history.col.jerseys")}</th>}
                      <th scope="col" className="border-b border-cz-border px-3 py-2 text-right font-medium">{t("history.col.points")}</th>
                    </tr>
                  </thead>
                  <tbody className="tabular-nums">
                    {riders.slice(0, 10).map((r) => {
                      const f = { riderId: riderIdFromKey(r.key), name: r.name, nat: r.nat };
                      return (
                        <tr key={r.key} className="group hover:bg-cz-subtle">
                          <td className="sticky left-0 z-table-col max-w-[160px] border-b border-cz-border bg-cz-card py-2 pe-3 font-medium text-cz-1 group-hover:bg-cz-subtle sm:max-w-[220px]">
                            <RiderName f={f} hoverKey={hoverKey} onHover={setHoverKey} />
                          </td>
                          <td className="border-b border-cz-border px-3 py-2 text-right font-data">{formatNumber(r.wins)}</td>
                          <td className="border-b border-cz-border px-3 py-2 text-right font-data">{formatNumber(r.podiums)}</td>
                          {isStageRace && <td className="border-b border-cz-border px-3 py-2 text-right font-data">{formatNumber(r.stageWins)}</td>}
                          {isStageRace && <td className="hidden border-b border-cz-border px-3 py-2 text-right font-data md:table-cell">{formatNumber(r.stageTop3)}</td>}
                          {jerseys.length > 0 && <td className="hidden border-b border-cz-border px-3 py-2 text-right font-data md:table-cell">{formatNumber(r.jerseys)}</td>}
                          <td className="border-b border-cz-border px-3 py-2 text-right font-data">{formatNumber(r.points)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </ScrollX>
            )}
          </Section>

          {/* Point i alt (bevaret fra den gamle side) */}
          {pointRiders.length > 0 && (
            <Section>
              <SectionHeader title={t("history.accumulatedTitle")} className="mb-1" />
              <p className="mb-5 text-[13px] text-cz-2">{t("history.accumulatedSub")}</p>
              <div className="space-y-3">
                {pointRiders.map((r) => {
                  const pct = (r.points / maxPoints) * 100;
                  return (
                    <div key={r.key} className="flex items-center gap-3">
                      <div className="w-32 shrink-0 truncate text-right text-xs text-cz-2 sm:w-44" title={r.name ?? undefined}>
                        {r.nat && <Flag code={r.nat} className="me-0.5" title={undefined} />}
                        {r.name}
                      </div>
                      <div className="h-5 flex-1 overflow-hidden rounded-full bg-cz-subtle">
                        <div className="h-full rounded-full" style={{ width: `${Math.max(pct, 1)}%`, backgroundColor: "rgb(var(--div-3) / 0.55)" }} />
                      </div>
                      <div className="w-16 shrink-0 text-right font-mono text-xs text-cz-2">{formatNumber(r.points)}</div>
                    </div>
                  );
                })}
              </div>
            </Section>
          )}
        </SectionStack>
      )}
    </div>
  );
}
