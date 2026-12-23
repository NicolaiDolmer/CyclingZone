import { useState, useEffect } from "react";
import { useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import TeamLink from "../components/TeamLink";
import { formatNumber } from "../lib/intl";
// #6494: første side på det fælles datalag (TanStack Query) — ingen direkte databasekald i UI'et.
import { DataProvider } from "../data/DataProvider.tsx";
import { useGlobalRankData } from "../data/useGlobalRankData.ts";
import {
  Card, EmptyState, ErrorState, Input, Select, Button, SkeletonLines, PodiumIcon, ArrowUpIcon, ArrowDownIcon,
} from "../components/ui";
import { WRAP } from "../components/ui/dataTableStyles.js";
// #9329: tabelstandarden (TASTE P25). Kontakten table_global_rank_9329 vælger motoren.
import { EngineDataTable, useTableEngine } from "../components/ui/dataTable/EngineDataTable.tsx";
import { useIsMobileViewport } from "../hooks/useMediaQuery.ts";
import { RULES_NUMBERS } from "../lib/rulesNumbers";
import { divColor } from "../lib/divisionColors.js";

// #2453: division (tier) faner, samme konstant-mirror som StandingsPage.
const ALL_DIVISIONS = Array.from(
  { length: RULES_NUMBERS.maxDivision - RULES_NUMBERS.minDivision + 1 },
  (_, i) => RULES_NUMBERS.minDivision + i,
);
const DIV_ALL = "all";

// #2206-mønster: pagineret visning frem for at rendere hele ranglisten i ét skud.
const PAGE_SIZE = 50;

// Navnecellens linje. Klasserne står ordret (ingen skabelon-streng), ellers
// finder Tailwinds scanner dem ikke. Standardrækken (#9329) er én linje på 18 px.
const NAME_CELL = "flex flex-wrap items-center gap-2";
const NAME_CELL_STANDARD = "flex h-[18px] items-center gap-2 whitespace-nowrap";
// #9447 (valg A): holdnavnets loft i standardrækken. Målt med mock-data: ved 1024 px
// var tabellen 28 px bredere end rammen, og pointene blev skåret af. Fra 1100 px er der plads.
const NAME_TRUNCATE = "min-w-0 truncate max-w-[8.25rem] md:max-w-[14rem] lg:max-w-[8.25rem] min-[1100px]:max-w-[14rem] xl:max-w-none";

function MovementBadge({ movement, t, none = "·" }) {
  if (movement == null) {
    return <span className="text-cz-3 text-xs" title={t("newBadgeTooltip")}>{t("newBadge")}</span>;
  }
  if (movement === 0) {
    return <span className="text-cz-3 font-mono text-xs">{none}</span>;
  }
  const up = movement > 0;
  return (
    <span
      className={`font-mono text-xs font-bold inline-flex items-center gap-0.5 ${up ? "text-cz-success" : "text-cz-danger"}`}
      title={up ? t("movementUpTooltip", { n: movement }) : t("movementDownTooltip", { n: Math.abs(movement) })}>
      <span className="sr-only">{up ? t("movementUpTooltip", { n: movement }) : t("movementDownTooltip", { n: Math.abs(movement) })}</span>
      {up ? <ArrowUpIcon size={12} aria-hidden="true" /> : <ArrowDownIcon size={12} aria-hidden="true" />}
      <span aria-hidden="true">{Math.abs(movement)}</span>
    </span>
  );
}

function SidePanel({ title, rows, emptyLabel, unitLabel, valueKey, valueSuffix, navigate }) {
  return (
    <Card className="p-4">
      <h2 className="text-cz-1 font-semibold text-sm mb-3">{title}</h2>
      {rows.length === 0 ? (
        <p className="text-cz-3 text-xs py-2">{emptyLabel}</p>
      ) : (
        <div className="flex flex-col gap-1.5">
          {rows.map((row, i) => (
            <div key={row.team_id}
              onClick={() => navigate(`/teams/${row.team_id}?tab=results`)}
              className="flex items-center gap-2 py-1.5 border-b border-cz-border last:border-0 cursor-pointer hover:bg-cz-subtle rounded px-1 -mx-1 transition-colors">
              <span className="text-cz-3 font-mono text-xs w-4 shrink-0">{i + 1}</span>
              <span className="text-cz-1 text-sm truncate flex-1">{row.name}</span>
              <span className="font-mono text-xs font-bold text-cz-accent-t shrink-0">
                {valueKey === "places_gained" ? `+${row[valueKey]}` : formatNumber(row[valueKey])} {valueSuffix || unitLabel}
              </span>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

export default function GlobalRankPage() {
  return (
    <DataProvider>
      <GlobalRankBody />
    </DataProvider>
  );
}

function GlobalRankBody() {
  const navigate = useNavigate();
  const { t } = useTranslation("globalRank");
  const { teams, climbers, bestNewManagers, myTeamId, loading, error, reload } = useGlobalRankData();
  // #9329: med kontakten tændt tegner den fælles TanStack-tabel ranglisten. På
  // computer følger rækkerne tabelstandarden (tæt række, én linje pr. række).
  // Telefonen er D-047 som i dag, og slukket kontakt er uændret.
  const isMobile = useIsMobileViewport();
  const engine = useTableEngine("global_rank");
  // Bevar D-047 og det lokale kolonnevalg på telefon, også når bredden skifter.
  const tableEngine = isMobile ? { ...engine, standard: false, on: false } : engine;
  const standardRows = tableEngine.standard;
  const [divFilter, setDivFilter] = useState(/** @type {number | typeof DIV_ALL} */ (DIV_ALL));
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);

  useEffect(() => { setPage(0); }, [divFilter, search]);

  const filtered = teams
    .filter(row => divFilter === DIV_ALL || row.division === divFilter)
    .filter(row => !search || (row.name || "").toLowerCase().includes(search.toLowerCase()));

  const myRow = teams.find(row => row.team_id === myTeamId) || null;
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const pageRows = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const divCounts = ALL_DIVISIONS.map(d => ({ div: d, count: teams.filter(row => row.division === d).length }));

  // #3104 etape C: siden er fane-indhold i Ranglister-hubben nu (RankingsHubPage
  // ejer PageHeader + faner), så egen PageHeader og yder-container udgik — samme
  // regel som RacePointsPage under #3102 etape 2. States renderer kun kropszonen.
  // #9329: rækkerne tegnes først, når motoren er valgt (motoren skifter aldrig under en synlig tabel).
  if (loading || !tableEngine.ready) return (
    <div className={`${WRAP} p-5`}>
      <SkeletonLines lines={6} />
    </div>
  );

  // #2849 bølge 3: hand-rolled fejl-banner (rounded-cz + ad-hoc knap) erstattet
  // af den kanoniske ErrorState — samme genindlæsning (setPage(0) + reload()).
  if (error) return (
    <ErrorState
      title={t("loadError")}
      action={<Button size="sm" variant="secondary" onClick={() => { setPage(0); reload(); }}>{t("retry")}</Button>}
    />
  );

  // #2849 bølge 3 — DataTable-kolonner (T2 wide-data-recipe). Rang + bevægelse +
  // holdnavn + badges samlet i ÉN sticky navnecelle (samme mønster som
  // StandingsPage's renderTeamCell), i stedet for separate "#"/"Bevægelse"-kolonner.
  const columns = [
    {
      key: "team",
      slot: "name",
      header: t("thTeam"),
      sticky: true,
      render: (row) => {
        const isMe = row.team_id === myTeamId;
        return (
          <span className={standardRows ? NAME_CELL_STANDARD : NAME_CELL}>
            {/* Ejer 23/12: på computeren har plads og ændring hver sin kolonne (rankColumns). */}
            {!standardRows && (
              <>
                <span className={`font-mono font-bold text-sm ${row.global_rank === 1 ? "text-cz-accent-t" : row.global_rank <= 3 ? "text-cz-2" : "text-cz-3"}`}>
                  #{row.global_rank}
                </span>
                <MovementBadge movement={row.movement} t={t} />
              </>
            )}
            {standardRows ? (
              // #9447 (valg A): på smal computer afkortes holdnavnet med "…", så pointene
              // aldrig skæres af. Hele navnet står i title. Loftet følger skærmbredden.
              <span title={row.name} className={NAME_TRUNCATE}>
                <TeamLink id={row.team_id} tab="results" stopPropagation className="font-medium text-cz-1">{row.name}</TeamLink>
              </span>
            ) : (
              <TeamLink id={row.team_id} tab="results" stopPropagation className="font-medium text-cz-1">{row.name}</TeamLink>
            )}
            {isMe && (
              <span className="shrink-0 rounded-full px-1.5 py-0.5 text-3xs font-bold uppercase"
                style={{ backgroundColor: "rgb(var(--me-badge-bg))", color: "rgb(var(--me-badge-fg))" }}>
                {t("youBadge")}
              </span>
            )}
            {row.is_rookie && (
              <span className="shrink-0 rounded border border-cz-accent/30 px-1 py-0.5 text-3xs font-medium uppercase text-cz-accent-t">
                {t("rookieBadge")}
              </span>
            )}
          </span>
        );
      },
    },
    {
      key: "division",
      header: t("thDivision"),
      fold: true,
      foldValue: (row) => t("division", { n: row.division }),
      // Standardrækken er én linje: "Division 1" brydes ikke, tabellen ruller i stedet til siden.
      render: (row) => <span className={standardRows ? "whitespace-nowrap text-xs font-medium" : "text-xs font-medium"} style={{ color: divColor(row.division) }}>{t("division", { n: row.division })}</span>,
    },
    {
      key: "score",
      header: t("thScore"),
      numeric: true,
      render: (row) => <span className="font-bold text-cz-1">{formatNumber(row.global_points)}</span>,
    },
  ];
  // #9329 (ejer 23/12): Plads og Ændring står i egne smalle kolonner allerførst. Kun den færdige
  // tabel på computeren får dem; telefonen og en slukket kontakt bruger `columns` som før.
  const rankColumns = [
    {
      key: "rank", slot: "rank", header: t("thRank"), numeric: true, locked: true,
      render: (row) => <span className="font-bold">{row.global_rank}</span>,
    },
    {
      key: "movement", slot: "rank_change", header: t("thChange"), numeric: true,
      render: (row) => <MovementBadge movement={row.movement} t={t} none="-" />,
    },
  ];
  const standardProps = {
    tableId: "global_rank",
    columns: [...rankColumns, ...columns].map(column => ({ ...column, sheetLabel: column.header })),
    fill: true,
  };

  // #9329 (#9447): division og søgning i tabellens ramme, kun med kontakten tændt på computer.
  // Slukket kontakt og telefon beholder filterlinjen over tabellen.
  const divisionOptions = [
    { value: DIV_ALL, label: `${t("divisionAll")} (${teams.length})` },
    ...divCounts.map(({ div, count }) => ({ value: div, label: `${t("division", { n: div })} (${count})` })),
  ];
  const titleBar = standardRows ? {
    choices: [{
      key: "division",
      ariaLabel: t("divisionSelectLabel"),
      value: divFilter,
      onChange: (e) => setDivFilter(e.target.value === DIV_ALL ? DIV_ALL : Number(e.target.value)),
      options: divisionOptions,
    }],
    search: { value: search, onChange: (e) => setSearch(e.target.value), placeholder: t("searchPlaceholder"), testId: "global-rank-search" },
  } : undefined;
  const emptyState = (
    <EmptyState
      action={null}
      description={null}
      icon={<PodiumIcon className="w-8 h-8 text-cz-3" aria-hidden="true" />}
      title={search ? t("noMatch") : t("noData")}
    />
  );

  // Leder-guld-tint (global_rank===1) + "mig"-ring (samme inset-konvention som
  // StandingsPage's rowProps) + helrække-klik til holdsiden.
  function rowProps(row) {
    const isMe = row.team_id === myTeamId;
    const isLeader = row.global_rank === 1;
    return {
      onClick: () => navigate(`/teams/${row.team_id}?tab=results`),
      // #2795-opfoelgning: markeringen sidder paa cellerne (index.css), ikke som
      // box-shadow paa <tr>. Leder-raekker faar kun kanten, saa guldet bevares.
      className: `cursor-pointer${isLeader ? " bg-cz-accent/8" : ""}${isMe ? (isLeader ? " cz-me-bar" : " cz-me") : ""}`,
    };
  }

  return (
    <div>
      {/* #3104 etape C: formel-forklaringen fra det tidligere PageHeader-subtitle
          som fane-intro (RacePointsPage-mønsteret) — hubben ejer sidehovedet. */}
      <p className="mb-3 text-[13px] text-cz-2">{t("subtitle")}</p>

      {/* Egen placering — fastgjort bånd øverst, altid synlig uanset filter/side (godkendt mockup). */}
      {myRow && (
        <Card className="cz-me-block mb-4 px-4 py-3.5 flex items-center gap-4 flex-wrap">
          <span className="text-3xs font-bold uppercase px-1.5 py-0.5 rounded-full shrink-0"
            style={{ backgroundColor: "rgb(var(--me-badge-bg))", color: "rgb(var(--me-badge-fg))" }}>
            {t("youBadge")}
          </span>
          <span className="font-mono font-bold text-lg text-cz-accent-t">#{myRow.global_rank}</span>
          <MovementBadge movement={myRow.movement} t={t} />
          <span className="font-medium text-cz-1">{myRow.name}</span>
          <span className="text-cz-3 text-xs">{t("division", { n: myRow.division })}</span>
          <span className="font-mono text-cz-2">{formatNumber(myRow.global_points)} {t("scoreUnit")}</span>
        </Card>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-[1fr_280px] gap-4">
        {/* #9329: standardrækken brydes ikke. Kolonnen må derfor blive smallere end
            tabellen, så tabellen ruller til siden i sin ramme i stedet for at skubbe sidepanelet ud. */}
        <div className={standardRows ? "min-w-0" : undefined}>
          {/* Filter-bar (T2-recept): division-select + search Input. #9329 (#9447): med
              kontakten tændt på computer ligger valgene i tabellens ramme (titleBar). */}
          {!standardRows && <div className="mb-4 flex flex-wrap items-center gap-3">
            <Select
              size="sm"
              aria-label={t("divisionSelectLabel")}
              value={divFilter}
              onChange={(e) => setDivFilter(e.target.value === DIV_ALL ? DIV_ALL : Number(e.target.value))}
            >
              <option value={DIV_ALL}>{t("divisionAll")} ({teams.length})</option>
              {divCounts.map(({ div, count }) => (
                <option key={div} value={div}>{t("division", { n: div })} ({count})</option>
              ))}
            </Select>
            <div className="w-60">
              <Input type="text" size="sm" value={search} onChange={e => setSearch(e.target.value)}
                placeholder={t("searchPlaceholder")} />
            </div>
          </div>}

          {filtered.length === 0 && !standardRows ? (
            emptyState
          ) : (
            <>
              <EngineDataTable data-sort-exempt="rangliste: placeringen er selve indholdet"
                engine={tableEngine}
                standardProps={standardProps}
                label={t("title")}
                columns={columns}
                rows={pageRows}
                rowKey={(row) => row.team_id}
                rowProps={rowProps}
                count={t("legendFormula")}
                titleBar={titleBar}
                empty={standardRows ? emptyState : undefined}
              />

              {totalPages > 1 && (
                <div className="mt-3 flex items-center justify-between text-xs text-cz-3">
                  <button disabled={page === 0} onClick={() => setPage(p => Math.max(0, p - 1))}
                    className="px-3 py-1.5 rounded-cz border border-cz-border disabled:opacity-40 disabled:cursor-not-allowed hover:text-cz-1">
                    {t("prevPage")}
                  </button>
                  <span>{t("pageOf", { page: page + 1, total: totalPages })}</span>
                  <button disabled={page >= totalPages - 1} onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}
                    className="px-3 py-1.5 rounded-cz border border-cz-border disabled:opacity-40 disabled:cursor-not-allowed hover:text-cz-1">
                    {t("nextPage")}
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        {/* Sidepaneler — godkendt mockup: "Climbers of the season" + "Best new manager". */}
        <div className="flex flex-col gap-4">
          <SidePanel
            title={t("climbersTitle")}
            rows={climbers}
            emptyLabel={t("climbersEmpty")}
            valueKey="places_gained"
            valueSuffix={t("placesUnit")}
            navigate={navigate}
          />
          <SidePanel
            title={t("bestNewManagerTitle")}
            rows={bestNewManagers}
            emptyLabel={t("bestNewManagerEmpty")}
            valueKey="global_points"
            unitLabel={t("scoreUnit")}
            navigate={navigate}
          />
        </div>
      </div>
    </div>
  );
}
