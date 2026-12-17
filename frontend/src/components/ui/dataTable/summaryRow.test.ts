// #9447 · Sumlinjen (TABLE_STANDARD §6): slukket som standard, tal under egen kolonne,
// fast nederst. Selve fastlåsningen måles i browseren: tests/storybook/catalog.spec.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RAIL_HEIGHT_VAR, SUM_GAP, summaryBottomCss, summaryCells, summaryFits, summaryShown, sumLines, sumsCollide } from "./summaryRowModel.ts";
import { ariaRowCount } from "./tanstackTableModel.ts";
import { summaryCellClass } from "../dataTableStyles.js";

const here = dirname(fileURLToPath(import.meta.url));
const read = (file: string) => readFileSync(join(here, file), "utf8");
const tanstack = read("TanstackDataTable.tsx");
const classic = read("../DataTable.jsx");
const row = read("SummaryRow.tsx");
const frame = read("TableFrame.tsx");

const sum = () => 1;
const COLS = [
  { key: "nation" },
  { key: "name", sticky: true },
  { key: "rating" },
  { key: "age", summary: sum },
  { key: "value", summary: sum },
  { key: "status" },
];

test("slukket som standard: uden etiket eller uden rækker er der ingen sumlinje", () => {
  for (const label of [null, undefined, false, ""]) assert.equal(summaryShown(label, 25), false);
  assert.equal(summaryShown("I alt · 0 ryttere", 0), false);
  assert.equal(summaryShown("I alt · 25 ryttere", 25), true);
  assert.match(tanstack, /summaryLabel = null,/);
  assert.match(classic, /summaryLabel = \/\*\* @type \{any\} \*\/ \(null\),/);
});

// Sider, ejeren har sagt ja til. Mit hold føjes til i sin egen PR (#9492).
const SUMMARY_PAGES: string[] = [];

test("kun sider på listen tænder sumlinjen", () => {
  // Nye sider føjes til listen i samme PR som ejerens ja til dem (#9447: «Gælder Mit hold først»).
  const src = join(here, "../../..");
  const users = readdirSync(src, { recursive: true, encoding: "utf8" })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => /\.(jsx?|tsx?)$/.test(file) && !/\.test\./.test(file) && !file.startsWith("components/ui/dataTable/") && file !== "components/ui/DataTable.jsx")
    .filter((file) => {
      const code = readFileSync(join(src, file), "utf8");
      return /DataTable/.test(code) && /\bsummaryLabel\b/.test(code);
    });
  assert.deepEqual(users.sort(), SUMMARY_PAGES);
});

test("etiketten står over kolonnerne til og med navnet; resten får én celle pr. kolonne", () => {
  const { labelSpan, leadCount, pinned, cells } = summaryCells(COLS);
  assert.equal(labelSpan, 2);
  assert.equal(leadCount, 1);
  assert.equal(pinned, true);
  assert.deepEqual(cells.map((c) => c.key), ["rating", "age", "value", "status"]);
});

test("telefonen: etiketten breder sig over tomme kolonner, men aldrig over et tal", () => {
  const phone = [{ key: "name", sticky: true }, { key: "rating" }, { key: "value", summary: sum }, { key: "status" }];
  const spread = summaryCells(phone, { spanEmpty: true });
  assert.equal(spread.labelSpan, 2);
  assert.deepEqual(spread.cells.map((c) => c.key), ["value", "status"]);
  const valueFirst = summaryCells([phone[0], phone[2], phone[1]], { spanEmpty: true });
  assert.equal(valueFirst.labelSpan, 1);
  const nothing = summaryCells([phone[0], phone[1], phone[3]], { spanEmpty: true });
  assert.equal(nothing.labelSpan, 3);
  assert.deepEqual(nothing.cells, []);
});

test("uden navnekolonne står etiketten over den første kolonne; «Fuld tabel»s datablok har ingen etiket", () => {
  const plain = summaryCells([{ key: "a" }, { key: "b", summary: sum }]);
  assert.deepEqual([plain.labelSpan, plain.pinned], [1, false]);
  const data = summaryCells(COLS.slice(2), { labelled: false });
  assert.equal(data.labelSpan, 0);
  assert.equal(data.cells.length, 4);
});

test("pladsen: over bundmenuen og over skinnen, når siden ruller; i boksens bund ellers", () => {
  assert.equal(summaryBottomCss("page"), `calc(var(--cz-mobile-nav-offset, 0px) + var(${RAIL_HEIGHT_VAR}, 0px))`);
  assert.equal(summaryBottomCss("box"), "0px");
  assert.match(frame, /setRailHeight\(rail && track \? track\.offsetHeight : 0\)/);
  assert.match(frame, /\[RAIL_HEIGHT_VAR\]/);
});

test("cellens stil: hairline og fast flade uden skygge; runde hjørner kun på telefonens faste linje", () => {
  const desktop = summaryCellClass({ numeric: true, compact: true, placement: "page", last: true });
  assert.match(desktop, /\bsticky\b/);
  assert.match(desktop, /text-right/);
  assert.match(desktop, /tabular-nums/);
  assert.match(desktop, /before:bg-cz-table-sum\b/);
  assert.doesNotMatch(desktop, /shadow|rounded/);
  // Telefonens faste linje melder ingen bredde; teksten brydes hellere, end den skjules.
  for (const label of [true, false]) {
    const text = summaryCellClass({ label, numeric: !label, placement: "page", mobile: true });
    assert.match(text, /whitespace-nowrap group-data-\[fit~=float\]\/sum:max-w-0 group-data-\[fit~=stack\]\/sum:whitespace-normal/);
    assert.doesNotMatch(text, /truncate|overflow-hidden/);
  }
  assert.doesNotMatch(summaryCellClass({ label: true, placement: "static", mobile: true }), /max-w-0/);
  assert.match(summaryCellClass({ label: true, placement: "page" }), /whitespace-nowrap/);
  // Computerens faste linje har de samme former, så den heller ikke gør en bred tabel bredere.
  assert.match(desktop, /group-data-\[fit~=float\]\/sum:max-w-0/);
  const phone = summaryCellClass({ label: true, placement: "page", mobile: true, first: true });
  assert.match(phone, /before:rounded-tl-cz/);
  assert.doesNotMatch(summaryCellClass({ label: true, placement: "static", mobile: true, first: true }), /rounded|\bsticky\b/);
});

test("formerne: computeren prøver først den almindelige linje, og alle ender i én, der altid har plads", () => {
  const phone = summaryFits(true);
  assert.equal(phone[0], "float");
  assert.deepEqual(summaryFits(false), ["natural", ...phone]);
  assert.equal(phone.at(-1), "float rows small");
  // Teksten bliver først mindre, når navnet har givet den plads, det kan.
  assert.ok(phone.indexOf("wide stack") < phone.findIndex((form) => form.includes("small")));
  // Hvert ord har en regel i cellens stil; et ukendt ord ville være uden virkning.
  const cell = summaryCellClass({ numeric: true, placement: "page", mobile: true });
  for (const word of new Set(phone.flatMap((form) => form.split(" ")))) assert.ok(cell.includes(`group-data-[fit~=${word}]/sum:`), word);
});

test("to summer støder kun sammen på samme linje", () => {
  const box = (left: number, right: number, top = 0) => ({ left, right, top, bottom: top + 16 });
  assert.equal(sumsCollide([box(0, 50), box(50 + SUM_GAP, 90)]), false);
  assert.equal(sumsCollide([box(0, 50), box(50 + SUM_GAP - 1, 90)]), true);
  assert.equal(sumsCollide([box(0, 50), box(30, 90, 16)]), false);
  assert.equal(sumsCollide([]), false);
});

test("sidste udvej: summer uden plads fordeles på så få linjer som muligt", () => {
  const spans = [{ left: 0, right: 80 }, { left: 140, right: 190 }, { left: 160, right: 250 }, { left: 230, right: 300 }];
  assert.deepEqual(sumLines(spans), [0, 0, 1, 0]);
  assert.deepEqual(sumLines([{ left: 0, right: 90 }, { left: 10, right: 95 }, { left: 20, right: 99 }]), [0, 1, 2]);
});

test("aria-rowcount tæller sumlinjen med", () => {
  assert.equal(ariaRowCount(25, false), 26);
  assert.equal(ariaRowCount(25, false, true), 27);
});

test("kontrakt: linjen er <tfoot>, kalder selv summary med de viste rækker, og står i begge tabeller", () => {
  assert.match(row, /<tfoot data-table-summary=\{placement\}>/);
  assert.match(row, /scope="row"/);
  assert.match(row, /col\.summary && rows\.length > 0 \? col\.summary\(rows\) : null/);
  assert.match(tanstack, /<SummaryRow\s+columns=\{visibleCols\}\s+rows=\{data\}/);
  // Gammel tabel: computer, telefon og de to lag i «Fuld tabel».
  assert.equal((classic.match(/<SummaryRow\b/g) ?? []).length, 4);
  // Fokus må ikke lande bag den faste linje (WCAG 2.4.11).
  assert.match(tanstack, /hasSummary \? SUMMARY_FOCUS_ROOM : ""/);
  assert.equal((classic.match(/hasSummary \? SUMMARY_FOCUS_ROOM : undefined/g) ?? []).length, 2);
});
