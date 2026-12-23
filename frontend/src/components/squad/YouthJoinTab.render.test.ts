// #8931 "Deltag": fanen må kun vise rivalerne, når youthJoinModel siger, at gruppen er sikker nok.
// Modellen prøves i youthJoinModel.test.ts; her renderes den rigtige fane med de rigtige tekster.
// Samme load-hook som RiderScoutingTab.render.test.ts (node --test har ingen JSX-loader).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { transformSync } from "rolldown/utils";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { createInstance } from "i18next";
import ICU from "i18next-icu";
import { I18nextProvider } from "react-i18next";
import { joinView, type YouthSeat } from "./youthJoinModel.ts";

const ENV = '({ DEV: false, VITE_API_URL: "", VITE_SUPABASE_URL: "http://localhost:54321", VITE_SUPABASE_ANON_KEY: "test" })';
const loader = registerHooks({
  resolve(specifier, context, nextResolve) {
    // Vite resolver relative importer uden endelse; node gør ikke.
    if (/^\.\.?\//.test(specifier) && !/\.[a-z]+$/i.test(specifier)) {
      for (const ext of [".js", ".ts", ".jsx", ".tsx", "/index.js", "/index.ts", "/index.jsx", "/index.tsx"]) {
        try { return nextResolve(specifier + ext, context); } catch { /* prøv næste endelse */ }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (/\.css(\?.*)?$/.test(url)) return { format: "module", shortCircuit: true, source: "export default {};" };
    if (url.startsWith("file:") && !url.includes("node_modules") && /\.(tsx|jsx|ts|js)$/.test(url) && url.includes("/frontend/src/")) {
      const lang = url.match(/\.(tsx|jsx|ts|js)$/)?.[1] as "js" | "jsx" | "ts" | "tsx";
      const source = readFileSync(new URL(url), "utf8").replaceAll("import.meta.env", ENV);
      return {
        format: "module",
        shortCircuit: true,
        source: transformSync(new URL(url).pathname, source, { lang, jsx: { runtime: "automatic" } }).code,
      };
    }
    return nextLoad(url, context);
  },
});
const { default: YouthJoinTab } = await import("./YouthJoinTab.tsx");
loader.deregister();

const squadTexts = (lang: string) => JSON.parse(readFileSync(new URL(`../../../public/locales/${lang}/squad.json`, import.meta.url), "utf8"));
const i18n = createInstance();
await i18n.use(ICU).init({ lng: "da", initAsync: false, fallbackLng: false, ns: ["squad"], defaultNS: "squad",
  resources: { da: { squad: squadTexts("da") } }, interpolation: { escapeValue: false } });

const GROUP: NonNullable<YouthSeat["group"]> = { id: 12, name: "Junior Group B", letter: "B", managers: 1, computerTeams: 19, rivals: [{ id: "t1", name: "Nordkyst Racing" }] };
const WAIT = { ahead: 0, raceId: "r2", raceName: "Giro della Penisola", until: "2027-01-05T14:20:00Z" };

function html(over: Partial<YouthSeat>) {
  const seat: YouthSeat = {
    squad: "junior", status: "ready", required: 6, startable: 7, trainOnly: false, startsNow: true, find: null, waitingFor: null,
    group: GROUP, nextRaces: [], wait: null, unavailable: [], joinedThisSeason: false, hasRaced: false, ...over,
  };
  const view = joinView(seat, { withdrawn: false, day: (iso) => iso.slice(0, 10) });
  assert.ok(view);
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(MemoryRouter, null,
    createElement(YouthJoinTab, { seat, view, saving: false, failed: null, onAct: async () => {} }))));
}
const showsRivals = (over: Partial<YouthSeat>) => /Nordkyst Racing/.test(html(over));

test("rivalerne vises, når holdet kan få pladsen nu eller er med", () => {
  assert.equal(showsRivals({}), true);
  assert.equal(showsRivals({ status: "seated", joinedThisSeason: true }), true);
});

test("rivalerne skjules, når gruppen ikke er til at sige endnu", () => {
  assert.equal(showsRivals({ startsNow: false }), false, "ingen plads kan gives nu");
  assert.equal(showsRivals({ status: "waiting", wait: { ...WAIT, until: null } }), false, "venter uden en dato");
});

test("venter uden en gruppe: teksten nævner ingen gruppe", () => {
  const page = html({ status: "waiting", group: null, wait: WAIT });
  assert.doesNotMatch(page, /gruppe/i);
  assert.match(page, /Der er ingen ledig plads lige nu/);
});
