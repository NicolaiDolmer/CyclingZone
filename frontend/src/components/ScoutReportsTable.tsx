// #9119 (ejer 6/12): "Kan vi få en tabel med alle talentspejderrapporterne",
// "Missioner og rapporter af enkelte ryttere skal ende i samme visning" og
// "Hvis ryttere ikke længere er tilgængelige, så skal de fjernes".
//
// Én tabel over alle ryttere, holdets spejdere har rapporteret om: fund fra
// missioner (shortlists) og enkelt-rytter-undersøgelser. Én række pr. rytter
// (seneste rapport vinder kilde og dato). Serveren har allerede fjernet skjulte
// ryttere (scoutReportVisibility.js); pensionerede ryttere fjernes her, fordi
// rytterens række hentes alligevel.
//
// Potentialet er holdets eget maskerede skøn (ScoutablePotentiale via
// useScouting, samme tal som rytterprofilen), og tabellen sorterer på det viste
// tal (scoutSortValue), så "bedste match" står øverst.
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";
import RiderNameCell from "./rider/RiderNameCell";
import TeamLink from "./TeamLink";
import { Flag } from "./Flag";
import { useIsMobileViewport } from "../hooks/useMediaQuery.ts";
import RiderTypeBadge from "./rider/RiderTypeBadge";
import ScoutablePotentiale from "./rider/ScoutablePotentiale";
import { Button, DataTable, EmptyState, ErrorState, Select } from "./ui";
import { getCountryName } from "../lib/countryUtils";
import { supabase } from "../lib/supabase";
import { getRiderAge } from "../lib/riderAge";
import { cycleSortState } from "../lib/riderSort";
import { scoutSortValue } from "../lib/scouting.js";
import { riderShortName } from "../lib/riderName.ts";
import { formatDate } from "../lib/intl";
import { buildScoutReportRows, type ScoutReportRow } from "../lib/scoutReportRows";

type Scouting = {
  estimateFor: (id: string) => unknown;
  levelFor: (id: string) => number;
  maxLevel?: number;
  teamId?: string | null;
  ownRidersLearnOnly?: boolean;
};

type RiderInfo = {
  id: string;
  firstname: string | null;
  lastname: string | null;
  nationality_code: string | null;
  primary_type: string | null;
  secondary_type: string | null;
  birthdate: string | null;
  team_id: string | null;
  is_retired: boolean | null;
  team: { id: string; name: string | null } | null;
};

type Props = {
  completed: Parameters<typeof buildScoutReportRows>[0]["completed"];
  teamHistory: Parameters<typeof buildScoutReportRows>[0]["teamHistory"];
  scouting: Scouting;
  seasonYear: number | null;
  missionLabel: (criteria: unknown) => string;
  // Antal synlige ryttere, når rytterdata er hentet (fanens tal følger tabellen).
  onVisibleCount?: (count: number) => void;
  onGoToJobs: () => void;
  // #9119 v2 (TASTE P21): filtre og soegning inde i tabellens ramme.
  framedFilters?: boolean;
};

const SOURCE_FILTERS = ["all", "mission", "single"] as const;
const POOL_FILTERS = ["all", "free_agent", "team", "own"] as const;

export default function ScoutReportsTable({ completed, teamHistory, scouting, seasonYear, missionLabel, onVisibleCount, onGoToJobs, framedFilters = false }: Props) {
  const mobile = useIsMobileViewport();
  const { t } = useTranslation("scouting");
  const { t: tTypes } = useTranslation("riderTypes");
  const navigate = useNavigate();
  const baseRows = useMemo(() => buildScoutReportRows({ completed, teamHistory }), [completed, teamHistory]);
  const idsKey = baseRows.map((r) => r.riderId).join(",");
  const [riders, setRiders] = useState<Record<string, RiderInfo>>({});
  // Fejlet rytterhentning vises som fejl med "proev igen", aldrig som en tom tabel.
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [sort, setSort] = useState("_potentialSort");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [source, setSource] = useState<(typeof SOURCE_FILTERS)[number]>("all");
  const [pool, setPool] = useState<(typeof POOL_FILTERS)[number]>("all");
  const [query, setQuery] = useState("");

  useEffect(() => {
    const ids = idsKey ? idsKey.split(",") : [];
    if (ids.length === 0) return undefined;
    let cancelled = false;
    setLoadFailed(false);
    (async () => {
      const found: Record<string, RiderInfo> = {};
      for (let i = 0; i < ids.length; i += 150) {
        const { data, error } = await supabase
          .from("riders")
          .select("id, firstname, lastname, nationality_code, primary_type, secondary_type, birthdate, team_id, is_retired, team:team_id(id, name)")
          .in("id", ids.slice(i, i + 150)); // pagination-safe: højst 150 id'er pr. kald (chunket), én række pr. id
        if (error) throw error;
        for (const r of (data ?? []) as unknown as RiderInfo[]) found[r.id] = r;
      }
      if (!cancelled) setRiders(found);
    })().catch((err) => {
      // Uden rytterdata kan rækkerne ikke vises; tabellen står så tom (navne mangler).
      console.error("ScoutReportsTable: rider load failed", err);
      if (!cancelled) setLoadFailed(true);
    });
    return () => { cancelled = true; };
  }, [idsKey, reloadKey]);

  const decorated = useMemo(() => baseRows
    .map((row) => ({ row, rider: riders[row.riderId] }))
    // Pensionerede og ikke-fundne ryttere er ikke længere tilgængelige (ejer 6/12).
    // Egne ryttere vises kun under filteret "Your team" (ejer 8/12, A/B 2): standardvisningen
    // er kontraktfrie og andre hold (ejer-godkendt filtertekst 7/12), men viden går ikke tabt.
    .filter(({ rider }) => rider && rider.is_retired !== true)
    .map(({ row, rider }) => ({
      ...row,
      rider: rider as RiderInfo,
      _own: Boolean(scouting.teamId && rider?.team_id === scouting.teamId),
      _name: `${rider?.lastname ?? ""} ${rider?.firstname ?? ""}`.trim(),
      _age: getRiderAge(rider?.birthdate ?? null, seasonYear),
      _team: rider?.team?.name ?? "",
      // Sorteres paa den viste (oversatte) typebetegnelse, ikke den interne noegle.
      _type: rider?.primary_type ? tTypes(`types.${rider.primary_type}`) : null,
      _level: scouting.levelFor(row.riderId),
      _potentialSort: scoutSortValue(scouting.estimateFor(row.riderId)),
      _date: row.date ? Date.parse(row.date) : 0,
      // Kilden sorteres paa den viste tekst (TASTE 7a: alle kolonner kan sorteres).
      _source: row.source === "mission" ? t("reports.sourceMission", { criteria: missionLabel(row.missionCriteria) }) : t("reports.sourceSingle"),
    })), [baseRows, riders, scouting, seasonYear, tTypes, t, missionLabel]);

  // Som den gamle side: missioner uden ryttere at vise forklares (ingen fund,
  // eller fundene kan ikke ses lige nu). De tre nyeste, samme loft som foer.
  const emptyMissions = useMemo(() => (completed ?? [])
    .filter((c) => c?.kind === "mission" && Array.isArray(c.result?.shortlist) && c.result.shortlist.length === 0)
    .slice(0, 3), [completed]);
  const emptyMissionNotes = emptyMissions.length > 0 ? (
    <div className="mt-3 pt-2.5 border-t border-cz-border" data-testid="empty-missions">
      <p className="text-cz-2 text-2xs font-semibold m-0">{t("reports.emptyMissionsTitle")}</p>
      <ul className="list-none p-0 m-0 mt-1 space-y-1">
        {emptyMissions.map((m, i) => (
          <li key={(m as { id?: string }).id ?? i} className="text-2xs text-cz-3">
            <span className="text-cz-2">{missionLabel(m.mission_criteria)}</span>
            {": "}
            {((m as { hiddenCount?: number }).hiddenCount ?? 0) > 0 ? t("shortlist.allHidden") : t("shortlist.noMatches")}
          </li>
        ))}
      </ul>
    </div>
  ) : null;

  const loaded = baseRows.length === 0 || loadFailed || Object.keys(riders).length > 0;
  // Fanens tal er det, spilleren kan se: 0 ved en fejlet hentning.
  // Tallet følger standardvisningen (kontraktfrie og andre hold, uden egne ryttere).
  const visibleCount = loadFailed ? 0 : decorated.filter((r) => !r._own).length;
  useEffect(() => {
    if (loaded) onVisibleCount?.(visibleCount);
  }, [loaded, visibleCount, onVisibleCount]);

  const rows = useMemo(() => {
    const filtered = decorated.filter((r) => (source === "all" || r.source === source)
      && (pool === "own" ? r._own
        : !r._own && (pool === "all" || (pool === "free_agent" ? !r.rider.team_id : Boolean(r.rider.team_id))))
      && (!query.trim() || `${r.rider.firstname ?? ""} ${r.rider.lastname ?? ""}`.toLowerCase().includes(query.trim().toLowerCase())));
    const dir = sortDir === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      const av = (a as Record<string, unknown>)[sort];
      const bv = (b as Record<string, unknown>)[sort];
      // null/ukendt sidst uanset retning (samme regel som rytterlisten).
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === "number" && typeof bv === "number") return (av - bv) * dir;
      return String(av).localeCompare(String(bv)) * dir;
    });
  }, [decorated, source, pool, query, sort, sortDir]);

  if (loadFailed) {
    return (
      <ErrorState
        title={t("error.load.title")}
        description={t("error.load.description")}
        action={<Button size="sm" variant="secondary" onClick={() => setReloadKey((k) => k + 1)}>{t("error.load.retry")}</Button>}
      />
    );
  }

  // Ingen rapporter, eller alle er udeladt (stoppede eller egne ryttere): tom tilstand, ikke en tom tabel.
  if (baseRows.length === 0 || (loaded && decorated.length === 0)) {
    return (
      <div>
        <EmptyState
          title={t("reports.emptyTitle")}
          description={t("reports.emptyBody")}
          action={<Button size="sm" variant="secondary" onClick={onGoToJobs}>{t("reports.emptyAction")}</Button>}
        />
        {emptyMissionNotes}
      </div>
    );
  }

  const maxLevel = scouting.maxLevel ?? 3;
  const columns = [
    {
      key: "name",
      header: t("reports.headers.rider"),
      sticky: true,
      sortKey: "_name",
      render: (r: (typeof rows)[number]) => (
        <span className="inline-flex items-center gap-1.5 min-w-0">
          {r.rider.nationality_code && <Flag code={r.rider.nationality_code} title={getCountryName(r.rider.nationality_code)} />}
          <RiderNameCell id={r.riderId} firstname={r.rider.firstname} lastname={r.rider.lastname} stopPropagation wrap />
        </span>
      ),
      // Mobilens korte navneform (#5383, ejer-valgt 18/9) som rytterlisten:
      // det fulde navn brod til to linjer, og troeje og talentstjerne blev
      // tegnet oven i det. Holdet er derfor ikke blandt telefonens
      // standardkolonner (mobileDefaults); spilleren kan slaa det til.
      // Haardt mellemrum: "M. Hansen" brydes aldrig mellem forbogstav og efternavn.
      // "Best match" staar under navnet, fordi kildekolonnen ikke er standard paa telefon.
      renderShort: (r: (typeof rows)[number]) => (
        <span className="inline-flex flex-col min-w-0">
          <span className="inline-flex items-center gap-1.5 min-w-0">
            {r.rider.nationality_code && <Flag code={r.rider.nationality_code} title={getCountryName(r.rider.nationality_code)} className="shrink-0" />}
            <RiderNameCell id={r.riderId} firstname={r.rider.firstname} lastname={r.rider.lastname} name={riderShortName(r.rider).replace(/ /g, String.fromCharCode(160))} stopPropagation />
          </span>
          {/* Alderen folder ind under navnet (D-047), saa navnet har plads og aldrig klippes. */}
          <span className="text-cz-3 text-2xs tabular-nums whitespace-nowrap">
            {r._age != null && t("reports.ageValue", { age: r._age })}
            {r.isTop && <span className={`${r._age != null ? "ms-1.5 " : ""}font-medium text-cz-accent-t`}>{t("shortlist.topFind")}</span>}
          </span>
        </span>
      ),
    },
    {
      key: "type",
      header: t("reports.headers.type"),
      sortKey: "_type",
      compact: true,
      render: (r: (typeof rows)[number]) => <RiderTypeBadge primaryType={r.rider.primary_type} secondaryType={r.rider.secondary_type} appearance={mobile ? "badge" : "text"} stacked={mobile} wrap={!mobile} className={mobile ? "" : "leading-tight"} />,
    },
    {
      key: "age",
      header: t("reports.headers.age"),
      sortKey: "_age",
      numeric: true,
      compact: true,
      render: (r: (typeof rows)[number]) => <span className="text-cz-2 tabular-nums">{r._age ?? "-"}</span>,
    },
    {
      key: "team",
      header: t("reports.headers.team"),
      sortKey: "_team",
      render: (r: (typeof rows)[number]) => (r.rider.team ? (
        <TeamLink id={r.rider.team.id} tab={undefined} stopPropagation className="text-cz-2 hover:text-cz-accent-t transition-colors">{r.rider.team.name}</TeamLink>
      ) : <span className="text-cz-3">{t("shortlist.statusFreeAgent")}</span>),
    },
    {
      key: "potential",
      header: t("reports.headers.potential"),
      sortKey: "_potentialSort",
      numeric: true,
      compact: true,
      // Én linje, også på telefon: "Learning · 3 of 5" må ikke brydes (ejerens gulv: ikke ringere end main).
      render: (r: (typeof rows)[number]) => <span className="whitespace-nowrap"><ScoutablePotentiale rider={{ id: r.riderId }} scouting={scouting} hideLevel /></span>,
    },
    {
      key: "level",
      header: t("reports.headers.scouted"),
      sortKey: "_level",
      numeric: true,
      compact: true,
      // #8024: med kontakten tændt viser egne ryttere aldrig "x of 3"; linjen står i tooltip'en.
      render: (r: (typeof rows)[number]) => (r._own && scouting.ownRidersLearnOnly
        ? <span className="text-cz-3" title={t("scouting:potentialEstimate.learnOwnRiders")}>—</span>
        : <span className="text-cz-2 tabular-nums">{t("reports.levelOf", { level: r._level, max: maxLevel })}</span>),
    },
    {
      key: "source",
      header: t("reports.headers.source"),
      sortKey: "_source",
      render: (r: (typeof rows)[number]) => (
        <span className="text-cz-3 text-2xs">
          {r.source === "mission" ? t("reports.sourceMission", { criteria: missionLabel(r.missionCriteria) }) : t("reports.sourceSingle")}
          {r.isTop && <span className="ms-1.5 font-medium text-cz-accent-t">{t("shortlist.topFind")}</span>}
        </span>
      ),
    },
    {
      key: "date",
      header: t("reports.headers.date"),
      sortKey: "_date",
      numeric: true,
      compact: true,
      render: (r: (typeof rows)[number]) => (
        <span className="text-cz-3 tabular-nums">{r.date ? formatDate(r.date, "short") : "-"}</span>
      ),
    },
  ];

  const filters = (
    <>
      <Select className="w-full sm:w-auto" aria-label={t("reports.filterSource")} value={source} onChange={(e: { target: { value: string } }) => setSource(e.target.value as typeof source)}>
        {SOURCE_FILTERS.map((k) => <option key={k} value={k}>{t(`reports.source.${k}`)}</option>)}
      </Select>
      {/* Telefon: rytter-filteret faar sin egen linje, saa den lange tekst ikke skaeres. */}
      <div className="col-span-2 order-first sm:order-none">
        <Select className="w-full sm:w-auto" aria-label={t("reports.filterPool")} value={pool} onChange={(e: { target: { value: string } }) => setPool(e.target.value as typeof pool)}>
          {POOL_FILTERS.map((k) => <option key={k} value={k}>{t(`reports.pool.${k}`)}</option>)}
        </Select>
      </div>
    </>
  );
  const toolbar = framedFilters ? (
    <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
      {filters}
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={t("reports.search")}
        aria-label={t("reports.search")}
        className="h-8 w-full sm:ms-auto sm:w-44 rounded-cz border border-cz-border bg-cz-card px-2.5 text-[12.5px] text-cz-1 placeholder:text-cz-3"
      />
    </div>
  ) : null;

  return (
    <div>
      {!framedFilters && <div className="flex flex-wrap gap-2 mb-2.5">{filters}</div>}
      <DataTable
        label={t("reports.title")}
        columns={columns}
        rows={rows}
        rowKey={(r: ScoutReportRow) => r.riderId}
        mobileDefaults={["potential", "level"]}
        mobileColumnCount={2}
        dense
        rowProps={(r: ScoutReportRow) => ({ onClick: () => navigate(`/riders/${r.riderId}?tab=scouting`), className: "cursor-pointer" })}
        sort={sort}
        sortDir={sortDir}
        onSort={(key: string) => {
          const next = cycleSortState({ sort, dir: sortDir }, key);
          setSort(next.sort);
          setSortDir(next.dir === "asc" ? "asc" : "desc");
        }}
        count={t("reports.count", { count: rows.length })}
        toolbar={toolbar}
      />
      <p className="text-cz-3 text-2xs mt-2 mb-0">{t("reports.note")}</p>
      {emptyMissionNotes}
    </div>
  );
}
