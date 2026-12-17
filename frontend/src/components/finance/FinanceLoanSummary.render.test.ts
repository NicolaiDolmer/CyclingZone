// #9447 · Rendering-prøve for Økonomi-overblikkets lånedel.
// - Ingen aktive lån: én linje med tekst og en sekundær knap til fanen Lån.
// - Aktive lån: resuméet med antal og gæld, aldrig den tomme tilstand.
// - Lånene ikke hentet: hverken "ingen aktive lån" eller "0 CZ$" i gæld.
// Kittets komponenter er sat ud af spillet med tynde stand-ins, så knappens
// handling kan kaldes uden en browser (repoet har ingen jsdom).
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

type Click = { onClick: () => void; label: string };
const clicks: Click[] = [];
(globalThis as Record<string, unknown>).__czLoanClicks = clicks;

const UI_STUB = "cz-stub:ui";
const UI_SOURCE = `
import { createElement as h } from "react";
export const Button = ({ onClick, children, variant }) => {
  globalThis.__czLoanClicks.push({ onClick, label: String(children) });
  return h("button", { "data-variant": variant }, children);
};
export const Card = ({ children }) => h("div", { "data-card": "" }, children);
`;

const loader = registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === "../ui" && context.parentURL?.endsWith("/FinanceLoanSummary.jsx")) {
    return { url: UI_STUB, shortCircuit: true };
  }
  // Stand-in-modulet har ingen fil-URL; dets egen "react" findes fra denne prøve.
  if (context.parentURL === UI_STUB) return nextResolve(specifier, { ...context, parentURL: import.meta.url });
  if (/^\.\.?\//.test(specifier) && !/\.[a-z]+$/i.test(specifier)) {
    for (const ext of [".js", ".ts", ".jsx", ".tsx"]) {
      try { return nextResolve(specifier + ext, context); } catch { /* try the next extension */ }
    }
  }
  return nextResolve(specifier, context);
}, load(url, context, nextLoad) {
  if (url === UI_STUB) return { format: "module", shortCircuit: true, source: UI_SOURCE };
  if (url.startsWith("file:") && url.endsWith("/FinanceLoanSummary.jsx")) {
    return { format: "module", shortCircuit: true,
      source: transformSync(new URL(url).pathname, readFileSync(new URL(url), "utf8"), { lang: "jsx", jsx: { runtime: "automatic" } }).code };
  }
  return nextLoad(url, context);
} });
const mod = (await import("./FinanceLoanSummary.jsx")) as unknown as {
  default: ComponentType<Record<string, unknown>>;
  DebtAmount: ComponentType<Record<string, unknown>>;
};
loader.deregister();

const en = JSON.parse(readFileSync(new URL("../../../public/locales/en/finance.json", import.meta.url), "utf8"));
const i18n = createInstance();
await i18n.use(ICU).init({ lng: "en", initAsync: false, fallbackLng: false, resources: { en: { finance: en } } });

function render(component: ComponentType<Record<string, unknown>>, props: Record<string, unknown>) {
  clicks.length = 0;
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(component, props)));
}

const loan = (status: string) => ({ id: status, status, amount_remaining: 50000, accrued_interest: 0 });

test("#9447 ingen aktive lån: én linje med tekst og en sekundær knap, der åbner fanen Lån", () => {
  const opened: string[] = [];
  const html = render(mod.default, { loanData: { loans: [loan("repaid")], total_debt: 0 }, onOpenTab: (tab: string) => opened.push(tab) });
  assert.match(html, /^<div data-card="">\s*<p[^>]*>[^<]*<\/p><button data-variant="secondary">[^<]*<\/button><\/div>$/, "ét kort: én tekstlinje og én knap");
  assert.ok(html.includes(en.loanSummary.emptyBody));
  assert.equal(clicks.length, 1);
  assert.equal(clicks[0].label, en.loanSummary.emptyAction);
  clicks[0].onClick();
  assert.deepEqual(opened, ["loans"]);
});

test("#9447 aktive lån: resuméet med en diskret knap og aldrig teksten uden lån", () => {
  const opened: string[] = [];
  const html = render(mod.default, { loanData: { loans: [loan("active"), loan("active"), loan("repaid")], total_debt: 100000 }, onOpenTab: (tab: string) => opened.push(tab) });
  assert.equal(html.includes(en.loanSummary.emptyBody), false);
  assert.match(html, /data-card/);
  assert.match(html, /2 active loans/);
  assert.match(html, /100,000/);
  assert.match(html, /data-variant="ghost"/);
  assert.equal(clicks.length, 1);
  assert.equal(clicks[0].label, en.loanSummary.view);
  clicks[0].onClick();
  assert.deepEqual(opened, ["loans"]);
});

test("#9447 lånene ikke hentet: intet resumé og ingen tom tilstand", () => {
  const html = render(mod.default, { loanData: null, onOpenTab: () => {} });
  assert.equal(html, "");
  assert.equal(clicks.length, 0);
});

test("#9447 gælden: et tal, når lånene er hentet, ellers en grund og aldrig 0 CZ$", () => {
  assert.match(render(mod.DebtAmount, { loanData: { loans: [], total_debt: 0 } }), />0 CZ\$</);
  assert.match(render(mod.DebtAmount, { loanData: { loans: [loan("active")], total_debt: 50000 } }), />50,000 CZ\$</);
  const missing = render(mod.DebtAmount, { loanData: null });
  assert.ok(missing.includes(en.debt.unavailable));
  assert.equal(/CZ\$/.test(missing), false);
});

test("#9447 Økonomi-siden bruger lånedelen og åbner fanen med sit navn", () => {
  const page = readFileSync(new URL("../../pages/FinancePage.jsx", import.meta.url), "utf8");
  assert.match(page, /<FinanceLoanSummary loanData=\{loanData\} onOpenTab=\{setTab\} \/>/);
  assert.match(page, /<DebtAmount loanData=\{loanData\} \/>/);
  assert.match(page, /<TabPanel value="loans">/, "fanen hedder loans");
  assert.match(page, /\{!loanData \? \(\s*<p className="text-cz-3 text-sm">\{t\("debt\.unavailable"\)\}<\/p>/, "fanen Lån siger det samme, når lånene ikke er hentet");
});
