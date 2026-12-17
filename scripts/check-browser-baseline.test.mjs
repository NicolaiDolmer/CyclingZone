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
  HARMLESS_CSS_FEATURES,
  HARMLESS_JS_APIS,
  isAdopting,
  parseBuildTarget,
  parseCss,
  scanCss,
  scanJs,
  supportsGuardsOffFloor,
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
      cursor: feature({ "css.properties.cursor": "high", "css.properties.cursor.grab": false }),
      "overscroll-behavior": feature({ "css.properties.overscroll-behavior": false }),
      "user-select": feature({ "css.properties.user-select": false }),
      resize: feature({ "css.properties.resize": false }),
      "registered-custom-properties": feature({ "css.at-rules.property": "low" }),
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
      window: feature({ "api.Window.open": false, "api.Window.opener": "high" }),
      notifications: feature({
        "api.Notification.permission_static": false,
        "api.Notification.requestPermission_static": false,
      }),
      "backdrop-filter": feature({ "css.properties.backdrop-filter": "low" }),
      "content-visibility": feature({ "css.properties.content-visibility": "low" }),
      "field-sizing": feature({ "css.properties.field-sizing": "low" }),
      "word-break-break-word": feature({
        "css.properties.word-break": "high",
        "css.properties.word-break.break-word": false,
      }),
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

test("@supports evalueres boolsk: not og or uden for gulvet er ikke en fallback", () => {
  // Codex-review paa 9460a27: blokken koerer netop i browsere UDEN anchor positioning.
  assert.deepEqual(cssFeatures("@supports not (anchor-name:--x){.x{anchor-name:--x}}"), [
    "anchor-positioning",
  ]);
  // Gulvet kommer ind gennem display:grid.
  assert.deepEqual(
    cssFeatures("@supports (display:grid) or (anchor-name:--x){.x{anchor-name:--x}}"),
    ["anchor-positioning"]
  );
  // and med et led uden for gulvet: gulvet kommer ikke ind.
  assert.deepEqual(
    cssFeatures("@supports (display:grid) and (anchor-name:--x){.x{anchor-name:--x}}"),
    ["anchor-positioning+"]
  );
  // not om et led PAA gulvet: gulvet kommer ikke ind.
  assert.deepEqual(cssFeatures("@supports not (display:grid){.x{anchor-name:--x}}"), [
    "anchor-positioning+",
  ]);
  // Indlejret: (A or B) and C, hvor C er uden for gulvet.
  assert.deepEqual(
    cssFeatures(
      "@supports ((display:grid) or (display:contents)) and (anchor-name:--x){.x{anchor-name:--x}}"
    ),
    ["anchor-positioning+"]
  );
  // Ukendt funktion og ulaeselig betingelse regnes som ubeskyttet.
  assert.deepEqual(cssFeatures("@supports font-tech(color-COLRv1){.x{anchor-name:--x}}"), [
    "anchor-positioning",
  ]);
  assert.equal(supportsGuardsOffFloor(fixtureIndex(), "(anchor-name:--x"), false);
  assert.equal(supportsGuardsOffFloor(fixtureIndex(), "(anchor-name:--x) garbage"), false);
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

test("CSS: harmloes pynt (cursor, overscroll, user-select, resize, @property) er kun advarsel", () => {
  const css =
    ".a{cursor:grab}.b{overscroll-behavior:contain}.c{user-select:none}.d{resize:horizontal}" +
    "@property --tw-x{syntax:'*';inherits:false}";
  const findings = scanCss(css, fixtureIndex());
  assert.deepEqual(findings.map((f) => f.feature).sort(), [
    "cursor",
    "overscroll-behavior",
    "registered-custom-properties",
    "resize",
    "user-select",
  ]);
  assert.ok(findings.every((f) => f.harmless && !f.guarded));
  assert.deepEqual(countByFeature(findings), {});
});

test("CSS: ubeskyttet anchor-name faelder stadig, ogsaa ved siden af harmloes pynt", () => {
  const findings = scanCss(".a{cursor:grab;anchor-name:--x}", fixtureIndex());
  assert.deepEqual(countByFeature(findings), { "anchor-positioning": 1 });
});

test("listen over harmloese features rummer ingen layout-features", () => {
  for (const id of [
    "anchor-positioning",
    "masonry",
    "container-queries",
    "starting-style",
    "view-transitions",
  ]) {
    assert.equal(HARMLESS_CSS_FEATURES.has(id), false, id);
  }
});

test("CSS: backdrop-filter, content-visibility, field-sizing og word-break: break-word er kun advarsel", () => {
  const css =
    ".a{backdrop-filter:blur(4px)}.b{content-visibility:auto}" +
    ".c{field-sizing:content}.d{word-break:break-word}";
  const findings = scanCss(css, fixtureIndex());
  assert.deepEqual(findings.map((f) => f.feature).sort(), [
    "backdrop-filter",
    "content-visibility",
    "field-sizing",
    "word-break-break-word",
  ]);
  assert.ok(findings.every((f) => f.harmless && !f.guarded));
  assert.deepEqual(countByFeature(findings), {});
});

test("hver CSS- og JS-undtagelse har en grund", () => {
  for (const [id, reason] of [...HARMLESS_CSS_FEATURES, ...HARMLESS_JS_APIS]) {
    assert.equal(typeof reason, "string", id);
    assert.ok(reason.trim().length >= 10, `${id} mangler en grund`);
  }
});

test("CSS: ukendt selektor inde i :is()/:where() er tilgivende, udenfor er den et brud", () => {
  // Tailwind 4's open:-variant
  assert.deepEqual(
    cssFeatures(":is(:where(.group):is([open],:popover-open,:open) .x){rotate:45deg}"),
    ["open-pseudo+"]
  );
  assert.deepEqual(cssFeatures(".x:where(:open){color:red}"), ["open-pseudo+"]);
  assert.deepEqual(cssFeatures("details:open,.y{color:red}"), ["open-pseudo"]);
  // Samme pseudo baade inde og ude: det ubeskyttede vinder.
  assert.deepEqual(cssFeatures(".x:is(:open),details:open{color:red}"), ["open-pseudo"]);
  // :not() er ikke tilgivende.
  assert.deepEqual(cssFeatures(".x:not(:open){color:red}"), ["open-pseudo"]);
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

test("JS: en test af et andet medlem paa samme objekt er ikke en fallback", () => {
  // Codex-review paa 9460a27: document.hidden beviser intet om startViewTransition.
  assert.deepEqual(jsFeatures("if (document.hidden) document.startViewTransition(f);"), [
    "view-transitions@1",
  ]);
  assert.deepEqual(jsFeatures("if (navigator.onLine) navigator.share({});"), ["share@1"]);
  // Men samme API via `in`, window-praefiks eller typeof er stadig en fallback.
  assert.deepEqual(
    jsFeatures("if ('startViewTransition' in document) document.startViewTransition(f);"),
    ["view-transitions+@1"]
  );
  assert.deepEqual(jsFeatures("if (window.navigator.share) navigator.share({});"), ["share+@1"]);
  assert.deepEqual(jsFeatures("if (typeof window.URLPattern === 'function') new URLPattern({});"), [
    "url-pattern+@1",
  ]);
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

test("JS: window.open og Notification.permission/requestPermission er kun advarsel", () => {
  const src =
    "export function a(u) { window.open(u, '_blank'); }\n" +
    "export const p = () => Notification.permission;\n" +
    "export async function r() { return Notification.requestPermission(); }\n";
  const findings = scanJs(src, fixtureIndex(), parse("js"));
  assert.deepEqual(findings.map((f) => f.what).sort(), [
    "Notification.permission",
    "Notification.requestPermission",
    "window.open",
  ]);
  assert.ok(findings.every((f) => f.harmless && !f.guarded));
  assert.deepEqual(countByFeature(findings), {});
});

test("JS: et ubeskyttet API uden undtagelse faelder stadig ved siden af window.open", () => {
  const src = "export function a(u) { window.open(u); return navigator.share({ url: u }); }\n";
  assert.deepEqual(countByFeature(scanJs(src, fixtureIndex(), parse("js"))), { share: 1 });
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
