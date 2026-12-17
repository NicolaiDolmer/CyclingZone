// #9447 · Rendering-prøve for prognosekortet på Økonomi-siden (TASTE P13).
// Hver celle uden tal siger en kort grund, aldrig en streg og aldrig et gættet 0:
// - denne sæson uden tal: "Not tallied", eller "Included above" / "Included below",
//   når pengene står i en naborække;
// - næste sæson uden tal: "Not forecast";
// - med no_upkeep: "Removed".
// Repoet kører `node --test` uden JSX-loader; samme mønster som TodayR5.render.test.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { transformSync } from "rolldown/utils";
import { createElement, type ComponentType } from "react";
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
  if (/^\.\.?\//.test(specifier) && /\.js$/.test(specifier)) {
    try { return nextResolve(specifier, context); } catch {
      for (const ext of [".ts", ".jsx", ".tsx"]) {
        try { return nextResolve(specifier.replace(/\.js$/, ext), context); } catch { /* try the next extension */ }
      }
    }
  }
  return nextResolve(specifier, context);
}, load(url, context, nextLoad) {
  if (/\.css(\?.*)?$/.test(url)) return { format: "module", shortCircuit: true, source: "export default {};" };
  if (url.startsWith("file:") && !url.includes("node_modules") && /\.(tsx|jsx|ts|js)$/.test(url) && url.includes("/frontend/src/")) {
    const lang = (url.match(/\.(tsx|jsx|ts|js)$/)![1]) as "tsx" | "jsx" | "ts" | "js";
    const source = readFileSync(new URL(url), "utf8").replaceAll("import.meta.env", ENV);
    return { format: "module", shortCircuit: true,
      source: transformSync(new URL(url).pathname, source, { lang, jsx: { runtime: "automatic" } }).code };
  }
  return nextLoad(url, context);
} });
const { default: FinanceForecastCard } = (await import("./FinanceForecastCard.jsx")) as unknown as { default: ComponentType<Record<string, unknown>> };
loader.deregister();

const en = JSON.parse(readFileSync(new URL("../../public/locales/en/dashboard.json", import.meta.url), "utf8"));
const MISSING = en.forecast.missing as Record<"includedAbove" | "includedBelow" | "notForecast" | "notTallied" | "removed", string>;
const ROW = en.forecast.row as Record<string, string>;

const i18n = createInstance();
await i18n.use(ICU).init({ lng: "en", initAsync: false, fallbackLng: false, resources: { en: { dashboard: en } } });

// Kontraktsponsor med bestyrelsestillæg, delvis tilbagetrækning og etapepenge.
function forecast(over: Record<string, unknown> = {}) {
  return {
    risk_tier: "green",
    projected_net: 120000,
    confidence_low: 80000,
    confidence_high: 160000,
    projected_sponsor_base: 450000, // 500.000 + 10 % = 550.000, minus 100.000 trukket
    prize_low: 40000,
    prize_high: 90000,
    projected_salary: -300000,
    projected_upkeep: -20000,
    projected_facility_upkeep: -15000,
    projected_staff_salary: -12000,
    projected_staff_facilities: -27000,
    projected_academy_drift: -5000,
    inputs: {
      sponsor_breakdown: { mode: "contract", base: 500000, sponsor_name: "Acme" },
      sponsor_source: "active",
      board_modifier: 1.1,
      sponsor_stage_pool: 16000,
    },
    ...over,
  };
}

// Denne sæson: sponsoren uden opdeling, løbsdagsbonus udbetalt, ingen præmie endnu.
function seasonSwitch(over: Record<string, unknown> = {}) {
  return {
    season: { current_number: 2, next_number: 3 },
    s2: {
      sponsor_season_start: 430000,
      sponsor_in_season_bonus: 9000,
      salary: -280000,
      upkeep: -18000,
      facility_upkeep: -14000,
      staff_salary: -11000,
      academy_drift: -4000,
      ...over,
    },
  };
}

function render(props: Record<string, unknown>) {
  return renderToStaticMarkup(createElement(MemoryRouter, null,
    createElement(I18nextProvider, { i18n }, createElement(FinanceForecastCard, props))));
}

const decode = (s: string) => s.replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">");

/** Tallcellerne i rækken med denne label: [denne sæson, næste sæson] eller [én celle]. */
function cells(html: string, label: string) {
  const start = html.indexOf(`>${label}`);
  assert.ok(start >= 0, `rækken "${label}" findes`);
  const rowEnd = html.indexOf("border-b border-cz-border last:border-0", start);
  const row = html.slice(start, rowEnd < 0 ? undefined : rowEnd);
  // Label og forklaring står i rækkens første <div>; tallcellerne kommer efter den.
  const labelEnd = row.indexOf("</div>");
  assert.ok(labelEnd >= 0, `rækken "${label}" har tal`);
  return [...row.slice(labelEnd).matchAll(/<p[^>]*>([^<]*)<\/p>/g)].map((m) => decode(m[1]));
}

test("#9447 tilbagetrækningen er 0 i denne sæson; den rammer først næste sæsonstart", () => {
  // economyEngine anvender en aktiv tilbagetrækning ved næste sæsonstarts
  // sponsorudbetaling og lader den udløbe bagefter; denne sæsons udbetaling er ikke ramt.
  const html = render({ forecast: forecast(), seasonSwitch: seasonSwitch() });
  const [current, next] = cells(html, ROW.sponsorPullout);
  assert.equal(current, "0 CZ$");
  assert.notEqual(current, MISSING.includedAbove);
  assert.match(next, /100,000 CZ\$/);
});

test("#9447 bestyrelsens tillæg uden opdeling siger 'Included above' for denne sæson", () => {
  const html = render({ forecast: forecast(), seasonSwitch: seasonSwitch() });
  const label = ROW.boardBonus.replace("{pct}", "10");
  assert.equal(cells(html, label)[0], MISSING.includedAbove);
});

test("#9447 etapepengene siger 'Included below', når løbsdagsrækken står nedenfor", () => {
  const html = render({ forecast: forecast(), seasonSwitch: seasonSwitch() });
  const [current] = cells(html, ROW.sponsorStages);
  assert.equal(current, MISSING.includedBelow);
  assert.ok(html.indexOf(`>${ROW.sponsorStages}`) < html.indexOf(`>${ROW.sponsorInSeasonBonus}`), "løbsdagsrækken står nedenfor");
});

test("#9447 uden løbsdagsrække peger etapepengene ikke på en række, der ikke findes", () => {
  const html = render({ forecast: forecast(), seasonSwitch: seasonSwitch({ sponsor_in_season_bonus: 0 }) });
  assert.equal(html.includes(`>${ROW.sponsorInSeasonBonus}`), false);
  assert.equal(cells(html, ROW.sponsorStages)[0], MISSING.notTallied);
});

test("#9447 et manglende tal i denne sæson er 'Not tallied', i næste sæson 'Not forecast'", () => {
  const html = render({ forecast: forecast(), seasonSwitch: seasonSwitch() });
  assert.equal(cells(html, ROW.prize)[0], MISSING.notTallied, "præmien er ikke opgjort i denne sæson");
  assert.equal(cells(html, ROW.sponsorInSeasonBonus)[1], MISSING.notForecast, "løbsdagsbonus forudsiges ikke");
});

test("#9447 ingen streg og intet gættet 0 i stedet for en grund", () => {
  // Uden tilbagetrækning (550.000 = 500.000 + 10 %), så rækken med det ægte 0 ikke står der.
  const html = render({ forecast: forecast({ projected_sponsor_base: 550000 }), seasonSwitch: seasonSwitch() });
  assert.equal(html.includes(`>${ROW.sponsorPullout}`), false);
  const rows = html.slice(html.indexOf(`>${ROW.sponsor}`));
  assert.equal(/—/.test(rows), false, "ingen tankestreg i rækkerne");
  assert.equal(/>[+−]?0 CZ\$</.test(rows), false, "intet 0 CZ$ for et tal, der mangler");
});

test("#9447 med no_upkeep siger de tre udgiftsrækker 'Removed' for næste sæson", () => {
  const f = forecast();
  const html = render({ forecast: { ...f, inputs: { ...f.inputs, no_upkeep: true } }, seasonSwitch: seasonSwitch() });
  for (const label of [ROW.upkeep, ROW.facilityUpkeep, ROW.academyDrift]) {
    const [current, next] = cells(html, label);
    assert.equal(next, MISSING.removed, label);
    assert.notEqual(current, MISSING.removed, `${label}: denne sæson viser sit tal`);
  }
});

test("#9447 en kolonne uden opgørelse (Dashboard) siger 'Not forecast', ikke en streg", () => {
  const html = render({ forecast: forecast({ prize_low: null, prize_high: null }) });
  assert.deepEqual(cells(html, ROW.prize), [MISSING.notForecast]);
});

test("#9447 uden kontrakt siger den variable sponsorrække 'Included above' for denne sæson", () => {
  const f = forecast({ projected_sponsor_variable: 60000 });
  const html = render({
    forecast: { ...f, inputs: { ...f.inputs, sponsor_source: null, sponsor_breakdown: { mode: "variable", base: 400000, variable: 60000 } } },
    seasonSwitch: seasonSwitch(),
  });
  assert.equal(cells(html, ROW.sponsorVariable)[0], MISSING.includedAbove);
  assert.match(cells(html, ROW.sponsorBase)[0], /430,000 CZ\$/);
});
