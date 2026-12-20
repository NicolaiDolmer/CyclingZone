// #6584: genkendelsen, head-scriptet og reglerne for skjulte tekster.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import {
  isPlayApp, playAppGuardScript, playAppMarketingScript, playAppHeaders, setPlayAppForTests, PLAY_APP_PREPAINT_ID, PLAY_APP_STORAGE_KEY, PURCHASE_PATHS,
} from "./playApp.ts";
import { isProPatchNote, withoutProMentions, HELP_PRO_BLOCKS, HELP_PRO_FAQS } from "../lib/pro/hiddenInPlayApp.ts";
import { loadPatches, loadPatchNotesFile } from "../lib/patchNotes.js";
import { PATCHES } from "../data/patchNotes.js";
import middleware from "../../middleware.ts";

interface Visit { search?: string; referrer?: string; path?: string; store?: Map<string, string>; blocked?: boolean; tab?: { name: string } }

/** Kør head-scriptet, som browseren gør det, og se hvad det gjorde ved siden. */
function open({ search = "", referrer = "", path = "/dashboard", store = new Map(), blocked = false, tab = { name: "" } }: Visit = {}) {
  const destinations: string[] = [];
  const styles: { id?: string; textContent?: string }[] = [];
  const root: { visibility?: string } = {};
  runInNewContext(playAppGuardScript(), {
    location: { search, pathname: path, replace: (url: string) => destinations.push(url) },
    document: {
      referrer,
      documentElement: { style: root },
      createElement: () => ({}),
      head: { appendChild: (el: { id?: string }) => styles.push(el) },
    },
    sessionStorage: {
      getItem: (k: string) => { if (blocked) throw Error("blocked"); return store.get(k) ?? null; },
      setItem: (k: string, v: string) => { if (blocked) throw Error("blocked"); store.set(k, v); },
    },
    URLSearchParams,
    window: tab,
  });
  return { play: styles.length > 0 || destinations.length > 0, destinations, styles, root, store, tab };
}

test("the app is known on its start address, and stays known in the same tab", () => {
  const first = open({ search: "?app=play" });
  assert.equal(first.play, true);
  assert.equal(first.store.get(PLAY_APP_STORAGE_KEY), "1");
  assert.equal(open({ path: "/auctions", store: first.store }).play, true, "reload without the marker");
});

test("the app is known when a link opens it", () => {
  assert.equal(open({ referrer: "android-app://org.cyclingzone.app/" }).play, true);
  assert.equal(open({ referrer: "android-app://org.cyclingzone.app" }).play, true);
});

test("the web and the home-screen game are never taken for the app", () => {
  for (const visit of [
    {}, { search: "?app=other" }, { search: "?utm_source=play" }, { referrer: "https://play.google.com/" },
    { referrer: "android-app://com.google.android.gm/" }, { referrer: "android-app://org.cyclingzone.app.evil/" }, { blocked: true },
  ]) {
    const seen = open(visit);
    assert.equal(seen.play, false, JSON.stringify(visit));
    assert.equal(seen.store.size, 0);
    assert.equal(seen.root.visibility, undefined);
  }
});

test("blocked storage still hides purchases on the page the app opened", () => {
  assert.equal(open({ search: "?app=play", blocked: true }).play, true);
});

test("a purchase address leaves before it can paint; other pages only hide the links", () => {
  for (const path of [...PURCHASE_PATHS, "/pro/", "/Founder-Supporter"]) {
    const seen = open({ search: "?app=play", path });
    assert.deepEqual(seen.destinations, ["/dashboard?app=play"], path);
    assert.equal(seen.root.visibility, "hidden");
  }
  const landing = open({ search: "?app=play", path: "/" });
  assert.deepEqual(landing.destinations, []);
  assert.equal(landing.styles[0].id, PLAY_APP_PREPAINT_ID);
  for (const path of PURCHASE_PATHS) assert.ok(landing.styles[0].textContent?.includes(`a[href$="${path}"]`), path);
  // På nettet sker der intet på de samme adresser.
  for (const path of PURCHASE_PATHS) assert.deepEqual(open({ path }).destinations, []);
});

test("blocked storage: the page after a purchase address still knows the app", () => {
  const [next] = open({ search: "?app=play", path: "/pro", blocked: true }).destinations;
  const url = new URL(next, "https://cyclingzone.org");
  assert.equal(open({ search: url.search, path: url.pathname, blocked: true }).play, true);
});

test("the marketing landing page tells about Pro, so the app gets the game's own landing page", async () => {
  const realFetch = globalThis.fetch;
  let upstream = 0;
  globalThis.fetch = (async () => {
    upstream += 1;
    return new Response("<html><head><title>x</title></head><body>Optional CZ Pro subscription</body></html>");
  }) as typeof fetch;
  const visit = async (url: string) => middleware(new Request(`https://cyclingzone.org${url}`));
  try {
    for (const url of ["/?app=play", "/da?app=play"]) {
      const answer = await visit(url);
      assert.equal(upstream, 0, `${url} never asks marketing`);
      assert.doesNotMatch(answer ? await answer.text() : "", /CZ Pro/, url);
    }
    // Nettet får marketing-siden. Kender scriptet i den appen, hentes siden igen med mærket.
    const web = await visit("/");
    const html = await web!.text();
    assert.equal(upstream, 1);
    assert.match(html, /CZ Pro/);
    assert.ok(html.includes(playAppMarketingScript()));
  } finally {
    globalThis.fetch = realFetch;
  }
  const run = (search: string, stored: string | null) => {
    const to: string[] = [];
    runInNewContext(playAppMarketingScript(), {
      location: { search, pathname: "/da", hash: "#a", replace: (u: string) => to.push(u) },
      document: { referrer: "", documentElement: { style: {} } },
      sessionStorage: { getItem: () => stored, setItem: () => {} },
      URLSearchParams,
    });
    return to;
  };
  assert.deepEqual(run("?utm=x", "1"), ["/da?utm=x&app=play#a"]);
  assert.deepEqual(run("", null), [], "the web stays on the marketing page");
});

test("the purchase header is only sent from the app", () => {
  assert.equal(isPlayApp(), false, "node has no window: the prerender is the web");
  assert.deepEqual(playAppHeaders(), {});
  setPlayAppForTests(true);
  try {
    assert.deepEqual(playAppHeaders(), { "X-CZ-Client": "play-app" });
  } finally {
    setPlayAppForTests(false);
  }
});

test("help texts never mention Pro in the app, in any language", () => {
  for (const lang of ["en", "da", "es", "fr", "nl"]) {
    const help = JSON.parse(readFileSync(new URL(`../../public/locales/${lang}/help.json`, import.meta.url), "utf8"));
    for (const [section, blocks] of Object.entries<Record<string, unknown>>(help.sections)) {
      for (const [id, block] of Object.entries(blocks)) {
        if (HELP_PRO_BLOCKS.includes(id) || typeof block !== "object" || block === null) continue;
        for (const [field, value] of Object.entries(block)) {
          const shown = field === "text" ? withoutProMentions(value) : value;
          assert.doesNotMatch(JSON.stringify(shown), /\bPro\b|founder/i, `${lang} ${section}.${id}.${field}`);
          if (field === "text") assert.ok(String(shown).length > 40, `${lang} ${section}.${id} ended up empty`);
        }
      }
    }
    for (const [id, item] of Object.entries(help.faq)) {
      if (!HELP_PRO_FAQS.includes(id)) assert.doesNotMatch(JSON.stringify(item), /\bPro\b|founder/i, `${lang} faq.${id}`);
    }
  }
  assert.equal(withoutProMentions("A job can wait in a queue (5 jobs, 25 with Pro) and starts by itself."), "A job can wait in a queue and starts by itself.");
});

test("patch notes about Pro, Founder or payment are recognised, and other notes are not", () => {
  const note = (title: string, body = "", topic = "UI") => ({ topic, en: { title, body } });
  assert.equal(isProPatchNote(note("Pro checkout is open")), true);
  assert.equal(isProPatchNote(note("New", "", "CZ Pro")), true);
  assert.equal(isProPatchNote(note("First 50 subscribers become permanent Founders")), true);
  assert.equal(isProPatchNote(note("Queue jobs", "The queue holds 5 jobs, 25 with Pro.")), true);
  assert.equal(isProPatchNote(note("Every offer shows the rider", "Realtime-subscription on transfer offers.")), false);
  assert.equal(isProPatchNote(note("New", "Start a subscription.")), true);
  assert.equal(isProPatchNote(note("Compared with Pro Cycling Manager")), false);
  assert.equal(isProPatchNote(note("Tables show the team name next to the Founder mark")), false);
  assert.equal(isProPatchNote(note("Faster promotion and better profiles", "Professional riders improve.")), false);
});

test("the app gets the same patch note files without the Pro notes, and the web gets them untouched", async () => {
  const body = (data: unknown) => (async () => ({ ok: true, json: async () => structuredClone(data) })) as unknown as typeof fetch;
  const file = { months: [{ m: "2026-09", n: 3, pro: 2 }, { m: "2026-07", n: 1, pro: 1 }, { m: "2026-06", n: 4 }], items: [{ k: "1", pro: 1 }, { k: "2" }] };
  assert.deepEqual(await loadPatchNotesFile("/x", body(file)), file);
  assert.equal((await loadPatches("/x", body(PATCHES))).length, PATCHES.length);
  setPlayAppForTests(true);
  try {
    assert.deepEqual(await loadPatchNotesFile("/x", body(file)), { months: [{ m: "2026-09", n: 1 }, { m: "2026-06", n: 4 }], items: [{ k: "2" }] });
    const shown = await loadPatches("/x", body(PATCHES));
    assert.ok(shown.length > PATCHES.length * 0.9, "only a few versions are gone");
    assert.ok(shown.every((p: { changes: unknown[] }) => p.changes.length > 0));
    assert.doesNotMatch(JSON.stringify(shown), /CZ Pro|\/founder-supporter|terms of sale/);
  } finally {
    setPlayAppForTests(false);
  }
});

test("blocked storage: a reload in the same tab without ?app=play still knows the app (kontrol 18/12)", () => {
  const tab = { name: "" };
  assert.equal(open({ search: "?app=play", blocked: true, tab }).play, true);
  assert.equal(tab.name, "cz_play_app=1");
  assert.equal(open({ path: "/dashboard", blocked: true, tab }).play, true, "genindlæsning uden mærket i adressen");
  assert.equal(open({ path: "/pro", blocked: true, tab }).destinations[0], "/dashboard?app=play");
  // Et eksisterende fanenavn bevares, og nettet (ny fane) kendes aldrig som appen.
  const named = { name: "other" };
  open({ search: "?app=play", blocked: true, tab: named });
  assert.equal(named.name, "other;cz_play_app=1");
  assert.equal(open({ blocked: true, tab: { name: "" } }).play, false);
  assert.equal(open({ blocked: true, tab: { name: "xcz_play_app=12" } }).play, false);
});
