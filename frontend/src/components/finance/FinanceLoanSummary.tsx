import { useTranslation } from "react-i18next";
import { formatNumber } from "../../lib/intl";
import { Button, Card } from "../ui";
import type { Database } from "../../types/database.types";

type Loan = Database["public"]["Tables"]["loans"]["Row"];
type LoanData = { loans?: Loan[] | null; total_debt?: number | null } | null;
type SummaryProps = {
  loanData: LoanData;
  accruedInterest?: number | null;
  maxLoan?: number | null;
  onOpenTab: (tab: "loans") => void;
};

// #9447: Økonomi-overblikkets lånedel, skilt ud fra FinancePage, så den kan
// prøves for sig. `loanData` er svaret fra GET /api/loans, eller null, når
// det ikke er hentet. Uden hentede lånedata siger siden hverken "ingen aktive
// lån" eller "0 CZ$" i gæld: gældskortet siger, at lånene ikke kunne hentes,
// og resuméet vises ikke (TASTE P13: en kort grund, aldrig et gættet tal).

/** Et beløb, der er et rigtigt tal (null, tom og tekst er ukendt, aldrig 0). */
export function isAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Kontrol af f28a0093: et ukendt beløb er en streg med en skærmlæsertekst, aldrig 0. */
export function UnknownAmount({ className = "" }) {
  const { t } = useTranslation("finance");
  return (
    <span className={className}>
      <span aria-hidden="true">–</span>
      <span className="sr-only">{t("amountUnknown")}</span>
    </span>
  );
}

/**
 * Aktive lån, eller null når de ikke kendes. Kontrol af e4c14870: serveren svarer
 * med en tom liste, når selve låneopslaget fejler (gælden hentes for sig), så en tom
 * liste med gæld over 0 er ukendt, ikke "ingen aktive lån".
 */
export function activeLoansOf(loanData: LoanData) {
  if (!loanData || !Array.isArray(loanData.loans)) return null;
  const active = loanData.loans.filter((l) => l.status === "active");
  if (active.length === 0 && isAmount(loanData.total_debt) && loanData.total_debt > 0) return null;
  return active;
}

/** Gældskortets store tal. */
export function DebtAmount({ loanData }: { loanData: LoanData }) {
  const { t } = useTranslation("finance");
  if (!loanData) {
    return <p className="text-cz-3 text-sm mt-1">{t("debt.unavailable")}</p>;
  }
  if (!isAmount(loanData.total_debt)) {
    return <p className="font-mono font-bold text-2xl text-cz-3"><UnknownAmount /></p>;
  }
  const debt = loanData.total_debt;
  return (
    <p className={`font-mono font-bold text-2xl ${debt > 0 ? "text-cz-danger" : "text-cz-3"}`}>
      {formatNumber(debt)} CZ$
    </p>
  );
}

/**
 * Kort 3 på Overblik (ejerens tegning okon2, 17/12): "Ingen lån" og knappen
 * "Se lån". Med lån står gælden og den påløbne rente under overskriften, og
 * knappen er den samme. Fuld låneadministration står på fanen Lån.
 * `onOpenTab` får fanens navn; `accruedInterest` er renten på de aktive lån.
 */
export default function FinanceLoanSummary({ loanData, accruedInterest = 0, maxLoan = null, onOpenTab }: SummaryProps) {
  const { t } = useTranslation("finance");
  const activeLoans = activeLoansOf(loanData);
  // Kontrol af e4c14870: kendes lånene ikke, siger kortet det (aldrig "Ingen lån"), og vejen til Lån står.
  if (activeLoans == null) {
    return (
      <Card className="p-[14px] flex items-center justify-between gap-3" data-testid="finance-loan-summary">
        <p className="min-w-0 break-words text-cz-2 text-sm">{t("debt.unavailable")}</p>
        <Button variant="secondary" className="shrink-0" onClick={() => onOpenTab("loans")}>{t("loanSummary.see")}</Button>
      </Card>
    );
  }
  const none = activeLoans.length === 0;
  const debt = loanData?.total_debt;
  const owedKnown = isAmount(debt);
  const owed = owedKnown ? formatNumber(debt) : null;

  return (
    <Card className="p-[14px] flex items-center justify-between gap-3" data-testid="finance-loan-summary">
      <div className="min-w-0">
        <h2 className="text-cz-1 text-[15px] leading-[22px] font-semibold">
          {none ? t("loanSummary.none") : t("loanSummary.active", { count: activeLoans.length })}
        </h2>
        {!none && (
          <p className="text-cz-2 text-[13px] leading-[18px] tabular-nums">
            {!owedKnown
              ? <UnknownAmount />
              : isAmount(accruedInterest) && accruedInterest > 0
                ? t("loanSummary.owedWithInterest", { owed, interest: formatNumber(accruedInterest) })
                : t("loanSummary.owed", { value: owed })}
          </p>
        )}
        {/* #4025: hvad man kan låne lige nu stod på Overblik før; det gør det stadig. */}
        {maxLoan != null && (
          <p className="text-cz-2 text-[13px] leading-[18px] tabular-nums">
            {t("loans.take.maxBorrowable", { value: formatNumber(maxLoan) })}
          </p>
        )}
      </div>
      <Button variant="secondary" className="shrink-0" onClick={() => onOpenTab("loans")}>{t("loanSummary.see")}</Button>
    </Card>
  );
}
