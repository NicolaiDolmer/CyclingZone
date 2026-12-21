// #4025 · målingen på Økonomi-siden: de rene dele. Selve logEvent-kaldene står i
// financeEvents.ts med deres navne skrevet ud (check-event-catalog.mjs læser dem dér).
// Kun faste nøgler: aldrig beløb, navne eller id'er.

/** Hvor spilleren kom fra. `other` = klik i appen uden et kendt startsted. */
const FINANCE_ENTRY_SOURCES = ["menu", "dashboard", "inbox", "team", "board", "season_end"] as const;
/** Beskeder i Indbakken, der fører til Økonomi. Andre værdier sendes aldrig videre. */
const FINANCE_NOTIFICATIONS = ["salary_paid", "sponsor_paid", "loan_created", "emergency_loan", "emergency_loan_breach", "loan_paid_off"] as const;
type FinanceNotification = (typeof FINANCE_NOTIFICATIONS)[number];
type FinanceEntrySource = (typeof FINANCE_ENTRY_SOURCES)[number];

/** Router-tilstanden et link til Økonomi sender med. */
export function financeLinkState(from: FinanceEntrySource, notification?: string) {
  return notification ? { from, notification } : { from };
}

/**
 * Router-tilstanden overlever genindlæsning og tilbage-knappen. Kun et nyt klik
 * (PUSH) er derfor et kom-fra; alt andet er `direct`.
 */
export function resolveFinanceEntry(
  state: unknown,
  navigationType: string,
): { from: FinanceEntrySource | "direct" | "other"; notification?: FinanceNotification } {
  if (navigationType !== "PUSH") return { from: "direct" };
  const { from, notification } = (state ?? {}) as { from?: unknown; notification?: unknown };
  const known = FINANCE_ENTRY_SOURCES.find((source) => source === from);
  if (!known) return { from: "other" };
  const message = known === "inbox" ? FINANCE_NOTIFICATIONS.find((type) => type === notification) : undefined;
  return message ? { from: known, notification: message } : { from: known };
}

/** Samme 640px-grænse som siden selv (useIsMobileViewport). */
export function financeDevice(): "phone" | "desktop" {
  if (typeof window === "undefined" || !window.matchMedia) return "desktop";
  return window.matchMedia("(max-width: 640px)").matches ? "phone" : "desktop";
}

/** Sæsonfilteret som art, ikke som sæson-id. */
export function historySeasonKind(
  seasonId: string,
  seasons: { id: string; status?: string | null }[],
): "all" | "active" | "past" {
  const season = seasons.find((s) => s.id === seasonId);
  if (!season) return "all";
  return season.status === "active" ? "active" : "past";
}

/**
 * Det højeste beløb holdet kan låne lige nu: samme server-tal (`max_principal`,
 * gebyret medregnet) som fanen Lån viser. Kun lån, spilleren selv kan tage, aldrig
 * nødlån. null = serveren har ikke givet et tal.
 */
export function maxLoanNow(configs: { loan_type?: string; max_principal?: number | null }[]): number | null {
  const values = configs.filter((c) => c.loan_type === "short" || c.loan_type === "long").map((c) => c.max_principal).filter((v): v is number => Number.isFinite(v));
  return values.length > 0 ? Math.max(...values) : null;
}
