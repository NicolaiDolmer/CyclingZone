import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import PageHeader from "../ui/PageHeader";
import { SortIndicator } from "../ui/SortableTh";
import { FullTableToggle } from "../ui/MobileTableChips";
import { TABLE, WRAP } from "../ui/dataTableStyles";
import { Tab, TabList, Tabs } from "../ui/Tabs";
import { metrics, readPublicRows, sortRows } from "./publicRows";
import type { Contribution, Metric, Period } from "./publicRows";

type Result = { status: "loading" | "error" } | { status: "ready"; rows: Contribution[] };

function PeriodList({ period }: { period: Period }) {
  const { t } = useTranslation("roadmap", { keyPrefix: "contributions" });
  const { t: common } = useTranslation("common");
  const [fullTable, setFullTable] = useState(false);
  const [result, setResult] = useState<Result>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [column, setColumn] = useState<Metric>("rated");
  const [ascending, setAscending] = useState(false);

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

  function selectColumn(key: Metric) {
    setAscending(key === column ? !ascending : false);
    setColumn(key);
  }
  if (result.status === "loading")
    return (
      <p role="status" className="py-5">
        {t("loading")}
      </p>
    );
  if (result.status === "error")
    return (
      <div role="alert" className="py-5">
        {t("error")}{" "}
        <button
          type="button"
          className="min-h-11 px-3 underline"
          onClick={() => {
            setResult({ status: "loading" });
            setAttempt((value) => value + 1);
          }}
        >
          {t("retry")}
        </button>
      </div>
    );
  if (result.status !== "ready" || !result.rows.length) return <p className="py-5">{t("empty")}</p>;
  const rows = sortRows(result.rows, column, ascending);
  const rowKeys = new Map(result.rows.map((row, index) => [row, index]));
  const metricCell = (key: Metric) => !fullTable && key === "authored" ? "max-sm:hidden" : "";

  return (
    <div className={WRAP}>
      <div className="border-b border-cz-border px-2 pt-2 sm:hidden [&_button]:min-h-11">
        <FullTableToggle fullTable={fullTable} onToggle={() => {
          if (fullTable && column === "authored") selectColumn("rated");
          setFullTable(!fullTable);
        }} />
      </div>
      <table className={`${TABLE} table-fixed text-sm`} data-sortable aria-label={t("title")}>
        <thead className="sticky top-0 z-table-head bg-cz-card">
          <tr className="border-b border-cz-border">
            <th scope="col" className="w-[30%] border-e border-cz-border px-2 text-start text-2xs font-medium text-cz-2 sm:px-4">
              {t("manager")}
            </th>
            {metrics.map((key) => (
              <th
                key={key}
                scope="col"
                aria-sort={column === key ? (ascending ? "ascending" : "descending") : undefined}
                className={`p-0 text-2xs font-medium ${metricCell(key)}`}
              >
                <button
                  type="button"
                  aria-description={common("table.sortable")}
                  onClick={() => selectColumn(key)}
                  className={`min-h-11 w-full px-1 py-2 text-end [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cz-accent-t sm:px-4 ${column === key ? "text-cz-accent-t" : "text-cz-2"}`}
                >
                  {t(key)}
                  <SortIndicator active={column === key} dir={ascending ? "asc" : "desc"} />
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-cz-border">
          {rows.map((row) => (
            <tr key={rowKeys.get(row)}>
              <th scope="row" className="border-e border-cz-border px-2 py-[13px] text-start font-medium [overflow-wrap:anywhere] sm:px-4">
                {row.handle}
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
          <PeriodList key={period} period={period} />
        </div>
      </Tabs>
      <details className="mt-3 text-sm text-cz-2">
        <summary className="min-h-11 cursor-pointer py-3 font-medium text-cz-1">{t("how")}</summary>
        <dl className="max-w-2xl space-y-2 pb-2">
          {metrics.map((key) => (
            <div key={key}>
              <dt className="font-semibold text-cz-1">{t(key)}</dt>
              <dd>{t(`explain.${key}`)}</dd>
            </div>
          ))}
        </dl>
        <p>{t("history")}</p>
      </details>
    </section>
  );
}
