// #6110: prognosen pr. ryttertype står under potentiale-kortet igen.
//
// Siden potentialet blev ét tal returnerede scouting-fanen tidligt med kortet alene, så
// listen (nu-rating + prognose-bånd pr. type) aldrig blev vist. Testen renderer den rigtige
// EstimateReport med de rigtige tekster: egne og scoutede ryttere får listen under skønnet,
// skjulte rapporter og rapporter uden liste får den ikke.
//
// Repoet kører `node --test` uden JSX-loader; samme mønster som reportXp.render.test.ts:
// et load-hook oversætter JSX, og komponenten får en rigtig i18n-instans.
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
const { EstimateReport } = await import("./RiderScoutingTab.jsx");
loader.deregister();

const locale = (lang: string, ns: string) => JSON.parse(readFileSync(new URL(`../../../../public/locales/${lang}/${ns}.json`, import.meta.url), "utf8"));
const NAMESPACES = ["rider", "riders", "riderTypes", "scouting", "common"];

type I18n = ReturnType<typeof createInstance>;

async function i18nFor(lng: string): Promise<I18n> {
  const i18n = createInstance();
  await i18n.use(ICU).init({
    lng,
    initAsync: false,
    fallbackLng: false,
    ns: NAMESPACES,
    resources: { [lng]: Object.fromEntries(NAMESPACES.map((ns) => [ns, locale(lng, ns)])) },
  });
  return i18n;
}

const TYPE_KEYS = ["sprinter", "puncheur", "brostensrytter", "baroudeur", "rouleur", "tt", "gc", "climber"];
// Serveren sender ét prognosetal pr. type (#6110, ejer 23/11): intet bånd.
const types = TYPE_KEYS.map((key, i) => ({ key, now: 40 + i, prog: 50 + i }));
const potentialView = { hidden: false, value: 74, certainty: "fair", previousValue: null, previousCertainty: null, changedAt: null };
const scout = { isDefault: false, name: "Scout A", tier: 3, overall: 70 };

function render(i18n: I18n, over: Record<string, unknown> = {}, props: Record<string, unknown> = {}) {
  const report = {
    potentialView, level: 2, maxLevel: 3, own: false, looks: 2, primaryKey: "climber", scout, types, ...over,
  };
  const t = i18n.getFixedT(null, "rider");
  const element = createElement(EstimateReport, {
    view: potentialView, report, rider: { id: "r1", secondary_type: "gc" }, canLookAgain: !report.own, scoutAction: null, t, lang: "en", ...props,
  });
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, element));
}

test("#6110: egen rytter med skøn og typer får prognosen pr. ryttertype under skønnet", async () => {
  const html = render(await i18nFor("en"), { own: true });
  assert.match(html, /data-testid="scouting-estimate-card"/);
  assert.ok(html.includes(locale("en", "rider").profile.scouting.typesTitle), "overskriften står på siden");
  const card = html.indexOf('data-testid="scouting-estimate-card"');
  const list = html.indexOf('data-testid="scouting-natural-secondary"');
  assert.ok(card >= 0 && list > card, "listen står under skønnet");
  assert.doesNotMatch(html, /profile\.scouting\./, "alle nøgler har en tekst");
});

test("#6110: hver type viser ét prognosetal og ét mærke, intet bånd og intet interval", async () => {
  const html = render(await i18nFor("en"), { own: true });
  const en = locale("en", "rider").profile.scouting;
  // climber er primær: "Projected" + ét tal (57), ingen "lo–hi".
  assert.match(html, /data-type="climber" data-prog="57"/);
  assert.ok(html.includes(`>${en.primaryProgressionLabel}<`));
  assert.doesNotMatch(html, /\d+\s*[–-]\s*\d+/, "intet interval i listen");
  // sprinter (sekundær liste): "40 · 50"
  assert.match(html, /<span class="text-cz-1 font-bold">40<\/span><span class="text-cz-3"> · 50<\/span>/);
  assert.equal((html.match(/data-prognosis-mark/g) ?? []).length, TYPE_KEYS.length, "ét mærke pr. type");
  assert.doesNotMatch(html, /bg-cz-accent\/25/, "det skraverede bånd er væk");
  assert.ok(html.includes(en.typesLegendNoLoft), "linjen siger, hvad baren og mærket er");
  assert.ok(!/shaded|band\b|range/i.test(en.typesLegendNoLoft), "teksten taler ikke om bånd eller interval");
});

test("#6110: dansk tekst under listen nævner hverken skraveret bånd eller interval", () => {
  const da = locale("da", "rider").profile.scouting;
  for (const key of ["typesLegendNoLoft", "typesPaceNoteNormal", "recalcNote", "precisionNext", "precisionAtMax", "precisionUseless"]) {
    assert.ok(!/skraver|bånd|interval/i.test(da[key]), key);
    assert.ok(!da[key].includes("—"), `${key}: ingen tankestreg`);
  }
});

test("#6110: ældre svar med kun båndet viser båndets midte som ét tal", async () => {
  const legacy = TYPE_KEYS.map((key, i) => ({ key, now: 40 + i, progLo: 50 + i, progHi: 58 + i }));
  const html = render(await i18nFor("en"), { own: true, types: legacy });
  assert.match(html, /data-type="climber" data-prog="61"/);
  assert.doesNotMatch(html, /\d+\s*[–-]\s*\d+/);
});

test("#6110: scoutet fremmed rytter får samme liste", async () => {
  const html = render(await i18nFor("en"), { own: false });
  assert.match(html, /data-testid="scouting-estimate-card"/);
  assert.match(html, /data-testid="scouting-natural-secondary"/);
  // alle otte typer er med: primær, naturlig sekundær og de seks andre
  for (const key of TYPE_KEYS) assert.ok(html.includes(`>${locale("en", "riderTypes").types[key]}<`), `${key} står i listen`);
});

test("#6110: dansk tekst bruger den danske overskrift", async () => {
  const html = render(await i18nFor("da"), { own: true }, { lang: "da" });
  const da = locale("da", "rider").profile.scouting.typesTitle;
  assert.ok(html.includes(da), "den danske overskrift står på siden");
});

test("#6110: uden typer i rapporten er der ingen liste (uscoutet, AI-hold, akademi uændret)", async () => {
  const noTypes = render(await i18nFor("en"), { types: undefined });
  assert.match(noTypes, /data-testid="scouting-estimate-card"/);
  assert.doesNotMatch(noTypes, /scouting-natural-secondary/);
  const empty = render(await i18nFor("en"), { types: [] });
  assert.doesNotMatch(empty, /scouting-natural-secondary/);
});

// #9106 (ejer 3/12, retning B): andres og frie ryttere får potentiale pr. type, egne
// ryttere uden træningsgrundlag også, med en forklaring. Egne med grundlag er uændrede.
test("#9106: potentiale pr. type har egen overskrift, eget mærke og ingen note om træning", async () => {
  const html = render(await i18nFor("en"), { own: false, typesBasis: "potential" });
  const en = locale("en", "rider").profile.scouting;
  assert.ok(html.includes(en.typesTitlePotential), "overskriften siger potentiale");
  assert.ok(!html.includes(`>${en.typesTitle}<`), "ikke prognose-overskriften");
  assert.ok(html.includes(`>${en.primaryPotentialLabel}<`));
  assert.ok(html.includes(en.typesLegendPotential.split("'")[0]), "legenden om potentiale");
  assert.equal((html.match(/data-mark-kind="potential"/g) ?? []).length, TYPE_KEYS.length, "stiplet mærke pr. type");
  assert.doesNotMatch(html, /scouting-types-untrained-note/, "noten om træning hører til prognosen");
  assert.doesNotMatch(html, /scouting-types-no-basis/, "ingen forklaring på andres ryttere");
  assert.doesNotMatch(html, /profile\.scouting\./, "alle nøgler har en tekst");
});

test("#9106: egen rytter uden træningsgrundlag får forklaringen over listen", async () => {
  const html = render(await i18nFor("da"), { own: true, typesBasis: "potential", typesFallback: "noTrainingBasis" }, { lang: "da" });
  const da = locale("da", "rider").profile.scouting;
  assert.ok(html.includes(da.typesNoTrainingBasis));
  assert.ok(html.includes(da.typesTitlePotential));
});

test("#9106: egen rytter med grundlag viser prognose-overskriften", async () => {
  const html = render(await i18nFor("en"), { own: true, typesBasis: "prognosis" });
  const en = locale("en", "rider").profile.scouting;
  assert.ok(html.includes(`>${en.typesTitle}<`));
  assert.equal((html.match(/data-mark-kind="prognosis"/g) ?? []).length, TYPE_KEYS.length);
});

test("#9106: de nye tekster findes på alle sprog uden tankestreg", () => {
  for (const lang of ["en", "da", "es", "fr", "nl"]) {
    const s = locale(lang, "rider").profile.scouting;
    for (const key of ["typesTitlePotential", "typesSubtitlePotential", "primaryPotentialLabel", "typesLegendPotential", "typesNoTrainingBasis"]) {
      assert.ok(typeof s[key] === "string" && s[key].length > 0, `${lang}.${key}`);
      assert.ok(!s[key].includes("—"), `${lang}.${key}: ingen tankestreg`);
    }
  }
});

test("#9511: forbi toppen hedder tallet og listen bare \"Prognose\"; ingen tidsangivelse, på alle fem sprog", async () => {
  for (const lng of ["en", "da", "es", "fr", "nl"]) {
    const i18n = await i18nFor(lng);
    const scouting = locale(lng, "rider").profile.scouting;
    const number = locale(lng, "riders").potentialNumber;
    const esc = (text: string) => text.replaceAll("'", "&#x27;");
    const year = render(i18n, { own: true, typesBasis: "prognosis", prognosisView: { hidden: false, value: 57, basis: "trend", horizon: "year" } });
    assert.match(year, /data-types-horizon="year"/);
    for (const text of [number.prognosis, scouting.typesTitle, scouting.primaryProgressionLabel, scouting.typesLegendPastPeak]) {
      assert.ok(year.includes(esc(text)), `${lng}: ${text}`);
    }
    assert.ok(!year.includes(esc(scouting.typesLegendNoLoft)), `${lng}: "ved toppen" passer ikke forbi toppen`);
    for (const gone of ["prognosisYear", "prognosisYearTitle"]) assert.equal(number[gone], undefined, `${lng}: ${gone}`);
    for (const gone of ["typesTitleYear", "primaryYearLabel", "typesLegendYear", "barYear"]) assert.equal(scouting[gone], undefined, `${lng}: ${gone}`);
    const top = render(i18n, { own: true, typesBasis: "prognosis", prognosisView: { hidden: false, value: 57, basis: "trend" } });
    assert.match(top, /data-types-horizon="top"/);
    assert.ok(!top.includes(esc(scouting.typesLegendPastPeak)), lng);
  }
});

test("#9230: uden træningsdage siger listen normal træning, aldrig hans egen træning", async () => {
  for (const lng of ["en", "da", "es", "fr", "nl"]) {
    const scouting = locale(lng, "rider").profile.scouting;
    const esc = (text: string) => text.replaceAll("'", "&#x27;");
    for (const extra of [{}, { horizon: "year" }]) {
      const html = render(await i18nFor(lng), { own: true, typesBasis: "prognosis", prognosisView: { hidden: false, value: 57, basis: "trend", untrained: true, ...extra } });
      assert.ok(html.includes(esc(scouting.typesSubtitleNormal)) && html.includes(esc(scouting.typesPaceNoteNormal)), lng);
      assert.ok(!html.includes(esc(scouting.typesSubtitleNoLoft)), lng);
      assert.ok(html.includes(esc(extra.horizon ? scouting.typesLegendPastPeak : scouting.typesLegendNoLoft)), lng);
    }
    const trained = render(await i18nFor(lng), { own: true, typesBasis: "prognosis", prognosisView: { hidden: false, value: 57, basis: "trend" } });
    assert.doesNotMatch(trained, /scouting-types-untrained-note/, lng);
  }
});

test("#9230: det store tal uden typeliste giver en kort linje, kun for egne ryttere", async () => {
  for (const lng of ["en", "da", "es", "fr", "nl"]) {
    const i18n = await i18nFor(lng);
    const scouting = locale(lng, "rider").profile.scouting;
    for (const horizon of [undefined, "year"]) {
      const html = render(i18n, { own: true, types: undefined, typesPending: true, prognosisView: { hidden: false, value: 57, basis: "trend", horizon } });
      assert.match(html, /data-testid="scouting-types-pending"/, lng);
      assert.ok(html.includes(`>${scouting.typesPending}<`), lng);
      assert.ok(html.includes(`>${scouting.typesTitle}<`), lng);
    }
    for (const over of [
      { own: false, types: undefined, typesPending: true },
      { own: true, types: undefined, prognosisView: { hidden: false, value: 57, basis: "trend" } },
      { own: true, types: undefined, prognosisView: { hidden: true, reason: "pending" } },
      { own: true, typesPending: true, prognosisView: { hidden: false, value: 57, basis: "trend" } },
    ]) assert.doesNotMatch(render(i18n, over), /scouting-types-pending/, lng);
  }
});

test("#9230: hver bar siger sin betydning til skærmlæsere, på alle fem sprog", async () => {
  for (const lng of ["en", "da", "es", "fr", "nl"]) {
    const i18n = await i18nFor(lng);
    const scouting = locale(lng, "rider").profile.scouting;
    const trend = { hidden: false, value: 57, basis: "trend" };
    for (const [key, over] of [
      ["barTop", { own: true, typesBasis: "prognosis", prognosisView: trend }],
      ["barPrognosis", { own: true, typesBasis: "prognosis", prognosisView: { ...trend, horizon: "year" } }],
      ["barPotential", { own: false, typesBasis: "potential" }],
    ] as const) {
      const html = render(i18n, over);
      for (const row of types) {
        const label = scouting[key].replace("{now}", row.now).replace("{prog}", row.prog);
        assert.ok(html.includes(`role="img" aria-label="${label}"`), `${lng}.${key}: ${label}`);
      }
    }
  }
});

test("#9230: Hjælp beskriver kun det, fanen viser", () => {
  for (const lng of ["en", "da", "es", "fr", "nl"]) {
    const text = locale(lng, "help").sections.riders.potentialBestRoleEstimate.text;
    assert.doesNotMatch(text, /(approx\.|ca\.|aprox\.|env\.) 74|74 ·/, `${lng}: tallet står alene`);
  }
});

test("#9230: en nykøbt rytter får synlig besked om, hvornår prognosen er klar", async () => {
  for (const lng of ["en", "da", "es", "fr", "nl"]) {
    const number = locale(lng, "riders").potentialNumber;
    const html = render(await i18nFor(lng), { own: true, types: undefined, prognosisView: { hidden: true, reason: "pending" } });
    assert.match(html, /data-testid="scouting-prognosis-pending"/);
    assert.ok(html.includes(number.prognosisPendingTitle.replaceAll("'", "&#x27;")), lng);
    assert.ok(!html.includes(number.prognosisNoEstimateTitle.replaceAll("'", "&#x27;")), lng);
  }
});

test("#9230: samme ord for prognosen på hele kortet, på alle fem sprog", () => {
  const other = { en: /projec/i, da: /projek/i, es: /proyec/i, fr: /projec|projet/i, nl: /(?<!naar )verwachting|rennertype/i };
  for (const [lng, pattern] of Object.entries(other)) {
    for (const [key, text] of Object.entries(locale(lng, "rider").profile.scouting)) {
      if (typeof text === "string") assert.doesNotMatch(text, pattern, `${lng}.${key}`);
    }
  }
});

test("#9230: \"Bygger på\" vises kun for andres ryttere, for et eget skøn kan komme fra spejderens kig", async () => {
  for (const lng of ["en", "da", "es", "fr", "nl"]) {
    const i18n = await i18nFor(lng);
    const label = locale(lng, "scouting").potentialEstimate.builtOnLabel;
    const own = render(i18n, { own: true });
    assert.doesNotMatch(own, /data-testid="scouting-built-on-row"/, lng);
    assert.ok(!own.includes(`>${label}<`), lng);
    const other = render(i18n, { own: false });
    assert.match(other, /data-testid="scouting-built-on-row"/, lng);
    assert.ok(other.includes(`>${label}<`), lng);
  }
});
