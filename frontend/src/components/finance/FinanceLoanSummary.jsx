import { useTranslation } from "react-i18next";
import { formatNumber } from "../../lib/intl";
import { Button, Card } from "../ui";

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
 * Begge tilstande er én linje i samme kort: tekst til venstre og én knap
 * til højre. Uden lån er knappen sekundær og viser vej til lånebetingelserne
 * (ejer 17/12: feltet uden lån må ikke fylde mere end resuméet med lån).
 * `onOpenTab` får fanens navn.
 */
export default function FinanceLoanSummary({ loanData, onOpenTab }) {
  const { t } = useTranslation("finance");
  const activeLoans = activeLoansOf(loanData);
  if (activeLoans == null) return null;
  const openLoans = () => onOpenTab("loans");
  const none = activeLoans.length === 0;

  return (
    <Card className="p-4 mb-4 flex items-center justify-between gap-3">
      <p className="text-cz-2 text-sm">
        {none
          ? t("loanSummary.emptyBody")
          : `${t("loanSummary.active", { count: activeLoans.length })} · ${t("loanSummary.owed", { value: formatNumber(loanData.total_debt || 0) })}`}
      </p>
      {none ? (
        <Button variant="secondary" size="sm" className="shrink-0" onClick={openLoans}>{t("loanSummary.emptyAction")}</Button>
      ) : (
        <Button variant="ghost" size="sm" className="shrink-0" onClick={openLoans}>{t("loanSummary.view")}</Button>
      )}
    </Card>
  );
}
