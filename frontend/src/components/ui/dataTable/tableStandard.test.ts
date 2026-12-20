// #9329 · Tabelstandarden (TASTE P25, ejer 9/12: B): rammens form, skinnen,
// den målte boks, computerens kolonner og kolonnearket.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MIN_BOX_PX,
  OTHER_GROUP,
  SCROLL_BOX_QUERY,
  SINGLE_AXIS_QUERY,
  boxMaxHeightCss,
  columnCounts,
  columnSheetGroups,
  desktopColumns,
  frameBoxed,
  frameModeFor,
  setGroupHidden,
  showRail,
  withoutLocked,
} from "./tanstackTableModel.ts";
import { buildColumnSheet } from "./columnSheet.ts";
import { FRAME_BOX, FRAME_FLAT, FRAME_PAGE, RAIL } from "../dataTableStyles.js";

const here = dirname(fileURLToPath(import.meta.url));
const tableSource = readFileSync(join(here, "TanstackDataTable.tsx"), "utf8");
const frameSource = readFileSync(join(here, "TableFrame.tsx"), "utf8");
const titleBarSource = readFileSync(join(here, "../TableTitleBar.tsx"), "utf8");

test("rammen: single-axis giver page-formen (B); ellers, eller hvis CSS.supports kaster, box", () => {
  assert.equal(frameModeFor((q) => q === SINGLE_AXIS_QUERY), "page");
  assert.equal(frameModeFor(() => false), "box");
  assert.equal(frameModeFor(null), "box");
  assert.equal(frameModeFor(() => { throw new Error("ukendt syntaks"); }), "box");
  assert.equal(SINGLE_AXIS_QUERY, "named-feature(single-axis-scroll-container)");
});

test("skinnen vises kun i page-formen og kun når tabellen er bredere end rammen", () => {
  assert.equal(showRail("page", 1600, 1200), true);
  assert.equal(showRail("page", 1200, 1200), false);
  assert.equal(showRail("page", 1201, 1200), false); // afrunding: 1 px er ikke noget at rulle
  assert.equal(showRail("box", 1600, 1200), false);
});

test("boksen måles fra sin egen top og trækker bundmenuen fra; aldrig under MIN_BOX_PX", () => {
  assert.equal(boxMaxHeightCss(312.4), `max(${MIN_BOX_PX}px, calc(100dvh - 312px - var(--cz-mobile-nav-offset, 0px)))`);
  assert.equal(boxMaxHeightCss(null), `max(${MIN_BOX_PX}px, calc(100dvh - 0px - var(--cz-mobile-nav-offset, 0px)))`);
  assert.equal(boxMaxHeightCss(-5), boxMaxHeightCss(0));
  assert.equal(boxMaxHeightCss(Number.NaN), boxMaxHeightCss(0));
});

test("fallback-boksen fanger ikke lave skærme: kun box-form på høj nok skærm får lodret rul (Codex P2, PAGE_TEMPLATES)", () => {
  assert.equal(SCROLL_BOX_QUERY, "(min-width: 641px) and (min-height: 600px)");
  assert.equal(frameBoxed("box", true), true);
  assert.equal(frameBoxed("box", false), false); // telefon på tværs (844 x 390): siden ruller
  assert.equal(frameBoxed("page", true), false);
  assert.equal(FRAME_FLAT, "overflow-x-auto");
  assert.match(frameSource, /boxed \? \{ maxHeight: boxMaxHeightCss\(frameTop\) \}/);
  assert.match(frameSource, /boxed \? FRAME_BOX : FRAME_FLAT/);
});

test("stilarterne: page = vandret rul og lodret clip; skjult scrollbar kun med skinne; skinnen er sticky uden skygge", () => {
  assert.match(FRAME_PAGE, /overflow-x-auto/);
  assert.match(FRAME_PAGE, /overflow-y-clip/);
  assert.match(FRAME_PAGE, /data-\[rail=on\]:\[scrollbar-width:none\]/);
  assert.equal(FRAME_BOX, "overflow-auto");
  assert.match(RAIL, /\bsticky\b/);
  assert.match(RAIL, /overflow-x-scroll/);
  assert.doesNotMatch(RAIL, /shadow/);
});

test("computeren viser ikke mobileOnly-kolonner (desktopOnly bliver)", () => {
  const cols = [{ key: "a" }, { key: "b", mobileOnly: true }, { key: "c", desktopOnly: true }];
  assert.deepEqual(desktopColumns(cols).map((c) => c.key), ["a", "c"]);
});

const SHEET = [
  { key: "name", label: "Rytter", group: "rider", locked: true },
  { key: "age", label: "Alder", group: "rider" },
  { key: "rating", label: "Rating", group: "level" },
  { key: "potential", label: "Potentiale", group: "level" },
  { key: "climb", label: "Klatring", group: "abilities" },
  { key: "misc", label: "Andet felt" },
  { key: "bid", label: "Byd", group: "auction", locked: true },
];

test("arket: grupper i kolonnernes rækkefølge, låste er altid valgt og kan ikke slås fra", () => {
  const groups = columnSheetGroups(SHEET, new Set(["rating", "name"]));
  assert.deepEqual(groups.map((g) => g.key), ["rider", "level", "abilities", OTHER_GROUP, "auction"]);
  const rider = groups[0];
  assert.deepEqual(rider.items[0], { key: "name", label: "Rytter", checked: true, disabled: true });
  const level = groups[1];
  assert.equal(level.allShown, false);
  assert.equal(level.allHidden, false);
  assert.equal(groups[2].allShown, true);
});

test("arket: «Vis alle» / «Skjul alle» rører kun egen gruppe og aldrig låste kolonner", () => {
  const hidden = setGroupHidden(SHEET, new Set(["climb"]), "rider", true);
  assert.deepEqual([...hidden].sort(), ["age", "climb"]);
  const shown = setGroupHidden(SHEET, hidden, "abilities", false);
  assert.deepEqual([...shown], ["age"]);
});

test("tælleren N/M: låste tæller med som viste; et gammelt valg kan ikke skjule en låst kolonne", () => {
  assert.deepEqual(columnCounts(SHEET, new Set(["age", "climb"])), { count: 5, total: 7 });
  assert.deepEqual([...withoutLocked(SHEET, new Set(["name", "age"]))], ["age"]);
});

test("buildColumnSheet: skriver hele sættet via setHidden og ignorerer tryk på låste", () => {
  const writes: string[][] = [];
  const sheet = buildColumnSheet({
    columns: SHEET,
    hidden: new Set(["name", "climb"]),
    setHidden: (next) => writes.push([...next].sort()),
    groupLabel: (key) => `G:${key}`,
  });
  assert.equal(sheet.count, 6);
  assert.equal(sheet.total, 7);
  assert.equal(sheet.groups?.[0].label, "G:rider");
  sheet.onToggle("name");
  assert.equal(writes.length, 0);
  sheet.onToggle("age");
  sheet.groups?.find((g) => g.key === "abilities")?.onShowAll();
  sheet.groups?.find((g) => g.key === "level")?.onHideAll();
  assert.deepEqual(writes, [["age", "climb"], [], ["climb", "potential", "rating"]]);
});

test("kontrakt: TanstackDataTable bruger rammen, stickyEnd, renderHeader og computerens kolonner", () => {
  assert.match(tableSource, /<TableFrame mode=\{frameMode\}/);
  assert.match(tableSource, /desktopColumns\(allColumns\)/);
  assert.match(tableSource, /stickyEnd: col\.stickyEnd/g);
  assert.equal((tableSource.match(/stickyEnd: col\.stickyEnd/g) ?? []).length, 2); // th og td
  assert.match(tableSource, /col\.renderHeader\(\{ sort, sortDir, onSort, mobile: false \}\)/);
  // Virtualiseringen måler mod boksen og slås derfor fra i page-formen.
  assert.match(tableSource, /const hasScrollBox = frameBoxed\(frameMode, boxViewport\);/);
  assert.match(tableSource, /tallViewport=\{boxViewport\}/);
  // Den faste --table-sticky-offset-boks (SCROLLER) bruges ikke længere her.
  assert.doesNotMatch(tableSource, /\bSCROLLER\b/);
});

test("kontrakt: rulleområdet er en navngiven region, der kan rulles med tastaturet; skinnen er skjult for skærmlæsere", () => {
  assert.match(frameSource, /role="region"/);
  assert.match(frameSource, /aria-label=\{label\}/);
  assert.match(frameSource, /tabIndex=\{0\}/);
  assert.match(frameSource, /data-table-rail=""\s*aria-hidden="true"\s*tabIndex=\{-1\}/);
  assert.match(frameSource, /bottom: "var\(--cz-mobile-nav-offset, 0px\)"/);
});

test("kontrakt: kolonnearket tegner grupper med «Vis alle» og «Skjul alle»", () => {
  assert.match(titleBarSource, /columns\.groups\?\.length/);
  assert.match(titleBarSource, /t\("table\.titleBar\.showAll"\)/);
  assert.match(titleBarSource, /t\("table\.titleBar\.hideAll"\)/);
});

test("i18n: arkets nye tekster findes på alle sprog", () => {
  for (const lang of ["en", "da", "es", "fr", "nl"]) {
    const json = JSON.parse(readFileSync(join(here, `../../../../public/locales/${lang}/common.json`), "utf8"));
    for (const key of ["showAll", "hideAll", "otherGroup"]) {
      assert.equal(typeof json.table.titleBar[key], "string", `${lang}: table.titleBar.${key}`);
    }
  }
});
