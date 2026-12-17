import { useTranslation } from "react-i18next";
import { formatNumber } from "../../lib/intl";
import { Button, Card, EmptyState, WalletIcon } from "../ui";

// #9447: Økonomi-overblikkets lånedel, skilt ud fra FinancePage, så den kan
// prøves for sig. `loanData` er svaret fra GET /api/loans, eller null, når
// det ikke er hentet. Uden hentede lånedata siger siden hverken "ingen aktive
// lån" eller "0 CZ$" i gæld: gældskortet siger, at lånene ikke kunne hentes,
// og resuméet vises ikke (TASTE P13: en kort grund, aldrig et gættet tal).

/** Aktive lån, eller null når lånedata ikke er hentet. */
export function activeLoansOf(loanData) {
  if (!loanData) return null;
  return (loanData.loans || []).filter((l) => l.status === "active");
}

/** Gældskortets store tal. */
export function DebtAmount({ loanData }) {
  const { t } = useTranslation("finance");
  if (!loanData) {
    return <p className="text-cz-3 text-sm mt-1">{t("debt.unavailable")}</p>;
  }
  const debt = loanData.total_debt || 0;
  return (
    <p className={`font-mono font-bold text-2xl ${debt > 0 ? "text-cz-danger" : "text-cz-3"}`}>
      {formatNumber(debt)} CZ$
    </p>
  );
}

/**
 * Én-linjes lån-resumé (#986); fuld låneadministration står på fanen Lån.
 * Uden lån er det en tom tilstand, ikke et kort med én linje: kittets
 * EmptyState (aldrig i et kort) med en handling som titel og én sekundær
 * sm-knap til fanen Lån (PAGE_TEMPLATES "Canonical states", TASTE P6).
 * `onOpenTab` får fanens navn.
 */
export default function FinanceLoanSummary({ loanData, onOpenTab }) {
  const { t } = useTranslation("finance");
  const activeLoans = activeLoansOf(loanData);
  if (activeLoans == null) return null;
  const openLoans = () => onOpenTab("loans");

  if (activeLoans.length === 0) {
    return (
      <EmptyState
        className="mb-4"
        icon={<WalletIcon size={26} aria-hidden="true" />}
        title={t("loanSummary.emptyTitle")}
        description={t("loanSummary.emptyBody")}
        action={
          <Button variant="secondary" size="sm" onClick={openLoans}>
            {t("loanSummary.emptyAction")}
          </Button>
        }
      />
    );
  }
  return (
    <Card className="p-4 mb-4 flex items-center justify-between gap-3">
      <p className="text-cz-2 text-sm">
        {`${t("loanSummary.active", { count: activeLoans.length })} · ${t("loanSummary.owed", { value: formatNumber(loanData.total_debt || 0) })}`}
      </p>
      <Button variant="ghost" size="sm" onClick={openLoans}>{t("loanSummary.view")}</Button>
    </Card>
  );
}
