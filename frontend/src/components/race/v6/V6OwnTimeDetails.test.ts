// #6350 · Linjens indhold i referatet: hændelsen, gruppens forklaring, dine ryttere (ejerens valg 2A).
// Samme harness som AttackStory8045.test.ts: node --test uden jsdom, tsx oversat med rolldown, netværket stubbet.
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

const loader = registerHooks({
  resolve(specifier, context, nextResolve) {
    return /\/playerFeatureFlags(\.[jt]s)?$/.test(specifier) ? { url: "cz-stub:flags", shortCircuit: true } : nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "cz-stub:flags") return { format: "module", shortCircuit: true, source: "export const fetchPlayerFeatureFlags = () => new Promise(() => {});" };
    if (url.startsWith("file:") && url.endsWith(".tsx")) return {
      format: "module", shortCircuit: true, source: transformSync(new URL(url).pathname, readFileSync(new URL(url), "utf8"), { lang: "tsx", jsx: { runtime: "automatic" } }).code,
    };
    return nextLoad(url, context);
  },
});
const { default: V6OwnTimeDetails, aloneText, filmOwnTimeAnswer6350, splitReasonText } = await import("./V6OwnTimeDetails.tsx");
loader.deregister();

const LANGS = ["en", "da", "fr", "es", "nl"] as const;
const locale = (lng: string, ns: string) => JSON.parse(readFileSync(new URL(`../../../../public/locales/${lng}/${ns}.json`, import.meta.url), "utf8"));
async function i18nFor(lng: string) {
  const i18n = createInstance();
  await i18n.use(ICU).init({ lng, initAsync: false, fallbackLng: false, interpolation: { escapeValue: false }, resources: { [lng]: { races: locale(lng, "races"), raceFilm: locale(lng, "raceFilm") } } });
  return i18n;
}
const line = (extra: Record<string, unknown> = {}) => ({ id: "split-1", kind: "split", km: 119.5, kmTo: null, span: false, time: 10205.3, known: 10205.3, count: 1,
  riderIds: ["a", "b"], mineIds: ["a", "b"], priority: 2, data: {}, reason: "climb_deficit", latest: ["a", "b"], ...extra });
async function draw(props: Record<string, unknown>, lng = "en") {
  const i18n = await i18nFor(lng);
  const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(V6OwnTimeDetails as never, { ownMark: "mark", ...props })));
  return { html, text: html.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|") };
}

test("mærket står lige efter sætningen, så kommer forklaringen, og dine ryttere står sidst", async () => {
  const { text } = await draw({ line: line(), note: "Halvorsen, Damgaard" });
  assert.equal(text, "|You|The pace on the climb was too high.|Halvorsen, Damgaard|");
});

test("nævner hændelsen selv din rytter, står mærket ved sætningen, og forklaringen under den", async () => {
  const { text } = await draw({ line: line({ kind: "attack" }), note: "" });
  assert.equal(text, "|You|The pace on the climb was too high.|");
});

test("uden dokumentation står der ingen forklaring, og uden egne ryttere intet mærke", async () => {
  assert.equal((await draw({ line: line({ reason: null }), note: "Halvorsen" })).text, "|You|Halvorsen|");
  assert.equal((await draw({ line: line({ reason: null }), note: null })).html, "");
});

test("den samme forklaring gentages ikke", async () => {
  const narratives = [{ key: "cause.unchased", params: {} }, { key: "cause.unchased", params: {} }];
  const { html } = await draw({ line: line({ narratives }), note: null });
  assert.equal(html.match(/<span/g)?.length, 2, "tempoet og én forklaring");
});

test("hver årsag har ord på alle fem sprog, for én og for flere ryttere", async () => {
  for (const lng of LANGS) {
    const t = (await i18nFor(lng)).getFixedT(lng, "races");
    for (const reason of ["climb_deficit", "wprime_depleted", "mixed", "grupetto", "cobbles_sector"]) {
      const texts = [["a"], ["a", "b"]].map((riderIds) => splitReasonText({ reason, riderIds } as never, t as never) as string);
      for (const text of texts) {
        assert.ok(text && !text.includes("detail.film") && !text.includes("report.reason"), `${lng} ${reason}: ${text}`);
        assert.doesNotMatch(text, /[{}—]/, `${lng} ${reason}`);
      }
    }
    assert.equal(splitReasonText({ reason: null, riderIds: ["a"] } as never, t as never), null);
  }
});

test("en rytter, der bliver sat alene, nævnes i sætningen, og forklaringen handler om ham", async () => {
  const alone = line({ alone: true, riderIds: ["a"], mineIds: ["a"], reason: "wprime_depleted" });
  const nameOf = (id: string) => (id === "a" ? "Halvorsen" : null);
  const sentence = async (lng: string, l = alone) => aloneText(l as never, { nameOf } as never, (await i18nFor(lng)).getFixedT(lng, "races") as never);
  assert.deepEqual(await Promise.all(LANGS.map((lng) => sentence(lng))),
    ["Halvorsen is dropped", "Halvorsen bliver sat", "Halvorsen est lâché", "Halvorsen se descuelga", "Halvorsen moet lossen"]);
  assert.equal(await sentence("en", line({ alone: true, riderIds: ["x"] })), "A rider is dropped", "uden kendt navn");
  assert.equal(await sentence("en", line()), null, "en gruppe har den sædvanlige sætning");
  assert.equal((await draw({ line: alone, note: "Halvorsen" })).text, "|You|He had run out of strength.|", "navnet står kun én gang");
});

test("kun svaret true fra kontakten tænder", () => {
  assert.equal(filmOwnTimeAnswer6350({ film_own_time_6350: true }), true);
  for (const answer of [undefined, null, {}, "true", { film_own_time_6350: false }, { film_own_time_6350: null },
    { film_own_time_6350: "true" }, { film_own_time_6350: 1 }, { film_own_time_6350: { on: true } }, { error: true }]) {
    assert.equal(filmOwnTimeAnswer6350(answer), false, JSON.stringify(answer));
  }
});
