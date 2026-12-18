// #9329 · Auktioner på tabelstandarden (TASTE P25) bag `tanstack_table_9074`.
// Kildekontrakt i samme stil som AuctionsPage.sellerSort.test.js: siden må kun
// tegne sin tabel gennem den fælles motor-vælger. Browserbeviset (at tabellen
// faktisk tegnes af TanstackDataTable) står i tests/e2e/9329-auctions-table-standard.spec.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "AuctionsPage.jsx"), "utf8");
const engineSrc = readFileSync(join(here, "../components/ui/dataTable/EngineDataTable.tsx"), "utf8");
const tanstackSrc = readFileSync(join(here, "../components/ui/dataTable/TanstackDataTable.tsx"), "utf8");
// Kommentarer må gerne nævne den gamle tabel; koden må ikke bruge den.
const code = src.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

function columnBlock(key: string): string {
  const start = code.indexOf(`key: "${key}",`);
  assert.notEqual(start, -1, `kolonnen ${key} findes ikke`);
  const next = code.indexOf("\n    {\n", start);
  return code.slice(start, next === -1 ? undefined : next);
}

test("Auktioner tegner tabellen gennem EngineDataTable og aldrig selv (ingen DataTable, ingen håndbygget tabel)", () => {
  assert.match(code, /import \{ EngineDataTable, useTanstackTableEngine \} from "\.\.\/components\/ui\/dataTable\/EngineDataTable\.tsx";/);
  assert.equal((code.match(/<EngineDataTable\b/g) ?? []).length, 1, "præcis ét tabelkald på siden");
  assert.doesNotMatch(code, /<DataTable\b/, "den gamle DataTable må ikke kaldes direkte");
  assert.doesNotMatch(code, /\bDataTable,|,\s*DataTable\b|\{\s*DataTable\s*\}/, "DataTable må ikke importeres");
  assert.doesNotMatch(code, /<(table|thead|tbody|tr|th|td)\b/, "siden må ikke bygge sin egen tabel");
  assert.doesNotMatch(code, /@tanstack\//, "siden bruger den fælles tabel, ikke TanStack direkte");
  assert.match(code, /const tableEngine = useTanstackTableEngine\(\);/);
  assert.match(code, /<EngineDataTable\s+engine=\{tableEngine\}/);
});

test("motor-vælgeren giver TanstackDataTable med tændt kontakt og den gamle tabel med slukket", () => {
  // Det er dette led, der gør sidens ene EngineDataTable-kald til TanStack bag kontakten.
  assert.match(engineSrc, /flags\.tanstack_table_9074 === true/);
  assert.match(engineSrc, /import\("\.\/TanstackDataTable\.tsx"\)/);
  assert.match(engineSrc, /const Tanstack = engine\.on \? LoadedTanstackDataTable : null;\s*if \(!Tanstack\) return <DataTable \{\.\.\.props\} \/>;\s*return <Tanstack \{\.\.\.props\} hiddenColumns=\{hiddenColumns\} \/>;/);
  // Sortering og kolonnevalg går gennem TanStacks model, ikke gennem siden.
  assert.match(tanstackSrc, /state: \{ sorting, columnVisibility \}/);
});

test("rækkerne tegnes først, når motoren er valgt (ingen blink af den gamle tabel)", () => {
  assert.match(code, /loading \|\| !tableEngine\.ready \? \(/);
});

test("kontakten styrer standardens kolonner; uden den bygges kolonnerne som før", () => {
  assert.match(code, /const tanstackOn = tableEngine\.on;/);
  assert.match(code, /buildAuctionColumns\(\{\s*t, ctx: bidCtx, isMobile, standard: tanstackOn,/);
  assert.match(code, /function buildAuctionColumns\(\{ t, ctx, isMobile, standard = false,/);
  // Slukket: den gamle byd-blok med de to sorterbare overskrifter findes stadig.
  assert.match(code, /\.\.\.\(standard \? \{ compact: true \} : \{\s*renderHeader:/);
  assert.match(code, /className=\{standard \? "-my-\[3px\] flex items-center" : BID_GRID\}/);
});

test("byd-kolonnen står fast i højre kant (stickyEnd), kun på computeren", () => {
  const bid = columnBlock("bid");
  assert.match(bid, /desktopOnly: true,\s*stickyEnd: true,/);
  assert.match(bid, /<AuctionBidBlock[\s\S]*standard=\{standard\}/);
});

test("standarden: navnet står fast, flaget står i navnecellen, og bud og tid har hver sin sorterbare kolonne", () => {
  assert.match(columnBlock("name"), /sticky: true,\s*sortKey: "firstname"/);
  assert.match(code, /\{standard && !isMobile && <NationCell code=\{r\?\.nationality_code\} flagOnly \/>\}/);
  assert.match(columnBlock("nation"), /\.\.\.\(standard \? \{ mobileOnly: true \} : null\)/);
  assert.match(columnBlock("highestBid"), /sortKey: "current_price",[\s\S]*desktopOnly: true/);
  assert.match(columnBlock("timeLeft"), /sortKey: "calculated_end",[\s\S]*desktopOnly: true/);
  // De to nye kolonner findes kun bag kontakten.
  assert.match(code, /\.\.\.\(standard \? \[\s*\{\s*key: "highestBid",/);
});

test("ingen to computerkolonner deler sorteringsnøgle (TanStack markerer ellers kun den første)", () => {
  // bidTime og ratingPotential er telefonens; highestBid/timeLeft/rating er computerens.
  assert.match(columnBlock("bidTime"), /sortKey: "calculated_end",[\s\S]*mobileOnly: true/);
  assert.match(columnBlock("ratingPotential"), /sortKey: "_ovr",[\s\S]*mobileOnly: true/);
  assert.match(columnBlock("rating"), /sortKey: "_ovr",[\s\S]*desktopOnly: true/);
});

test("telefonen er D-047 som i dag: navn + alder + to valgfri kolonner, og arkets valg rører den ikke", () => {
  assert.match(code, /mobileDefaults=\{\["ratingPotential", "bidTime"\]\}\s*mobileColumnCount=\{2\}/);
  assert.match(columnBlock("age"), /mobilePinned: true/);
  assert.match(columnBlock("action"), /mobileOnly: true,\s*mobilePinned: true/);
  assert.match(columnBlock("action"), /h-11 w-8/, "··· har 44 px trykflade");
  assert.match(code, /hiddenColumns=\{tanstackOn && !isMobile \? columnChoice\.hidden : null\}/);
  assert.match(code, /standardRows=\{tanstackOn && !isMobile\}/);
});

test("kolonnevalget: kontoens nøgle, det gamle valg som startpunkt, og arket i grupper bag kontakten", () => {
  assert.match(code, /useAccountColumnChoice\(\s*AUCTION_HIDDEN_COLUMNS_PREF,\s*AUCTION_CHOICE_KEYS,\s*AUCTION_LEGACY_VISIBLE_STATS_KEY,\s*tanstackOn,\s*STATS,\s*\)/);
  assert.match(code, /columnsControl=\{columnsControl \?\? \(tanstackOn\s*\? buildColumnSheet\(\{/);
  assert.match(code, /: abilityColumnsControl\(\{/, "slukket: den gamle evnevælger");
  // Slukket læser og skriver stadig det gamle valg på enheden.
  assert.match(code, /useStatsToggle\(\{\s*storageKey: AUCTION_LEGACY_VISIBLE_STATS_KEY,/);
});

test("den faste 240 px-afstand styrer ikke længere Auktioner bag kontakten", () => {
  // Den gamle boks (SCROLLER) henter højden fra --table-sticky-offset; standardens
  // ramme måler selv og bruger den ikke.
  assert.doesNotMatch(tanstackSrc, /table-sticky-offset|\bSCROLLER\b/);
  assert.doesNotMatch(code, /table-sticky-offset/);
});

test("telefonens sortering følger telefonens egne evner, ikke computerens kolonneark", () => {
  assert.match(code, /<AuctionMobileSortControl[\s\S]{0,300}visibleStats=\{deviceStats\.visibleStats\}/);
  assert.doesNotMatch(code, /<AuctionMobileSortControl\s+visibleStats=\{visibleStats\}/);
});

test("standardtabellen virtualiserer aldrig, så et indtastet bud ikke går tabt ved rul", () => {
  assert.match(code, /\{\.\.\.\(standardRows \? \{ virtualize: false \} : null\)\}/);
});
