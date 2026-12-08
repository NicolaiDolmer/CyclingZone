import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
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

type Result = { status: "loading" | "error" } | { status: "ready"; rows: Contribution[] };
type TableOptions = { fullTable: boolean; column: SortColumn; ascending: boolean };

function ManagerNameLink({ row }: { row: Contribution }) {
  const pointer = useRef("");
  const name = useRef<HTMLSpanElement>(null);
  const [revealed, setRevealed] = useState(false);

  return (
    <Tooltip label={row.handle} visualOnly open={revealed} dismissOnEscape id={undefined}
      className="[overflow-wrap:anywhere]">
      <Link
        to={`/managers/${row.teamId}`}
        className="flex min-h-11 w-full min-w-0 items-center text-cz-1 underline-offset-2 hover:underline"
        onPointerDown={(event) => { pointer.current = event.pointerType; }}
        onBlur={() => setRevealed(false)}
        onClick={(event) => {
          const label = name.current;
          if (pointer.current === "touch" && event.detail > 0 && !revealed && label && label.scrollWidth > label.clientWidth) {
            event.preventDefault();
            setRevealed(true);
          }
        }}
      >
        <span ref={name} className="truncate">{row.handle}</span>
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
  const [result, setResult] = useState<Result>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const { fullTable, column, ascending } = options;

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
  if (result.status !== "ready" || !result.rows.length) {
    return (
      <EmptyState title={t("empty.planNone.title")} description={t("contributions.empty")} action={
        <Link to="/roadmap?tab=vote" className={`${buttonClass({ variant: "primary", size: "sm" })} min-h-11`}>
          {t("empty.planNone.action")}
        </Link>
      } />
    );
  }

  const rows = sortRows(result.rows, column, ascending, i18n.resolvedLanguage);
  const metricCell = (key: SortColumn) => !fullTable && key === "authored" ? "max-sm:hidden" : "";
  const sortClass = "p-0 text-2xs font-medium [&_button]:min-h-11 [&_button]:px-1 [&_button]:py-2 [&_button]:[overflow-wrap:anywhere] sm:[&_button]:px-4";

  return (
    <div className={WRAP}>
      <div className="border-b border-cz-border px-2 pt-2 sm:hidden [&_button]:min-h-11">
        <FullTableToggle fullTable={fullTable} onToggle={onToggleFullTable} />
      </div>
      <table className={`${TABLE} table-fixed text-sm`} data-sortable aria-label={t("contributions.title")}>
        <thead className="sticky top-0 z-table-head bg-cz-card">
          <tr className="border-b border-cz-border">
            {columns.map((key) => (
              <SortableTh
                key={key}
                sortKey={key}
                sort={column}
                sortDir={ascending ? "asc" : "desc"}
                onSort={onSort}
                className={`${sortClass} ${key === "handle"
                  ? "w-[30%] border-e border-cz-border [&_button]:text-start [&_button]:px-2"
                  : `[&_button]:text-end ${metricCell(key)}`}`}
              >
                {t(`contributions.${key === "handle" ? "manager" : key}`)}
              </SortableTh>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-cz-border">
          {rows.map((row) => (
            <tr key={row.teamId}>
              <th scope="row" className="border-e border-cz-border px-2 py-0.5 text-start font-medium sm:px-4 [&>span]:block">
                <ManagerNameLink row={row} />
              </th>
              {metrics.map((key) => (
                <td key={key} className={`px-1 text-end font-data tabular-nums [overflow-wrap:anywhere] sm:px-4 ${metricCell(key)}`}>
                  {row[key]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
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
