// #8737 · Panelet nedefra: hvornår lukker et slip, hvornår er et stryg vandret, og de regler
// i koden, der holder rul inde i panelet adskilt fra at trække panelet ned.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { transformSync } from "rolldown/utils";

const loader = registerHooks({
  load(url, context, nextLoad) {
    if (!url.startsWith("file:") || !url.endsWith(".tsx")) return nextLoad(url, context);
    const source = readFileSync(new URL(url), "utf8");
    return { format: "module", shortCircuit: true, source: transformSync(new URL(url).pathname, source, { lang: "tsx", jsx: { runtime: "automatic" } }).code };
  },
});
const { releaseCloses, swipeSide } = await import("./Sheet.tsx");
loader.deregister();

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const SHEET = read("./Sheet.tsx");
const PANEL = 600;

test("et kort, roligt træk falder på plads", () => {
  assert.equal(releaseCloses(120, 0.13, PANEL), false);
  assert.equal(releaseCloses(199, 0.1, PANEL), false);
});

test("et træk på en tredjedel af panelet lukker, uanset hvor langsomt", () => {
  assert.equal(releaseCloses(200, 0, PANEL), true);
  assert.equal(releaseCloses(120, 0, 300), true, "et lavt panel kræver et kortere træk");
});

test("et hurtigt svirp lukker, men et tryk, der rykker sig, gør ikke", () => {
  assert.equal(releaseCloses(90, 0.75, PANEL), true);
  assert.equal(releaseCloses(40, 2, PANEL), false);
  assert.equal(releaseCloses(30, 0, 60), false, "også på et meget lavt panel");
});

test("et træk opad lukker aldrig", () => {
  assert.equal(releaseCloses(-300, -6, PANEL), false);
  assert.equal(releaseCloses(0, 0, PANEL), false);
});

test("vandret stryg: næste mod venstre, forrige mod højre, lodret er hverken eller", () => {
  const from = { x: 200, y: 100 };
  assert.equal(swipeSide(from, { x: 90, y: 110 }), "next");
  assert.equal(swipeSide(from, { x: 310, y: 90 }), "prev");
  assert.equal(swipeSide(from, { x: 150, y: 100 }), null, "for kort");
  assert.equal(swipeSide(from, { x: 290, y: 260 }), null, "mest lodret");
});

test("kroppen beholder rulningen, og bundlinjen kan ikke trækkes lodret", () => {
  assert.match(SHEET, /overflow-y-auto overscroll-contain/);
  assert.match(SHEET, /any-pointer-coarse:after:top-full/, "uden den ekstra pixel flytter et træk i kort indhold hele panelet");
  assert.match(SHEET, /<header className=\{`shrink-0 touch-pan-y /);
  assert.match(SHEET, /\{footer && \(\s*<div className="shrink-0 touch-pan-x /);
});

test("React Aria har stadig de kroge, panelet bygger på", () => {
  // Interne navne i react-aria-components: skifter de ved en opgradering, skal Sheet.tsx rettes.
  const entry = createRequire(import.meta.url).resolve("react-aria-components");
  const root = entry.slice(0, entry.lastIndexOf("react-aria-components") + "react-aria-components".length);
  const source = readFileSync(`${root}/dist/private/Sheet.mjs`, "utf8");
  for (const hook of ["data-sheet-scroll", "data-sheet-content", "--sheet-scroll-padding-y", "scrollend"]) {
    assert.ok(source.includes(hook), hook);
  }
});

test("PhoneSheet og RaceSheet bruger den fælles del og har ingen egen kopi af træk eller fokus", () => {
  for (const path of ["../../tactics/mobile/PhoneSheet.tsx", "../../planning/RaceSheet.tsx"]) {
    const source = read(path);
    assert.match(source, /<BottomSheet/, path);
    assert.doesNotMatch(source, /useModalA11y|onTouchStart|<Portal/, path);
  }
});
