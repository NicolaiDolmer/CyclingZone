import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import PageHeader from "../ui/PageHeader";
import SortableTh from "../ui/SortableTh";
import { Tab, TabList, Tabs } from "../ui/Tabs";
import { metrics, readPublicRows, sortRows } from "./publicRows";
import type { Contribution, Metric, Period } from "./publicRows";

type Result = { status: "loading" | "error" } | { status: "ready"; rows: Contribution[] };

function PeriodList({ period }: { period: Period }) {
  const { t } = useTranslation("roadmap", { keyPrefix: "contributions" });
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

  function selectColumn(key: string) {
    if (!metrics.includes(key as Metric)) return;
    setAscending(key === column ? !ascending : false);
    setColumn(key as Metric);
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
  return (
    <>
      <div className="my-3 flex items-center gap-2 md:hidden">
        <label htmlFor="contribution-sort" className="text-sm text-cz-2">
          {t("sort")}
        </label>
        <select
          id="contribution-sort"
          value={column}
          className="min-h-11 min-w-0 flex-1 rounded-cz border border-cz-border bg-cz-card px-2 text-sm"
          onChange={(e) => {
            setColumn(e.target.value as Metric);
            setAscending(false);
          }}
        >
          {metrics.map((key) => (
            <option key={key} value={key}>
              {t(key)}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="min-h-11 min-w-11 rounded-cz border border-cz-border px-2 text-sm"
          onClick={() => setAscending((value) => !value)}
        >
          {t(ascending ? "lowest" : "highest")}
        </button>
      </div>
      <ol
        className="divide-y divide-cz-border rounded-cz border border-cz-border bg-cz-card md:hidden"
        aria-label={t("title")}
      >
        {rows.map((row) => (
          <li key={row.handle} className="p-3">
            <strong className="break-words font-data text-base">{row.handle}</strong>
            <dl className="mt-1 grid grid-cols-2 gap-x-5 gap-y-1">
              {metrics.map((key) => (
                <div key={key} className="flex items-baseline justify-between gap-1">
                  <dt className="text-xs text-cz-2">{t(key)}</dt>
                  <dd className="font-data text-sm font-semibold tabular-nums">{row[key]}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ol>
      <div className="mt-3 hidden rounded-cz border border-cz-border bg-cz-card md:block">
        <table className="w-full table-fixed text-sm" aria-label={t("title")}>
          <thead>
            <tr className="border-b border-cz-border">
              <th scope="col" className="w-[30%] px-4 text-start font-semibold">
                {t("manager")}
              </th>
              {metrics.map((key) => (
                <SortableTh
                  key={key}
                  sortKey={key}
                  sort={column}
                  sortDir={ascending ? "asc" : "desc"}
                  onSort={selectColumn}
                  className="px-2 text-end [&_button]:min-h-11 [&_button]:min-w-11"
                >
                  {t(key)}
                </SortableTh>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-cz-border">
            {rows.map((row) => (
              <tr key={row.handle}>
                <th scope="row" className="break-words px-4 py-3 text-start font-medium">
                  {row.handle}
                </th>
                {metrics.map((key) => (
                  <td key={key} className="px-2 text-end font-data tabular-nums">
                    {row[key]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export default function ContributionLeaderboard() {
  const { t } = useTranslation("roadmap", { keyPrefix: "contributions" });
  const [period, setPeriod] = useState<Period>("season");
  return (
    <section className="mx-auto max-w-[1600px] px-4 pt-7 pb-16 text-cz-1 sm:px-8">
      <PageHeader title={t("title")} subtitle={t("intro")} />
      <Tabs value={period} onChange={setPeriod}>
        <TabList label={t("period")}>
          {(["season", "all"] as const).map((key) => (
            <Tab key={key} value={key} className="min-h-11">
              {t(key)}
            </Tab>
          ))}
        </TabList>
        <div role="tabpanel" aria-label={t(period)}>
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
