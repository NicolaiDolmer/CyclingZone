// #9447 · Oekonomis nye Overblik, bygget efter ejerens tegning okon2 (17/12,
// pr-screens/9479-skitse paa grenen docs/9479-okonomi-skitse).
//
// Tre kort: "Hvad har jeg" (Balance), "hvad faar jeg" (Denne saeson | Naeste
// saeson) og "hvad skylder jeg" (FinanceLoanSummary). Linjer med en pil kan
// foldes ud; tallene kommer fra financeOverviewModel.ts, der aldrig gaetter et tal.
//
// TASTE: hairline-kort med 14 px luft, ingen kort i kort, ingen guld paa tal,
// tabulaere tal, 44 px trykflader, kurven i een neutral farve med slutpunktet
// markeret (P2), ingen VERSALER og ingen "·"-kaeder.
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import Card from "../ui/Card.jsx";
import { Segmented } from "../ui/Segmented.jsx";
import Select from "../ui/Select.jsx";
import IconBase from "../ui/icons/IconBase.jsx";
import { AlertTriangleIcon, ChevronDownIcon, ChevronRightIcon, ChevronUpIcon } from "../ui/icons/index.jsx";
import RiderNameCell from "../rider/RiderNameCell.jsx";
import RaceLink from "../RaceLink.jsx";
import { formatNumber } from "../../lib/intl.js";
import { renderBackendMessage } from "../../lib/backendMessage";
import { endsInKey, type LockedSales } from "./lockedSalesModel.ts";
import type { BalancePoint, DetailRow, FinanceTx, LastDay, Ledger, LedgerLine } from "./financeOverviewModel.ts";

type T = (key: string, options?: Record<string, unknown>) => string;

/** "+84.000" / "−24.910" (rigtigt minustegn, som i tegningen). */
export function signed(value: number): string {
  const sign = value > 0 ? "+" : value < 0 ? "−" : "";
  return `${sign}${formatNumber(Math.abs(value))}`;
}

function amountTone(value: number): string {
  return value >= 0 ? "text-cz-success-t" : "text-cz-danger";
}

/** Spoergsmaalstegnet i sidehovedet (ikonet findes ikke i kittet; samme streg som kittets ikoner). */
export function HelpCircleIcon(props: { size?: number; className?: string }) {
  return (
    <IconBase {...props} title={undefined}>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 9.2a2.6 2.6 0 1 1 3.6 2.4c-.8.4-1.1.9-1.1 1.8M12 16.6v.2" />
    </IconBase>
  );
}

/** En linje med pil, der kan foldes ud. Hele linjen er knappen (44 px). */
function FoldRow({ label, value, strong = false, children, onOpen }: {
  label: ReactNode;
  value?: ReactNode;
  strong?: boolean;
  children?: ReactNode;
  onOpen?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const expandable = children != null && children !== false;
  const Chevron = open ? ChevronUpIcon : ChevronDownIcon;
  const valueEl = value != null && (
    <span className={`shrink-0 whitespace-nowrap tabular-nums ${strong ? "font-semibold" : "font-medium"}`}>{value}</span>
  );
  if (!expandable) {
    return (
      <div className="flex min-h-11 items-center gap-2 border-t border-cz-border py-1 text-sm text-cz-1">
        <span className="flex-1 min-w-0 break-words">{label}</span>
        {valueEl}
        <span className="w-4 shrink-0" aria-hidden="true" />
      </div>
    );
  }
  return (
    <div className="border-t border-cz-border">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          if (!open) onOpen?.();
          setOpen(!open);
        }}
        className="flex w-full min-h-11 items-center gap-2 py-1 text-start text-sm text-cz-1 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-cz-accent"
      >
        {/* Kontrol af f28a0093: lange navne brydes; tallet står samlet. */}
        <span className="flex-1 min-w-0 break-words">{label}</span>
        {valueEl}
        <Chevron size={16} aria-hidden="true" className="shrink-0 text-cz-3" />
      </button>
      {open && <div id={panelId} className="pb-1.5">{children}</div>}
    </div>
  );
}

/** En underlinje i en udfoldning: 13 px, beloebet flugter med linjens tal. */
function SubRow({ label, value, level }: { label: ReactNode; value?: ReactNode; level?: "race" | "rider" }) {
  const tone = level === "race" ? "text-cz-1 font-medium" : "text-cz-2";
  return (
    <div className={`flex min-h-7 items-center gap-3 pe-6 text-[13px] leading-[18px] ${level === "rider" ? "ps-6" : "ps-3"} ${tone}`}>
      <span className="flex-1 min-w-0 break-words">{label}</span>
      {value != null && <span className="shrink-0 whitespace-nowrap tabular-nums">{value}</span>}
    </div>
  );
}

function SubNote({ children }: { children: ReactNode }) {
  return <p className="pe-6 ps-3 py-1 text-[13px] leading-[18px] text-cz-2">{children}</p>;
}

/** Tal i en note formateres; `rate` er et beloeb i CZ$ (regnestykket for driften). */
function noteParams(params: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!params) return params;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params)) {
    out[key] = typeof value === "number" ? (key === "rate" ? `${formatNumber(value)} CZ$` : formatNumber(value)) : value;
  }
  return out;
}

function translateDetail(t: T, row: DetailRow): { label: string; value: string | null; note: string | null } {
  const params: Record<string, unknown> = { ...(row.params ?? {}) };
  if (typeof params.classificationKey === "string") params.classification = t(params.classificationKey);
  const displayAmount = row.display?.params?.amount;
  const value = row.display
    ? (typeof displayAmount === "number" && Number.isFinite(displayAmount)
      ? t(row.display.key, { ...row.display.params, amount: formatNumber(displayAmount) })
      : null)
    : typeof row.amount === "number"
      ? signed(row.amount)
      : null;
  if (row.label === "finance:ledger.range") {
    params.low = formatNumber(Number(params.low));
    params.high = formatNumber(Number(params.high));
  }
  return {
    label: row.rawLabel ?? (row.label ? t(row.label, params) : ""),
    value,
    note: row.note ? t(row.note.key, noteParams(row.note.params)) : null,
  };
}

function DetailRows({ t, rows }: { t: T; rows: DetailRow[] }) {
  return (
    <>
      {rows.map((row) => {
        const { label, value, note } = translateDetail(t, row);
        return (
          <div key={row.key}>
            {label && <SubRow label={label} value={value == null && (row.amount === null || row.display) ? <Dash t={t} /> : value} level={row.level} />}
            {note && <SubNote>{note}</SubNote>}
          </div>
        );
      })}
    </>
  );
}

// ── Kurven ──────────────────────────────────────────────────────────────────

const CURVE_W = 302;
const CURVE_H = 58;

/**
 * Saldoen over saesonen. Een neutral streg, slutpunktet markeret, en hairline som
 * bund. Tastatur og skaermlaeser laeser kurven som een saetning (fokuserbar).
 */
export function BalanceSparkline({ points, label }: { points: BalancePoint[]; label: string }) {
  if (points.length < 2) return null;
  const first = points[0].at;
  const last = points[points.length - 1].at;
  const span = Math.max(1, last - first);
  const values = points.map((p) => p.balance);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = Math.max(1, max - min);
  const pad = 4;
  const x = (at: number) => ((at - first) / span) * (CURVE_W - 3);
  const y = (balance: number) => pad + (1 - (balance - min) / range) * (CURVE_H - 2 * pad - 2);
  const d = `M${points.map((p) => `${x(p.at).toFixed(1)} ${y(p.balance).toFixed(1)}`).join(" L")}`;
  const end = points[points.length - 1];
  return (
    <svg
      viewBox={`0 0 ${CURVE_W} ${CURVE_H}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
      tabIndex={0}
      className="my-2 block h-[58px] w-full overflow-visible rounded-cz focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cz-accent"
      data-testid="finance-balance-curve"
    >
      <path d={`M0 ${CURVE_H - 0.5}H${CURVE_W}`} className="stroke-cz-border" vectorEffect="non-scaling-stroke" />
      <path d={d} fill="none" strokeWidth="1.75" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" className="stroke-cz-2" />
      <circle cx={x(end.at)} cy={y(end.balance)} r="3" className="fill-cz-1" />
    </svg>
  );
}

// ── Kort 1: Balance ─────────────────────────────────────────────────────────

export function FinanceBalanceCard({
  balance, market, points, lastDay, lockedSales, txLabel, onTrack, lastRace = null, division = null,
}: {
  /** Saldoen fra den faelles holdforespoergsel; null = ukendt (en streg). */
  balance: number | null;
  /** Sidemenuens useMarketBalance: til raadighed og laast i bud, samme tal og samme regel. */
  market: { mode: string; value: number | null; locked: number } | null;
  /** Holdets division, som stod ved saldoen paa main. */
  division?: number | string | null;
  points: BalancePoint[];
  lastDay: LastDay | null;
  lockedSales: LockedSales;
  txLabel: (tx: FinanceTx) => ReactNode;
  onTrack?: (event: string, props?: Record<string, unknown>) => void;
  /** Seneste loebspraemie: stod foer fremme paa Overblik (loebspraemie-listen). */
  lastRace?: { raceId: string; name: string; amount: number | null } | null;
}) {
  const { t: rawT } = useTranslation(["finance", "dashboard"]);
  const t = rawT as unknown as T;
  const curveLabel = points.length >= 2
    ? t("finance:balance.curveAria", {
        start: formatNumber(points[0].balance),
        end: formatNumber(points[points.length - 1].balance),
        low: formatNumber(Math.min(...points.map((p) => p.balance))),
        high: formatNumber(Math.max(...points.map((p) => p.balance))),
      })
    : "";
  return (
    <Card className="px-[14px] pt-[14px] pb-1" data-tour="finance-balance" data-testid="finance-balance-card">
      <h2 className="text-[15px] leading-[22px] font-semibold text-cz-1">{t("finance:balance.label")}</h2>
      <p className={`text-[28px] leading-9 font-bold tabular-nums ${balance != null && balance < 0 ? "text-cz-danger" : "text-cz-1"}`}>
        {balance == null ? <Dash t={t} /> : `${formatNumber(balance)} CZ$`}
      </p>
      {/* Samme tal som sidemenuen (useMarketBalance): kendes bindingen ikke, staar linjen ikke. */}
      {market?.mode === "available" && market.value != null && market.locked > 0 && (
        <p className="text-[13px] leading-[18px] text-cz-2 tabular-nums">
          {t("finance:balance.availableLocked", {
            available: formatNumber(market.value),
            locked: formatNumber(market.locked),
          })}
        </p>
      )}
      {division != null && division !== "" && (
        <p className="text-[13px] leading-[18px] text-cz-2">{t("finance:balance.division", { division })}</p>
      )}
      <BalanceSparkline points={points} label={curveLabel} />
      {lastDay && (
        <FoldRow
          label={t("finance:balance.lastDay")}
          value={signed(lastDay.delta)}
          onOpen={() => onTrack?.("last_day")}
        >
          {lastDay.postings.map((tx) => (
            // Kontrol af e4c14870: et ukendt beløb er en streg, aldrig +0.
            <SubRow key={tx.id} label={txLabel(tx)} value={typeof tx.amount === "number" && Number.isFinite(tx.amount) ? signed(tx.amount) : <Dash t={t} />} />
          ))}
        </FoldRow>
      )}
      {lastRace && (
        <div className="flex min-h-11 items-center gap-2 border-t border-cz-border py-2 text-sm text-cz-1" data-testid="finance-last-race">
          {/* Kontrol af f28a0093: lange løbsnavne brydes, de klippes ikke. */}
          <span className="flex-1 min-w-0 break-words">
            {t("finance:balance.lastRace")},{" "}
            <RaceLink id={lastRace.raceId} stage={undefined} state={undefined} className="hover:text-cz-accent-t">{lastRace.name}</RaceLink>
          </span>
          <span className="shrink-0 font-medium tabular-nums">{lastRace.amount == null ? <Dash t={t} /> : signed(lastRace.amount)}</span>
          <span className="w-4 shrink-0" aria-hidden="true" />
        </div>
      )}
      {lockedSales.total > 0 && (
        <FoldRow
          label={(() => {
            // Den naermeste udbetaling staar i selve raekken (stod fremme paa Overblik foer).
            const days = lockedSales.sales.map((sale) => sale.daysLeft).filter((d): d is number => d != null && Number.isFinite(d) && d >= 0);
            const soonest = endsInKey(days.length > 0 ? Math.min(...days) : null);
            return (
              <>
                {t("finance:balance.lockedSalesLine")}
                {soonest && (
                  <span className="ms-2 text-[13px] text-cz-2">
                    {t(`finance:${soonest.key}`, soonest.count == null ? undefined : { count: soonest.count })}
                  </span>
                )}
              </>
            );
          })()}
          value={`+${formatNumber(lockedSales.total)}`}
          onOpen={() => onTrack?.("locked_sales")}
        >
          {lockedSales.sales.map((sale) => {
            const ends = endsInKey(sale.daysLeft);
            const endsText = ends ? t(`finance:${ends.key}`, ends.count == null ? undefined : { count: ends.count }) : null;
            return (
              <div key={sale.id} className="flex items-start gap-3 py-1 pe-6 ps-3 text-[13px] leading-[18px]">
                {/* Kontrol af e4c14870: lange ubrudte navne brydes i rækken, de løber ikke ud. */}
                <span className="flex-1 min-w-0 text-cz-1 [overflow-wrap:anywhere]">
                  {sale.riders.map((r, i) => (
                    <span key={r.id}>
                      {i > 0 ? ", " : null}
                      <RiderNameCell id={r.id} name={r.name} wrap className="text-cz-1 hover:text-cz-accent-t" />
                    </span>
                  ))}
                  {(sale.race || endsText) && (
                    <span className="block text-cz-2">
                      {sale.race ? <RaceLink id={sale.race.id} stage={undefined} state={undefined} className="hover:text-cz-accent-t">{sale.race.name}</RaceLink> : null}
                      {sale.race && endsText ? ", " : null}
                      {endsText}
                    </span>
                  )}
                </span>
                <span className="shrink-0 whitespace-nowrap tabular-nums text-cz-1">{typeof sale.amount === "number" && Number.isFinite(sale.amount) ? formatNumber(sale.amount) : <Dash t={t} />}</span>
              </div>
            );
          })}
          <SubNote>{t("finance:lockedSalesBox.payout")}</SubNote>
        </FoldRow>
      )}
    </Card>
  );
}

// ── Kort 2: Denne saeson | Naeste saeson ────────────────────────────────────

type ForecastRow = {
  season_number: number;
  is_estimate?: boolean;
  projected_sponsor?: number | null;
  prize_low?: number | null;
  prize_high?: number | null;
  projected_salary?: number | null;
  projected_loan_interest?: number | null;
  projected_net?: number | null;
  ending_balance?: number | null;
  risk_tier?: string | null;
};

/**
 * Et tal, serveren ikke kender (null), vises som en streg, aldrig som 0 og aldrig
 * som et maerke (#9526). Skaermlaesere hoerer "Ingen prognose".
 */
function Dash({ t }: { t: T }) {
  return (
    <span className="font-normal text-cz-2">
      <span aria-hidden="true">–</span>
      <span className="sr-only">{t("dashboard:forecast.missing.notForecast")}</span>
    </span>
  );
}

const TIER_TEXT: Record<string, string> = {
  green: "text-cz-success-t",
  yellow: "text-cz-warning-t",
  red: "text-cz-danger",
};

/**
 * Det vandrette rul i tabellen: et navngivet omraade, der kan naas med tastaturet,
 * og en svag kant mod hoejre, saa laenge der er mere at se (kontrol 17/12, telefon).
 */
function ScrollRegion({ label, moreLabel, children }: { label: string; moreLabel: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const check = useCallback(() => {
    const el = ref.current;
    if (el) setMore(el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
  }, []);
  useEffect(() => {
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, [check, children]);
  return (
    <div className="relative">
      <div
        ref={ref}
        role="region"
        aria-label={label}
        tabIndex={0}
        onScroll={check}
        className="overflow-x-auto rounded-cz focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cz-accent"
        data-testid="finance-multiseason-scroll"
      >
        {children}
      </div>
      {/* Samme maerke som kittets tabel (DataTable): opak kortbaggrund og en hairline
          mod venstre i overskriftsbaandet, ingen gradient og ingen skygge (TASTE §3). */}
      {more && (
        <div
          className="pointer-events-none absolute end-0 top-0 flex h-6 items-center border-s border-cz-border bg-cz-card px-1.5 text-cz-3"
          title={moreLabel}
          data-testid="finance-multiseason-more"
        >
          <ChevronRightIcon size={14} aria-hidden="true" />
        </div>
      )}
    </div>
  );
}

/** "Flere saesoner": samme fremskrivning som foer (2-5 saesoner), nu i udfoldningen. */
function ForecastError({ t, onRetry }: { t: T; onRetry?: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1 text-cz-2" role="alert" data-testid="finance-forecast-error">
      <span className="min-w-0 break-words">{t("finance:ledger.forecastError")}</span>
      {onRetry && (
        <button type="button" onClick={onRetry}
          className="min-h-11 text-cz-accent-t hover:underline focus-visible:outline-2 focus-visible:outline-cz-accent">
          {t("finance:loadError.retry")}
        </button>
      )}
    </div>
  );
}

function MultiSeason({ t, horizon, onHorizon, rows, summary, nextNumber, loading, error = false, onRetry }: {
  t: T;
  nextNumber: number | null;
  horizon: number;
  onHorizon: (n: number) => void;
  rows: ForecastRow[];
  summary: { total_net?: number | null; ending_balance?: number | null; worst_risk_tier?: string | null; from_season?: number | null; to_season?: number | null } | null;
  /** Mens prognosen hentes, staar det her (som foer), ikke en tom tabel. */
  loading: boolean;
  /** Kontrol af e4c14870: det nyeste opslag fejlede; det gamle svar staar ikke under den nye horisont. */
  error?: boolean;
  onRetry?: () => void;
}) {
  const selectId = useId();
  const cell = (value: number | null | undefined) =>
    typeof value === "number" ? signed(value) : <Dash t={t} />;
  const plain = (value: number | null | undefined) =>
    typeof value === "number" ? formatNumber(value) : <Dash t={t} />;
  const worstTier = summary?.worst_risk_tier && TIER_TEXT[summary.worst_risk_tier] ? summary.worst_risk_tier : null;
  return (
    <div className="pb-2 ps-3 pe-0 text-[13px]">
      <div className="flex items-center gap-2 py-1">
        <label htmlFor={selectId} className="text-cz-2">{t("dashboard:forecast.horizon.label")}</label>
        <Select id={selectId} size="sm" value={horizon} onChange={(e: { target: { value: string } }) => onHorizon(Number(e.target.value))}>
          {/* Som main: 1 saeson vender tilbage til een saeson (kontrol 17/12). */}
          {[1, 2, 3, 4, 5].map((n) => (
            <option key={n} value={n}>{t("dashboard:forecast.horizon.option", { count: n })}</option>
          ))}
        </Select>
        {/* Som main (kontrol af f28a0093): horisontens sæsoner står ved vælgeren. */}
        {!loading && !error && typeof summary?.from_season === "number" && typeof summary?.to_season === "number" && (
          <span className="text-cz-3 text-xs tabular-nums" data-testid="finance-horizon-range">
            {t("dashboard:forecast.horizon.rangeSuffix", { from: summary.from_season, to: summary.to_season })}
          </span>
        )}
      </div>
      {loading && (
        <p className="py-1 text-cz-2" data-testid="finance-forecast-loading">{t("dashboard:forecast.loading")}</p>
      )}
      {!loading && error && <ForecastError t={t} onRetry={onRetry} />}
      {!loading && !error && rows.length > 1 && (
        <ScrollRegion label={t("finance:ledger.moreSeasons")} moreLabel={t("common:table.moreRight")}>
          <table data-sort-exempt="Multi-saeson fremskrivning i kronologisk orden (2-5 raekker)" className="w-full text-xs">
            <thead>
              <tr className="text-cz-2 text-start">
                <th className="py-1 pe-2 text-start font-normal">{t("dashboard:forecast.multiSeason.headers.season")}</th>
                <th className="py-1 px-2 text-end font-normal">{t("dashboard:forecast.multiSeason.headers.sponsor")}</th>
                <th className="py-1 px-2 text-end font-normal">{t("dashboard:forecast.multiSeason.headers.prize")}</th>
                <th className="py-1 px-2 text-end font-normal">{t("dashboard:forecast.multiSeason.headers.salary")}</th>
                <th className="py-1 px-2 text-end font-normal">{t("dashboard:forecast.multiSeason.headers.interest")}</th>
                <th className="py-1 px-2 text-end font-normal">{t("dashboard:forecast.multiSeason.headers.net")}</th>
                {/* Saldo slut er et skoen (kontrol 17/12): samme maerke som skoensraekkerne. */}
                <th className="py-1 px-2 text-end font-normal whitespace-nowrap">
                  {t("dashboard:forecast.multiSeason.headers.endBalance")}
                  <span className="ms-1" title={t("dashboard:forecast.multiSeason.estimateTooltip")}>
                    {t("dashboard:forecast.multiSeason.estimateMark")}
                  </span>
                </th>
                <th className="py-1 ps-2 text-end font-normal">{t("dashboard:forecast.multiSeason.headers.risk")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const tier = row.risk_tier && TIER_TEXT[row.risk_tier] ? row.risk_tier : null;
                return (
                  <tr key={row.season_number} className="border-t border-cz-border tabular-nums">
                    <td className="py-1 pe-2 text-cz-1 font-medium whitespace-nowrap">
                      {t("finance:history.option", { number: row.season_number })}
                      {row.is_estimate && (
                        <span className="text-cz-2 ms-1" title={t("dashboard:forecast.multiSeason.estimateTooltip")}>
                          {t("dashboard:forecast.multiSeason.estimateMark")}
                        </span>
                      )}
                    </td>
                    <td className="py-1 px-2 text-end">{cell(row.projected_sponsor)}</td>
                    <td className="py-1 px-2 text-end whitespace-nowrap">
                      {typeof row.prize_low === "number" && typeof row.prize_high === "number"
                        ? `${formatNumber(row.prize_low)}–${formatNumber(row.prize_high)}`
                        : <Dash t={t} />}
                    </td>
                    <td className="py-1 px-2 text-end">{cell(row.projected_salary)}</td>
                    <td className="py-1 px-2 text-end">{cell(row.projected_loan_interest)}</td>
                    <td className={`py-1 px-2 text-end font-semibold ${amountTone(Number(row.projected_net) || 0)}`}>{cell(row.projected_net)}</td>
                    <td className="py-1 px-2 text-end text-cz-1">{plain(row.ending_balance)}</td>
                    <td className={`py-1 ps-2 text-end ${tier ? TIER_TEXT[tier] : ""}`}>
                      {tier ? t(`dashboard:forecast.tier.${tier}.label`) : <Dash t={t} />}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            {summary && (
              <tfoot>
                <tr className="border-t border-cz-border font-semibold tabular-nums">
                  <td className="py-1 pe-2 text-cz-1">{t("dashboard:forecast.multiSeason.total")}</td>
                  <td colSpan={4}></td>
                  <td className={`py-1 px-2 text-end ${amountTone(Number(summary.total_net) || 0)}`}>{cell(summary.total_net)}</td>
                  <td className="py-1 px-2 text-end text-cz-1">{plain(summary.ending_balance)}</td>
                  {/* Som main: den samlede (vaerste) vurdering for hele perioden. */}
                  <td className={`py-1 ps-2 text-end ${worstTier ? TIER_TEXT[worstTier] : ""}`}>
                    {worstTier ? t(`dashboard:forecast.tier.${worstTier}.label`) : <Dash t={t} />}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </ScrollRegion>
      )}
      <p className="pt-2 text-xs text-cz-2">{t("dashboard:forecast.multiSeason.estimateNote")}</p>
      {/* Fra den gamle prognose: antagelsen og vejen til forklaringen. */}
      {nextNumber != null ? (
        <p className="pt-2 text-xs text-cz-2">{t("dashboard:forecast.assumption", { next: nextNumber })}</p>
      ) : null}
      <p className="pt-2 text-xs text-cz-2">
        {t("dashboard:forecast.footnote")}{" "}
        <Link to="/help?faq=forecastCalculation" className="inline-flex min-h-11 items-center underline hover:text-cz-1">
          {t("dashboard:forecast.footnoteLink")}
        </Link>
      </p>
    </div>
  );
}

function LedgerLines({ t, lines, onOpen }: { t: T; lines: LedgerLine[]; onOpen?: (id: string) => void }) {
  return (
    <>
      {lines.map((line) => (
        <FoldRow
          key={line.id}
          label={line.badge || line.valueText ? (
            <>
              {t(line.label)}
              {line.badge ? <span className="ms-2 text-[13px] text-cz-2">{t(line.badge)}</span> : null}
              {/* Kontrol af f28a0093: forklaringen (fx "Ingen løn bogført") står under
                  navnet, og beløbsfeltet viser en streg, aldrig tekst eller 0. */}
              {line.valueText ? <span className="block text-[13px] font-normal text-cz-2">{t(line.valueText)}</span> : null}
            </>
          ) : t(line.label)}
          value={line.amount == null ? <Dash t={t} /> : signed(line.amount)}
          onOpen={() => onOpen?.(line.id)}
        >
          {line.details.length > 0 || (line.id === "sponsor" && line.badge) ? (
            <>
              {line.details.length > 0 ? <DetailRows t={t} rows={line.details} /> : null}
              {/* Som den gamle prognose: ingen aftale valgt, saa ligger vejen til valget her. */}
              {line.id === "sponsor" && line.badge ? (
                <Link to="/sponsors?tab=next" className="flex min-h-11 items-center ps-3 text-[13px] text-cz-accent-t hover:underline">
                  {t("dashboard:forecast.sponsorDetail.chooseLink")}
                  <ChevronRightIcon size={14} aria-hidden="true" className="ms-1" />
                </Link>
              ) : null}
            </>
          ) : null}
        </FoldRow>
      ))}
    </>
  );
}

export type LedgerSeason = "current" | "next";
/** "switch": een saeson ad gangen med skifteren. "both": begge side om side fra 1024 px (som foer paa computer). */
export type LedgerLayout = "switch" | "both";

/**
 * "I alt": summen af linjerne, med spaend og vurdering for naeste saeson. Et tryk
 * viser, hvad vurderingen betyder, og at handler, laan og engangsbeloeb ikke er
 * med, saa summen ikke ligner hele pengestroemmen (#4025).
 */
function TotalFold({ t, label, total, range, tier, onOpen }: {
  t: T;
  label: string;
  /** null = serveren kender ikke summen (#9526): en streg. */
  total: number | null;
  range: { low: number; high: number } | null;
  tier: "green" | "yellow" | "red" | null;
  onOpen?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const Chevron = open ? ChevronUpIcon : ChevronDownIcon;
  return (
    <div className="border-t border-cz-border">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          if (!open) onOpen?.();
          setOpen(!open);
        }}
        className="flex w-full min-h-11 items-center gap-2 py-1.5 text-start text-sm text-cz-1 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-cz-accent"
      >
        <span className="flex flex-1 flex-col">
          <span className="font-bold">{label}</span>
          {range && (
            <span className="text-[13px] leading-[18px] text-cz-2 tabular-nums">
              {t("finance:ledger.range", { low: formatNumber(range.low), high: formatNumber(range.high) })}
            </span>
          )}
        </span>
        <span className="flex flex-col items-end">
          {total == null
            ? <Dash t={t} />
            : <span className={`font-bold tabular-nums ${amountTone(total)}`}>{signed(total)}</span>}
          {tier && (
            <span className={`text-[13px] leading-[18px] font-medium ${TIER_TEXT[tier]}`}>
              {t(`dashboard:forecast.tier.${tier}.label`)}
            </span>
          )}
        </span>
        <Chevron size={16} aria-hidden="true" className="shrink-0 self-center text-cz-3" />
      </button>
      {open && (
        <div id={panelId} className="pb-1.5">
          {tier && (
            <SubNote>
              {t(`dashboard:forecast.tier.${tier}.headline`)}. {t(`dashboard:forecast.tier.${tier}.summary`)}
            </SubNote>
          )}
          <SubNote>{t("finance:ledger.notCounted")}</SubNote>
        </div>
      )}
    </div>
  );
}

/**
 * Kontrol af bbc4df76 og 9d5ae95c: faelles, synlig statuslinje for prognosens ventetid.
 * Den staar uden for saesonkolonnerne, saa "Beregner prognosen..." ses og hoeres, ogsaa
 * naar mobilen viser Denne saeson. Den monteres tom, og kun teksten skifter; uden tekst
 * fylder den intet. Kolonnen gentager ikke teksten.
 */
function ForecastLiveStatus({ text }: { text: string }) {
  const [shown, setShown] = useState("");
  useEffect(() => { setShown(text); }, [text]);
  return (
    <p
      className={shown ? "border-t border-cz-border py-3 text-sm text-cz-2" : undefined}
      role="status" aria-live="polite" data-testid="finance-forecast-status"
    >
      {shown}
    </p>
  );
}

/** Een saesons linjer og "I alt". */
function LedgerColumn({ t, season, ledger, loading, onTrack, heading, error = false, onRetry }: {
  t: T;
  season: LedgerSeason;
  ledger: Ledger | null;
  loading: boolean;
  /** Naeste saeson: prognosen kunne ikke hentes. */
  error?: boolean;
  onRetry?: () => void;
  onTrack?: (event: string, props?: Record<string, unknown>) => void;
  /** Overskrift over kolonnen, kun naar begge saesoner staar side om side. */
  heading?: string;
}) {
  const number = ledger?.seasonNumber ?? null;
  const totalLabel = season === "current"
    ? (number != null ? t("finance:ledger.totalToDateSeason", { number }) : t("finance:ledger.totalToDate"))
    : (number != null ? t("finance:ledger.totalSeason", { number }) : t("finance:ledger.total"));
  return (
    <div className="min-w-0" data-testid={`finance-ledger-${season}`}>
      {heading && <h3 className="pb-2 text-sm font-semibold text-cz-1">{heading}</h3>}
      {ledger ? (
        <>
          <LedgerLines t={t} lines={ledger.lines} onOpen={(id) => onTrack?.("line_open", { line: id, season })} />
          {(ledger.total != null || ledger.totalUnknown) && (
            <TotalFold
              t={t}
              label={totalLabel}
              total={ledger.total}
              range={season === "next" ? ledger.range : null}
              tier={season === "next" ? ledger.tier : null}
              onOpen={() => onTrack?.("line_open", { line: "total", season })}
            />
          )}
        </>
      ) : season === "next" && loading ? (
        // Ventetiden staar i kortets faelles statuslinje under kolonnerne (kontrol af 9d5ae95c).
        null
      ) : season === "next" && error ? (
        <div className="border-t border-cz-border py-2 text-sm"><ForecastError t={t} onRetry={onRetry} /></div>
      ) : (
        <p className="border-t border-cz-border py-3 text-sm text-cz-2">
          {season === "current" ? t("dashboard:forecast.missing.notTallied") : t("dashboard:forecast.missing.notForecast")}
        </p>
      )}
    </div>
  );
}

export function FinanceLedgerCard({
  current, next, horizon, onHorizon, forecastRows, forecastSummary, onMoreSeasons, onTrack, nextSeasonNumber,
  forecastLoading = false, layout = "switch", initialSeason = "next", forecastError = false, onForecastRetry,
}: {
  current: Ledger | null;
  next: Ledger | null;
  horizon: number;
  onHorizon: (n: number) => void;
  forecastRows: ForecastRow[];
  forecastSummary: { total_net?: number | null; ending_balance?: number | null; worst_risk_tier?: string | null; from_season?: number | null; to_season?: number | null } | null;
  /** Kaldes, naar "Flere saesoner" foldes ud (henter 2 saesoner frem). */
  onMoreSeasons?: () => void;
  onTrack?: (event: string, props?: Record<string, unknown>) => void;
  /** Naeste saesons nummer til antagelsen i "Flere saesoner". */
  nextSeasonNumber?: number | null;
  /** Prognosen hentes (ogsaa ved et nyt antal saesoner). */
  forecastLoading?: boolean;
  layout?: LedgerLayout;
  /** Hvilken saeson skifteren viser, naar siden aabner (ejeren vaelger, 17/12). */
  initialSeason?: LedgerSeason;
  /** Det nyeste prognoseopslag fejlede (kontrol af e4c14870). */
  forecastError?: boolean;
  onForecastRetry?: () => void;
}) {
  const { t: rawT } = useTranslation(["finance", "dashboard", "common"]);
  const t = rawT as unknown as T;
  const [season, setSeason] = useState<LedgerSeason>(initialSeason);
  // Kontrol af 53618492: kortet staar ogsaa under ventetiden (fx efter et 429), selv
  // naar saesonoverblikket mangler, saa "Beregner prognosen..." kan ses og hoeres.
  if (!current && !next && !forecastError && !forecastLoading) return null;
  const both = layout === "both";
  const columns: Array<{ key: LedgerSeason; ledger: Ledger | null; heading: string }> = [
    { key: "current", ledger: current, heading: t("finance:ledger.thisSeason") },
    { key: "next", ledger: next, heading: t("finance:ledger.nextSeason") },
  ];
  return (
    <Card className="px-[14px] pt-[14px] pb-1" data-testid="finance-ledger-card" data-layout={layout}>
      <Segmented
        label={t("dashboard:forecast.columns.toggleAria")}
        value={season}
        onChange={(value: LedgerSeason) => {
          setSeason(value);
          onTrack?.("season_switch", { season: value });
        }}
        options={[
          { value: "current", label: t("finance:ledger.thisSeason") },
          { value: "next", label: t("finance:ledger.nextSeason") },
        ]}
        className={`mb-[10px] flex w-full [&>button]:min-h-11 [&>button]:flex-1 [&>button]:text-sm ${both ? "lg:hidden" : ""}`}
      />
      <div className={both ? "lg:grid lg:grid-cols-2 lg:gap-x-6" : undefined}>
        {columns.map((col) => {
          const shown = col.key === season;
          if (!both && !shown) return null;
          return (
            <div key={col.key} className={both && !shown ? "hidden lg:block" : undefined}>
              <LedgerColumn
                t={t}
                season={col.key}
                ledger={col.ledger}
                loading={forecastLoading}
                error={col.key === "next" && forecastError}
                onRetry={onForecastRetry}
                onTrack={onTrack}
                heading={both ? col.heading : undefined}
              />
            </div>
          );
        })}
      </div>
      <ForecastLiveStatus text={forecastLoading ? t("dashboard:forecast.loading") : ""} />
      {/* Et tryk fra begge saesoner (kontrol 17/12): fremskrivningen staar under kortets linjer. */}
      <FoldRow
        label={t("finance:ledger.moreSeasons")}
        onOpen={() => {
          onMoreSeasons?.();
          onTrack?.("more_seasons");
        }}
      >
        <MultiSeason
          t={t}
          horizon={horizon}
          onHorizon={onHorizon}
          rows={forecastRows}
          summary={forecastSummary}
          nextNumber={nextSeasonNumber ?? null}
          loading={forecastLoading}
          error={forecastError}
          onRetry={onForecastRetry}
        />
      </FoldRow>
    </Card>
  );
}

// ── Advarsler (staar fremme paa Overblik) ───────────────────────────────────

type Warning = { code: string; severity?: string; messageKey?: string; params?: Record<string, unknown>; message?: string };

export function FinanceWarnings({ warnings }: { warnings: Warning[] | null | undefined }) {
  const { t: rawBackend } = useTranslation("backendMessages");
  const tBackend = rawBackend as unknown as (key: string, params?: object) => string;
  const list = Array.isArray(warnings) ? warnings : [];
  if (list.length === 0) return null;
  return (
    <div className="flex flex-col gap-[10px]" data-testid="finance-warnings">
      {list.map((warn) => {
        const text = warn.messageKey
          ? renderBackendMessage({ code: warn.messageKey, params: warn.params }, tBackend, warn.message)
          : warn.message;
        return (
          <p
            key={warn.code}
            className={`rounded-cz border px-[14px] py-2.5 text-[13px] leading-[18px] ${
              warn.severity === "high"
                ? "border-cz-danger/30 bg-cz-danger-bg text-cz-danger"
                : "border-cz-warning/30 bg-cz-warning-bg text-cz-warning-t"
            }`}
          >
            <AlertTriangleIcon size={14} aria-hidden="true" className="me-1.5 -mt-0.5 inline-block" />
            {text}
          </p>
        );
      })}
    </div>
  );
}
