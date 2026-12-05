import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// #3067 — "Sælger"-kolonnens header var en almindelig <th> (ingen onSort) midt i
// en række sorterbare SortTh-headers med samme TH_BASE-typografi. Spillerne
// forsøgte at sortere på den ligesom naboerne (Højeste bud, Tid tilbage) og fik
// intet respons — 12 rage clicks, højeste tæthed i appen (Clarity 21-27/7).
// Source-contract test i samme stil som AuctionsPage.fields.test.js: beviser at
// headeren nu ER en rigtig SortTh, og at auktions-sort-domænet (samme gren som
// current_price/calculated_end) nu også kender "seller".

const __dirname = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(__dirname, "AuctionsPage.jsx"), "utf8");

// #9011: tabellen er nu DataTable; Sælger-kolonnen er en almindelig sorterbar
// kolonne (sortKey "seller"), og DataTable renderer headeren som sort-knap.
test("Sælger-kolonnen er sorterbar via DataTable (sortKey \"seller\")", () => {
  assert.match(src, /key: "seller",\s*header: t\("auctions:table\.seller"\),\s*sortKey: "seller"/);
});

test("seller regnes som auktions-niveau sort-nøgle i handleSort/activeSortDir (samme gren som current_price/calculated_end)", () => {
  for (const fn of ["handleSort", "activeSortDir"]) {
    const start = src.indexOf(`function ${fn}(key)`);
    assert.notEqual(start, -1, `function ${fn}(key) findes ikke`);
    const end = src.indexOf("\n  }", start);
    const block = src.slice(start, end);
    assert.match(
      block,
      /key === "current_price" \|\| key === "calculated_end" \|\| key === "seller"/,
      `${fn} skal behandle "seller" i samme gren som current_price/calculated_end`,
    );
  }
});

test("applyAuctionSort håndterer seller-nøglen alfabetisk via getAuctionSellerLabel", () => {
  const start = src.indexOf("function applyAuctionSort(list, auctionSort)");
  assert.notEqual(start, -1, "applyAuctionSort findes ikke");
  const end = src.indexOf("\n}", start);
  const block = src.slice(start, end);
  assert.match(block, /auctionSort\.key === "seller"/);
  assert.match(block, /getAuctionSellerLabel\(a\)\.localeCompare\(getAuctionSellerLabel\(b\)/);
});

// Codex #9147 (P2): et gemt filter med egen rytter-sortering nulstiller
// auktionssorteringen (standard Tid), saa filterets sortering bestemmer.
test("gemt filter med egen sortering nulstiller auktionssorteringen", () => {
  const start = src.indexOf("onApply={(saved) => {");
  assert.notEqual(start, -1);
  const block = src.slice(start, src.indexOf("}}", start));
  assert.ok(block.includes("riderFilters.setFilters({ ...DEFAULT_FILTERS, ...saved })"));
  assert.ok(block.includes('saved.sort !== DEFAULT_FILTERS.sort) setAuctionSort({ key: null, dir: "desc" })'));
});
