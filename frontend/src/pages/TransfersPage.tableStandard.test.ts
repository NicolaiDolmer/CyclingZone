// #9329 · Transferlistens marked på tabelstandarden (TASTE P25).
//
// Ejerens krav 17/12: med `tanstack_table_9074` tændt SKAL tabellen tegnes af den
// fælles TanstackDataTable, valgt gennem EngineDataTable. Ingen egen <table>, og
// ingen sortering eller kolonnevisning ved siden af TanStacks model.
//
// node --test uden DOM: kildekode-strukturel vagt (samme mønster som
// TransfersPage.modes.test.js). At tabellen faktisk TEGNES af TanStack i en
// browser, og at den gamle tegnes med kontakten slukket, bevises i
// tests/e2e/9329-transfers-table.spec.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(__dirname, "TransfersPage.jsx"), "utf8");
const engineSrc = readFileSync(join(__dirname, "../components/ui/dataTable/EngineDataTable.tsx"), "utf8");
// Kommentarer må gerne nævne den gamle tabel; koden må ikke bruge den.
const code = src.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** Markedstabellens kald: fra `<EngineDataTable` til det `/>`, der lukker det. */
function engineCall(): string {
  const start = code.indexOf("<EngineDataTable");
  assert.ok(start >= 0, "TransfersPage.jsx skal kalde <EngineDataTable>");
  const end = code.indexOf("{sheetListing && (", start);
  assert.ok(end > start, "markedstabellens kald skal stå før rækkens ark");
  return code.slice(start, end);
}

test("#9329 TanStack: markedstabellen tegnes gennem EngineDataTable, ikke den gamle DataTable eller en håndbygget tabel", () => {
  assert.match(code, /import \{ EngineDataTable, useTanstackTableEngine \} from "\.\.\/components\/ui\/dataTable\/EngineDataTable\.tsx";/);
  assert.match(code, /const tableEngine = useTanstackTableEngine\(\);/);
  assert.equal(code.match(/<EngineDataTable\b/g)?.length, 1, "præcis ét EngineDataTable-kald (markedet)");
  assert.match(engineCall(), /engine=\{tableEngine\}/);

  // Den gamle tabel må kun nås gennem EngineDataTable (kontakten slukket).
  assert.doesNotMatch(code, /<DataTable\b/, "siden må ikke tegne den gamle DataTable direkte");
  assert.doesNotMatch(code, /import \{[^}]*\bDataTable\b[^}]*\} from "\.\.\/components\/ui"/, "siden må ikke importere DataTable");
  // Ingen håndbygget tabel i siden eller dens underkomponenter i samme fil.
  for (const tag of ["table", "thead", "tbody", "tr", "th", "td"]) {
    assert.doesNotMatch(code, new RegExp(`<${tag}[\\s>]`), `siden må ikke have sin egen <${tag}>`);
  }
  assert.doesNotMatch(code, /@tanstack\/react-table/, "siden bygger ikke sin egen TanStack-tabel ved siden af den fælles");
});

test("#9329 TanStack: EngineDataTable vælger TanstackDataTable, når kontakten er tændt", () => {
  // Den fælles vælger: tændt (og modulet hentet) = TanstackDataTable, ellers den gamle.
  assert.match(engineSrc, /const Tanstack = engine\.on \? LoadedTanstackDataTable : null;/);
  assert.match(engineSrc, /if \(!Tanstack\) return <DataTable \{\.\.\.props\} \/>;/);
  assert.match(engineSrc, /return <Tanstack \{\.\.\.props\} hiddenColumns=\{hiddenColumns\} \/>;/);
  assert.match(engineSrc, /flags\.tanstack_table_9074 === true/);
});

test("#9329 sortering og kolonnevalg går gennem tabellens model, ikke uden om den", () => {
  const call = engineCall();
  // Sorteringen: sidens ene sort-state sendes til tabellen (TanStacks sorteringstilstand).
  assert.match(call, /sort=\{marketSort\}/);
  assert.match(call, /sortDir=\{marketSortDir\}/);
  assert.match(call, /onSort=\{handleMarketSort\}/);
  // Kolonnevalget: de skjulte nøgler sendes til tabellen (TanStacks columnVisibility).
  assert.match(call, /hiddenColumns=\{standardDesktop \? marketColumnChoice\.hidden : null\}/);
  // Med kontakten tændt fjerner siden ikke selv evnekolonner fra kolonnesættet.
  assert.match(code, /useAbilityColumns\(standardOn \? ALL_ABILITY_KEYS : marketStats\)/);
  // Arket er det fælles kolonneark, og valget gemmes på kontoen.
  assert.match(code, /const marketColumnSheet = buildColumnSheet\(\{/);
  assert.match(code, /const marketColumnChoice = useMarketColumnChoice\(standardOn\);/);
  assert.match(call, /columnsControl=\{columnsControl \?\? \(standardOn \? marketColumnSheet : abilityColumnsControl\(/);
});

test("#9329 tabellen styrer selv bredde og rækkehøjde, og nation har sin egen kolonne", () => {
  // Alt nyt på computeren hænger på standardDesktop = kontakten tændt OG ikke telefon.
  assert.match(code, /const standardOn = tableEngine\.on;/);
  assert.match(code, /const standardDesktop = standardOn && !isMobile;/);
  const call = engineCall();
  assert.match(call, /columns=\{marketColumns\}/);
  assert.doesNotMatch(call, /\bw-fit\b/);
  assert.doesNotMatch(code, /standardRowColumn|data-row-line/);
  const nation = code.slice(code.indexOf('key: "nation"'), code.indexOf('key: "name"'));
  assert.match(nation, /<NationCell\b/);
  assert.doesNotMatch(nation, /mobileOnly/);
  const name = code.slice(code.indexOf("function marketNameCell("), code.indexOf("function priceDeltaTitle("));
  assert.match(name, /<RiderNameCell\b/);
  assert.doesNotMatch(name, /<(NationCell|Flag)\b/);
  // Kontoens valg hentes kun med kontakten tændt (slukket = intet nyt netværkskald).
  assert.match(code, /useMarketColumnChoice\(standardOn\)/);
  // Siden sætter ikke selv den faste 240 px-boks.
  assert.doesNotMatch(code, /table-sticky-offset/);
});

test("#9329 auto-prisen står i tekstfarven i standardtabellen, ikke i guld", () => {
  const start = code.indexOf('key: "autoPrice"');
  assert.ok(start > 0, "auto-priskolonnen findes");
  const column = code.slice(start, code.indexOf("...marketAbilityCols", start));
  // Tændt på computer: almindelig tekstfarve. Slukket og telefon: som før.
  assert.match(column, /standardDesktop \? "font-medium text-cz-1" : "font-medium text-cz-accent-t"/);
  assert.doesNotMatch(column, /className="font-medium text-cz-accent-t"/);
});
