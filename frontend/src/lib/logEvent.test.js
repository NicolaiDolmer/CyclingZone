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

const key = "cz_consent_v1";

function setupConsent(t, initial, blockMarkers = false) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 20) });
  const values = new Map([[key, JSON.stringify(initial)]]);
  const storage = {
    get length() { return values.size; },
    key: (i) => [...values.keys()][i] ?? null,
    getItem: (k) => values.get(k) ?? null,
    setItem(k, v) {
      // Intet afslag kan gemmes før låsen, heller ikke en separat markør.
      if (blockMarkers && k.startsWith(key + ":withdraw:")) throw new Error("quota");
      values.set(k, v);
    },
    removeItem: (k) => values.delete(k),
  };
  const queue = [];
  const locks = { request: (_, run) => new Promise(resolve => queue.push(() => resolve(run()))) };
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
      if (!new URL(url).pathname.endsWith("/consent.jsx")) return next(url, context);
      const { code } = transformSync("consent.jsx", readFileSync(new URL(url), "utf8"), {
        lang: "jsx", jsx: { runtime: "automatic" },
      });
      return { shortCircuit: true, format: "module", source: code };
    },
  });
  t.after(() => loader.deregister());
  return { values, queue, stubUrl, storage };
}

function renderConsent({ ConsentProvider, useConsent }) {
  let consent;
  function Probe() {
    consent = useConsent();
    return null;
  }
  renderToStaticMarkup(createElement(ConsentProvider, null, createElement(Probe)));
  return consent;
}

// Hver fane får sin egen modulinstans og dermed sin egen liveConsent.
function loadTab(id) {
  return import(`./consent.jsx?tab=${id}`);
}

test("#9582 logEvent stopper straks ved afslag, mens Web Lock stadig venter", async (t) => {
  const { values, queue, stubUrl } = setupConsent(t, { analytics: true }, true);
  const stored = values.get(key);
  const provider = await import("./consent.jsx");
  const consent = renderConsent(provider);
  const { logEvent, logFirstEvent, markPendingSignup, flushPendingSignup } = await import("./logEvent.js");
  const { inserts } = await import(stubUrl("./supabase"));
  assert.equal(provider.hasAnalyticsConsent(), true);
  logEvent("before");
  await setImmediate();
  assert.deepEqual(inserts, [["player_events", "before"]]);

  logEvent("in-flight");
  logFirstEvent("first_bid");
  markPendingSignup();
  flushPendingSignup();
  const saved = consent.rejectAll();
  assert.equal(queue.length, 1);
  assert.equal(provider.hasAnalyticsConsent(), false);
  logEvent("after");
  await setImmediate();
  assert.equal(values.get(key), stored);
  assert.deepEqual(inserts, [["player_events", "before"]]);
  assert.equal(consent.hasConsent("analytics"), false);
  queue.shift()();
  await saved;
  assert.equal(JSON.parse(values.get(key) ?? "{}").analytics, false);
});

for (const delay of [1000, 0]) {
  test(`#9582 en køet accept bevarer en lukket fanes afslag efter ${delay} ms`, async (t) => {
    const { values, queue } = setupConsent(t, { analytics: true, marketing: true, email_marketing: true });
    const a = await loadTab(`a-${delay}`);
    const b = await loadTab(`b-${delay}`);
    const pending = renderConsent(a).acceptAll();
    t.mock.timers.tick(delay);
    void renderConsent(b).rejectAll();
    assert.equal(queue.length, 2);
    queue.pop(); // B lukker, før dens callback får låsen.
    const marker = [...values.keys()].find(name => name.startsWith(key + ":withdraw:analytics"));
    assert.ok(marker);
    const at = values.get(marker);
    assert.ok(at);
    assert.equal(JSON.parse(values.get(key) ?? "{}").analytics, true);
    queue.shift()();
    const saved = await pending;
    assert.equal(saved.analytics, false);
    assert.equal(saved.marketing, false);
    assert.equal(saved.email_marketing, false);
    assert.equal(saved.updated_at, at);
    assert.equal(a.consentAllowsNow("analytics"), false);
    assert.deepEqual(JSON.parse(values.get(key) ?? "{}"), saved);
    assert.equal(values.get(marker), at);
    const reload = await loadTab(`reload-${delay}`);
    assert.equal(reload.hasAnalyticsConsent(), false);

    // Et bevidst, senere ja kan afløse markøren.
    t.mock.timers.tick(1000);
    const accepted = renderConsent(reload).acceptAll();
    queue.shift()();
    assert.equal((await accepted).analytics, true);
    assert.equal(values.has(marker), false);
    assert.equal(reload.hasAnalyticsConsent(), true);
  });
}

test("#9582 en afvisning under oprydning overlever en ældre accepts sletning", async (t) => {
  const { storage, queue } = setupConsent(t, { analytics: true });
  const b = renderConsent(await loadTab("during-cleanup"));
  const first = renderConsent(await loadTab("initial-denial"));
  void first.rejectAll();
  queue.pop();
  t.mock.timers.tick(1000);
  const a = renderConsent(await loadTab("cleanup"));
  const accepted = a.acceptAll();
  const remove = storage.removeItem;
  storage.removeItem = name => {
    storage.removeItem = remove;
    t.mock.timers.tick(1000);
    void b.rejectAll();
    queue.pop();
    return remove(name);
  };
  queue.shift()();
  assert.equal((await accepted).analytics, false);
  const reload = await loadTab("after-cleanup");
  assert.equal(reload.hasAnalyticsConsent(), false);
});

test("#9582 en accept rydder kun ældre afslag med kendt tidspunkt", async (t) => {
  const { values, queue } = setupConsent(t, { analytics: false, marketing: false, email_marketing: false });
  values.set(key + ":withdraw:analytics:1", "2026-12-20T00:00:00.000Z");
  values.set(key + ":withdraw:marketing:2", "ukendt");
  values.set(key + ":withdraw:email_marketing:3", "2026-12-19T23:59:59.999Z");
  const a = renderConsent(await loadTab("ambiguous"));
  const accepted = a.acceptAll();
  queue.shift()();
  const saved = await accepted;
  assert.equal(saved.analytics, false);
  assert.equal(saved.marketing, false);
  assert.equal(saved.email_marketing, true);
  assert.equal(values.has(key + ":withdraw:analytics:1"), true);
  assert.equal(values.has(key + ":withdraw:marketing:2"), true);
  assert.equal(values.has(key + ":withdraw:email_marketing:3"), false);
});
