// #4025 · Målingen på Økonomi: én funktion pr. hændelse, så den nuværende side og den
// nye form (#9479) sender præcis det samme. logEvent styrer samtykket:
// player_events kræver et ja, PostHog kører for alle, der ikke aktivt har afvist.
// Kun faste nøgler: aldrig beløb, navne eller id'er. Katalog: docs/ANALYTICS_STACK.md §3.
import { logEvent } from "./logEvent";
import { financeDevice, historySeasonKind, resolveFinanceEntry } from "./financeTelemetry.ts";

type Season = { id: string; status?: string | null };

/** Siden åbnet. Kaldes én gang pr. besøg med `useLocation().state` og `useNavigationType()`. */
export function trackFinanceViewed(tab: string | null, entryState: unknown, navigationType: string) {
  logEvent("finance_viewed", { device: financeDevice(), tab, ...resolveFinanceEntry(entryState, navigationType) });
}

/** Spilleren skiftede selv fane. */
export function trackFinanceTabOpened(tab: string | null) {
  logEvent("finance_tab_opened", { tab, device: financeDevice() });
}

/** Prognosen blev vist. Kaldes én gang pr. besøg. */
export function trackFinanceForecastViewed() {
  logEvent("finance_forecast_viewed", { device: financeDevice() });
}

/** Antal sæsoner frem (1-5). */
export function trackFinanceHorizonChanged(seasons: number) {
  logEvent("finance_horizon_changed", { seasons, device: financeDevice() });
}

/** Skiftet mellem Denne sæson og Næste sæson. */
export function trackFinanceColumnToggled(column: "this_season" | "next_season") {
  logEvent("finance_column_toggled", { column });
}

export function trackFinanceTourStarted() {
  logEvent("finance_tour_started", { device: financeDevice() });
}

export function trackFinanceTourFinished(outcome: string, step: number) {
  logEvent("finance_tour_finished", { outcome, step, device: financeDevice() });
}

/** Historik filtreret på sæson. Sender kun arten (all, active, past), aldrig id'et. */
export function trackFinanceHistorySeason(seasonId: string, seasons: Season[]) {
  logEvent("finance_history_filtered", { filter: "season", value: historySeasonKind(seasonId, seasons) });
}

export function trackFinanceHistoryCategory(category: string) {
  logEvent("finance_history_filtered", { filter: "category", value: category });
}

/** Første beløb skrevet i låneformularen. `type` er lånetypen: short eller long. */
export function trackFinanceLoanStarted(type: string) {
  logEvent("finance_loan_started", { type });
}

/** Serveren har oprettet lånet. */
export function trackFinanceLoanConfirmed(type: string) {
  logEvent("finance_loan_confirmed", { type });
}
