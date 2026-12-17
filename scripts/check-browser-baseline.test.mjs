// #9093: selftest for browser-gulvet.
//
// Gaten er kun noget vaerd, hvis den bliver ROED paa det, den lover at fange:
// ny CSS eller JS uden for gulvet uden fallback, et byggemaal over gulvet og en
// baseline, der stiger. Testene bruger et lille, opdigtet datasaet (saa de ikke
// skal rettes, hver gang web-features opdateres) og Vites egen parser fra
// frontend/node_modules (kraever `npm ci` i frontend/).

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  browserslistToBuildTarget,
  buildFloorIndex,
  countByFeature,
  evaluateConfig,
  evaluateRatchet,
  FLOOR_QUERY,
  isAdopting,
  parseBuildTarget,
  parseCss,
  scanCss,
  scanJs,
} from "./check-browser-baseline.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const requireFrontend = createRequire(path.join(HERE, "..", "frontend", "package.json"));
const vite = await import(pathToFileURL(requireFrontend.resolve("vite")).href);
const parse = (lang) => (code) => vite.parseAst(code, { lang });

/** Opdigtet web-features-udsnit: hvert felt er { compat-noegle: baseline }. */
function fixtureIndex() {
  const feature = (keys) => ({
    status: {
      by_compat_key: Object.fromEntries(Object.entries(keys).map(([k, b]) => [k, { baseline: b }])),
    },
  });
  return buildFloorIndex({
    features: {
      "anchor-positioning": feature({ "css.properties.anchor-name": "low" }),
      grid: feature({
        "css.properties.grid-template-columns": "high",
        "css.properties.display.grid": "high",
      }),
      "display-contents": feature({ "css.properties.display.contents": "high" }),
      masonry: feature({ "css.properties.display.grid-lanes": false }),
      oklab: feature({ "css.types.color.oklch": "high" }),
      "contrast-color": feature({ "css.types.color.contrast-color": false }),
      "relative-units": feature({ "css.types.length.rcap": "low" }),
      "open-pseudo": feature({ "css.selectors.open": "low" }),
      hover: feature({ "css.selectors.hover": "high" }),
      "starting-style": feature({ "css.at-rules.starting-style": "low" }),
      "view-transitions": feature({ "api.Document.startViewTransition": "low" }),
      temporal: feature({
        "javascript.builtins.Temporal": false,
        "javascript.builtins.Temporal.Now": false,
      }),
      "promise-try": feature({
        "javascript.builtins.Promise.try": "low",
        "javascript.builtins.Promise.all": "high",
      }),
      "url-pattern": feature({ "api.URLPattern": "low" }),
      share: feature({ "api.Navigator.share": false }),
    },
  });
}

const FLOOR = ["chrome125", "edge125", "firefox127", "safari17.5", "ios17.5"];

// --- browserslist -> byggemaal -------------------------------------------------

test("browserslistToBuildTarget tager den aeldste version pr. familie og samler mobil og desktop", () => {
  const target = browserslistToBuildTarget([
    "and_chr 158",
    "chrome 126",
    "chrome 125",
    "edge 125",
    "firefox 127",
    "and_ff 161",
    "ios_saf 17.5-17.7",
    "ios_saf 18.0",
    "safari 17.5",
    "safari 18.0",
  ]);
  assert.deepEqual(target, FLOOR);
});

test("browserslistToBuildTarget afviser en browser, byggevaerktoejet ikke kender", () => {
  assert.throws(() => browserslistToBuildTarget(["samsung 25"]), /ukendt browser/);
  assert.throws(() => browserslistToBuildTarget([]), /ingen browsere/);
});

// --- konfiguration -------------------------------------------------------------

const TODAY = {
  target: ["chrome111", "edge111", "firefox114", "safari16.4", "ios16.4"],
  cssTarget: ["chrome90", "edge90", "firefox90", "safari15", "ios15"],
};

test("dagens konfiguration (maal under gulvet) er groen", () => {
  assert.deepEqual(
    evaluateConfig({ browserslistConfig: [FLOOR_QUERY], floorTarget: FLOOR, resolved: TODAY }),
    []
  );
});

test("maal PAA gulvet er groent", () => {
  const resolved = { target: FLOOR, cssTarget: FLOOR };
  assert.deepEqual(
    evaluateConfig({ browserslistConfig: [FLOOR_QUERY], floorTarget: FLOOR, resolved }),
    []
  );
});

test("et JS- eller CSS-maal OVER gulvet er roedt", () => {
  const resolved = {
    ...TODAY,
    target: ["chrome130", "edge111", "firefox114", "safari16.4", "ios16.4"],
  };
  const errors = evaluateConfig({
    browserslistConfig: [FLOOR_QUERY],
    floorTarget: FLOOR,
    resolved,
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /build\.target chrome130 ligger OVER gulvet/);

  const css = { ...TODAY, cssTarget: ["chrome90", "edge90", "firefox90", "safari18", "ios15"] };
  assert.match(
    evaluateConfig({ browserslistConfig: [FLOOR_QUERY], floorTarget: FLOOR, resolved: css })[0],
    /cssTarget safari18/
  );
});

test("et maal, der mangler en af gulvets browsere, eller ikke er en liste, er roedt", () => {
  const resolved = { ...TODAY, cssTarget: ["chrome90", "edge90", "firefox90", "safari15"] };
  assert.match(
    evaluateConfig({ browserslistConfig: [FLOOR_QUERY], floorTarget: FLOOR, resolved })[0],
    /mangler ios/
  );
  const esnext = { ...TODAY, target: "esnext" };
  assert.match(
    evaluateConfig({ browserslistConfig: [FLOOR_QUERY], floorTarget: FLOOR, resolved: esnext })[0],
    /esnext/
  );
});

test("browserslist skal vaere praecis gulvet", () => {
  for (const config of [undefined, ["defaults"], [FLOOR_QUERY, "ie 11"]]) {
    const errors = evaluateConfig({
      browserslistConfig: config,
      floorTarget: FLOOR,
      resolved: TODAY,
    });
    assert.match(errors[0], /browserslist skal vaere/);
  }
});

test("parseBuildTarget laeser Vite-maal", () => {
  assert.deepEqual(parseBuildTarget(["chrome90", "safari15.4"]), { chrome: "90", safari: "15.4" });
  assert.deepEqual(parseBuildTarget("esnext"), {});
});

// --- CSS -----------------------------------------------------------------------

const cssFeatures = (css) =>
  scanCss(css, fixtureIndex()).map((f) => `${f.feature}${f.guarded ? "+" : ""}`);

test("CSS: egenskab, vaerdi, funktion, enhed, selektor og at-regel uden for gulvet findes", () => {
  assert.deepEqual(cssFeatures(".a{anchor-name:--x}"), ["anchor-positioning"]);
  assert.deepEqual(cssFeatures(".a{display:grid-lanes}"), ["masonry"]);
  assert.deepEqual(cssFeatures(".a{color:contrast-color(red)}"), ["contrast-color"]);
  assert.deepEqual(cssFeatures(".a{margin:2rcap}"), ["relative-units"]);
  assert.deepEqual(cssFeatures("details:open>summary{color:red}"), ["open-pseudo"]);
  assert.deepEqual(cssFeatures("@starting-style{.a{opacity:0}}"), ["starting-style"]);
});

test("CSS paa gulvet giver ingen fund", () => {
  assert.deepEqual(
    cssFeatures(
      ".a{display:grid;grid-template-columns:1fr;color:oklch(50% .1 20)}.b:hover{display:contents}"
    ),
    []
  );
});

test("CSS i @supports, der tester noget uden for gulvet, har en fallback", () => {
  assert.deepEqual(cssFeatures("@supports (anchor-name:--x){.a{anchor-name:--x}}"), [
    "anchor-positioning+",
  ]);
  assert.deepEqual(cssFeatures("@supports selector(:open){details:open{color:red}}"), [
    "open-pseudo+",
  ]);
  assert.deepEqual(
    cssFeatures(
      "@media (width>=40rem){@supports (color:contrast-color(red)){.a{color:contrast-color(red)}}}"
    ),
    ["contrast-color+"]
  );
});

test("CSS i @supports, der kun tester noget PAA gulvet, er ikke en fallback", () => {
  assert.deepEqual(cssFeatures("@supports (display:grid){.a{anchor-name:--x}}"), [
    "anchor-positioning",
  ]);
});

test("CSS: en tidligere deklaration af samme egenskab er en fallback for en ny vaerdi", () => {
  assert.deepEqual(cssFeatures(".a{color:#000;color:contrast-color(red)}"), ["contrast-color+"]);
  assert.deepEqual(cssFeatures(".a{color:contrast-color(red);color:#000}"), ["contrast-color"]);
});

test("CSS: strenge, url() og custom properties vaelter ikke gaten", () => {
  assert.deepEqual(
    cssFeatures(
      '.a{content:"anchor-name:x;}";background:url(data:image/svg+xml;contrast-color(x))}'
    ),
    []
  );
  assert.deepEqual(cssFeatures(".a{--anchor:contrast-color(red)}"), []);
});

test("parseCss holder styr paa nesting og deklarationer", () => {
  const root = parseCss("@media (x){.a{color:red;b:c}}.d{e:f}");
  assert.equal(root.children.length, 2);
  assert.equal(root.children[0].children[0].children.length, 2);
});

// --- JS ------------------------------------------------------------------------

const jsFeatures = (code, lang = "ts") =>
  scanJs(code, fixtureIndex(), parse(lang)).map(
    (f) => `${f.feature}${f.guarded ? "+" : ""}@${f.line}`
  );

test("JS: globale API'er og statiske medlemmer uden for gulvet findes", () => {
  assert.deepEqual(jsFeatures("document.startViewTransition(() => {});"), ["view-transitions@1"]);
  assert.deepEqual(jsFeatures("const now = Temporal.Now.instant();"), ["temporal@1"]);
  assert.deepEqual(jsFeatures("Promise.try(() => 1);"), ["promise-try@1"]);
  assert.deepEqual(jsFeatures("new URLPattern({ pathname: '/x' });"), ["url-pattern@1"]);
  assert.deepEqual(jsFeatures("navigator.share({ url: 'x' });"), ["share@1"]);
});

test("JS paa gulvet og lokale navne giver ingen fund", () => {
  assert.deepEqual(jsFeatures("Promise.all([]);"), []);
  assert.deepEqual(jsFeatures("const Temporal = { Now: 1 };\nTemporal.Now;"), []);
  assert.deepEqual(
    jsFeatures("import { Temporal } from '@js-temporal/polyfill';\nTemporal.Now.instant();"),
    []
  );
  assert.deepEqual(jsFeatures("function f(URLPattern) { return new URLPattern(); }"), []);
  // Instansmetoder kan ikke knyttes til en type uden typeinformation.
  assert.deepEqual(jsFeatures("const d = new Date();\nd.format();"), []);
});

test("JS: en feature-test i filen er en fallback", () => {
  // Testen og kaldet er to forekomster; begge har en fallback.
  assert.deepEqual(
    jsFeatures("if (document.startViewTransition) document.startViewTransition(f); else f();"),
    ["view-transitions+@1", "view-transitions+@1"]
  );
  assert.deepEqual(jsFeatures("if ('share' in navigator) navigator.share({});"), ["share+@1"]);
  assert.deepEqual(jsFeatures("if (typeof Temporal !== 'undefined') Temporal.Now.instant();"), [
    "temporal+@1",
  ]);
  assert.deepEqual(jsFeatures("document.startViewTransition?.(f);"), ["view-transitions+@1"]);
});

test("JS: markoeren `browser-floor-ok:` med en grund er en fallback, uden grund er den ikke", () => {
  assert.deepEqual(
    jsFeatures(
      "// browser-floor-ok: kaldt bag knap, der kun vises med support\nnavigator.share({});"
    ),
    ["share+@2"]
  );
  assert.deepEqual(jsFeatures("navigator.share({}); // browser-floor-ok:"), ["share@1"]);
});

test("JS: JSX parses", () => {
  assert.deepEqual(
    jsFeatures("export const A = () => <button onClick={() => navigator.share({})} />;", "jsx"),
    ["share@1"]
  );
});

// --- skralde --------------------------------------------------------------------

test("countByFeature taeller kun fund uden fallback", () => {
  const counts = countByFeature([
    { feature: "b", guarded: false },
    { feature: "a", guarded: false },
    { feature: "a", guarded: false },
    { feature: "c", guarded: true },
  ]);
  assert.deepEqual(counts, { a: 2, b: 1 });
  assert.deepEqual(Object.keys(counts), ["a", "b"]);
});

test("skralde: ny feature og stigning er roedt, fald er en forbedring", () => {
  const baseline = { css: { cursor: 11 }, js: { window: 2 } };
  const up = evaluateRatchet({
    baseline,
    current: { css: { cursor: 12 }, js: { window: 2, temporal: 1 } },
  });
  assert.equal(up.regressions.length, 2);
  assert.match(up.regressions.join("\n"), /cursor steg fra 11 til 12/);
  assert.match(up.regressions.join("\n"), /ny brug .* temporal/);

  const down = evaluateRatchet({ baseline, current: { css: { cursor: 10 }, js: {} } });
  assert.deepEqual(down.regressions, []);
  assert.equal(down.improvements.length, 2);
});

test("en baseline uden tal er en adoption", () => {
  assert.equal(isAdopting({}), true);
  assert.equal(isAdopting({ css: {}, js: {} }), false);
});
