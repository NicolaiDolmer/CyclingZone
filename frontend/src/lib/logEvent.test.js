// #3243 — funnel-event der lukker målehullet på "resultat eksponeret på
// dashboard" (før kun aflæseligt via teams.my_result_seen_race_id, en rå
// kolonne, ikke et queryable player_events-event).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { setImmediate } from "node:timers/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { transformSync } from "rolldown/utils";

const __dirname = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(__dirname, "logEvent.js"), "utf8");

function extractKnownEvents(src) {
  const match = src.match(/KNOWN_EVENTS = Object\.freeze\(\[([\s\S]*?)\]\);/);
  if (!match) return [];
  return [...match[1].matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]);
}

test("#3243 first_race_result_shown er registreret i KNOWN_EVENTS (canary-liste)", () => {
  const events = extractKnownEvents(source);
  assert.ok(
    events.includes("first_race_result_shown"),
    "detector-E'en for 0-impression-features kræver eventet i master-listen",
  );
});

test("KNOWN_EVENTS-udtrækket har ingen dubletter (guard mod copy-paste-fejl i selve testen/listen)", () => {
  const events = extractKnownEvents(source);
  assert.ok(events.length > 0, "udtrækket skal finde mindst nogle events — ellers tester regex'en intet");
  assert.equal(new Set(events).size, events.length);
});

test("#9582 logEvent stopper straks ved afslag, mens Web Lock stadig venter", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 20) });
  const lock = Promise.withResolvers();
  const key = "cz_consent_v1";
  const stored = JSON.stringify({ analytics: true });
  const values = new Map([[key, stored]]);
  const storage = {
    getItem: (k) => values.get(k) ?? null,
    setItem(k, v) {
      // Intet afslag kan gemmes før låsen, heller ikke en separat markør.
      if (k.startsWith(key + ":withdraw:")) throw new Error("quota");
      values.set(k, v);
    },
    removeItem: (k) => values.delete(k),
  };
  const locks = { request: t.mock.fn((_, run) => lock.promise.then(run)) };
  for (const [name, value] of Object.entries({ localStorage: storage, navigator: { locks }, BroadcastChannel: undefined })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => original ? Object.defineProperty(globalThis, name, original) : Reflect.deleteProperty(globalThis, name));
  }

  // Kør både providerens rigtige handler og logEvent med en lokal Supabase-stub.
  const stubs = {
    "./userProfile.jsx": "export const useUserProfile = () => ({});",
    "./supabase": `
      export const inserts = [];
      export const supabase = {
        auth: { getUser: async () => ({ data: { user: { id: "user" } } }) },
        from: table => table === "teams"
          ? { select() { return this }, eq() { return this }, maybeSingle: async () => ({ data: { id: "team" } }) }
          : { insert: async row => { inserts.push([table, row.event_name]); return {}; } },
      };
    `,
  };
  const stubUrl = (name) => "data:text/javascript," + encodeURIComponent(stubs[name]);
  const loader = registerHooks({
    resolve(specifier, context, next) {
      if (Object.hasOwn(stubs, specifier)) return { shortCircuit: true, url: stubUrl(specifier) };
      return next(specifier, context);
    },
    load(url, context, next) {
      if (!url.endsWith("/consent.jsx")) return next(url, context);
      const { code } = transformSync("consent.jsx", readFileSync(new URL(url), "utf8"), {
        lang: "jsx", jsx: { runtime: "automatic" },
      });
      return { shortCircuit: true, format: "module", source: code };
    },
  });
  t.after(() => loader.deregister());
  const { ConsentProvider, useConsent } = await import("./consent.jsx");
  const { logEvent, logFirstEvent, markPendingSignup, flushPendingSignup } = await import("./logEvent.js");
  const { inserts } = await import(stubUrl("./supabase"));
  let consent;
  function Probe() {
    consent = useConsent();
    return null;
  }
  renderToStaticMarkup(createElement(ConsentProvider, null, createElement(Probe)));
  logEvent("before");
  await setImmediate();
  assert.deepEqual(inserts, [["player_events", "before"]]);

  logEvent("in-flight");
  logFirstEvent("first_bid");
  markPendingSignup();
  flushPendingSignup();
  const saved = consent.rejectAll();
  assert.equal(locks.request.mock.callCount(), 1);
  logEvent("after");
  await setImmediate();
  assert.equal(values.get(key), stored);
  assert.deepEqual(inserts, [["player_events", "before"]]);
  assert.equal(consent.hasConsent("analytics"), false);
  lock.resolve(undefined);
  await saved;
  assert.equal(JSON.parse(values.get(key) ?? "{}").analytics, false);
});
