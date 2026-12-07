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
import RiderLink from "./RiderLink";
import TeamLink from "./TeamLink";
import { Flag } from "./Flag";
import RiderTypeBadge from "./rider/RiderTypeBadge";
import ScoutablePotentiale from "./rider/ScoutablePotentiale";
import { Button, DataTable, EmptyState, Select } from "./ui";
import { getCountryName } from "../lib/countryUtils";
import { supabase } from "../lib/supabase";
import { getRiderAge } from "../lib/riderAge";
import { cycleSortState } from "../lib/riderSort";
import { scoutSortValue } from "../lib/scouting.js";
import { formatDate } from "../lib/intl";
import { buildScoutReportRows, type ScoutReportRow } from "../lib/scoutReportRows";

type Scouting = {
  estimateFor: (id: string) => unknown;
  levelFor: (id: string) => number;
  maxLevel?: number;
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
};

const SOURCE_FILTERS = ["all", "mission", "single"] as const;
const POOL_FILTERS = ["all", "free_agent", "team"] as const;

export default function ScoutReportsTable({ completed, teamHistory, scouting, seasonYear, missionLabel, onVisibleCount, onGoToJobs }: Props) {
  const { t } = useTranslation("scouting");
  const navigate = useNavigate();
  const baseRows = useMemo(() => buildScoutReportRows({ completed, teamHistory }), [completed, teamHistory]);
  const idsKey = baseRows.map((r) => r.riderId).join(",");
  const [riders, setRiders] = useState<Record<string, RiderInfo>>({});
  const [sort, setSort] = useState("_potentialSort");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [source, setSource] = useState<(typeof SOURCE_FILTERS)[number]>("all");
  const [pool, setPool] = useState<(typeof POOL_FILTERS)[number]>("all");

  useEffect(() => {
    const ids = idsKey ? idsKey.split(",") : [];
    if (ids.length === 0) return undefined;
    let cancelled = false;
    (async () => {
      const found: Record<string, RiderInfo> = {};
      for (let i = 0; i < ids.length; i += 150) {
        const { data, error } = await supabase
          .from("riders")
          .select("id, firstname, lastname, nationality_code, primary_type, secondary_type, birthdate, team_id, is_retired, team:team_id(id, name)")
          .in("id", ids.slice(i, i + 150));
        if (error) throw error;
        for (const r of (data ?? []) as unknown as RiderInfo[]) found[r.id] = r;
      }
      if (!cancelled) setRiders(found);
    })().catch((err) => {
      // Uden rytterdata kan rækkerne ikke vises; tabellen står så tom (navne mangler).
      console.error("ScoutReportsTable: rider load failed", err);
    });
    return () => { cancelled = true; };
  }, [idsKey]);

  const decorated = useMemo(() => baseRows
    .map((row) => ({ row, rider: riders[row.riderId] }))
    // Pensionerede og ikke-fundne ryttere er ikke længere tilgængelige (ejer 6/12).
    .filter(({ rider }) => rider && rider.is_retired !== true)
    .map(({ row, rider }) => ({
      ...row,
      rider: rider as RiderInfo,
      _name: `${rider?.lastname ?? ""} ${rider?.firstname ?? ""}`.trim(),
      _age: getRiderAge(rider?.birthdate ?? null, seasonYear),
      _team: rider?.team?.name ?? "",
      _level: scouting.levelFor(row.riderId),
      _potentialSort: scoutSortValue(scouting.estimateFor(row.riderId)),
      _date: row.date ? Date.parse(row.date) : 0,
    })), [baseRows, riders, scouting, seasonYear]);

  const loaded = baseRows.length === 0 || Object.keys(riders).length > 0;
  useEffect(() => {
    if (loaded) onVisibleCount?.(decorated.length);
  }, [loaded, decorated.length, onVisibleCount]);

  const rows = useMemo(() => {
    const filtered = decorated.filter((r) => (source === "all" || r.source === source)
      && (pool === "all" || (pool === "free_agent" ? !r.rider.team_id : Boolean(r.rider.team_id))));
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
  }, [decorated, source, pool, sort, sortDir]);

  if (baseRows.length === 0) {
    return (
      <EmptyState
        title={t("reports.emptyTitle")}
        description={t("reports.emptyBody")}
        action={<Button size="sm" variant="secondary" onClick={onGoToJobs}>{t("reports.emptyAction")}</Button>}
      />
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
          <RiderLink id={r.riderId} stopPropagation className="text-cz-1 hover:text-cz-accent-t transition-colors truncate">
            {r.rider.firstname} {r.rider.lastname}
          </RiderLink>
        </span>
      ),
    },
    {
      key: "type",
      header: t("reports.headers.type"),
      sortKey: "primary_type",
      compact: true,
      render: (r: (typeof rows)[number]) => <RiderTypeBadge primaryType={r.rider.primary_type} secondaryType={r.rider.secondary_type} stacked />,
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
      render: (r: (typeof rows)[number]) => <ScoutablePotentiale rider={{ id: r.riderId }} scouting={scouting} hideLevel />,
    },
    {
      key: "level",
      header: t("reports.headers.scouted"),
      sortKey: "_level",
      numeric: true,
      compact: true,
      render: (r: (typeof rows)[number]) => <span className="text-cz-2 tabular-nums">{t("reports.levelOf", { level: r._level, max: maxLevel })}</span>,
    },
    {
      key: "source",
      header: t("reports.headers.source"),
      render: (r: (typeof rows)[number]) => (
        <span className="text-cz-3 text-2xs">
          {r.source === "mission" ? t("reports.sourceMission", { criteria: missionLabel(r.missionCriteria) }) : t("reports.sourceSingle")}
          {r.isTop && <span className="ms-1.5 font-mono uppercase tracking-[0.08em] text-cz-accent-t">{t("shortlist.topFind")}</span>}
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

  return (
    <div>
      <div className="flex flex-wrap gap-2 mb-2.5">
        <Select aria-label={t("reports.filterSource")} value={source} onChange={(e: { target: { value: string } }) => setSource(e.target.value as typeof source)}>
          {SOURCE_FILTERS.map((k) => <option key={k} value={k}>{t(`reports.source.${k}`)}</option>)}
        </Select>
        <Select aria-label={t("reports.filterPool")} value={pool} onChange={(e: { target: { value: string } }) => setPool(e.target.value as typeof pool)}>
          {POOL_FILTERS.map((k) => <option key={k} value={k}>{t(`reports.pool.${k}`)}</option>)}
        </Select>
      </div>
      <DataTable
        label={t("reports.title")}
        columns={columns}
        rows={rows}
        rowKey={(r: ScoutReportRow) => r.riderId}
        mobileDefaults={["potential", "team", "level"]}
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
      />
      <p className="text-cz-3 text-2xs mt-2 mb-0">{t("reports.note")}</p>
    </div>
  );
}
