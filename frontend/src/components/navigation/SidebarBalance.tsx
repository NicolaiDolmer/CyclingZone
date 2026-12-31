// Saldoen øverst i sidemenuen. #9181: linjer, der ikke er hentet endnu, holder deres plads med
// usynlig tekst i samme skrift, så menupunkterne står stille. Hentes de aldrig, er pladsen tom.
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { MarketBalance } from "../../data/marketBalance.ts";
import type { MenuHeader } from "../../lib/menuHeader.ts";
import { formatNumber } from "../../lib/intl";
import { LockedSalesAmount } from "../finance/LockedSaleEscrows.tsx";
import Skeleton from "../ui/Skeleton";
import { SENTENCE_CASE, STAT_LABEL_SENTENCE_SIZE } from "../ui/sentenceCase.ts";

const BLANK = "\u00a0";
const AMOUNT = "text-cz-accent font-mono font-bold text-sm leading-tight tabular-nums";
const LABEL = `text-3xs text-cz-sidebar-2 uppercase tracking-widest mb-0.5 ${SENTENCE_CASE} ${STAT_LABEL_SENTENCE_SIZE}`;
const LOCKED = "text-cz-sidebar-2 font-mono tabular-nums text-3xs mt-0.5";
const SMALL = "text-cz-sidebar-2 text-3xs mt-0.5";

function Lines({ mode, amount, label, locked, title, hold }: {
  mode: "balance" | "available"; amount: ReactNode; label: ReactNode; locked: ReactNode; title?: string; hold?: string;
}) {
  if (mode === "balance") return <><p className={LABEL}>{label}</p><p className={AMOUNT}>{amount}</p></>;
  return <><p className={hold ? `${AMOUNT} before:content-[attr(data-hold)]` : AMOUNT} data-hold={hold} title={title}>{amount}</p>{locked != null && <p className={LOCKED}>{locked}</p>}</>;
}

export default function SidebarBalance({ header, marketBalance, division }: {
  header: MenuHeader; marketBalance: MarketBalance | null; division: number | null | undefined;
}) {
  const { t } = useTranslation(["common", "finance"]);
  if (!marketBalance && !header.reservedBalance) return null;
  const hold = header.reservedBalance;
  const shown = marketBalance !== null && marketBalance.mode !== "pending";
  return (
    <div className="px-4 py-3 border-b border-cz-sidebar-border">
      <div className="relative">
        {hold && (
          <div aria-hidden="true" className="invisible">
            {/* Et lige så langt beløb, så linjen brydes ens; tegnet af CSS, så intet falsk tal står i siden. */}
            {hold === "available"
              ? <Lines mode={hold} label={null} amount={null} locked={BLANK} hold={t("finance:balance.available", { value: formatNumber(Number("8".repeat(header.reservedDigits))) })} />
              : <Lines mode={hold} label={BLANK} amount={BLANK} locked={null} />}
          </div>
        )}
        {shown && <div className={hold ? "absolute inset-x-0 top-0" : undefined}><Lines
          mode={marketBalance.mode === "available" ? "available" : "balance"}
          label={t("sidebar.balance")}
          title={t("sidebar.balanceTooltip")}
          amount={marketBalance.mode === "available"
            ? t("finance:balance.available", { value: formatNumber(marketBalance.value) })
            : `${formatNumber(marketBalance.value)} CZ$`}
          locked={marketBalance.locked > 0 ? t("finance:balance.lockedInBids", { value: formatNumber(marketBalance.locked) }) : null}
        /></div>}
        {marketBalance && !shown && <Skeleton className={`${hold ? "absolute left-0 top-0 " : ""}h-4 w-28 opacity-40`} />}
      </div>
      <LockedSalesAmount total={header.salesTotal} className={SMALL} />
      {header.reservedSales && <p aria-hidden="true" className={`invisible font-mono ${SMALL}`}>{BLANK}</p>}
      {division != null && <p className={SMALL} title={t("sidebar.divisionTooltip")}>{t("sidebar.division", { division })}</p>}
      {header.reservedDivision && <p aria-hidden="true" className={`invisible ${SMALL}`}>{BLANK}</p>}
    </div>
  );
}
