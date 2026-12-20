// #8784 · Push i service workeren: to knapper, dybt link og tallet paa app-ikonet.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8");
const ORIGIN = "https://pwa.test";
const OPEN = "/auctions?auction=a1";
const BID = "/auctions?auction=a1&bid=1";

interface Shown { title: string; options: { body: string; tag?: string; actions?: Array<{ action: string; title: string }>; data: { url: string; actionUrls: Record<string, string> } } }

function harness({ badgeApi = true } = {}) {
  const handlers = new Map<string, (event: unknown) => void>();
  const shown: Shown[] = [];
  const badges: Array<number | "clear"> = [];
  const opened: string[] = [];
  vm.runInNewContext(source, {
    URL, Request, Response, Headers,
    caches: {},
    self: {
      location: { origin: ORIGIN },
      navigator: badgeApi
        ? { setAppBadge: async (n: number) => { badges.push(n); }, clearAppBadge: async () => { badges.push("clear"); } }
        : {},
      addEventListener: (name: string, callback: (event: unknown) => void) => handlers.set(name, callback),
      skipWaiting: async () => {},
      registration: { showNotification: async (title: string, options: Shown["options"]) => { shown.push({ title, options }); } },
      clients: { claim: async () => {}, matchAll: async () => [], openWindow: async (url: string) => { opened.push(url); } },
    },
  });
  async function dispatch(name: string, event: Record<string, unknown>) {
    let pending: Promise<unknown> | undefined;
    handlers.get(name)!({ ...event, waitUntil: (p: Promise<unknown>) => { pending = p; } });
    await pending;
  }
  const push = (payload: unknown) => dispatch("push", { data: { json: () => payload } });
  const click = (action: string) => dispatch("notificationclick", { action, notification: { close: () => {}, data: shown.at(-1)!.options.data } });
  return { shown, badges, opened, push, click };
}

const payload = (extra: Record<string, unknown> = {}) => ({
  title: "Anna Berg: you've been outbid, 4 minutes left",
  body: "Example Cycling bids 214,000 CZ$.",
  tag: "auctions",
  url: OPEN,
  badge: 2,
  actions: [{ action: "bid", title: "Bid again", url: BID }, { action: "open", title: "Open auction", url: OPEN }],
  ...extra,
});
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const path = (url: string) => url.replace(ORIGIN, "");

test("the two buttons are shown and each opens its own path", async () => {
  const worker = harness();
  await worker.push(payload());
  assert.deepEqual(plain(worker.shown[0].options.actions), [{ action: "bid", title: "Bid again" }, { action: "open", title: "Open auction" }]);
  await worker.click("bid");
  await worker.click("open");
  assert.deepEqual(worker.opened.map(path), [BID, OPEN]);
});

test("a phone without buttons still opens the auction when the message is tapped", async () => {
  const worker = harness();
  await worker.push(payload());
  await worker.click("");
  await worker.click("unknown-action");
  assert.deepEqual(worker.opened.map(path), [OPEN, OPEN]);
});

test("a message without buttons keeps working, and malformed or foreign buttons are safe", async () => {
  const worker = harness();
  await worker.push({ title: "Race result", body: "", tag: "races", url: "/races" });
  assert.equal("actions" in worker.shown[0].options, false);
  await worker.click("");
  await worker.push(payload({ actions: [null, { action: "x" }, { action: "bid", title: "Bid again", url: "https://evil.test/steal" }] }));
  assert.equal(worker.shown[1].options.actions!.length, 1);
  await worker.click("bid");
  assert.equal(path(worker.opened[0]), "/races");
  assert.doesNotMatch(worker.opened[1], /evil\.test/);
});

test("the icon number follows Action needed; unknown and the old unread field leave it alone", async () => {
  const worker = harness();
  await worker.push(payload({ badge: 3 }));
  await worker.push(payload({ badge: 0 }));
  await worker.push(payload({ badge: null }));
  await worker.push(payload({ badge: undefined, unread: 41 }));
  assert.deepEqual(worker.badges, [3, "clear"]);
  const withoutApi = harness({ badgeApi: false });
  await withoutApi.push(payload());
  assert.equal(withoutApi.shown.length, 1);
});
