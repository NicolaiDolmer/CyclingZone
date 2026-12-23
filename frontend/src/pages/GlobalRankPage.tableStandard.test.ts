import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// #9329: Verdensranglisten på tabelstandarden (TASTE P25), bag `table_global_rank_9329`.
// node --test har ingen DOM, så dette er kildevagter (samme mønster som
// TeamPage.squadTable.test.js). Browserbeviset for begge tilstande står i
// tests/e2e/9329-global-rank-table-standard.spec.ts.

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "GlobalRankPage.jsx"), "utf8");
// Kommentarer nævner de gamle navne; vagterne læser kun koden.
const code = src.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

test("ranglisten tegnes af den fælles tabel gennem EngineDataTable", () => {
  assert.match(code, /import \{ EngineDataTable, useTableEngine \} from "\.\.\/components\/ui\/dataTable\/EngineDataTable\.tsx";/);
  assert.match(code, /const engine = useTableEngine\("global_rank"\);/);
  assert.match(code, /<EngineDataTable\b[^>]*?engine=\{tableEngine\}/, "motoren skal gives videre, ellers vælges TanStack aldrig");
  assert.equal(code.match(/<EngineDataTable\b/g)?.length, 1, "siden har præcis én tabel");
});

test("kontakten tændt: ingen gammel DataTable og ingen håndbygget tabel ved siden af", () => {
  assert.doesNotMatch(code, /<DataTable\b/, "den gamle DataTable må ikke kaldes direkte; EngineDataTable vælger motoren");
  assert.doesNotMatch(code, /[{,]\s*DataTable\s*[,}]/, "DataTable må ikke importeres på siden");
  assert.doesNotMatch(code, /<(?:table|thead|tbody|tr|th|td)\b/, "siden må ikke tegne sin egen tabel");
  assert.doesNotMatch(code, /<Table\b/, "siden må ikke bruge den håndrullede Table-primitiv");
  assert.doesNotMatch(code, /TanstackDataTable/, "TanStack-tabellen vælges kun gennem EngineDataTable");
});

test("standarden genbruger de tre kolonner uden ekstra standardvalg", () => {
  const columns = code.slice(code.indexOf("const columns = ["), code.indexOf("const rankColumns"));
  assert.deepEqual([...columns.matchAll(/key: "([^"]+)"/g)].map((m) => m[1]), ["team", "division", "score"]);
  assert.match(columns, /key: "team",\s+slot: "name",\s+header: t\("thTeam"\),\s+sticky: true/);
  assert.match(columns, /key: "division",\s+header: t\("thDivision"\),\s+fold: true/);
  assert.doesNotMatch(columns, /defaultHidden/);
  assert.match(code, /tableId: "global_rank",\s+columns: \[\.\.\.rankColumns, \.\.\.columns\]\.map\(column => \(\{ \.\.\.column, sheetLabel: column\.header \}\)\)/);
  assert.match(code, /standardProps=\{standardProps\}/);
  assert.doesNotMatch(code, /useTanstackTableEngine|tanstack_table_9074/);
});

test("ejer 23/12: Plads og Ændring er egne kolonner, og kun i den færdige tabel", () => {
  const rankColumns = code.slice(code.indexOf("const rankColumns = ["), code.indexOf("const standardProps"));
  assert.match(rankColumns, /key: "rank", slot: "rank", header: t\("thRank"\), numeric: true, locked: true/);
  assert.match(rankColumns, /key: "movement", slot: "rank_change", header: t\("thChange"\), numeric: true/);
  assert.match(code, /columns=\{columns\}/, "telefonen og slukket kontakt får kolonnerne uden de to nye");
  assert.match(code, /\{!standardRows && \(\s*<>\s*<span className=\{`font-mono font-bold text-sm/, "navnecellen gentager ikke pladsen");
});

test("ingen egen sortering eller kolonnevisning: ranglisten har fast rækkefølge", () => {
  assert.match(
    code,
    /<EngineDataTable data-sort-exempt="rangliste: placeringen er selve indholdet"/,
    "undtagelsen fra sortering skal stå på tabellen",
  );
  assert.doesNotMatch(code, /\bsortKey\b|\bonSort\b|useTableSort|SortableTh/, "ingen sortering uden om TanStacks model");
  assert.doesNotMatch(code, /hiddenColumns|useAccountColumnChoice/, "ingen egen kolonnevisning ved siden af tabellen");
});

test("fører- og mig-markering, rækkeklik og sideopdeling går uændret gennem tabellens props", () => {
  assert.match(code, /rows=\{pageRows\}/);
  assert.match(code, /rowKey=\{\(row\) => row\.team_id\}/);
  assert.match(code, /rowProps=\{rowProps\}/);
  assert.match(code, /count=\{t\("legendFormula"\)\}/);
  assert.match(code, /className: `cursor-pointer\$\{isLeader \? " bg-cz-accent\/8" : ""\}\$\{isMe \? \(isLeader \? " cz-me-bar" : " cz-me"\) : ""\}`/);
  assert.match(code, /const PAGE_SIZE = 50;/);
});

test("kontakten slukket er uændret: standardrækken gælder kun med tændt kontakt på computer", () => {
  assert.match(code, /const standardRows = tableEngine\.standard;/);
  assert.ok(code.includes("const tableEngine = isMobile ? { ...engine, standard: false, on: false } : engine;"));
  assert.match(code, /className=\{standardRows \? NAME_CELL_STANDARD : NAME_CELL\}/, "navnecellen er kun én linje i standardrækken");
  assert.match(
    code,
    /standardRows \? "whitespace-nowrap text-xs font-medium" : "text-xs font-medium"/,
    "divisionen brydes kun ikke i standardrækken",
  );
  assert.match(code, /<div className=\{standardRows \? "min-w-0" : undefined\}>/, "kolonnen må kun blive smallere end tabellen i standardrækken");
});

test("rækkerne tegnes først, når motoren er valgt", () => {
  assert.match(code, /if \(loading \|\| !tableEngine\.ready\) return \(/);
});

test("navnecellens klasser står ordret, så Tailwind finder dem", () => {
  assert.match(code, /const NAME_CELL = "flex flex-wrap items-center gap-2";/, "navnecellen med slukket kontakt og på telefon er som før");
  assert.match(code, /const NAME_CELL_STANDARD = "flex h-\[18px\] items-center gap-2 whitespace-nowrap";/);
});

test("division og søgning ligger i tabellens ramme med tændt kontakt på computer (#9447)", () => {
  assert.match(code, /const titleBar = standardRows \? \{/, "titleBar kun med standardRows");
  assert.match(code, /titleBar=\{titleBar\}/);
  assert.match(code, /\{!standardRows && <div className="mb-4 flex flex-wrap items-center gap-3">/, "filterlinjen over tabellen kun med slukket kontakt");
  assert.match(code, /filtered\.length === 0 && !standardRows \?/, "tom søgning med tændt kontakt viser tabellen med valgene");
  assert.match(code, /empty=\{standardRows \? emptyState : undefined\}/);
  assert.match(code, /testId: "global-rank-search"/);
});

test("valg A (#9447): holdnavnet afkortes kun i standardrækken, med hele navnet i title", () => {
  assert.ok(code.includes('const NAME_TRUNCATE = "min-w-0 truncate max-w-[8.25rem] md:max-w-[14rem] lg:max-w-[8.25rem] min-[1100px]:max-w-[14rem] xl:max-w-none";'));
  assert.ok(code.includes("<span title={row.name} className={NAME_TRUNCATE}>"));
  assert.match(
    code,
    /\{standardRows \? \(\s*(?:\/\/[^\n]*\n\s*)*<span title=\{row\.name\} className=\{NAME_TRUNCATE\}>/,
    "afkortningen gælder kun med tændt kontakt på computer",
  );
});
