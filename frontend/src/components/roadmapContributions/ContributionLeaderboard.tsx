import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { useIsMobileViewport } from "../../hooks/useMediaQuery";
import EmptyState from "../ui/EmptyState";
import ErrorState from "../ui/ErrorState";
import { FullTableToggle } from "../ui/MobileTableChips";
import PageHeader from "../ui/PageHeader";
import { SkeletonLines } from "../ui/Skeleton";
import SortableTh from "../ui/SortableTh";
import { Tab, TabList, Tabs } from "../ui/Tabs";
import Tooltip from "../ui/Tooltip";
import { buttonClass } from "../ui/buttonStyles";
import { TABLE, WRAP } from "../ui/dataTableStyles";
import { columns, metrics, readPublicRows, sortRows } from "./publicRows";
import type { Contribution, Period, SortColumn } from "./publicRows";

type Result = { status: "loading" } | { status: "error" } | { status: "ready"; rows: Contribution[] };
type TableOptions = { fullTable: boolean; column: SortColumn; ascending: boolean };

function isNameClipped(label: HTMLElement) {
  return label.scrollHeight > label.clientHeight || label.scrollWidth > label.clientWidth;
}

function ManagerNameLink({ row }: { row: Contribution }) {
  const pointer = useRef("");
  const name = useRef<HTMLSpanElement>(null);
  const [clipped, setClipped] = useState(false);
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    const label = name.current;
    if (!label) return;
    const measure = () => setClipped(isNameClipped(label));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(label);
    return () => observer.disconnect();
  }, [row.handle]);

  return (
    <Tooltip label={row.handle} visualOnly disabled={!clipped} open={revealed} dismissOnEscape
      anchorClassName="block" className="[overflow-wrap:anywhere]">
      <Link
        to={`/managers/${row.teamId}`}
        className="flex min-h-11 w-full min-w-0 items-center text-cz-1 underline-offset-2 hover:underline"
        onPointerDown={(event) => { pointer.current = event.pointerType; }}
        onBlur={() => setRevealed(false)}
        onClick={(event) => {
          const label = name.current;
          if (pointer.current === "touch" && event.detail > 0 && !revealed && label && isNameClipped(label)) {
            event.preventDefault();
            setRevealed(true);
          }
        }}
      >
        <span ref={name} className="truncate [@media(max-width:640px)]:line-clamp-2 [@media(max-width:640px)]:whitespace-normal [@media(max-width:640px)]:[overflow-wrap:anywhere]">{row.handle}</span>
      </Link>
    </Tooltip>
  );
}

function PeriodList({
  period, options, onSort, onToggleFullTable,
}: {
  period: Period;
  options: TableOptions;
  onSort: (key: string) => void;
  onToggleFullTable: () => void;
}) {
  const { t, i18n } = useTranslation("roadmap");
  const { t: common } = useTranslation("common");
  const mobile = useIsMobileViewport();
  const [result, setResult] = useState<Result>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const { fullTable, column, ascending } = options;
  const compact = mobile && !fullTable;
  const scrollable = mobile && fullTable;

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`/api/local-roadmap-contributions?period=${period}`, {
          credentials: "omit",
          signal: controller.signal,
          headers: { Accept: "application/json" },
        });
        if (!response.ok) throw new Error("Leaderboard request failed");
        const rows = readPublicRows(await response.json());
        if (!controller.signal.aborted) setResult({ status: "ready", rows });
      } catch {
        if (!controller.signal.aborted) setResult({ status: "error" });
      }
    }
    void load();
    return () => controller.abort();
  }, [period, attempt]);

  if (result.status === "loading") {
    return (
      <div role="status" aria-label={t("contributions.loading")} className={`${WRAP} p-4`}>
        <SkeletonLines />
      </div>
    );
  }
  if (result.status === "error") {
    return (
      <ErrorState title={t("contributions.error")} action={
        <button type="button" className={`${buttonClass({ variant: "secondary", size: "sm" })} min-h-11`}
          onClick={() => {
            setResult({ status: "loading" });
            setAttempt((value) => value + 1);
          }}>
          {t("contributions.retry")}
        </button>
      } />
    );
  }
  if (!result.rows.length) {
    return (
      <EmptyState title={t("contributions.emptyTitle")} description={t("contributions.empty")} action={
        <Link to="/roadmap?tab=vote" className={`${buttonClass({ variant: "primary", size: "sm" })} min-h-11`}>
          {t("contributions.emptyAction")}
        </Link>
      } />
    );
  }

  const rows = sortRows(result.rows, column, ascending, i18n.resolvedLanguage);
  const metricCell = (key: SortColumn) => compact && key === "authored" ? "hidden" : "";
  const sortClass = "p-0 text-2xs font-medium [&_button]:min-h-11 [&_button]:py-2 [&_button]:[overflow-wrap:normal] [&_button]:[word-break:normal]";

  return (
    <div className={`${WRAP} ${compact ? "max-[375px]:-mx-2" : ""}`}>
      {mobile && <div className="border-b border-cz-border px-2 pt-2 [&_button]:min-h-11">
        <FullTableToggle fullTable={fullTable} onToggle={onToggleFullTable} />
      </div>}
      <div
        className={scrollable ? "overflow-x-auto overscroll-x-contain scroll-ps-[10.2rem] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cz-accent-t" : undefined}
        role={scrollable ? "region" : undefined}
        aria-label={scrollable ? common("table.fullTable") : undefined}
        tabIndex={scrollable ? 0 : undefined}
      >
        <table className={`${TABLE} ${compact ? "table-auto" : "table-fixed"} text-sm ${scrollable ? "min-w-[34rem]" : ""}`} data-sortable aria-label={t("contributions.title")}>
          <thead className="sticky top-0 z-table-head bg-cz-card">
            <tr className="border-b border-cz-border">
              {columns.map((key) => {
                const header = t(`contributions.${key === "handle" ? "manager" : key}`);
                const shortened = compact && key !== "handle" && key !== "authored";
                return <SortableTh
                  key={key}
                  sortKey={key}
                  sort={column}
                  sortDir={ascending ? "asc" : "desc"}
                  onSort={onSort}
                  ariaLabel={shortened ? header : undefined}
                  title={shortened ? header : undefined}
                  className={`${sortClass} ${key === "handle"
                    ? `${compact ? "w-[46%]" : "w-[30%]"} border-e border-cz-border [&_button]:text-start [&_button]:px-2 sm:[&_button]:px-4 ${scrollable ? "sticky left-0 z-table-corner bg-cz-card" : ""}`
                    : `[&_button]:text-end ${compact ? "[&_button]:min-w-11 [&_button]:pe-2 max-[375px]:font-data max-[375px]:tracking-tight" : "[&_button]:px-1 sm:[&_button]:px-4"} ${metricCell(key)}`}`}
                >
                  {shortened ? <span className="block">{t(`contributions.short.${key}`)}</span> : header}
                </SortableTh>;
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-cz-border">
            {rows.map((row) => (
              <tr key={row.teamId}>
                <th scope="row" className={`border-e border-cz-border px-2 py-0.5 text-start font-medium sm:px-4 ${scrollable ? "sticky left-0 z-table-col bg-cz-card" : ""}`}>
                  <ManagerNameLink row={row} />
                </th>
                {metrics.map((key) => (
                  <td key={key} className={`px-2 text-end font-data tabular-nums [overflow-wrap:anywhere] sm:px-4 ${metricCell(key)}`}>
                    {row[key]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function ContributionLeaderboard() {
  const { t } = useTranslation("roadmap", { keyPrefix: "contributions" });
  const tabId = useId();
  const [period, setPeriod] = useState<Period>("season");
  const [options, setOptions] = useState<TableOptions>({ fullTable: false, column: "rated", ascending: false });

  function selectColumn(key: string) {
    const column = columns.find((candidate) => candidate === key);
    if (!column) return;
    setOptions((current) => ({
      ...current, column, ascending: column === current.column ? !current.ascending : column === "handle",
    }));
  }

  function toggleFullTable() {
    setOptions((current) => current.fullTable && current.column === "authored"
      ? { fullTable: false, column: "rated", ascending: false }
      : { ...current, fullTable: !current.fullTable });
  }

  return (
    <section className="mx-auto max-w-[1600px] pb-16 text-cz-1">
      <PageHeader title={t("title")} />
      <Tabs value={period} onChange={setPeriod}>
        <TabList label={t("period")}>
          {(["season", "all"] as const).map((key) => (
            <Tab key={key} id={`${tabId}-${key}`} value={key} className="min-h-11">
              {t(key)}
            </Tab>
          ))}
        </TabList>
        <div role="tabpanel" aria-labelledby={`${tabId}-${period}`} className="mt-3">
          <PeriodList key={period} period={period} options={options} onSort={selectColumn} onToggleFullTable={toggleFullTable} />
        </div>
      </Tabs>
      <p className="mt-3 text-sm text-cz-2">{t("history")}</p>
    </section>
  );
}
