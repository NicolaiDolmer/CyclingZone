import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { financeLinkState, historySeasonKind, maxLoanNow, resolveFinanceEntry } from "./financeTelemetry.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const page = read("../pages/FinancePage.jsx");
const card = read("../components/FinanceForecastCard.jsx");

test("#4025 sponsorudbetalingen i Indbakken kan ses som kom-fra", () => {
  assert.deepEqual(resolveFinanceEntry(financeLinkState("inbox", "sponsor_paid"), "PUSH"), { from: "inbox", notification: "sponsor_paid" });
  assert.match(read("../pages/NotificationsPage.jsx"), /navigateFromInbox\(link, n\.type\)/);
});

test("#4025 kun kendte beskedtyper sendes videre", () => {
  assert.deepEqual(resolveFinanceEntry({ from: "inbox", notification: "Team Navn 123" }, "PUSH"), { from: "inbox" });
  assert.deepEqual(resolveFinanceEntry({ from: "menu", notification: "sponsor_paid" }, "PUSH"), { from: "menu" });
  // Listen følger de beskeder, der linker til Økonomi.
  const linked = [...read("../pages/NotificationsPage.jsx").matchAll(/^\s+(\w+):\s+\{.*link: "\/finance"/gm)].map(([, type]) => type);
  assert.ok(linked.length > 0);
  for (const type of linked) assert.deepEqual(resolveFinanceEntry({ from: "inbox", notification: type }, "PUSH"), { from: "inbox", notification: type });
});

test("#4025 genindlæsning og tilbage tæller ikke som et klik, og ukendt tilstand er other", () => {
  assert.deepEqual(resolveFinanceEntry({ from: "inbox", notification: "sponsor_paid" }, "POP"), { from: "direct" });
  assert.deepEqual(resolveFinanceEntry(null, "PUSH"), { from: "other" });
  assert.deepEqual(resolveFinanceEntry({ from: "Team Navn" }, "PUSH"), { from: "other" });
});

test("#4025 sæsonfilteret logges som art, aldrig som id", () => {
  const seasons = [{ id: "a", status: "active" }, { id: "b", status: "completed" }];
  assert.equal(historySeasonKind("all", seasons), "all");
  assert.equal(historySeasonKind("a", seasons), "active");
  assert.equal(historySeasonKind("b", seasons), "past");
});

test("#4025 max lån er serverens tal fra fanen Lån, ikke pladsen under loftet", () => {
  assert.equal(maxLoanNow([{ loan_type: "short", max_principal: 873786 }, { loan_type: "long", max_principal: 857142 }]), 873786);
  assert.equal(maxLoanNow([{ loan_type: "short", max_principal: 0 }]), 0);
  // Nødlån kan ikke tages af spilleren.
  assert.equal(maxLoanNow([{ loan_type: "short", max_principal: 500 }, { loan_type: "emergency", max_principal: 900 }]), 500);
  assert.equal(maxLoanNow([{}]), null);
  assert.equal(maxLoanNow([]), null);
  assert.doesNotMatch(page, /debt\.headroom|debtHeadroom/);
  assert.match(page, /t\("loans\.take\.maxBorrowable", \{ value: formatNumber\(maxLoan\) \}\)/);
});

test("#4025 Denne sæson viser den bogførte løn, og siger til når intet er bogført", () => {
  assert.match(card, /s2Value=\{s2\?\.salary_booked\}/);
  assert.doesNotMatch(card, /s2\?\.salary\}/);
  assert.match(card, /s2\?\.salary_is_booked === false \? t\("forecast\.chip\.noWagesBooked"\)/);
});

test("#4025 ingen beløb, navne eller id'er i målingen", () => {
  // Kaldene ligger i financeEvents.ts (samme hændelser for gammel og ny form).
  const events = read("./financeEvents.ts");
  const calls = [...events.matchAll(/logEvent\("finance_[a-z_]+"(?:, (\{[^}]*\}))?/g)];
  assert.equal(new Set(calls.map(([call]) => call.match(/finance_[a-z_]+/)?.[0])).size, 10);
  for (const [call] of calls) assert.doesNotMatch(call, /amount|balance|teamId|team\.|\.id\b|\bname\b/i, call);
});
