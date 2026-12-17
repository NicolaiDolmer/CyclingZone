#!/usr/bin/env node
// #9093: browser-gulv: Baseline Widely available (ejer-beslutning 3/12, #9073).
//
// HVORFOR: gulvet er det, spillet SKAL virke i. Nyere teknik (View Transitions,
// anchor positioning, scroll-drevne animationer) er velkommen som ekstra lag,
// men kun med en fallback, saa en browser paa gulvet stadig faar en rigtig side.
//
// Gaten gor tre ting:
//
//   1. KONFIGURATION. frontend/package.json#browserslist skal vaere praecis
//      "baseline widely available", og Vites byggemaal for JS og CSS maa aldrig
//      ligge OVER gulvet. De maa gerne ligge under: i dag bygges JS til
//      chrome111/safari16.4 og CSS ned til chrome90/ios15 (#6271), saa ingen,
//      der kan spille nu, lukkes ude. Det roerer gaten ikke.
//
//   2. CSS. Den BYGGEDE css (frontend/dist/assets/*.css) laeses, fordi det er
//      den, browseren faar: Tailwinds genererede regler og lightningcss'
//      nedsaenkning er med. Alt uden for gulvet skal staa i en @supports-blok,
//      der tester noget uden for gulvet, eller (for vaerdier) have en tidligere
//      deklaration af samme egenskab i samme regel. En ukendt selektor inde i
//      :is()/:where() er tilgivende og taeller som beskyttet. Ren pynt
//      (HARMLESS_CSS_FEATURES / HARMLESS_JS_APIS, hver med grund) er kun en advarsel.
//
//   3. JS. Kilden (frontend/src) laeses, ikke bundlen: bibliotekernes egen
//      feature-detektion kan ikke laeses statisk, og et Dependabot-bump maa ikke
//      vaelte gaten. Gaten ser globale objekter og deres medlemmer
//      (`Temporal.Now`, `navigator.share`, `new URLPattern`), ikke metoder paa
//      instanser: `.format()` eller `.run()` kan ikke knyttes til en type uden
//      typeinformation, og et gaet paa navnet gav 200+ falske fund. Brug uden for gulvet skal vaere feature-testet i samme fil
//      (typeof, "x" in y, if (a.b), a.b?.()) eller baere markoeren
//      `browser-floor-ok: <grund>` paa linjen eller linjen over.
//
// Hvad der er "uden for gulvet" er DATA, ikke en haandskrevet liste:
// web-features (WebDX) angiver Baseline-status pr. compat-noegle. Kun status
// "high" (Widely available) er paa gulvet. Noegler uden status i datasaettet
// kan gaten ikke doemme og lader vaere.
//
// SKRALDE: scripts/browser-floor-baseline.json holder dagens brud pr. feature.
// Tallene maa falde, aldrig stige, og en ny feature uden fallback er en fejl.
// Et fald meldes, men faelder ikke (web-features-opdateringer saenker tallene
// af sig selv). --update-baseline SAENKER kun; fejler gaten, naegter den at skrive.
//
// Et groent tjek er et regressionsgulv, ikke et bevis for at siden virker i en
// given browser (AGENTS regel 30): gaten ser ikke JSX-attributter, instans-
// metoder med almindelige navne, tredjepartskode eller om en fallback er paen.
//
// Brug:
//   node scripts/check-browser-baseline.mjs                   # gate (kraever build)
//   node scripts/check-browser-baseline.mjs --list            # vis hvert fund
//   node scripts/check-browser-baseline.mjs --update-baseline # saenk tallene

import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const FRONTEND = path.join(REPO_ROOT, "frontend");
const BASELINE_PATH = path.join(HERE, "browser-floor-baseline.json");

export const FLOOR_QUERY = "baseline widely available";
export const JS_MARKER = "browser-floor-ok:";

/**
 * Begrundede CSS-undtagelser: feature -> grund. En browser uden stoette springer
 * deklarationen over, og siden virker og kan bruges uden den (ingen tekst og
 * ingen funktion afhaenger af dem). De vises som advarsel, men taeller ikke i
 * skralden og stopper aldrig et merge: ellers bliver `cursor-grab` eller TASTE
 * P26 punkt 3 (`overscroll-behavior: contain`) roedt foerste gang, de bruges.
 *
 * CSS har ingen markoer i koden: Tailwind skriver CSS'en ud fra klasser, og
 * lightningcss fjerner alle kommentarer i buildet (ogsaa `/*! ... *\/`). Derfor
 * staar CSS-undtagelsen her, med grund, og ses i diffen ved review. Hver linje
 * SKAL have en grund (testen tjekker det). En feature, der kan flytte layout
 * eller skjule indhold (anchor positioning, grid-lanes, container queries ...),
 * hoerer ALDRIG til her: den skal i `@supports`.
 */
export const HARMLESS_CSS_FEATURES = new Map([
  ["accent-color", "farve paa checkbox/radio; ellers systemfarven"],
  ["backdrop-filter", "glas-sloer bag paneler; uden det ses panelets egen baggrundsfarve"],
  ["content-visibility", "kun ydelse: uden det tegnes alt med det samme"],
  ["cursor", "musemarkoer; findes ikke paa touch"],
  ["field-sizing", "tekstfelt vokser med indholdet; uden det har feltet fast hoejde og ruller"],
  ["marker", "::marker-farve paa punkttegn"],
  ["overscroll-behavior", "rul kaeder ikke videre (TASTE P26 punkt 3)"],
  ["registered-custom-properties", "Tailwinds @property; variablerne har standardvaerdier uden"],
  ["resize", "traekhaandtag paa tekstfelter"],
  ["scrollbar-color", "rullebjaelkens farve"],
  ["scrollbar-gutter", "plads til rullebjaelken"],
  ["scrollbar-width", "tynd rullebjaelke"],
  ["user-select", "markering af tekst"],
  [
    "word-break-break-word",
    "lange ord brydes; uden det gaelder overflow-wrap fra Tailwinds break-words",
  ],
]);

/**
 * Begrundede JS-undtagelser: `Objekt.medlem` -> grund. Kald, der findes i alle
 * browsere paa gulvet, men som web-features ikke kalder "high" paa grund af et
 * sidespor (fx `window.open`s features-parameter). Enkelttilfaelde i koden kan
 * i stedet faa `browser-floor-ok: <grund>` paa linjen eller linjen over.
 */
export const HARMLESS_JS_APIS = new Map([
  [
    "window.open",
    "findes overalt; kun features-parameteren (popup=) er ujaevn, og den bruges ikke",
  ],
  [
    "Notification.permission",
    "push-flowet laeser den i try/catch og viser 'ikke understoettet' uden",
  ],
  [
    "Notification.requestPermission",
    "kaldes i try/catch i push-flowet; uden Notification bliver svaret 'fejl'",
  ],
]);

// ---------------------------------------------------------------------------
// browserslist -> Vites build.target
// ---------------------------------------------------------------------------

const BUILD_TARGET_FAMILY = {
  chrome: "chrome",
  and_chr: "chrome",
  edge: "edge",
  firefox: "firefox",
  and_ff: "firefox",
  safari: "safari",
  ios_saf: "ios",
};
const FAMILY_ORDER = ["chrome", "edge", "firefox", "safari", "ios"];

function compareVersions(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * Oversaetter en browserslist-liste ("chrome 125", "ios_saf 17.5-17.7") til
 * Vites maal-format: den AELDSTE version pr. browserfamilie. En ukendt browser
 * er en fejl, ikke noget der springes over: udvider nogen gulvet med fx
 * Samsung Internet, skal de tage stilling til, hvad byggevaerktoejet goer.
 */
export function browserslistToBuildTarget(list) {
  const oldest = new Map();
  for (const entry of list) {
    const [name, rawVersion] = String(entry).split(" ");
    const family = BUILD_TARGET_FAMILY[name];
    if (!family) throw new Error(`browser-gulv: ukendt browser i browserslist: "${entry}"`);
    const version = rawVersion.split("-")[0];
    if (!/^\d+(\.\d+)*$/.test(version)) throw new Error(`browser-gulv: ukendt version: "${entry}"`);
    const current = oldest.get(family);
    if (!current || compareVersions(version, current) < 0) oldest.set(family, version);
  }
  if (oldest.size === 0) throw new Error("browser-gulv: browserslist gav ingen browsere");
  return FAMILY_ORDER.filter((f) => oldest.has(f)).map((f) => `${f}${oldest.get(f)}`);
}

/** Vite-maal ("chrome125") -> { chrome: "125" }. */
export function parseBuildTarget(target) {
  const out = {};
  for (const entry of [].concat(target ?? [])) {
    const m = /^([a-z]+)(\d+(?:\.\d+)*)$/.exec(String(entry));
    if (m) out[m[1]] = m[2];
  }
  return out;
}

/**
 * Fejl i konfigurationen. `resolved` er Vites oploeste build-indstillinger,
 * ikke en regex mod vite.config.js: det er det, buildet faktisk bruger.
 *
 * Byggemaalene (build.target for JS, build.cssTarget for CSS) maa ligge PAA
 * eller UNDER gulvet, aldrig over: et maal over gulvet ville sende syntaks, som
 * en browser paa gulvet ikke kan laese. Under gulvet er tilladt og er dagens
 * tilstand: JS bruger Vites eget maal (chrome111/safari16.4), og CSS holdes
 * ned til chrome90/ios15 (#6271), saa ingen spiller, der kan spille i dag,
 * lukkes ude. Om maalene skal haeves til gulvet, er en ejer-beslutning.
 */
export function evaluateConfig({ browserslistConfig, floorTarget, resolved }) {
  const errors = [];
  const queries = [].concat(browserslistConfig ?? []);
  if (queries.length !== 1 || queries[0] !== FLOOR_QUERY) {
    errors.push(
      `frontend/package.json#browserslist skal vaere ["${FLOOR_QUERY}"], men er ${JSON.stringify(browserslistConfig ?? null)}`
    );
  }
  const floor = parseBuildTarget(floorTarget);
  for (const [option, value] of [
    ["build.target", resolved.target],
    ["build.cssTarget", resolved.cssTarget],
  ]) {
    const target = parseBuildTarget(value);
    if (Object.keys(target).length === 0) {
      errors.push(
        `Vites ${option} er ${JSON.stringify(value ?? null)}: gaten kan kun laese en liste af browserversioner`
      );
      continue;
    }
    for (const [family, floorVersion] of Object.entries(floor)) {
      if (!target[family]) {
        errors.push(`Vites ${option} mangler ${family}: maalet skal daekke alle gulvets browsere`);
      } else if (compareVersions(target[family], floorVersion) > 0) {
        errors.push(
          `Vites ${option} ${family}${target[family]} ligger OVER gulvet (${family}${floorVersion}): browsere paa gulvet ville faa kode, de ikke kan laese`
        );
      }
    }
  }
  return errors;
}

// ---------------------------------------------------------------------------
// Baseline-data (web-features)
// ---------------------------------------------------------------------------

/**
 * Bygger opslaget compat-noegle -> { baseline, feature } af web-features'
 * data. Kun "high" er paa gulvet.
 */
export function buildFloorIndex(webFeaturesData) {
  const keys = new Map();
  for (const [featureId, feature] of Object.entries(webFeaturesData.features ?? {})) {
    for (const [key, status] of Object.entries(feature.status?.by_compat_key ?? {})) {
      keys.set(key, { baseline: status.baseline, feature: featureId });
    }
  }

  // CSS-typer (funktioner og enheder) slaas op paa sidste led: css.types.color.oklch
  // -> "oklch". Et navn er kun uden for gulvet, hvis ALLE noegler med det navn er det.
  const cssTypeLeaf = leafIndex(keys, (parts) => parts[0] === "css" && parts[1] === "types");

  return { keys, cssTypeLeaf };
}

function leafIndex(keys, accept) {
  const all = new Map();
  for (const [key, status] of keys) {
    const parts = key.split(".");
    if (!accept(parts)) continue;
    const leaf = parts[parts.length - 1];
    if (!all.has(leaf)) all.set(leaf, []);
    all.get(leaf).push(status);
  }
  const offFloor = new Map();
  for (const [leaf, statuses] of all) {
    if (statuses.every((s) => s.baseline !== "high")) offFloor.set(leaf, statuses[0].feature);
  }
  return offFloor;
}

/** Feature-id hvis noeglen findes og er uden for gulvet, ellers null. */
function offFloor(index, key) {
  const status = index.keys.get(key);
  return status && status.baseline !== "high" ? status.feature : null;
}

// ---------------------------------------------------------------------------
// CSS
// ---------------------------------------------------------------------------

/**
 * Lille, tolerant CSS-parser: at-regler, regler og deklarationer som et trae.
 * Den laeser maskinskrevet (minificeret) CSS og kender strenge, kommentarer og
 * parenteser, saa `;` i en data-URL og `{` i en streng ikke deler noget.
 */
export function parseCss(css) {
  const root = { type: "root", children: [] };
  const stack = [root];
  let buf = "";
  let depth = 0;
  const top = () => stack[stack.length - 1];

  const flushDeclaration = () => {
    const text = buf.trim();
    buf = "";
    if (!text) return;
    if (text.startsWith("@")) {
      const m = /^@([\w-]+)\s*([\s\S]*)$/.exec(text);
      top().children.push({ type: "at", name: m[1].toLowerCase(), params: m[2], children: null });
      return;
    }
    const colon = text.indexOf(":");
    if (colon === -1) return;
    top().children.push({
      type: "decl",
      prop: text.slice(0, colon).trim().toLowerCase(),
      value: text.slice(colon + 1).trim(),
    });
  };

  for (let i = 0; i < css.length; i += 1) {
    const ch = css[i];
    if (ch === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      i = end === -1 ? css.length : end + 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < css.length && css[j] !== ch) j += css[j] === "\\" ? 2 : 1;
      buf += css.slice(i, j + 1);
      i = j;
      continue;
    }
    if (ch === "\\") {
      buf += css.slice(i, i + 2);
      i += 1;
      continue;
    }
    if (ch === "(") depth += 1;
    if (ch === ")") depth = Math.max(0, depth - 1);
    if (depth === 0 && ch === "{") {
      const prelude = buf.trim();
      buf = "";
      let node;
      if (prelude.startsWith("@")) {
        const m = /^@([\w-]+)\s*([\s\S]*)$/.exec(prelude);
        node = { type: "at", name: m[1].toLowerCase(), params: m[2], children: [] };
      } else {
        node = { type: "rule", selector: prelude, children: [] };
      }
      top().children.push(node);
      stack.push(node);
      continue;
    }
    if (depth === 0 && ch === "}") {
      flushDeclaration();
      if (stack.length > 1) stack.pop();
      continue;
    }
    if (depth === 0 && ch === ";") {
      flushDeclaration();
      continue;
    }
    buf += ch;
  }
  flushDeclaration();
  return root;
}

function stripStringsAndUrls(value) {
  return value
    .replace(/url\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\)/gi, "url()")
    .replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""');
}

/** Fund i en vaerdi: noegleord, funktioner og enheder uden for gulvet. */
function valueFindings(index, prop, rawValue) {
  const found = new Map();
  const value = stripStringsAndUrls(rawValue).toLowerCase();
  for (const m of value.matchAll(/(?<![\w-])(-?[a-z][a-z0-9-]*)(\()?/g)) {
    const ident = m[1];
    if (ident.startsWith("--")) continue;
    const viaProp = offFloor(index, `css.properties.${prop}.${ident}`);
    if (viaProp) found.set(`${ident}${m[2] ? "()" : ""}`, viaProp);
    else if (m[2] && index.cssTypeLeaf.has(ident))
      found.set(`${ident}()`, index.cssTypeLeaf.get(ident));
  }
  for (const m of value.matchAll(/(?<![\w-])-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?([a-z]+)\b/g)) {
    const feature = offFloor(index, `css.types.length.${m[1]}`);
    if (feature) found.set(m[1], feature);
  }
  return found;
}

/**
 * Fund i en selektor: { pseudo: { feature, forgiving } }. En ukendt selektor
 * INDE I `:is()`/`:where()` er tilgivende: browseren dropper kun den del, ikke
 * reglen (Tailwinds `open:` skriver `:is([open],:popover-open,:open)`). Uden
 * for dem dropper den hele reglen, og saa er det et brud.
 */
function selectorFindings(index, rawSelector) {
  const found = new Map();
  const selector = stripStringsAndUrls(rawSelector)
    .replace(/\\[0-9a-f]{1,6}\s?|\\[\s\S]/gi, "_")
    .replace(/\[[^\]]*\]/g, "[]")
    .toLowerCase();
  // Dybden af tilgivende parenteser ved hver position.
  const forgivingAt = new Array(selector.length).fill(0);
  const stack = [];
  let forgiving = 0;
  for (let i = 0; i < selector.length; i += 1) {
    if (selector[i] === "(") {
      const isForgiving = /:(?:is|where)$/.test(selector.slice(0, i));
      stack.push(isForgiving);
      if (isForgiving) forgiving += 1;
    } else if (selector[i] === ")") {
      if (stack.pop()) forgiving -= 1;
    }
    forgivingAt[i] = forgiving;
  }
  for (const m of selector.matchAll(/::?([a-z][a-z0-9-]*)/g)) {
    const feature = offFloor(index, `css.selectors.${m[1]}`);
    if (!feature) continue;
    const prev = found.get(m[0]);
    const isForgiving = forgivingAt[m.index] > 0;
    // Samme pseudo baade inde og ude: det ubeskyttede vinder.
    found.set(m[0], { feature, forgiving: prev ? prev.forgiving && isForgiving : isForgiving });
  }
  return found;
}

/**
 * Kan en browser paa gulvet komme ind i en @supports-blok? Betingelsen
 * evalueres boolsk (not/and/or): et led uden for gulvet er "falsk" paa gulvet,
 * et led paa gulvet "sandt". Kun en blok, gulvet IKKE kommer ind i, er en
 * fallback-graense. `not (anchor-name:--x)` og `(display:grid) or (...)` er det
 * ikke. Ukendte led (font-tech(), ...) og alt, der ikke kan laeses, regnes som
 * "sandt": saa er blokken ikke beskyttet, og gaten fejler hellere end at tie.
 */
export function supportsGuardsOffFloor(index, params) {
  try {
    return !floorEnters(index, params);
  } catch {
    return false;
  }
}

/** Kommer gulvet ind i betingelsen? Kaster ved noget, der ikke kan laeses. */
function floorEnters(index, text) {
  const src = text.trim();
  let pos = 0;
  const ws = () => {
    while (pos < src.length && /\s/.test(src[pos])) pos += 1;
  };
  const word = (w) => {
    ws();
    if (new RegExp(`^${w}(?![a-z0-9-])`, "i").test(src.slice(pos))) {
      pos += w.length;
      return true;
    }
    return false;
  };
  // Laes til den matchende slutparentes; pos staar lige efter "(".
  const balanced = () => {
    let depth = 1;
    const from = pos;
    while (pos < src.length && depth > 0) {
      if (src[pos] === "(") depth += 1;
      else if (src[pos] === ")") depth -= 1;
      pos += 1;
    }
    if (depth !== 0) throw new Error("ubalanceret");
    return src.slice(from, pos - 1);
  };
  const leaf = () => {
    ws();
    const fn = /^([a-z-]+)\(/i.exec(src.slice(pos));
    if (fn) {
      pos += fn[0].length;
      const inner = balanced();
      if (fn[1].toLowerCase() === "selector") return selectorFindings(index, inner).size === 0;
      return true; // ukendt funktion (font-tech() ...): regnes som "gulvet kommer ind"
    }
    if (src[pos] !== "(") throw new Error("forventede (");
    pos += 1;
    const inner = balanced();
    const decl = /^\s*(-?[a-z][a-z0-9-]*)\s*:([\s\S]*)$/i.exec(inner);
    if (!decl) return floorEnters(index, inner); // indlejret betingelse
    const prop = decl[1].toLowerCase();
    if (offFloor(index, `css.properties.${prop}`)) return false;
    return valueFindings(index, prop, decl[2]).size === 0;
  };
  let value;
  if (word("not")) value = !leaf();
  else {
    value = leaf();
    for (;;) {
      if (word("and")) value = leaf() && value;
      else if (word("or")) value = leaf() || value;
      else break;
    }
  }
  ws();
  if (pos !== src.length) throw new Error("rest i betingelsen");
  return value;
}

/**
 * Finder brug uden for gulvet i en CSS-tekst. Returnerer en liste af fund:
 * { feature, what, guarded }. `guarded` er true, naar der er en fallback.
 */
export function scanCss(css, index) {
  const findings = [];
  const add = (feature, what, guarded) =>
    findings.push({ feature, what, guarded, harmless: HARMLESS_CSS_FEATURES.has(feature) });

  const walk = (node, guarded) => {
    const cleanValueProps = new Set();
    for (const child of node.children ?? []) {
      if (child.type === "at") {
        const here =
          guarded || (child.name === "supports" && supportsGuardsOffFloor(index, child.params));
        const feature = offFloor(index, `css.at-rules.${child.name}`);
        if (feature) add(feature, `@${child.name}`, guarded);
        walk(child, here);
      } else if (child.type === "rule") {
        for (const [what, { feature, forgiving }] of selectorFindings(index, child.selector))
          add(feature, what, guarded || forgiving);
        walk(child, guarded);
      } else if (child.type === "decl") {
        if (child.prop.startsWith("--")) continue;
        const propFeature = offFloor(index, `css.properties.${child.prop}`);
        if (propFeature) {
          add(propFeature, child.prop, guarded);
          continue;
        }
        const inValue = valueFindings(index, child.prop, child.value);
        if (inValue.size === 0) {
          cleanValueProps.add(child.prop);
          continue;
        }
        // Kaskade-fallback: samme egenskab staar tidligere i reglen med en vaerdi paa gulvet.
        const hasCascadeFallback = cleanValueProps.has(child.prop);
        for (const [what, feature] of inValue)
          add(feature, `${child.prop}: ${what}`, guarded || hasCascadeFallback);
      }
    }
  };
  walk(parseCss(css), false);
  return findings;
}

// ---------------------------------------------------------------------------
// JS
// ---------------------------------------------------------------------------

// Globale enkeltobjekter -> det interface, deres medlemmer staar under i compat-data.
const SINGLETONS = {
  navigator: "Navigator",
  document: "Document",
  window: "Window",
  globalThis: "Window",
  self: "Window",
  performance: "Performance",
  history: "History",
  location: "Location",
  screen: "Screen",
  crypto: "Crypto",
  localStorage: "Storage",
  sessionStorage: "Storage",
  scheduler: "Scheduler",
  navigation: "Navigation",
  visualViewport: "VisualViewport",
  caches: "CacheStorage",
  customElements: "CustomElementRegistry",
};

function isNode(value) {
  return value && typeof value === "object" && typeof value.type === "string";
}

function eachChild(node, fn) {
  for (const [key, value] of Object.entries(node)) {
    if (key === "type" || key === "loc" || key === "range") continue;
    if (Array.isArray(value)) {
      for (const item of value) if (isNode(item)) fn(item);
    } else if (isNode(value)) fn(value);
  }
}

function collectBindingNames(pattern, into) {
  if (!isNode(pattern)) return;
  if (pattern.type === "Identifier") into.add(pattern.name);
  else if (pattern.type === "ObjectPattern") {
    for (const p of pattern.properties)
      collectBindingNames(p.type === "RestElement" ? p.argument : p.value, into);
  } else if (pattern.type === "ArrayPattern")
    for (const e of pattern.elements) collectBindingNames(e, into);
  else if (pattern.type === "AssignmentPattern") collectBindingNames(pattern.left, into);
  else if (pattern.type === "RestElement") collectBindingNames(pattern.argument, into);
  else if (pattern.type === "TSParameterProperty") collectBindingNames(pattern.parameter, into);
}

/** `a.b.c` for en kaede af ikke-beregnede medlemmer paa et navn; ellers null. */
function pathOf(node) {
  if (!isNode(node)) return null;
  if (node.type === "Identifier") return node.name;
  if (node.type === "ChainExpression") return pathOf(node.expression);
  if (node.type === "MemberExpression" && !node.computed && node.property.name) {
    const left = pathOf(node.object);
    return left ? `${left}.${node.property.name}` : null;
  }
  return null;
}

function lineOf(source, offset) {
  let line = 1;
  for (let i = 0; i < offset && i < source.length; i += 1)
    if (source.charCodeAt(i) === 10) line += 1;
  return line;
}

/**
 * Finder brug uden for gulvet i en JS/TS-kildefil. `parse(source)` returnerer
 * et ESTree-program (Vites parseAst). Returnerer { feature, what, line, guarded }.
 */
export function scanJs(source, index, parse) {
  const ast = parse(source);
  const declared = new Set();
  const tested = new Set();
  const uses = [];

  // En feature-test gaelder kun det API, den tester: `document.hidden` beskytter
  // ikke `document.startViewTransition`. Stien gemmes med alle hale-led paa
  // mindst to navne (`window.navigator.share` -> `navigator.share`).
  const notePath = (path) => {
    if (!path) return;
    const parts = path.split(".");
    for (let i = 0; i < parts.length; i += 1) {
      if (parts.length - i >= 2 || parts.length === 1) tested.add(parts.slice(i).join("."));
    }
  };
  const noteTested = (node) => {
    if (!isNode(node)) return;
    notePath(pathOf(node));
    eachChild(node, noteTested);
  };

  const visit = (node) => {
    switch (node.type) {
      case "ImportDeclaration":
        for (const s of node.specifiers ?? []) {
          declared.add(s.local.name);
        }
        return;
      case "VariableDeclarator":
        collectBindingNames(node.id, declared);
        break;
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
      case "ClassDeclaration":
      case "ClassExpression":
        if (node.id) declared.add(node.id.name);
        for (const p of node.params ?? []) collectBindingNames(p, declared);
        break;
      case "CatchClause":
        collectBindingNames(node.param, declared);
        break;
      case "UnaryExpression":
        if (node.operator === "typeof") noteTested(node.argument);
        break;
      case "BinaryExpression":
        if (
          node.operator === "in" &&
          node.left.type === "Literal" &&
          typeof node.left.value === "string"
        ) {
          // 'share' in navigator -> navigator.share; uden kendt objekt: intet.
          const right = pathOf(node.right);
          if (right) notePath(`${right}.${node.left.value}`);
        }
        break;
      case "IfStatement":
      case "ConditionalExpression":
        noteTested(node.test);
        break;
      case "LogicalExpression":
        noteTested(node.left);
        break;
      case "CallExpression":
        if (node.optional) noteTested(node.callee);
        break;
      case "NewExpression":
        if (node.callee.type === "Identifier") uses.push({ kind: "new", node: node.callee });
        break;
      case "MemberExpression":
        if (!node.computed && node.object.type === "Identifier" && node.property.name) {
          uses.push({ kind: "member", node });
        }
        break;
      default:
        break;
    }
    eachChild(node, visit);
  };
  visit(ast);

  const lines = source.split(/\r?\n/);
  const hasMarker = (line) => {
    const reason = (text) => {
      const at = (text ?? "").indexOf(JS_MARKER);
      return (
        at !== -1 &&
        text
          .slice(at + JS_MARKER.length)
          .replace(/\*\/.*$/, "")
          .trim().length > 0
      );
    };
    return reason(lines[line - 1]) || reason(lines[line - 2]);
  };

  const seen = new Set();
  const findings = [];
  const add = (feature, what, node, names) => {
    const line = lineOf(source, node.start ?? 0);
    const id = `${node.start}:${what}`;
    if (seen.has(id)) return;
    seen.add(id);
    findings.push({
      feature,
      what,
      line,
      guarded: names.some((n) => tested.has(n)) || hasMarker(line),
      harmless: HARMLESS_JS_APIS.has(what),
    });
  };

  for (const { kind, node } of uses) {
    if (kind === "new") {
      if (declared.has(node.name)) continue;
      const feature =
        offFloor(index, `api.${node.name}`) ?? offFloor(index, `javascript.builtins.${node.name}`);
      if (feature)
        add(feature, `new ${node.name}`, node, [
          node.name,
          `window.${node.name}`,
          `globalThis.${node.name}`,
          `self.${node.name}`,
        ]);
      continue;
    }
    // kind === "member": et globalt objekt (ikke en lokal binding) og et medlem.
    const member = node.property.name;
    const object = node.object.name;
    if (declared.has(object)) continue;
    const owner = SINGLETONS[object] ?? object;
    // Selve den globale er uden for gulvet (Temporal, URLPattern ...).
    const ownerFeature = SINGLETONS[object]
      ? null
      : (offFloor(index, `api.${owner}`) ?? offFloor(index, `javascript.builtins.${owner}`));
    const memberFeature =
      offFloor(index, `javascript.builtins.${owner}.${member}`) ??
      offFloor(index, `api.${owner}.${member}_static`) ??
      offFloor(index, `api.${owner}.${member}`);
    if (memberFeature ?? ownerFeature)
      add(memberFeature ?? ownerFeature, `${object}.${member}`, node, [
        `${object}.${member}`,
        // En global, der maaske ikke findes (Temporal), er beskyttet af `typeof Temporal`.
        // Et enkeltobjekt (document, navigator ...) findes altid; at teste det beviser intet.
        ...(SINGLETONS[object] ? [] : [object]),
      ]);
  }
  return findings;
}

// ---------------------------------------------------------------------------
// Skralde
// ---------------------------------------------------------------------------

/** Tael ubeskyttede fund pr. feature (harmloese pynt-fund undtaget), sorteret. */
export function countByFeature(findings) {
  const counts = {};
  for (const f of findings) {
    if (!f.guarded && !f.harmless) counts[f.feature] = (counts[f.feature] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

/** En baseline uden tal er en adoption: foerste maaling maa skrives. */
export function isAdopting(baseline) {
  return !baseline?.css || !baseline?.js;
}

/**
 * Sammenligner dagens tal med baseline. `regressions` faelder gaten;
 * `improvements` betyder at baseline kan (og skal) saenkes.
 */
export function evaluateRatchet({ baseline, current }) {
  const regressions = [];
  const improvements = [];
  for (const area of ["css", "js"]) {
    const before = baseline?.[area] ?? {};
    const now = current[area] ?? {};
    for (const [feature, count] of Object.entries(now)) {
      const allowed = before[feature] ?? 0;
      if (count > allowed) {
        regressions.push(
          allowed === 0
            ? `${area}: ny brug uden for gulvet uden fallback: ${feature} (${count})`
            : `${area}: ${feature} steg fra ${allowed} til ${count}`
        );
      }
    }
    for (const [feature, allowed] of Object.entries(before)) {
      const count = now[feature] ?? 0;
      if (count < allowed)
        improvements.push(`${area}: ${feature} faldt fra ${allowed} til ${count}`);
    }
  }
  return { regressions, improvements };
}

// ---------------------------------------------------------------------------
// Koersel
// ---------------------------------------------------------------------------

const JS_SOURCE = /\.(?:[cm]?jsx?|tsx?)$/;
const JS_SKIP = /\.(?:test|spec|stories)\.[cm]?[jt]sx?$|\.d\.ts$/;

export function listSourceFiles(dir) {
  const out = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules" && entry.name !== "__tests__") walk(full);
      } else if (JS_SOURCE.test(entry.name) && !JS_SKIP.test(entry.name)) out.push(full);
    }
  };
  walk(dir);
  return out.sort();
}

function fail(message) {
  console.error(`browser-gulv: ${message}`);
  process.exit(1);
}

async function main() {
  const args = process.argv.slice(2);
  const updateBaseline = args.includes("--update-baseline");
  const list = args.includes("--list");
  const requireFrontend = createRequire(path.join(FRONTEND, "package.json"));

  let browserslist;
  let webFeatures;
  let webFeaturesVersion;
  let vite;
  try {
    browserslist = requireFrontend("browserslist");
    const dataPath = requireFrontend.resolve("web-features/data.json");
    webFeatures = JSON.parse(fs.readFileSync(dataPath, "utf8"));
    // package.json er ikke eksporteret; den ligger ved siden af data.json.
    webFeaturesVersion = JSON.parse(
      fs.readFileSync(path.join(path.dirname(dataPath), "package.json"), "utf8")
    ).version;
    vite = await import(pathToFileURL(requireFrontend.resolve("vite")).href);
  } catch (error) {
    fail(
      `kan ikke indlaese vaerktoejerne fra frontend/node_modules (koer npm ci i frontend/): ${error.message}`
    );
  }

  // Et tomt datasaet ville give NUL fund og en groen gate. Hard stop.
  const index = buildFloorIndex(webFeatures);
  if (index.keys.size < 5000)
    fail(`web-features gav kun ${index.keys.size} compat-noegler: datasaettet er ubrugeligt`);

  // 1. Konfiguration
  const pkg = JSON.parse(fs.readFileSync(path.join(FRONTEND, "package.json"), "utf8"));
  const floorTarget = browserslistToBuildTarget(browserslist(FLOOR_QUERY));
  const resolvedConfig = await vite.resolveConfig(
    { root: FRONTEND, configFile: path.join(FRONTEND, "vite.config.js"), logLevel: "silent" },
    "build"
  );
  const configErrors = evaluateConfig({
    browserslistConfig: pkg.browserslist,
    floorTarget,
    resolved: resolvedConfig.build,
  });

  // 2. CSS (bygget)
  const assetsDir = path.join(FRONTEND, "dist", "assets");
  const cssFiles = fs.existsSync(assetsDir)
    ? fs
        .readdirSync(assetsDir)
        .filter((f) => f.endsWith(".css"))
        .sort()
    : [];
  if (cssFiles.length === 0)
    fail("ingen bygget CSS i frontend/dist/assets: koer `npm run build` i frontend/ foerst");
  const cssFindings = [];
  let cssBytes = 0;
  for (const file of cssFiles) {
    const css = fs.readFileSync(path.join(assetsDir, file), "utf8");
    cssBytes += css.length;
    // Hashen i filnavnet skifter ved hvert build; vis kun stammen.
    const label = file.replace(/-[\w-]{8}\.css$/, ".css");
    for (const f of scanCss(css, index)) cssFindings.push({ ...f, where: label });
  }
  if (cssBytes < 1000)
    fail("den byggede CSS er naesten tom: buildet er ubrugeligt som maalegrundlag");

  // 3. JS (kilde)
  const srcDir = path.join(FRONTEND, "src");
  const jsFiles = listSourceFiles(srcDir);
  if (jsFiles.length === 0) fail("ingen kildefiler i frontend/src");
  const jsFindings = [];
  for (const file of jsFiles) {
    const source = fs.readFileSync(file, "utf8");
    const rel = path.relative(REPO_ROOT, file).split(path.sep).join("/");
    const lang = file.endsWith(".ts") ? "ts" : file.endsWith(".tsx") ? "tsx" : "jsx";
    let found;
    try {
      found = scanJs(source, index, (code) => vite.parseAst(code, { lang }));
    } catch (error) {
      fail(`kan ikke parse ${rel}: ${error.message}`);
    }
    for (const f of found) jsFindings.push({ ...f, where: `${rel}:${f.line}` });
  }

  const current = { css: countByFeature(cssFindings), js: countByFeature(jsFindings) };
  const baseline = fs.existsSync(BASELINE_PATH)
    ? JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8"))
    : {};
  const adopting = isAdopting(baseline);
  const { regressions, improvements } = adopting
    ? { regressions: [], improvements: [] }
    : evaluateRatchet({ baseline, current });

  const all = [...cssFindings, ...jsFindings];
  const guarded = all.filter((f) => f.guarded);
  const harmless = all.filter((f) => !f.guarded && f.harmless);
  const open = all.filter((f) => !f.guarded && !f.harmless);
  console.log(
    `browser-gulv: ${FLOOR_QUERY} = ${floorTarget.join(", ")} · ${cssFiles.length} CSS-filer, ${jsFiles.length} kildefiler · ` +
      `${open.length} brud uden fallback, ${guarded.length} med fallback, ${harmless.length} harmloese (advarsel)`
  );
  if (list || regressions.length > 0) {
    for (const f of open) console.log(`  uden fallback  ${f.feature}  ${f.what}  (${f.where})`);
  }
  if (list) {
    for (const f of harmless) console.log(`  harmloes       ${f.feature}  ${f.what}  (${f.where})`);
    for (const f of guarded) console.log(`  med fallback   ${f.feature}  ${f.what}  (${f.where})`);
  }

  for (const error of configErrors) console.error(`FEJL  ${error}`);
  for (const regression of regressions) console.error(`FEJL  ${regression}`);
  const failed = configErrors.length > 0 || regressions.length > 0;

  if (failed) {
    console.error(
      "\nUden for gulvet kraever en fallback: CSS i en @supports-blok (eller en tidligere deklaration af samme egenskab, eller en begrundet linje i HARMLESS_CSS_FEATURES),\n" +
        `JS bag en feature-test i samme fil eller med \`${JS_MARKER} <grund>\`. Se docs/design/TASTE.md, P26.`
    );
    if (updateBaseline)
      console.error(
        "--update-baseline naegter at skrive: baseline maa kun SAENKES. Ret fundene foerst."
      );
    process.exit(1);
  }

  for (const improvement of improvements) console.log(`BEDRE  ${improvement}`);
  if (adopting && !updateBaseline) {
    console.error(
      "\nIngen baseline endnu. Koer: node scripts/check-browser-baseline.mjs --update-baseline (og commit resultatet)"
    );
    process.exit(1);
  }
  if (updateBaseline && (adopting || improvements.length > 0)) {
    const next = {
      _comment: baseline._comment ?? [],
      measuredWith: { "web-features": webFeaturesVersion },
      ...current,
    };
    fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(next, null, 2)}\n`);
    console.log(`Skrev ${path.relative(REPO_ROOT, BASELINE_PATH)}`);
    return;
  }
  // Et fald faelder IKKE gaten: det sker ogsaa, naar web-features opdateres og
  // en feature bliver Widely available, og en lockfile-opdatering skal ikke
  // blive roed af det. Saenk baseline i samme PR, saa faldet ikke kan rulles
  // tilbage ubemaerket.
  if (improvements.length > 0) {
    console.log(
      "Baseline kan saenkes: node scripts/check-browser-baseline.mjs --update-baseline (og commit resultatet)"
    );
  }
  console.log("browser-gulv: OK");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
