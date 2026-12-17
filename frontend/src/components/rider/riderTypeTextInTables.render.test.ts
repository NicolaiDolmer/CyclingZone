// #9447 (kontrol 17/12): den naturlige rolle som almindelig tekst, tegnet og laest op.
// Daekker: skaermlaeserteksten i RiderTypeBadge og paa holdudtagelsens telefonkort, de fulde
// navne paa kortet (ingen forkortelser), ens/ukendt sekundaerrolle, de to roller i
// traeningscellen (#7947: een synlig linje, sekundaerrollen kun til skaermlaeseren), og at
// tabellernes tekst maa bryde (wrap), mens rytterdatabasens tekst bliver paa een linje.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { transformSync } from "rolldown/utils";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createInstance } from "i18next";
import ICU from "i18next-icu";
import { I18nextProvider } from "react-i18next";

const ENV = '({ DEV: false, VITE_SUPABASE_URL: "http://localhost:54321", VITE_SUPABASE_ANON_KEY: "test" })';
const loader = registerHooks({ resolve(specifier, context, nextResolve) {
  if (/^\.\.?\//.test(specifier) && !/\.[a-z]+$/i.test(specifier)) {
    for (const ext of [".js", ".ts", ".jsx", ".tsx", "/index.js", "/index.ts", "/index.jsx", "/index.tsx"]) {
      try { return nextResolve(specifier + ext, context); } catch { /* try the next extension */ }
    }
  }
  if (/^\.\.?\//.test(specifier) && /\.js$/.test(specifier)) {
    try { return nextResolve(specifier, context); } catch {
      for (const ext of [".ts", ".jsx", ".tsx"]) {
        try { return nextResolve(specifier.replace(/\.js$/, ext), context); } catch { /* try the next extension */ }
      }
    }
  }
  return nextResolve(specifier, context);
}, load(url, context, nextLoad) {
  if (url.startsWith("file:") || url.includes("node_modules")) {
    if (/\.css(\?.*)?$/.test(url)) return { format: "module", shortCircuit: true, source: "export default {};" };
  }
  if (url.startsWith("file:") && !url.includes("node_modules") && /\.(tsx|jsx|ts|js)$/.test(url) && url.includes("/frontend/src/")) {
    const lang = (url.match(/\.(tsx|jsx|ts|js)$/)![1]) as "tsx" | "jsx" | "ts" | "js";
    const source = readFileSync(new URL(url), "utf8").replaceAll("import.meta.env", ENV);
    return { format: "module", shortCircuit: true,
      source: transformSync(new URL(url).pathname, source, { lang, jsx: { runtime: "automatic" } }).code };
  }
  return nextLoad(url, context);
} });
const { default: RiderTypeBadge } = await import("./RiderTypeBadge.jsx");
const { default: RiderTypeCardText } = await import("../race/RiderTypeCardText.tsx");
const { NaturalType } = await import("../training/DevelopmentTabXp.tsx");
loader.deregister();

const locale = (lang: string, ns: string) => JSON.parse(readFileSync(new URL(`../../../public/locales/${lang}/${ns}.json`, import.meta.url), "utf8"));
async function i18nFor(lng: string) {
  const i18n = createInstance();
  await i18n.use(ICU).init({
    lng, initAsync: false, fallbackLng: false,
    resources: { [lng]: { riderTypes: locale(lng, "riderTypes"), training: locale(lng, "training") } },
  });
  return i18n;
}
async function render(lng: string, el: ReactElement) {
  const i18n = await i18nFor(lng);
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, el));
}
const srOnly = (html: string) => [...html.matchAll(/<span class="sr-only">([^<]*)<\/span>/g)].map((m) => m[1]).join("");
const visible = (html: string) => [...html.matchAll(/<span aria-hidden="true"[^>]*>([^<]*)<\/span>/g)].map((m) => m[1]);
const decode = (s: string) => s.replaceAll("&amp;", "&").replaceAll("&#x27;", "'").replaceAll("&quot;", '"');

const PAIRS: Array<[lng: string, sr: string, primary: string, secondary: string]> = [
  ["en", "Natural role: Sprinter / Rouleur", "Sprinter", "Rouleur"],
  ["da", "Naturlig rolle: Sprinter / Rouleur", "Sprinter", "Rouleur"],
];

for (const [lng, sr, primary, secondary] of PAIRS) {
  test(`#9447 RiderTypeBadge text reads the whole role to screen readers (${lng})`, async () => {
    const html = await render(lng, createElement(RiderTypeBadge, { primaryType: "sprinter", secondaryType: "rouleur", appearance: "text" }));
    assert.equal(decode(srOnly(html)), sr);
    assert.match(html, new RegExp(`title="${sr}"`));
    assert.deepEqual(visible(html), [primary, secondary], "two visible lines, both hidden from screen readers");
    assert.doesNotMatch(html, /aria-label=/, "no aria-label on a span without a role (axe aria-prohibited-attr)");
    assert.doesNotMatch(html, /bg-cz-accent|text-cz-accent/, "plain text, not gold");
  });
}

test("#9447 RiderTypeBadge text: the same or an unknown secondary shows one role", async () => {
  for (const secondaryType of ["sprinter", "not-a-type", null]) {
    const html = await render("en", createElement(RiderTypeBadge, { primaryType: "sprinter", secondaryType, appearance: "text" }));
    assert.equal(decode(srOnly(html)), "Natural role: Sprinter", `secondary ${secondaryType}`);
    assert.deepEqual(visible(html), ["Sprinter"]);
  }
  assert.equal(await render("en", createElement(RiderTypeBadge, { primaryType: "not-a-type", secondaryType: null, appearance: "text" })), "");
});

test("#9447 RiderTypeBadge text: tables may wrap and hyphenate, the rider database stays on one line", async () => {
  const wrapped = await render("en", createElement(RiderTypeBadge, { primaryType: "brostensrytter", secondaryType: "gc", appearance: "text", wrap: true }));
  assert.match(wrapped, /class="[^"]*\bwhitespace-normal\b[^"]*\bbreak-words\b[^"]*\bhyphens-auto\b[^"]*\bmax-sm:text-xs\b/);
  assert.doesNotMatch(wrapped, /whitespace-nowrap/);
  const oneLine = await render("en", createElement(RiderTypeBadge, { primaryType: "brostensrytter", secondaryType: "gc", appearance: "text" }));
  assert.match(oneLine, /\bwhitespace-nowrap\b/);
  assert.doesNotMatch(oneLine, /hyphens-auto/);
});

for (const [lng, sr, primary, secondary] of PAIRS) {
  test(`#9447 race selection phone card: full names, read in full to screen readers (${lng})`, async () => {
    const html = await render(lng, createElement(RiderTypeCardText, { primaryType: "sprinter", secondaryType: "rouleur" }));
    assert.equal(decode(srOnly(html)), sr);
    assert.deepEqual(visible(html), [`${primary} / ${secondary}`]);
    assert.match(html, /data-testid="selection-card-rider-type"/);
    assert.match(html, /class="whitespace-normal break-words hyphens-auto text-xs text-cz-2"/, "the card may wrap; no box, no gold");
  });
}

test("#9447 race selection phone card: no abbreviations in any language", async () => {
  for (const lng of ["en", "da", "fr", "es", "nl"]) {
    const types = locale(lng, "riderTypes");
    for (const key of Object.keys(types.types)) {
      const html = await render(lng, createElement(RiderTypeCardText, { primaryType: key, secondaryType: "gc" }));
      const [shown] = visible(html);
      assert.ok(decode(shown).startsWith(types.types[key]), `${lng} ${key}: shows "${shown}", expected the full name "${types.types[key]}"`);
      if (key !== "gc") assert.ok(decode(shown).endsWith(types.types.gc), `${lng} ${key}: full secondary name`);
    }
  }
});

test("#9447 race selection phone card: the same or an unknown secondary shows one role", async () => {
  for (const secondaryType of ["climber", "not-a-type", null, undefined]) {
    const html = await render("da", createElement(RiderTypeCardText, { primaryType: "climber", secondaryType }));
    assert.equal(decode(srOnly(html)), "Naturlig rolle: Bjergrytter", `secondary ${secondaryType}`);
    assert.deepEqual(visible(html), ["Bjergrytter"]);
  }
  assert.equal(await render("en", createElement(RiderTypeCardText, { primaryType: null, secondaryType: "gc" })), "");
});

test("#7947 #9447 training table cell: one visible role, the second only for screen readers", async () => {
  const html = await render("en", createElement(NaturalType, { natural: { primary: "climber", secondary: "gc" } }));
  assert.deepEqual(visible(html), ["Climber"], "one line in the table cell");
  assert.equal(decode(srOnly(html)), "Natural role: Climber / GC contender");
  assert.match(html, /\bwhitespace-nowrap\b/, "the table cell stays on one line (#7947)");
});

test("#9447 training table cell: an unknown secondary is not read out", async () => {
  const html = await render("en", createElement(NaturalType, { natural: { primary: "climber", secondary: "not-a-type" } }));
  assert.equal(decode(srOnly(html)), "Natural role: Climber");
});

test("#9447 training phone fold-out: both roles, and the text may wrap", async () => {
  const html = await render("da", createElement(NaturalType, { natural: { primary: "gc", secondary: "brostensrytter" }, full: true }));
  assert.deepEqual(visible(html), ["Etapeløbsrytter", "Brostensrytter"]);
  assert.equal(decode(srOnly(html)), "Naturlig rolle: Etapeløbsrytter / Brostensrytter");
  assert.match(html, /\bhyphens-auto\b/);
});
