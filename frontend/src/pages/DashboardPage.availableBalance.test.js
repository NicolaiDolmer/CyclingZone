import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (relative) => readFileSync(new URL(relative, import.meta.url), "utf8");
const dashboard = read("./DashboardPage.jsx");
// #9181: saldoens linjer står i SidebarBalance; Layout henter saldoen og sender den ind.
const sidebar = read("../components/Layout.jsx") + read("../components/navigation/SidebarBalance.tsx");
const auctions = read("./AuctionsPage.jsx");
const balance = read("../data/marketBalance.ts");
const riderProfile = read("./RiderStatsPage.jsx");

test("#8357 uses the shared finance calculation for each balance surface", () => {
  assert.match(balance, /fetchReservedBalance\(supabase, teamId, signal\)/);
  assert.match(balance, /const balanceUnconfirmed = !team \|\| teamRefreshing \|\| Boolean\(teamError\) \|\| reservationUnconfirmed;/);
  // Codex P2 on #8466: an invalidated reservation is old until its refetch lands.
  assert.match(balance, /const reservationUnconfirmed = reservation\.isFetching\s*&& runtime\.client\.getQueryState\(reservationKey\)\?\.isInvalidated === true;/);
  assert.match(balance, /resolveBalanceDisplay\(balance, reservation\.data \?\? null, \{ failed, timedOut, balanceUnconfirmed \}\)/);
  for (const source of [sidebar, auctions]) {
    assert.match(source, /const marketBalance = useMarketBalance\((balance)?\)/);
    assert.match(source, /t\("finance:balance\.available", \{ value: formatNumber\(marketBalance\.value\) \}\)/);
    assert.match(source, /marketBalance\.locked > 0/);
    assert.match(source, /t\("finance:balance\.lockedInBids", \{ value: formatNumber\(marketBalance\.locked\) \}\)/);
  }
});

test("#8357 the balance never disappears: each surface renders the raw balance when the reservation is unknown", () => {
  for (const source of [sidebar, auctions]) {
    assert.match(source, /marketBalance(\?)?\.mode === "balance"|marketBalance\.mode !== "pending"/);
    assert.doesNotMatch(source, /marketBalance\.available|marketBalance\.reserved/);
  }
  // The skeleton is bounded: after the wait the hook falls back to the raw balance.
  assert.match(balance, /setTimeout\(\(\) => setTimedOut\(true\), RESERVED_WAIT_MS\)/);
  assert.match(balance, /const failed = reservation\.isError;/);
});

// #9447 (owner 17/12, "A: Kun i menuen"): from md the balance stands only in the menu.
// Owner 17/12 evening: on the phone the menu is a drawer, so the dashboard shows one
// line under the subtitle: the same shared balance, normal text colour (never gold),
// the whole line one link to Finance, at least 44 px tall, hidden from md.
test("#9447 the dashboard shows the shared balance only on the phone, never in gold", () => {
  assert.match(dashboard, /const marketBalance = useMarketBalance\(\);/);
  const start = dashboard.indexOf('data-dashboard-card="balance"');
  assert.ok(start !== -1);
  const block = dashboard.slice(dashboard.lastIndexOf("<Link", start), dashboard.indexOf("</Link>", start));
  assert.match(block, /to="\/finance"/);
  assert.match(block, /className="md:hidden mb-6 flex min-h-11 /);
  assert.match(block, /t\("finance:balance\.available", \{ value: BALANCE_MARK \}\)/);
  assert.match(block, /<span className="font-semibold">\{formatNumber\(marketBalance\.value\)\}<\/span>/);
  assert.match(block, /text-\[15px\] leading-snug text-cz-1 tabular-nums/);
  assert.match(block, /marketBalance && marketBalance\.locked > 0/);
  assert.match(block, /t\("finance:balance\.lockedInBids", \{ value: formatNumber\(marketBalance\.locked\) \}\)/);
  assert.match(block, /marketBalance\?\.mode === "balance"/);
  assert.match(block, /ChevronRightIcon/);
  assert.doesNotMatch(block, /text-cz-accent(?!-t transition)|font-mono/);
  assert.equal((dashboard.match(/to="\/finance"/g) || []).length, 1);
  assert.match(sidebar, /t\("finance:balance\.available", \{ value: formatNumber\(marketBalance\.value\) \}\)/);
});

// Check of 9864365f, point 2 (answer A): the balance does not wait for the rest of the
// dashboard. While the page waits (#2230/#8022), the phone shows the header and the
// balance line above the loader. The line keeps its 44 px placeholder until balance,
// bids and locked sales are all known (at most the 1.5 s mount budget), then shows all.
test("#9447 the balance line shows while the dashboard waits, and all at once", () => {
  assert.match(dashboard, /const balanceReady = marketBalance != null && marketBalance\.mode !== "pending" && \(lockedSales\.known \|\| initialWaitExpired\);/);
  const gate = dashboard.indexOf("if (!initialWaitExpired && !initialDataReady && !error) return (");
  assert.ok(gate !== -1);
  const shell = dashboard.slice(gate, dashboard.indexOf("<AuthLoading />", gate));
  assert.match(shell, /data-dashboard-loading-shell className="max-w-5xl mx-auto md:hidden"/);
  assert.match(shell, /\{renderDashboardHeader\(pendingSubtitle\)\}\s*\{balanceLine\}/);
  assert.ok(dashboard.indexOf("const balanceLine = (") < gate, "the line is built before the gate");
  assert.match(dashboard, /\{renderDashboardHeader\(loading \? pendingSubtitle : \(/);
  const start = dashboard.indexOf('data-dashboard-card="balance"');
  const block = dashboard.slice(dashboard.lastIndexOf("<Link", start), dashboard.indexOf("</Link>", start));
  for (const piece of [/balanceReady && marketBalance\?\.mode === "available"/, /balanceReady && marketBalance\?\.mode === "balance" \?/,
    /balanceReady && marketBalance\?\.mode === "balance" \? <p/, /balanceReady && marketBalance && marketBalance\.locked > 0/, /balanceReady && lockedSales\.data\.total > 0\s*\? <LockedSalesAmount/]) {
    assert.match(block, piece);
  }
});

// Check of dbb0aa3d and cd4dfc74, point 1: on the phone the balance always has the height
// of three lines (amount, available/bids, locked sales). An empty line keeps its place,
// also while the balance loads, so neither a late answer nor a new locked sale pushes the cards.
test("#9447 the phone balance always keeps three lines, so the cards never move", () => {
  const start = dashboard.indexOf('data-dashboard-card="balance"');
  const block = dashboard.slice(dashboard.lastIndexOf("<Link", start), dashboard.indexOf("</Link>", start));
  assert.match(dashboard, /const emptyBalanceRow = \(\/\*\* @type \{string\} \*\/ testId\) => \(\n\s*<p aria-hidden="true" data-testid=\{testId\} className="text-\[13px\] text-cz-2">/);
  assert.match(block, /: emptyBalanceRow\("balance-row-reserved"\)\}/);
  assert.match(block, /\{balanceReady && lockedSales\.data\.total > 0\n\s*\? <LockedSalesAmount total=\{lockedSales\.data\.total\} className="text-\[13px\] text-cz-2" \/>\n\s*: emptyBalanceRow\("locked-sales-reserved"\)\}/);
  assert.doesNotMatch(dashboard, /lockedRowReserved/);
});

test("#8357 one source: the sidebar shows the shared team balance, not its own copy", () => {
  assert.match(balance, /const balance = team\?\.balance \?\? fallbackBalance \?\? null;/);
  assert.match(sidebar, /const marketBalance = useMarketBalance\(balance\);/);
  assert.match(sidebar, /<SidebarBalance header=\{header\} marketBalance=\{marketBalance\}/);
  assert.match(sidebar, /if \(!marketBalance && !header\.reservedBalance\) return null;/);
  assert.doesNotMatch(sidebar, /\{formatNumber\(balance\)\} CZ\$/);
});

test("#8357 a dashboard live refresh re-reads the reservation beside the team balance", () => {
  const dashboardData = read("../data/dashboardData.ts");
  assert.match(balance, /export const MARKET_BALANCE_RESOURCES: ReadonlySet<string> = new Set\(\[RESERVATION\]\);/);
  assert.match(dashboardData, /isScopeResource\(query, scope, LIVE_RESOURCES\)\s*\|\| isScopeResource\(query, scope, MARKET_BALANCE_RESOURCES\)/);
  assert.match(dashboardData, /client\.invalidateQueries\(\s*\{ predicate: isLive \}/);
});

test("#8357 a successful auction start refreshes the reservation before navigation", () => {
  assert.match(riderProfile, /refreshMarketBalance\(\);\s*navigate\("\/auctions"\)/);
});
