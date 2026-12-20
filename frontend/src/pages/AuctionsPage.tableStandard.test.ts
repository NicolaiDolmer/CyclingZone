import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "AuctionsPage.jsx"), "utf8");
// Kommentarer må gerne nævne den gamle tabel; koden må ikke bruge den.
const code = src.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

test("Auktioner tegner tabellen gennem EngineDataTable og aldrig selv (ingen DataTable, ingen håndbygget tabel)", () => {
  assert.match(code, /import \{ EngineDataTable, useTableEngine \} from "\.\.\/components\/ui\/dataTable\/EngineDataTable\.tsx";/);
  assert.equal((code.match(/<EngineDataTable\b/g) ?? []).length, 1, "præcis ét tabelkald på siden");
  assert.doesNotMatch(code, /<DataTable\b/, "den gamle DataTable må ikke kaldes direkte");
  assert.doesNotMatch(code, /\bDataTable,|,\s*DataTable\b|\{\s*DataTable\s*\}/, "DataTable må ikke importeres");
  assert.doesNotMatch(code, /<(table|thead|tbody|tr|th|td)\b/, "siden må ikke bygge sin egen tabel");
  assert.doesNotMatch(code, /@tanstack\//, "siden bruger den fælles tabel, ikke TanStack direkte");
  assert.match(code, /const tableEngine = auctionTableEngine\(useTableEngine\("auctions"\), isMobile\);/);
  assert.match(code, /<EngineDataTable\s+engine=\{tableEngine\}/);
});

test("the Auctions switch selects standard columns without local sizing overrides", () => {
  assert.match(code, /loading \|\| !tableEngine\.ready/);
  assert.match(code, /standard: tableEngine\.standard/);
  assert.match(code, /standardProps=\{\{\s*tableId: "auctions",/);
  assert.doesNotMatch(code, /STANDARD_ROW_CLASS|-my-\[3px\]|tanstack_table_9074/);
  assert.match(code, /<AuctionMobileSortControl[\s\S]{0,300}visibleStats=\{deviceStats\.visibleStats\}/);
});
