// #9028 (ejer 3/12, loesning A): "Spring til pas" aendrede kun kladden, mens ugevisningen viser den
// gemte plan, saa intet saa ud til at ske. Det valgte pas faar nu maerket "Starter her", og en
// linje over ugen siger, at den viser den gemte plan, saa laenge der er en ugemt aendring.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { transformSync } from "rolldown/utils";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createInstance } from "i18next";
import ICU from "i18next-icu";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter } from "react-router";

const ENV = '({ DEV: false, VITE_SUPABASE_URL: "http://localhost:54321", VITE_SUPABASE_ANON_KEY: "test" })';
const loader = registerHooks({ resolve(specifier, context, nextResolve) {
  if (/^\.\.?\//.test(specifier) && !/\.[a-z]+$/i.test(specifier)) {
    for (const ext of [".js", ".ts", ".jsx", ".tsx", "/index.js", "/index.ts", "/index.jsx", "/index.tsx"]) {
      try { return nextResolve(specifier + ext, context); } catch { /* try the next extension */ }
    }
  }
  // Vite also maps a ".js" import onto its ".ts"/".jsx"/".tsx" source (lib/supabase.js -> supabase.ts).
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
const { default: RotationEditor } = await import("./RotationEditor.tsx");
loader.deregister();

const locale = (lang: string, ns: string) => JSON.parse(readFileSync(new URL(`../../../../public/locales/${lang}/${ns}.json`, import.meta.url), "utf8"));
async function i18nFor(lng: string) {
  const i18n = createInstance();
  await i18n.use(ICU).init({
    lng, initAsync: false, fallbackLng: false,
    resources: { [lng]: { trainingR5: locale(lng, "trainingR5"), races: locale(lng, "races") } },
  });
  return i18n;
}

const passes = [{ session: "long_ride" }, { session: "tempo" }, { session: "hills" }, { session: "rest" }];
const preview = [{ date: "2026-12-07", label: "man", rotationSlots: [{ index: 0, length: 4, session: "long_ride" }] }];
const render = async (lng: string, over: Record<string, unknown> = {}) => {
  const i18n = await i18nFor(lng);
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n },
    createElement(MemoryRouter, null, createElement(RotationEditor, {
      passes, sessionOrder: ["long_ride", "tempo", "hills"], sessionLabel: (k: string) => k, effortLevels: false,
      startIndex: null, disabled: false, mobile: false, preview, canJump: true, onPasses: () => {}, onJump: () => {},
      ...over,
    }))));
};

test("#9028: valgt pas faar 'Starter her', og ugen siger den viser den gemte plan", async () => {
  const da = await render("da", { startIndex: 2, unsaved: true });
  assert.equal(da.match(/data-testid="program-r5-rotation-starts-here"/g)?.length, 1);
  assert.match(da, /Starter her/);
  assert.match(da, /Viser din gemte plan\. Gem for at se ugen med dine ændringer\./);
  const en = await render("en", { startIndex: 2, unsaved: true });
  assert.match(en, /Starts here/);
  assert.match(en, /Showing your saved plan\. Save to see the week with your changes\./);
});

test("#9028: uden kladde vises hverken maerke eller gemt-plan-linje", async () => {
  const html = await render("da");
  assert.doesNotMatch(html, /program-r5-rotation-starts-here/);
  assert.doesNotMatch(html, /program-r5-rotation-preview-saved/);
});
