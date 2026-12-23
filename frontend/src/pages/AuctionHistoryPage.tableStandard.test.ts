// #9447 · Auktionshistorik på tabelstandarden (TASTE P25, variant B) bag
// kontakten `tanstack_table_9074`. node --test har ingen DOM, så dette er vagter
// på kildekoden; den tegnede tabel prøves i
// tests/e2e/9447-auction-history-table-standard.spec.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "AuctionHistoryPage.jsx"), "utf8");
// Kommentarer må gerne nævne den gamle tabel; koden må ikke bruge den.
const code = source
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/^\s*\/\/.*$/gm, "");
const localesDir = join(here, "..", "..", "public", "locales");
const LANGS = ["en", "da", "es", "fr", "nl"];
const locale = (lang: string) => JSON.parse(readFileSync(join(localesDir, lang, "auctions.json"), "utf8"));
const tableCall = () => {
  const call = code.match(/<EngineDataTable[\s\S]*?\n {10}\/>/);
  assert.ok(call, "kaldet til EngineDataTable skal findes");
  return call[0];
};

test("historikken tegner sin tabel gennem EngineDataTable, aldrig den gamle DataTable direkte eller en håndbygget tabel", () => {
  assert.match(code, /import \{ EngineDataTable, useTanstackTableEngine \} from "\.\.\/components\/ui\/dataTable\/EngineDataTable\.tsx";/);
  assert.equal((code.match(/<EngineDataTable\b/g) ?? []).length, 1, "siden skal have præcis ét kald til EngineDataTable");
  assert.match(code, /<EngineDataTable\s+engine=\{tableEngine\}/, "motoren skal komme fra useTanstackTableEngine");
  assert.match(code, /const tableEngine = useTanstackTableEngine\(\);/);
  assert.doesNotMatch(code, /<DataTable\b/, "siden må ikke tegne den gamle DataTable uden om motorvalget");
  assert.doesNotMatch(code, /\bDataTable\b(?<!EngineDataTable)/, "siden må ikke importere den gamle DataTable");
  assert.doesNotMatch(code, /<(table|thead|tbody|tr|th|td)\b/, "siden må ikke have sin egen tabel ved siden af den fælles");
  assert.doesNotMatch(code, /<(Table|Tr|Th|Td)\b/, "kittets løse tabeldele (cz-table) må ikke bruges ved siden af den fælles tabel");
  assert.doesNotMatch(code, /@tanstack\//, "TanStack bruges kun gennem den fælles tabel");
});

test("rækkerne tegnes først, når motoren er valgt, så tabellen aldrig skifter motor på skærmen", () => {
  assert.match(code, /\{loading \|\| !tableEngine\.ready \? \(/);
});

test("sortering og kolonnevalg går gennem den fælles tabels model", () => {
  const call = tableCall();
  assert.match(call, /hiddenColumns=\{standard \? hiddenColumns : null\}/, "skjulte kolonner gives til TanStacks kolonnesynlighed");
  assert.match(call, /sort=\{sort\}/);
  assert.match(call, /sortDir=\{sortDir\}/);
  assert.match(call, /onSort=\{handleSort\}/);
  assert.ok(call.includes('<TableTitleBar page="auction-history" columns={columnSheet} trailing={<Segmented {...modes} />}'));
  assert.match(code, /buildColumnSheet\(\{/, "kolonnearket bygges af den fælles buildColumnSheet");
  assert.doesNotMatch(code, /localStorage|cz:table-cols/, "siden må ikke gemme sit eget kolonnevalg ved siden af");
  // Ingen ny kontonøgle fra denne side: valget lever i sidens egen tilstand.
  assert.doesNotMatch(code, /useAccountColumnChoice|useUiPref|table_hidden_columns/);
  assert.match(code, /const \[hiddenColumns, setHiddenColumns\] = useState\(\(\) => new Set\(\)\);/);
});

test("standardens form gælder kun med tændt kontakt på computeren", () => {
  assert.match(code, /const standard = tableEngine\.on && !isMobile;/);
  const call = tableCall();
  assert.match(call, /dense=\{standard\}/, "lave rækker kun på standarden");
  assert.match(call, /className=\{standard \? STANDARD_ROW_CLASS : isMobile .+ : undefined\}/, "33 px rækker kun på standarden");
  assert.ok(code.includes('[&_tbody_td]:py-1.5'));
  assert.match(code, /key: "rider", header: t\("table\.rider"\), sticky: !legacy,/);
  assert.ok(code.includes("max-w-32 whitespace-normal [overflow-wrap:anywhere]"), "lange rytternavne må bryde på computer");
  assert.ok(code.includes("block text-cz-2 leading-4 [overflow-wrap:anywhere]"), "holdnavne må bryde uden afkortning");
  assert.match(code, /const ROW_CONTROL = "-my-1 h-\[26px\]";/);
});

test("telefonen (D-047): navn med budkrig og to datakolonner", () => {
  assert.match(tableCall(), /mobileDefaults=\{\["price", "time"\]\}/);
  assert.match(code, /key: "nation"[\s\S]{0,200}?mobileLead: true/, "flaget står foran navnet på telefon");
  assert.doesNotMatch(code, /hidden (sm|md):table-cell/, "ingen kolonne må skjules med en klasse uden om den fælles tabel");
});

test("begge kontakter bruger samme otte kolonner på computer og beholder telefonens lagernøgle", () => {
  assert.match(code, /const legacy = !tableEngine\.on && !isMobile;/);
  assert.match(code, /const columns = \(isMobile\s+\? \["nation", "rider", "price", "time", "status", "seller", "winner", "bids"\]\s+: \["nation", "rider", "status", "seller", "winner", "bids", "price", "time"\]/);
  assert.doesNotMatch(code, /mobileOnly: true/);
  assert.match(code, /key: "rider", header: t\("table\.rider"\), sticky: !legacy/);
});

test("budkrigen står fast til højre på standarden og ved rytteren på telefon", () => {
  const rider = code.slice(code.indexOf('key: "rider"'), code.indexOf('key: "price"'));
  assert.match(code, /key: "historyAction"[\s\S]*?stickyEnd: true[\s\S]*?openBidWar\(a\)/);
  assert.match(rider, /legacy && hasBidWar\(a\) && \(\s*<button/);
  assert.equal((rider.match(/openBidWar\(a\)/g) ?? []).length, 2);
  assert.match(rider, /isMobile && hasBidWar\(a\)[\s\S]*?openBidWar\(a\)[\s\S]*?history\.viewBidWar/);
});

test("kolonnearket følger computerens kolonner og låser rytteren", () => {
  const sheet = code.slice(code.indexOf("const sheetColumns = ["), code.indexOf("const columnGroupLabels"));
  const keys = [...sheet.matchAll(/\bkey: "([a-zA-Z_]+)"/g)].map((m) => m[1]);
  assert.deepEqual(keys, ["nation", "rider", "status", "seller", "winner", "bids", "price", "time"]);
  const locked = [...sheet.matchAll(/\{ key: "([a-zA-Z_]+)"[^}]*locked: true \}/g)].map((m) => m[1]);
  assert.deepEqual(locked, ["rider"]);
});

test("købt og solgt afgøres af vinderen, aldrig af hvor rytteren står i dag (#9447)", () => {
  assert.doesNotMatch(code, /getAuctionLeaderId|isAuctionSeller|rider\?\.team_id/, "rytterens hold i dag siger intet om historikken");
  // #9690: reglen er fælles med Aktivitet og står kun i lib/auctionOutcome.ts.
  assert.match(code, /import \{ isMyPurchase, isMySale, isSelfPurchase \} from "\.\.\/lib\/auctionOutcome\.ts";/);
  assert.doesNotMatch(code, /function (isMyPurchase|isMySale|isSelfPurchase)\(/, "siden har ingen egen kopi af reglen");
  const outcome = readFileSync(join(here, "..", "lib", "auctionOutcome.ts"), "utf8");
  assert.doesNotMatch(outcome.replace(/^\s*\/\/.*$/gm, ""), /rider\?\.team_id|getAuctionLeaderId|isAuctionSeller/, "rytterens hold i dag siger intet om historikken");
  assert.match(outcome, /function isMyPurchase\(auction: Auction, teamId: TeamId\): boolean \{\s*return Boolean\(teamId\) && auction\?\.current_bidder_id === teamId && auction\?\.seller_team_id !== teamId;/);
  assert.match(outcome, /function isMySale\(auction: Auction, teamId: TeamId\): boolean \{\s*return Boolean\(teamId\) && auction\?\.seller_team_id === teamId\s*&& Boolean\(auction\?\.current_bidder_id\) && auction\?\.current_bidder_id !== teamId;/);
  assert.match(code, /query = query\.eq\("seller_team_id", myTeamId\)\.not\("current_bidder_id", "is", null\);/, "«Solgt» er mine auktioner, som nogen vandt");
});

test("kun det seneste svar vinder, og «Ingen bud» står kun efter et tomt svar", () => {
  assert.match(code, /const requestId = \+\+requestRef\.current;/);
  assert.equal((code.match(/if \(requestId !== requestRef\.current\) return;/g) ?? []).length, 2, "både rækker og bud-tal kasserer forældede svar");
  assert.match(code, /return bidStatsReady && !a\.current_bidder_id/);
  assert.match(tableCall(), /rows=\{fetching \? \[\] : auctions\}/, "under hentning står skelettet, ikke de gamle rækker");
  assert.match(tableCall(), /empty=\{fetching \? \(\s*<div aria-busy="true"><SkeletonLines lines=\{6\} \/><\/div>/, "«Prøv igen» viser skelettet, ikke tom-teksten");
});

test("sidehovedet har én stille grå knap til de aktive auktioner (ingen guldtonede faner)", () => {
  const header = code.slice(code.indexOf("<PageHeader"), code.indexOf("My stats"));
  assert.equal((header.match(/<NavLink\b/g) ?? []).length, 1);
  assert.match(header, /<NavLink to="\/auctions" className=\{buttonClass\(\{ variant: "secondary", size: "sm" \}\)\}>/);
  assert.match(header, /t\("history\.activeAuctions"\)/);
});

test("samme filtre i computerens Segmented og telefonens titellinje", () => {
  assert.match(tableCall(), /viewModes=\{legacy \? modes : null\}/);
  assert.match(tableCall(), /<HistoryControls modes=\{modes\}/);
  assert.match(code, /value: filter,\s+onChange: setFilter,/);
  for (const key of ["filterAll", "filterBought", "filterSold"]) assert.ok(code.includes("history." + key));
});

test("ingen guld på tal eller flader i tabellen, og ingen streg som manglende værdi", () => {
  const tableBlock = code.slice(code.indexOf("const allColumns = ["), code.indexOf("const columnByKey"));
  assert.doesNotMatch(tableBlock, /cz-accent(?!-t\b)|bg-cz-accent/, "ingen guldflade i tabellen");
  // Guld-TEKST står kun som hover på navnelinket (TASTE P3, guld-sted 3) og på
  // «Se budkrigen» på telefon og med slukket kontakt på computer.
  assert.deepEqual(tableBlock.match(/\S*cz-accent-t\b/g), ["hover:text-cz-accent-t", "text-cz-accent-t", "text-cz-accent-t"]);
  assert.doesNotMatch(code, /[—–]/, "en manglende værdi er en kort grund, ikke en streg");
  for (const key of ["noSeller", "notSold", "unknownTeam", "noEndTime", "noBids"]) {
    assert.match(code, new RegExp(`t\\("history\\.${key}"\\)`), `${key} skal bruges som grund`);
  }
});

test("mærkerne er kittets Badge, og telefonens holdnavne har hele navnet i tooltippen", () => {
  assert.match(code, /import Badge from "\.\.\/components\/ui\/Badge\.tsx";/);
  const tableBlock = code.slice(code.indexOf("const teamCell"), code.indexOf("const columnByKey"));
  assert.doesNotMatch(tableBlock, /\buppercase\b/, "ingen små labels i versaler i tabellen");
  assert.doesNotMatch(tableBlock, /rounded-cz-pill/, "ingen håndlavede piller");
  assert.match(tableBlock, /<RiderBadges appearance="badge"/);
  for (const key of ["badgeBought", "badgeSold", "badgeSelf", "bidWar"]) {
    assert.match(tableBlock, new RegExp(`<Badge\\b[^{}]*(\\{[^{}]*(\\{[^{}]*\\}[^{}]*)*\\}[^{}]*)*>\\s*\\{t\\("history\\.${key}"\\)\\}\\s*</Badge>`), `${key} skal stå i kittets Badge`);
  }
  assert.match(tableBlock, /<span className="block max-w-32 truncate" title=\{team\.name\}>/);
});

test("kun den nye computertabel får bredde til alle kolonner, og nøgletallene er urørte", () => {
  assert.ok(code.includes('<div className={standard ? "max-w-[1600px] mx-auto" : "max-w-4xl mx-auto"}>'));
  assert.match(code, /<div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-5">/);
  assert.match(code, /<Card key=\{s\.label\} className="p-3 text-center">/);
});

test("de nye tekster findes på alle fem sprog uden tankestreg, og de fjernede nøgler er væk", () => {
  const added = ["activeAuctions", "badgeBought", "badgeSold", "badgeSelf", "bidWar", "noSeller", "notSold", "unknownTeam", "noEndTime"];
  // bidsCount/bidsUniqueBidders er mains tekster: de bruges igen i mains
  // opdeling (slukket kontakt på computer), så de må ikke fjernes.
  const removed = ["tabActive", "tabHistory"];
  for (const lang of LANGS) {
    const history = locale(lang).history;
    for (const key of added) {
      assert.equal(typeof history[key], "string", `${lang}: history.${key} mangler`);
      assert.ok(history[key].length > 0);
      assert.doesNotMatch(history[key], /[–—]|\.$/, `${lang}: history.${key} må ikke have tankestreg eller punktum`);
    }
    for (const key of removed) assert.equal(history[key], undefined, `${lang}: history.${key} bruges ikke længere`);
    assert.deepEqual(Object.keys(history), Object.keys(locale("en").history), `${lang}: history skal have de samme nøgler som en`);
  }
  for (const key of added) assert.match(code, new RegExp(`t\\("history\\.${key}"\\)`), `history.${key} skal bruges af siden`);
  for (const key of removed) assert.doesNotMatch(code, new RegExp(`history\\.${key}\\b`));
  assert.equal(locale("en").history.activeAuctions, "Active auctions");
  assert.equal(locale("da").history.activeAuctions, "Aktive auktioner");
});

test("begge computervisninger viser antal bud og hold og datoen med årstal", () => {
  for (const lang of LANGS) {
    const history = locale(lang).history;
    for (const key of ["bidsCount", "bidsUniqueBidders"]) {
      assert.equal(typeof history[key], "string", `${lang}: history.${key} mangler`);
    }
  }
  const bidsBlock = code.slice(code.indexOf('key: "bids"'), code.indexOf("const columnByKey"));
  assert.match(bidsBlock, /!isMobile\)[\s\S]*t\("history\.bidsCount", \{ count: bids\.bids \}\)[\s\S]*t\("history\.bidsUniqueBidders", \{ count: bids\.bidders \}\)/);
  assert.match(code, /timeAgo\(a\.actual_end, t, \{ withYear: !isMobile \|\| selected === "all", language: i18n\.language \}\)/);
  assert.match(code, /return !withYear && new Date\(dateStr\)\.getFullYear\(\) === new Date\(\)\.getFullYear\(\)/);
});
