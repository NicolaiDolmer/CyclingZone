import { useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { formatNumber } from "../../lib/intl.js";
import { useTableSort } from "../../lib/useTableSort.js";
import SortableTh from "../ui/SortableTh.jsx";
import Card from "../ui/Card.jsx";
import { UnknownAmount, isAmount } from "./FinanceLoanSummary.tsx";

// #9447 (ny form): løbspræmie-tabellen er flyttet fra Overblik til Historik
// (filteret Præmier). Samme tabel som før: sorterbar på dato og beløb, nyeste
// først, og hele rækken åbner løbet, når race_id findes (#1131, #3808).
const PRIZE_SORT_DESC_FIRST_KEYS = new Set(["date", "amount"]);
type PrizeTx = { id: string; race_id?: string | null; race_name?: string | null; description?: string | null; created_at: string; amount: number | null };

const PRIZE_SORT_ACCESSORS = {
  date: (tx: PrizeTx) => (tx.created_at ? new Date(tx.created_at).getTime() : null),
  amount: (tx: PrizeTx) => (typeof tx.amount === "number" ? tx.amount : null),
};

export default function FinancePrizeTable({ summary, timeAgo }: {
  summary: { seasonNumber: number | null; total: number | null; raceCount: number | null; allTimeTotal: number | null; rows: PrizeTx[] };
  timeAgo: (iso: string) => string;
}) {
  const { t } = useTranslation("finance");
  const navigate = useNavigate();
  const { rows, sort, sortDir, handleSort } = (useTableSort as unknown as (
    rows: PrizeTx[], accessors: typeof PRIZE_SORT_ACCESSORS, opts: Record<string, unknown>,
  ) => { rows: PrizeTx[]; sort: string; sortDir: string; handleSort: (key: string) => void })(summary.rows, PRIZE_SORT_ACCESSORS, {
    initialSort: "date",
    initialDir: "desc",
    descFirstKeys: PRIZE_SORT_DESC_FIRST_KEYS,
  });

  return (
    <Card className="p-[14px] mb-4" data-testid="finance-prize-table">
      <h2 className="text-cz-1 font-semibold text-[15px] leading-[22px]">{t("prizeList.title")}</h2>
      <dl className="mt-2 mb-3 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-[13px] leading-[18px]">
        <dt className="text-cz-2">
          {summary.seasonNumber != null
            ? t("prize.label", { season: summary.seasonNumber })
            : t("prize.labelNoSeason")}
          {/* Kontrol af e4c14870: kendes løbene ikke, står intet antal (aldrig "0 løb"). */}
          {summary.raceCount != null && <>{", "}{t("prize.raceCount", { count: summary.raceCount })}</>}
        </dt>
        <dd className="text-end tabular-nums text-cz-1">{isAmount(summary.total) ? `${formatNumber(summary.total)} CZ$` : <UnknownAmount />}</dd>
        <dt className="text-cz-2">{t("history.allSeasons")}</dt>
        <dd className="text-end tabular-nums text-cz-1">{isAmount(summary.allTimeTotal) ? `${formatNumber(summary.allTimeTotal)} CZ$` : <UnknownAmount />}</dd>
      </dl>
      {rows.length > 0 && (
        <div className="overflow-x-auto">
          <table data-sortable className="w-full text-xs">
            <thead>
              <tr className="border-b border-cz-border">
                <th className="px-3 py-2 text-start text-cz-3 font-normal">{t("prizeList.header.race")}</th>
                <SortableTh sortKey="date" sort={sort} sortDir={sortDir} onSort={handleSort}
                  className="px-3 py-2 text-start">{t("prizeList.header.date")}</SortableTh>
                <SortableTh sortKey="amount" sort={sort} sortDir={sortDir} onSort={handleSort}
                  className="px-3 py-2 text-end">{t("prizeList.header.amount")}</SortableTh>
              </tr>
            </thead>
            <tbody>
              {rows.map((tx) => {
                const clickable = Boolean(tx.race_id);
                return (
                  <tr
                    key={tx.id}
                    onClick={clickable ? () => navigate(`/races/${tx.race_id}`) : undefined}
                    onKeyDown={clickable ? (e: { key: string; preventDefault: () => void }) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        navigate(`/races/${tx.race_id}`);
                      }
                    } : undefined}
                    tabIndex={clickable ? 0 : undefined}
                    role={clickable ? "link" : undefined}
                    title={clickable ? t("prizeList.viewRace") : undefined}
                    className={`border-b border-cz-border last:border-0 ${clickable
                      ? "cursor-pointer hover:bg-cz-subtle/60 focus-visible:bg-cz-subtle/60 focus-visible:outline-hidden"
                      : ""}`}
                  >
                    <td className="px-3 py-2 text-cz-2 font-medium max-w-0 w-full [overflow-wrap:anywhere]">
                      {tx.race_name || tx.description || t("prizeList.fallbackName")}
                    </td>
                    <td className="px-3 py-2 text-cz-3 whitespace-nowrap">{timeAgo(tx.created_at)}</td>
                    <td className="px-3 py-2 text-end tabular-nums font-semibold text-cz-success-t whitespace-nowrap">
                      {/* Kontrol af f28a0093: et ukendt beløb er en streg, aldrig +0. */}
                      {isAmount(tx.amount) ? `+${formatNumber(tx.amount)} CZ$` : <UnknownAmount className="font-normal text-cz-2" />}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
