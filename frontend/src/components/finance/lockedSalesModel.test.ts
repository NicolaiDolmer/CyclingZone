// #6181 · Saelgers laaste salg: svar-rensning, "slutter om"-noeglen, Hjaelp-tvillingen,
// og beviset for at intet synligt aendrer sig, saa laenge intet er laast.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { NO_LOCKED_SALES, canReuseShared, coalesceLatest, endsInKey, lockedSalesFromResponse, lockedSalesShareKey, createLockedSalesStore, finishLockedSalesLookup, lockedSalesKnown, shouldResetLockedSales, startLockedSalesLookup, trackLockedSalesLine, NEW_LOCKED_SALES_LINE, noteConfirmedLockedSalesKey, confirmedLockedSalesNow, visibleLockedSales } from "./lockedSalesModel.ts";
import { isHelpBlockVisible } from "../../pages/helpFlagGates.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const src = (rel: string) => readFileSync(join(__dirname, rel), "utf8");
const locale = (lng: string, ns: string) => JSON.parse(src(`../../../public/locales/${lng}/${ns}.json`));

const SALE = { id: "e1", dealType: "transfer", riders: [{ id: "r1", name: "Rytter En" }], race: { id: "x", name: "Loeb" }, endsAt: null, daysLeft: 2, amount: 1250000 };

test("lockedSalesFromResponse: summerer de gyldige salg", () => {
  const out = lockedSalesFromResponse({ total: 1, sales: [SALE, { ...SALE, id: "e2", amount: 640000 }] });
  assert.equal(out.total, 1890000);
  assert.equal(out.sales.length, 2);
});

test("lockedSalesFromResponse: tomt, fejl og skrald giver intet laast (intet renderes)", () => {
  for (const bad of [null, undefined, "x", 42, {}, { sales: null }, { total: 0, sales: [] }, { sales: [{ id: 1, amount: 5 }] }, { sales: [{ ...SALE, amount: 0 }] }]) {
    assert.equal(lockedSalesFromResponse(bad), NO_LOCKED_SALES);
  }
  assert.equal(NO_LOCKED_SALES.total, 0);
});

test("endsInKey: dage tilbage, i dag, eller intet loeb", () => {
  assert.deepEqual(endsInKey(3), { key: "lockedSalesBox.endsIn", count: 3 });
  assert.deepEqual(endsInKey(0), { key: "lockedSalesBox.endsToday" });
  assert.equal(endsInKey(null), null);
});

test("#6181 punkt 8: sidste etape foer i dag (negativt) viser aldrig 'slutter i dag', kun loebets navn", () => {
  assert.equal(endsInKey(-1), null);
  assert.equal(endsInKey(-5), null);
  assert.deepEqual(endsInKey(0), { key: "lockedSalesBox.endsToday" }, "i dag er stadig 'slutter i dag'");
  assert.deepEqual(endsInKey(1), { key: "lockedSalesBox.endsIn", count: 1 });
  assert.equal(endsInKey(Number.NaN), null);
});

test("lockedSalesShareKey (Codex P1): to brugere med samme saldo deler aldrig svar", () => {
  assert.notEqual(lockedSalesShareKey("bruger-a", 500000), lockedSalesShareKey("bruger-b", 500000));
  assert.equal(lockedSalesShareKey("bruger-a", 500000), lockedSalesShareKey("bruger-a", 500000), "samme bruger og saldo deler");
  assert.notEqual(lockedSalesShareKey("bruger-a", 500000), lockedSalesShareKey("bruger-a", 600000), "ny saldo henter igen");
  const component = src("./LockedSaleEscrows.tsx");
  assert.match(component, /const key = lockedSalesShareKey\(userId, refreshKey\);/, "komponenten bruger den proevede noegle");
});

test("canReuseShared: kun samme noegle inden for vinduet, og aldrig ved en ny besked", () => {
  const shared = { key: lockedSalesShareKey("bruger-a", 500), at: 1_000 };
  assert.equal(canReuseShared(shared, shared.key, 2_000, 5_000, false), true);
  assert.equal(canReuseShared(shared, shared.key, 2_000, 5_000, true), false, "fresh henter altid paa ny");
  assert.equal(canReuseShared(shared, lockedSalesShareKey("bruger-b", 500), 2_000, 5_000, false), false);
  assert.equal(canReuseShared(shared, shared.key, 6_000, 5_000, false), false, "udloebet vindue");
  assert.equal(canReuseShared(null, shared.key, 2_000, 5_000, false), false);
});

test("finishLockedSalesLookup: svaret gaelder kun den konto og saldo, det er hentet med", () => {
  const store = createLockedSalesStore();
  const locked = lockedSalesFromResponse({ sales: [SALE] });
  const key = lockedSalesShareKey("bruger-a", 500000);
  const seq = startLockedSalesLookup(store, key);
  assert.deepEqual(finishLockedSalesLookup(store, "bruger-a", key, seq, locked), { userId: "bruger-a", key, seq, data: locked });
  const failedFirst = createLockedSalesStore();
  const s2 = startLockedSalesLookup(failedFirst, key);
  assert.equal(finishLockedSalesLookup(failedFirst, "bruger-a", key, s2, null), null, "intet kendt foer: ukendt");
  assert.equal(lockedSalesKnown(failedFirst, "bruger-a", 500000), false);
  const empty = createLockedSalesStore();
  const s3 = startLockedSalesLookup(empty, key);
  assert.equal(finishLockedSalesLookup(empty, "bruger-a", key, s3, NO_LOCKED_SALES)?.data, NO_LOCKED_SALES, "et gyldigt tomt svar er kendt");
  assert.equal(lockedSalesKnown(empty, "bruger-a", 500000), true);
});

test("menuen opdaterer sig selv: ved sideskift, fokus og ny besked, og alle steder faar samme svar", () => {
  const component = src("./LockedSaleEscrows.tsx");
  assert.match(component, /\}, \[refreshKey, pathname, line\]\);/, "sideskift henter igen");
  assert.match(component, /window\.addEventListener\("focus", refresh\);/);
  assert.match(component, /window\.addEventListener\(LOCKED_SALES_REFRESH_EVENT, refreshFresh\);/);
  assert.match(component, /const refreshFreshShared = coalesceLatest\(\(refreshKey: unknown\) => loadLockedSales\(refreshKey, \{ fresh: true \}\)\);/, "en ny besked genbruger aldrig det delte svar, men samles for hele skaermen");
  assert.match(component, /const whenSeen = coalesceUntilVisible\(\(\) => \{ void refreshFreshShared\(refreshKey\); \}\);\s*const refreshFresh = whenSeen\.call;/, "hvert sted paa skaermen gaar gennem den samme samler; en skjult fane venter, til den vises (#9369)");
  assert.match(component, /if \(target !== store \|\| current\.session\?\.user\?\.id !== userId\) return;/, "et forsinket svar fra en anden session vises aldrig");
  assert.match(component, /latest = stored;\n\s*for \(const listener of listeners\) listener\(\);/, "hvert svar gaar til alle steder paa skaermen");
  assert.match(component, /return res\.ok \? lockedSalesFromResponse\(res\.data\) : null;/, "en fejl er ikke 'intet laast'");
  const layout = src("../Layout.jsx").replace(/\r\n/g, "\n");
  assert.match(layout, /channel\.on\("postgres_changes", \{ event: "\*", schema: "public", table: "notifications"[^\n]*\n\s*async \(payload\) => \{\n[^\n]*\n\s*if \(payload\?\.eventType === "INSERT"\) \{\s*window\.dispatchEvent\(new Event\(LOCKED_SALES_REFRESH_EVENT\)\);/, "kun en ny besked henter de laaste salg igen, ikke 'markeret som laest'");
});

// Et lager med eet kendt svar for (userId, balance).
function storeWith(userId: string, balance: unknown, data: { total: number; sales: [] } | null) {
  const store = createLockedSalesStore();
  const key = lockedSalesShareKey(userId, balance);
  finishLockedSalesLookup(store, userId, key, startLockedSalesLookup(store, key), data);
  return store;
}
type Store = ReturnType<typeof createLockedSalesStore>;
type Line = ReturnType<typeof trackLockedSalesLine>;
function lookup(store: Store, userId: string, key: string, data: { total: number; sales: [] } | null) {
  return finishLockedSalesLookup(store, userId, key, startLockedSalesLookup(store, key), data);
}

// Kontrol af 9864365f, P1: en ny konto i samme fane saa forrige kontos laaste beloeb,
// fordi en linje uden hold startede med det cachede svar og ikke hentede igen.
test("P1: linjen viser kun svaret for den konto, der er logget ind, og kun naar holdet er kendt", () => {
  const store = storeWith("user-a", 500000, { total: 75000, sales: [] });
  assert.equal(visibleLockedSales(store, "user-a", 500000).total, 75000);
  assert.equal(visibleLockedSales(store, "user-b", 500000), NO_LOCKED_SALES, "en anden konto ser aldrig A's beloeb");
  assert.equal(visibleLockedSales(store, null, 500000), NO_LOCKED_SALES, "logget ud: intet");
  assert.equal(visibleLockedSales(store, "user-a", undefined), NO_LOCKED_SALES, "uden hold: intet, ogsaa for samme konto");
  assert.equal(visibleLockedSales(store, "user-a", null), NO_LOCKED_SALES);
  assert.equal(visibleLockedSales(createLockedSalesStore(), "user-a", 500000), NO_LOCKED_SALES);
});

// Kontrol af dbb0aa3d, punkt 2 og 1616e884, b: samme kontos gamle beloeb regnedes som
// kendt efter et saldoskift. Nu er det ukendt for linjen, der skifter.
test("punkt 2: efter et saldoskift er beloebet ukendt for linjen, ikke det gamle", () => {
  const store = storeWith("user-a", 500000, { total: 75000, sales: [] });
  const A = lockedSalesShareKey("user-a", 500000);
  const B = lockedSalesShareKey("user-a", 425000);
  let line: Line = trackLockedSalesLine(store, NEW_LOCKED_SALES_LINE, A);
  assert.equal(lockedSalesKnown(store, "user-a", 500000, line.minSeq), true);
  line = trackLockedSalesLine(store, line, B);
  assert.equal(lockedSalesKnown(store, "user-a", 425000, line.minSeq), false, "ny saldo: ukendt, til et nyt svar er hentet");
  lookup(store, "user-a", B, { total: 0, sales: [] });
  assert.equal(lockedSalesKnown(store, "user-a", 425000, line.minSeq), true);
});

test("#6181: et fejlet svar beholder det sidst kendte beloeb; efter linjens skift er det ukendt", () => {
  const store = storeWith("user-a", 500000, { total: 75000, sales: [] });
  const A = lockedSalesShareKey("user-a", 500000);
  let line: Line = trackLockedSalesLine(store, NEW_LOCKED_SALES_LINE, A);
  assert.equal(lookup(store, "user-a", A, null), null, "en fejl gemmer intet");
  assert.equal(lockedSalesKnown(store, "user-a", 500000, line.minSeq), true, "429, 500 eller netvaerk: beloebet bliver staaende");
  assert.equal(visibleLockedSales(store, "user-a", 500000, line.minSeq).total, 75000);
  // Fejl efter et skift (A -> ukendt -> A): ukendt, ikke det gamle.
  line = trackLockedSalesLine(store, trackLockedSalesLine(store, line, null), A);
  lookup(store, "user-a", A, null);
  assert.equal(lockedSalesKnown(store, "user-a", 500000, line.minSeq), false, "fejl efter et skift: ukendt");
  // En anden konto ser aldrig A's svar, heller ikke ved en fejl.
  const other = storeWith("user-a", 500000, { total: 75000, sales: [] });
  lookup(other, "user-b", lockedSalesShareKey("user-b", 500000), null);
  assert.equal(lockedSalesKnown(other, "user-b", 500000), false, "fejl efter kontoskift: ukendt");
});

test("lockedSalesKnown: et tomt svar er kendt, men kun for samme konto og saldo", () => {
  const empty = storeWith("user-a", 500000, { total: 0, sales: [] });
  assert.equal(lockedSalesKnown(empty, "user-a", 500000), true, "et tomt svar er ogsaa et kendt svar");
  assert.equal(lockedSalesKnown(empty, "user-b", 500000), false);
  assert.equal(lockedSalesKnown(empty, "user-a", undefined), false);
  assert.equal(lockedSalesKnown(empty, null, 500000), false);
  assert.equal(lockedSalesKnown(createLockedSalesStore(), "user-a", 500000), false);
});

// Kontrol af cd4dfc74 og d6428685: A->B->A med et forsinket loginopslag. Linjen skifter
// synkront i render, foer noget asynkront kald; opslagene starter foerst, naar
// loginopslaget svarer. A's gamle beloeb maa ikke vises imens.
test("d6428685: A->B->A med forsinket loginopslag viser aldrig A's gamle beloeb", () => {
  const store = storeWith("user-a", 500000, { total: 75000, sales: [] });
  const A = lockedSalesShareKey("user-a", 500000);
  const B = lockedSalesShareKey("user-a", 425000);
  let line: Line = trackLockedSalesLine(store, NEW_LOCKED_SALES_LINE, A);
  assert.equal(visibleLockedSales(store, "user-a", 500000, line.minSeq).total, 75000);
  line = trackLockedSalesLine(store, line, B);
  assert.equal(lockedSalesKnown(store, "user-a", 425000, line.minSeq), false);
  line = trackLockedSalesLine(store, line, A);
  assert.equal(lockedSalesKnown(store, "user-a", 500000, line.minSeq), false, "samme render: A's gamle svar er ukendt");
  // A's og B's opslag starter sent; B's svar rammer kun B's plads.
  const seqA = startLockedSalesLookup(store, A);
  const seqB = startLockedSalesLookup(store, B);
  finishLockedSalesLookup(store, "user-a", B, seqB, { total: 10000, sales: [] });
  assert.equal(lockedSalesKnown(store, "user-a", 500000, line.minSeq), false, "B's sene svar goer ikke A kendt");
  finishLockedSalesLookup(store, "user-a", A, seqA, null);
  assert.equal(lockedSalesKnown(store, "user-a", 500000, line.minSeq), false, "A's opslag fejler: ukendt, ikke 75000");
  // Et nyt opslag for A svarer: kendt; et aeldre opslag for A, der svarer sent, kasseres.
  const seqA2 = startLockedSalesLookup(store, A);
  const seqA3 = startLockedSalesLookup(store, A);
  assert.equal(finishLockedSalesLookup(store, "user-a", A, seqA2, { total: 99999, sales: [] }), null, "ikke det seneste opslag");
  finishLockedSalesLookup(store, "user-a", A, seqA3, { total: 30000, sales: [] });
  assert.equal(visibleLockedSales(store, "user-a", 500000, line.minSeq).total, 30000);
  lookup(store, "user-a", A, null);
  assert.equal(visibleLockedSales(store, "user-a", 500000, line.minSeq).total, 30000, "#6181 uden skift");
});

test("linjen skifter i render, foer noget asynkront kald, og genbruger intet kald fra foer sit skift", () => {
  const component = src("./LockedSaleEscrows.tsx");
  const hook = component.slice(component.indexOf("export function useLockedSalesStatus"), component.indexOf("export function useLockedSales("));
  const trackAt = hook.indexOf("const nextLine = trackLockedSalesLine(store, line, currentKey, confirmedKey);");
  assert.ok(trackAt !== -1 && trackAt < hook.indexOf("useEffect("), "skiftet sker i render, foer effekterne");
  assert.match(hook, /if \(nextLine !== line\) setLine\(nextLine\);/);
  assert.match(hook, /const currentKey = viewerId !== null && refreshKey != null \? lockedSalesShareKey\(viewerId, refreshKey\) : null;/);
  assert.match(hook, /\}, \[refreshKey, pathname, line\]\);/, "hvert skift foelges af et nyt opslag");
  assert.match(hook, /const refresh = \(\) => \{ void loadLockedSales\(refreshKey, \{ minSeq: line\.minSeq \}\); \};/, "opslaget kender linjens minimum");
  assert.match(hook, /data: visibleLockedSales\(store, viewerId, refreshKey, nextLine\.minSeq\),\n\s*known: lockedSalesKnown\(store, viewerId, refreshKey, nextLine\.minSeq\),/, "visningen ogsaa");
  assert.match(component, /canReuseShared\(shared, key, now, SHARE_WINDOW_MS, fresh\) && shared\.seq >= minSeq/);
  assert.match(component, /const stored = finishLockedSalesLookup\(target, userId, key, seq, fetched, entry\.seq\);/, "et delt svar har loebenummeret for det kald, det kom fra");
});

// Kontrol af 5179e7ba, punkt 1: A -> ukendt saldo -> A er ogsaa et skift.
test("5179e7ba punkt 1: A -> ukendt saldo -> A giver linjen et nyt minimum", () => {
  const store = storeWith("user-a", 500000, { total: 75000, sales: [] });
  const A = lockedSalesShareKey("user-a", 500000);
  let line: Line = trackLockedSalesLine(store, NEW_LOCKED_SALES_LINE, A);
  assert.equal(lockedSalesKnown(store, "user-a", 500000, line.minSeq), true, "foerste montering paa samme noegle: det kendte svar staar");
  assert.equal(trackLockedSalesLine(store, line, A), line, "samme noegle igen: intet skift");
  line = trackLockedSalesLine(store, line, null);
  assert.equal(line.viaUnknown, true);
  assert.equal(trackLockedSalesLine(store, line, null), line, "stadig ukendt: intet nyt");
  line = trackLockedSalesLine(store, line, A);
  assert.equal(lockedSalesKnown(store, "user-a", 500000, line.minSeq), false, "tilbage paa A: A's gamle beloeb er ukendt");
  lookup(store, "user-a", A, { total: 30000, sales: [] });
  lookup(store, "user-a", A, null);
  assert.equal(visibleLockedSales(store, "user-a", 500000, line.minSeq).total, 30000, "#6181 inden for samme overgang");
  assert.equal(trackLockedSalesLine(store, line, A), line);
});

// Kontrol af 5179e7ba, punkt 2: en ny montering kender ikke kun sin egen fortid. Kontrol af
// 2577c811: saldoskiftet udledes af den faelles, bekraeftede saldo.
test("5179e7ba punkt 2: en ny linje paa A efter et bekraeftet skift til B viser ikke A's gamle beloeb", () => {
  const store = storeWith("user-a", 500000, { total: 75000, sales: [] });
  const A = lockedSalesShareKey("user-a", 500000);
  const B = lockedSalesShareKey("user-a", 425000);
  noteConfirmedLockedSalesKey(store, A);
  let menu: Line = trackLockedSalesLine(store, NEW_LOCKED_SALES_LINE, A);
  menu = trackLockedSalesLine(store, menu, B);
  noteConfirmedLockedSalesKey(store, B);
  lookup(store, "user-a", B, { total: 10000, sales: [] });
  assert.equal(lockedSalesKnown(store, "user-a", 425000, menu.minSeq), true);
  const dash = trackLockedSalesLine(store, NEW_LOCKED_SALES_LINE, A);
  assert.equal(lockedSalesKnown(store, "user-a", 500000, dash.minSeq), false, "ny montering paa A efter B: ukendt");
  assert.equal(lockedSalesKnown(store, "user-a", 425000, menu.minSeq), true, "B's svar er uroert");
  assert.equal(trackLockedSalesLine(store, menu, B), menu, "menuen, der bliver paa B, skifter ikke");
  // Og tilbage til A: et svar for A fra foer skiftene er stadig ikke nyt nok.
  noteConfirmedLockedSalesKey(store, A);
  const again = trackLockedSalesLine(store, NEW_LOCKED_SALES_LINE, A);
  assert.equal(lockedSalesKnown(store, "user-a", 500000, again.minSeq), false, "A -> B -> A: A's gamle svar er ikke kendt");
  lookup(store, "user-a", A, { total: 20000, sales: [] });
  assert.equal(visibleLockedSales(store, "user-a", 500000, again.minSeq).total, 20000);
});

test("5179e7ba punkt 2: en ny montering paa samme noegle viser straks det kendte svar (siden hopper ikke)", () => {
  const store = storeWith("user-a", 500000, { total: 75000, sales: [] });
  const A = lockedSalesShareKey("user-a", 500000);
  const first = trackLockedSalesLine(store, NEW_LOCKED_SALES_LINE, A);
  const second = trackLockedSalesLine(store, NEW_LOCKED_SALES_LINE, A);
  assert.equal(visibleLockedSales(store, "user-a", 500000, first.minSeq).total, 75000);
  assert.equal(visibleLockedSales(store, "user-a", 500000, second.minSeq).total, 75000);
  // En ny linje, der foerst kender saldoen senere (null -> A), er heller ikke et skift.
  let late: Line = trackLockedSalesLine(store, NEW_LOCKED_SALES_LINE, null);
  assert.equal(late, NEW_LOCKED_SALES_LINE);
  late = trackLockedSalesLine(store, late, A);
  assert.equal(visibleLockedSales(store, "user-a", 500000, late.minSeq).total, 75000);
});

// Kontrol af cf788de4: en ny A-linje maa ikke goere beloebet ukendt paa den eksisterende
// A-linje; fejler opslaget, beholder den eksisterende linje sit beloeb (#6181). Kontrol af
// 2577c811: en B-linje (fx den skjulte sidemenu med en forsinket saldo) flytter intet, saa
// den nye A-linje paa den bekraeftede saldo viser straks det kendte beloeb, ogsaa ved fejl.
test("cf788de4 + 2577c811: A og B aktive, ny A-linje og et fejlet opslag: begge A-linjer viser det kendte beloeb", () => {
  const store = storeWith("user-a", 500000, { total: 75000, sales: [] });
  const A = lockedSalesShareKey("user-a", 500000);
  const B = lockedSalesShareKey("user-a", 425000);
  noteConfirmedLockedSalesKey(store, A);
  const lineA = trackLockedSalesLine(store, NEW_LOCKED_SALES_LINE, A);
  const lineB = trackLockedSalesLine(store, NEW_LOCKED_SALES_LINE, B);
  lookup(store, "user-a", B, { total: 10000, sales: [] });
  const newA = trackLockedSalesLine(store, NEW_LOCKED_SALES_LINE, A);
  assert.equal(visibleLockedSales(store, "user-a", 500000, newA.minSeq).total, 75000, "den nye A-linje paa den bekraeftede saldo");
  lookup(store, "user-a", A, null);
  assert.equal(visibleLockedSales(store, "user-a", 500000, lineA.minSeq).total, 75000, "#6181: fejlen fjerner ikke det kendte beloeb");
  assert.equal(visibleLockedSales(store, "user-a", 500000, newA.minSeq).total, 75000, "heller ikke for den nye linje");
  assert.equal(visibleLockedSales(store, "user-a", 425000, lineB.minSeq).total, 10000, "B-linjen viser sit eget friske svar");
  assert.ok(lineB.minSeq > 0, "B er ikke den bekraeftede saldo: B-linjen tog kun imod friske svar");
});

test("2577c811 punkt 1: linjen skriver aldrig til lageret i render", () => {
  const store = storeWith("user-a", 500000, { total: 75000, sales: [] });
  const A = lockedSalesShareKey("user-a", 500000);
  const B = lockedSalesShareKey("user-a", 425000);
  noteConfirmedLockedSalesKey(store, A);
  const before = JSON.stringify({ ...store, latestFor: [...store.latestFor], answers: [...store.answers] });
  let line: Line = trackLockedSalesLine(store, NEW_LOCKED_SALES_LINE, B);
  line = trackLockedSalesLine(store, line, null);
  trackLockedSalesLine(store, line, A);
  trackLockedSalesLine(store, NEW_LOCKED_SALES_LINE, A);
  const after = JSON.stringify({ ...store, latestFor: [...store.latestFor], answers: [...store.answers] });
  assert.equal(after, before);
  const model = src("./lockedSalesModel.ts");
  const body = model.slice(model.indexOf("export function trackLockedSalesLine"), model.indexOf("/** Et nyt opslag for key"));
  assert.doesNotMatch(body, /store\.[a-zA-Z]+\s*(=|\+=|-=)|store\.[a-zA-Z]+\.set\(|noteConfirmed/, "ingen skrivning i render");
  const component = src("./LockedSaleEscrows.tsx");
  assert.match(component, /useEffect\(\(\) => \{\n\s*if \(confirmedKey !== null\) noteConfirmedLockedSalesKey\(store, confirmedKey\);\n\s*\}, \[confirmedKey\]\);/, "den bekraeftede saldo skrives kun fra en effekt");
  assert.match(component, /const confirmedBalance = teamScope\.ready && !teamScope\.teamRefreshing && !teamScope\.error \? sharedTeam\?\.balance \?\? null : null;/, "kun en bekraeftet holdsaldo taeller");
});

test("1b846040: en ny A-linje i samme render, som den faelles saldo bliver B, viser aldrig A's gamle beloeb", () => {
  const store = storeWith("user-a", 500000, { total: 75000, sales: [] });
  const A = lockedSalesShareKey("user-a", 500000);
  const B = lockedSalesShareKey("user-a", 425000);
  noteConfirmedLockedSalesKey(store, A);
  const before = JSON.stringify({ ...store, latestFor: [...store.latestFor], answers: [...store.answers] });
  // Renderen kender allerede B som bekraeftet; effekten har endnu ikke skrevet det.
  assert.deepEqual(confirmedLockedSalesNow(store, B), { key: B, since: store.lookups + 1 });
  assert.equal(confirmedLockedSalesNow(store, A), store.confirmed, "samme saldo: intet nyt");
  assert.equal(confirmedLockedSalesNow(store, null), store.confirmed, "ukendt nu: den gemte gaelder");
  const newA = trackLockedSalesLine(store, NEW_LOCKED_SALES_LINE, A, B);
  const newB = trackLockedSalesLine(store, NEW_LOCKED_SALES_LINE, B, B);
  assert.equal(JSON.stringify({ ...store, latestFor: [...store.latestFor], answers: [...store.answers] }), before, "ren beregning");
  assert.equal(lockedSalesKnown(store, "user-a", 500000, newA.minSeq), false, "A's gamle beloeb vises ikke under B");
  // Effekten skriver B bagefter; et fejlet opslag laeser ikke det gamle beloeb frem igen.
  noteConfirmedLockedSalesKey(store, B);
  assert.ok(newA.minSeq <= store.confirmed!.since + 1 && newA.minSeq > 0);
  lookup(store, "user-a", A, null);
  assert.equal(lockedSalesKnown(store, "user-a", 500000, newA.minSeq), false, "heller ikke efter en fejl");
  assert.equal(lockedSalesKnown(store, "user-a", 425000, newB.minSeq), false, "B-linjen venter paa et friskt svar");
  lookup(store, "user-a", A, { total: 20000, sales: [] });
  assert.equal(visibleLockedSales(store, "user-a", 500000, newA.minSeq).total, 20000, "et friskt svar for A vises");
});

test("et delt kald, startet foer linjens skift, regnes ikke som nyt nok", () => {
  const store = createLockedSalesStore();
  const A = lockedSalesShareKey("user-a", 500000);
  const early = startLockedSalesLookup(store, A);
  const line = trackLockedSalesLine(store, trackLockedSalesLine(store, trackLockedSalesLine(store, NEW_LOCKED_SALES_LINE, A), null), A);
  const reuse = startLockedSalesLookup(store, A);
  finishLockedSalesLookup(store, "user-a", A, reuse, { total: 5000, sales: [] }, early);
  assert.equal(lockedSalesKnown(store, "user-a", 500000, line.minSeq), false);
  assert.equal(lockedSalesKnown(store, "user-a", 500000, 0), true);
});

test("P1: cachen toemmes ved logud og kontoskift, ikke ved samme konto", () => {
  const a = { userId: "user-a", key: lockedSalesShareKey("user-a", 500000), seq: 1, data: { total: 75000, sales: [] } };
  assert.equal(shouldResetLockedSales(a, null), true);
  assert.equal(shouldResetLockedSales(a, "user-b"), true);
  assert.equal(shouldResetLockedSales(a, "user-a"), false);
  assert.equal(shouldResetLockedSales(null, "user-b"), false);
  const component = src("./LockedSaleEscrows.tsx");
  assert.match(component, /supabase\.auth\.onAuthStateChange\(\(_event, session\) => \{ setViewer\(session\?\.user\?\.id \?\? null\); \}\);/);
  assert.match(component, /latest = null;\n\s*shared = null;\n[^\n]*\n\s*store = \{ \.\.\.createLockedSalesStore\(\), lookups: store\.lookups \+ 1 \};/, "et svar undervejs til den forrige konto kasseres");
});

/** Et kald, der koerer, til proeven siger stop. */
function controlledRun() {
  const calls: unknown[] = [];
  const pending: Array<() => void> = [];
  const run = (arg: unknown) => {
    calls.push(arg);
    return new Promise<void>((resolve) => { pending.push(resolve); });
  };
  const finishNext = async () => { await settle(); pending.shift()?.(); await settle(); };
  return { calls, run, finishNext, open: () => pending.length };
}
const settle = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };

test("B1: en byge af beskeder giver hoejst eet kald ad gangen plus eet efterfoelgende", async () => {
  const c = controlledRun();
  const request = coalesceLatest(c.run);
  for (let i = 0; i < 50; i += 1) void request(`saldo-${i}`);
  await settle();
  assert.equal(c.calls.length, 1, "kun eet kald koerer");
  await c.finishNext();
  assert.deepEqual(c.calls, ["saldo-0", "saldo-49"], "eet efterfoelgende kald med den seneste anmodning");
  await c.finishNext();
  assert.equal(c.calls.length, 2, "ikke flere end to i alt");
  assert.equal(c.open(), 0);
});

test("B1: flere steder paa skaermen deler kaldet (een samler for hele skaermen)", async () => {
  const c = controlledRun();
  const request = coalesceLatest(c.run);
  const bus = new EventTarget();
  // Menuen, dashboardet, Oekonomis saldo og Oekonomis boks lytter alle.
  for (let place = 0; place < 4; place += 1) bus.addEventListener("refresh", () => { void request("saldo"); });
  for (let i = 0; i < 20; i += 1) bus.dispatchEvent(new Event("refresh"));
  await settle();
  assert.equal(c.calls.length, 1);
  await c.finishNext();
  await c.finishNext();
  assert.equal(c.calls.length, 2, "20 beskeder x 4 steder = 2 kald");
});

test("B1: en ny besked efter et kald henter altid paa ny, ogsaa midt i et kald", async () => {
  const c = controlledRun();
  const request = coalesceLatest(c.run);
  void request("a");
  await c.finishNext();
  assert.equal(c.calls.length, 1);
  void request("b");
  await settle();
  assert.deepEqual(c.calls, ["a", "b"], "intet koerer: ny besked giver straks et nyt kald");
  void request("c");
  await settle();
  assert.equal(c.calls.length, 2, "kommer mens 'b' koerer: venter, genbruger ikke 'b'");
  await c.finishNext();
  assert.deepEqual(c.calls, ["a", "b", "c"], "starter efter beskeden, saa svaret er nyt");
  await c.finishNext();
});

test("B1: et fejlet kald laaser ikke samleren", async () => {
  let n = 0;
  const request = coalesceLatest(async () => { n += 1; throw new Error("netvaerk"); });
  await request("x");
  await request("y");
  assert.equal(n, 2);
});

test("kontakten slukket: Hjaelp viser dagens tekst, aldrig tvillingen; taendt: omvendt", () => {
  const off = { sale_escrow_enabled: false };
  const on = { sale_escrow_enabled: true };
  assert.equal(isHelpBlockVisible("transfers", "midRaceTransfers", off), true);
  assert.equal(isHelpBlockVisible("transfers", "midRaceTransfersEscrow", off), false);
  assert.equal(isHelpBlockVisible("transfers", "midRaceTransfers", on), false);
  assert.equal(isHelpBlockVisible("transfers", "midRaceTransfersEscrow", on), true);
  // Ukendt flag-svar (ingen raekke) er slukket, ligesom pengelaasen selv.
  assert.equal(isHelpBlockVisible("transfers", "midRaceTransfers", {}), true);
});

test("kontakten slukket: menu og Oekonomi viser kun det ekstra, naar noget er laast; dashboardet kun paa telefon", () => {
  const component = src("./LockedSaleEscrows.tsx");
  assert.match(component, /if \(total <= 0\) return null;/, "linjen under saldoen skjules uden laaste salg");
  assert.match(component, /if \(data\.total <= 0\) return null;/, "boksen skjules uden laaste salg");
  const layout = src("../Layout.jsx");
  const dashboard = src("../../pages/DashboardPage.jsx");
  const finance = src("../../pages/FinancePage.jsx");
  // #9181: menuen læser status, så den kan holde linjens plads fri, til svaret er her.
  assert.match(layout, /useMenuHeader\(\{ viewerId, team, balance, marketBalance \}\)/);
  assert.match(src("../../lib/menuHeader.ts"), /const sales = useLockedSalesStatus\(balance\);/);
  assert.match(src("../navigation/SidebarBalance.tsx"), /<LockedSalesAmount total=\{header\.salesTotal\}/);
  // #9447 (ejer 17/12 aften): paa telefon staar saldoen ogsaa paa dashboardet med linjen
  // under den, uden at vente paa resten af siden; fra md kun i menuen. Kontrol af
  // 9864365f, punkt 2: linjen vises sammen med saldoen, naar de laaste salg er kendt.
  assert.match(dashboard, /const lockedSales = useLockedSalesStatus\(\/\*\* @type \{any\} \*\/ \(team\)\?\.balance\);/);
  assert.match(dashboard, /\{balanceReady && lockedSales\.data\.total > 0\n\s*\? <LockedSalesAmount total=\{lockedSales\.data\.total\} className="text-\[13px\] text-cz-2" \/>/);
  assert.doesNotMatch(dashboard, /!loading && <Locked/);
  // Et nyt sted paa skaermen starter med det kendte svar, saa siden ikke hopper.
  // (kendte svar ligger i lageret og laeses direkte i render)
  assert.match(component, /data: visibleLockedSales\(store, viewerId, refreshKey, nextLine\.minSeq\),\n\s*known: lockedSalesKnown\(store, viewerId, refreshKey, nextLine\.minSeq\),/);
  assert.match(finance, /<LockedSalesLine refreshKey=\{\/\*\* @type \{any\} \*\/ \(team\)\?\.balance\}/);
  assert.match(finance, /<LockedSaleEscrows refreshKey=\{\/\*\* @type \{any\} \*\/ \(team\)\?\.balance\} \/>/);
  // Saldo-tallet selv er uroert: det er stadig det, holdet kan bruge.
  assert.match(src("../navigation/SidebarBalance.tsx"), /t\("finance:balance\.available", \{ value: formatNumber\(marketBalance\.value\) \}\)/);
  assert.match(finance, /\{formatNumber\(team\?\.balance \|\| 0\)\} CZ\$/);
});

test("ejerens ord (EN + DA) staar ordret i oversaettelserne", () => {
  const en = locale("en", "finance");
  const da = locale("da", "finance");
  assert.equal(en.balance.lockedSales, "+{value} CZ$ locked");
  assert.equal(da.balance.lockedSales, "+{value} CZ$ låst");
  assert.equal(en.lockedSalesBox.heading, "Locked until transfer");
  assert.equal(da.lockedSalesBox.heading, "Låst til holdskifte");
  assert.equal(en.lockedSalesBox.payout, "Paid out when the rider changes teams");
  assert.equal(da.lockedSalesBox.payout, "Udbetales, når rytteren skifter hold");
  assert.match(da.lockedSalesBox.endsIn, /other \{slutter om # dage\}/);
  assert.match(en.lockedSalesBox.endsIn, /other \{ends in # days\}/);
  const daMsg = locale("da", "backendMessages").notif.saleEscrow;
  assert.equal(daMsg.lockedMessage, "{riderName} er solgt for {price} CZ$. Pengene er låst og udbetales, når han skifter hold efter sit etapeløb.");
  assert.equal(daMsg.releasedMessage, "{riderName} har skiftet hold. {amount} CZ$ er nu på din saldo.");
  for (const lng of ["en", "da", "es", "fr", "nl"]) {
    const f = locale(lng, "finance");
    assert.ok(f.balance.lockedSales && f.lockedSalesBox.heading && f.lockedSalesBox.payout && f.lockedSalesBox.endsIn && f.lockedSalesBox.endsToday, `${lng}: finance-noegler`);
    const b = locale(lng, "backendMessages").notif.saleEscrow;
    assert.ok(b.lockedMessage && b.releasedTitle && b.releasedMessage, `${lng}: beskeder`);
    assert.ok(locale(lng, "help").sections.transfers.midRaceTransfersEscrow.text, `${lng}: hjaelp`);
  }
});
