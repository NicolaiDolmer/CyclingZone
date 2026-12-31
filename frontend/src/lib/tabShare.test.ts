import assert from "node:assert/strict";
import test from "node:test";
import { createTabShare, viewerIdFromHeaders } from "./tabShare.ts";
import { coalesceUntilVisible, whenTabVisible } from "./whenTabVisible.ts";
import type { ApiFetchResult } from "./apiFetch.ts";

function browser() {
  const data = new Map<string, string>();
  const storage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v); },
    removeItem: (k: string) => { data.delete(k); },
    key: (i: number) => [...data.keys()][i] ?? null,
    get length() { return data.size; },
  };
  const tails = new Map<string, Promise<unknown>>();
  const locks = {
    request<T>(name: string, { signal }: { signal?: AbortSignal }, run: () => Promise<T>): Promise<T> {
      const before = tails.get(name) ?? Promise.resolve();
      const aborted = new Promise<never>((_, reject) => signal?.addEventListener("abort", () => reject(new Error("AbortError"))));
      const mine = Promise.race([before.catch(() => {}), aborted]).then(run);
      tails.set(name, mine);
      return mine;
    },
  };
  const clock = { now: 1_000_000 };
  const tab = (extra = {}) => createTabShare({ storage: () => storage, locks: () => locks, now: () => clock.now, ...extra });
  return { data, storage, locks, clock, tab };
}
const ok = (data: unknown): ApiFetchResult => ({ ok: true, status: 200, data });
const share = { name: "inbox", maxAgeMs: 15_000 };

test("30 faner, der åbnes samtidig, giver ét kald", async () => {
  const b = browser();
  let calls = 0;
  const load = async () => { calls += 1; await new Promise((r) => setTimeout(r, 5)); return ok({ n: 1 }); };
  const answers = await Promise.all(Array.from({ length: 30 }, () => b.tab().get("u1", share, load)));
  assert.equal(calls, 1);
  assert.ok(answers.every((a) => a.ok && (a.data as { n: number }).n === 1));
});

test("to konti deler aldrig svar", async () => {
  const b = browser();
  await b.tab().get("u1", share, async () => ok("u1"));
  assert.equal((await b.tab().get("u2", share, async () => ok("u2"))).data, "u2");
  assert.equal((await b.tab().get("u1", share, async () => ok("nyt"))).data, "u1");
});

test("et svar deles kun, så længe det er friskt", async () => {
  const b = browser();
  await b.tab().get("u1", share, async () => ok("gammelt"));
  b.clock.now += 15_000;
  assert.equal((await b.tab().get("u1", share, async () => ok("nyt"))).data, "gammelt");
  b.clock.now += 1;
  assert.equal((await b.tab().get("u1", share, async () => ok("nyt"))).data, "nyt");
});

test("efter en handling bruges aldrig et svar fra før", async () => {
  const b = browser();
  await b.tab().get("u1", share, async () => ok("før"));
  b.clock.now += 10;
  const after = { ...share, notBefore: b.clock.now };
  assert.equal((await b.tab().get("u1", after, async () => ok("efter"))).data, "efter");
  assert.equal((await b.tab().get("u1", after, async () => ok("igen"))).data, "efter");
});

test("en afvisning gemmes ikke og rammer kun den fane, der fik den", async () => {
  const b = browser();
  const denied = { ok: false, status: 429, limited: true, data: null };
  assert.equal((await b.tab().get("u1", share, async () => denied)).status, 429);
  assert.equal((await b.tab().get("u1", share, async () => ok("svar"))).data, "svar");
});

test("en fane, der hænger, holder ikke de andre tilbage", async () => {
  const b = browser();
  void b.tab().get("u1", share, () => new Promise(() => {}));
  assert.equal((await b.tab({ lockWaitMs: 10 }).get("u1", share, async () => ok("selv"))).data, "selv");
});

for (const [visibilityState, waitMs] of [["visible", 300], ["hidden", 3000]] as const) {
  test(`en fane, der hænger, holder højst en anden fane tilbage i ${waitMs} ms (${visibilityState})`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const settle = () => new Promise((r) => setImmediate(r));
    const page = globalThis as { document?: unknown };
    const before = page.document;
    page.document = { visibilityState };
    try {
      const b = browser();
      void b.tab().get("u1", share, () => new Promise(() => {}));
      await settle();
      let answer: unknown = null;
      const waiting = b.tab().get("u1", share, async () => ok("selv")).then((r) => { answer = r.data; });
      t.mock.timers.tick(waitMs - 1);
      await settle();
      assert.equal(answer, null);
      t.mock.timers.tick(1);
      await settle();
      assert.equal(answer, "selv");
      await waiting;
    } finally {
      if (before === undefined) delete page.document; else page.document = before;
    }
  });
}

test("to steder i samme fane deler ét kald, også når svaret er langsomt", async () => {
  const b = browser();
  const tab = b.tab({ lockWaitMs: 5 });
  let calls = 0;
  const load = async () => { calls += 1; await new Promise((r) => setTimeout(r, 40)); return ok(calls); };
  const now = { ...share, notBefore: b.clock.now };
  const answers = await Promise.all([tab.get("u1", now, load), tab.get("u1", now, load)]);
  assert.equal(calls, 1);
  assert.deepEqual(answers.map((a) => a.data), [1, 1]);
});

test("samme fane: et kald, der startede før handlingen, bruges ikke bagefter", async () => {
  const b = browser();
  const tab = b.tab({ lockWaitMs: 5 });
  void tab.get("u1", share, () => new Promise(() => {}));
  await new Promise((r) => setTimeout(r, 1));
  b.clock.now += 10;
  assert.equal((await tab.get("u1", { ...share, notBefore: b.clock.now }, async () => ok("efter"))).data, "efter");
});

test("samme fane: et kald, der venter på en anden fane, henter friskt til den, der kom til sidst", async () => {
  const b = browser();
  let answer: (r: ApiFetchResult) => void = () => {};
  void b.tab().get("u1", share, () => new Promise((r) => { answer = r; }));
  await new Promise((r) => setTimeout(r, 1));
  const tab = b.tab({ lockWaitMs: 1000 });
  void tab.get("u1", share, async () => ok("efter"));
  b.clock.now += 10;
  const second = tab.get("u1", { ...share, notBefore: b.clock.now }, async () => ok("efter"));
  answer(ok("før"));
  assert.equal((await second).data, "efter");
});

test("samme fane: efter kontoskift eller drop bruges et kald undervejs ikke igen", async () => {
  for (const forget of ["clear", "drop"] as const) {
    const b = browser();
    const tab = b.tab({ lockWaitMs: 5 });
    void tab.get("u1", share, () => new Promise(() => {}));
    await new Promise((r) => setTimeout(r, 1));
    if (forget === "clear") tab.clear(); else tab.drop("u1", "inbox");
    assert.equal((await tab.get("u1", share, async () => ok("nyt"))).data, "nyt");
  }
});

test("samme fane: hænger det første kald, henter det andet sted selv efter grænsen", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const settle = () => new Promise((r) => setImmediate(r));
  const b = browser();
  const tab = b.tab({ lockWaitMs: 10, ownWaitMs: 3000 });
  void tab.get("u1", share, () => new Promise(() => {}));
  await settle();
  let calls = 0;
  const load = async () => { calls += 1; return ok("selv"); };
  const waiting = [tab.get("u1", share, load), tab.get("u1", share, load)];
  t.mock.timers.tick(2999);
  await settle();
  assert.equal(calls, 0);
  t.mock.timers.tick(1);
  await settle();
  t.mock.timers.tick(10); // låsen holdes stadig af det kald, der hænger
  await settle();
  assert.equal(calls, 1);
  assert.deepEqual((await Promise.all(waiting)).map((a) => a.data), ["selv", "selv"]);
});

test("samme fane: fejler det første kald, får begge fejlen, og næste kald henter på ny", async () => {
  const b = browser();
  const tab = b.tab();
  let calls = 0;
  const denied = async () => { calls += 1; return { ok: false, status: 503, data: null }; };
  const answers = await Promise.all([tab.get("u1", share, denied), tab.get("u1", share, denied)]);
  assert.deepEqual(answers.map((a) => a.status), [503, 503]);
  assert.equal(calls, 1);
  const thrown = async () => { calls += 1; throw new Error("net"); };
  const failed = await Promise.allSettled([tab.get("u1", share, thrown), tab.get("u1", share, thrown)]);
  assert.deepEqual(failed.map((f) => f.status), ["rejected", "rejected"]);
  assert.equal(calls, 2);
  assert.equal((await tab.get("u1", share, async () => ok("nyt"))).data, "nyt");
});

test("et ældre svar, der kommer sent, erstatter ikke et nyere", async () => {
  const b = browser();
  let late: (r: ApiFetchResult) => void = () => {};
  const slow = b.tab().get("u1", share, () => new Promise((r) => { late = r; }));
  await new Promise((r) => setTimeout(r, 1));
  b.clock.now += 10;
  await b.tab({ lockWaitMs: 5 }).get("u1", { ...share, notBefore: b.clock.now }, async () => ok("efter handlingen"));
  late(ok("før handlingen"));
  await slow;
  assert.equal((await b.tab().get("u1", share, async () => ok("nyt kald"))).data, "efter handlingen");
});

test("et svar, der ikke er brugbart, deles ikke", async () => {
  const b = browser();
  const picky = { ...share, usable: (data: unknown) => data !== "fejl" };
  await b.tab().get("u1", picky, async () => ok("fejl"));
  assert.equal((await b.tab().get("u1", picky, async () => ok("svar"))).data, "svar");
});

test("uden låse eller lager hentes der som før", async () => {
  const b = browser();
  let calls = 0;
  const load = async () => { calls += 1; return ok(calls); };
  await b.tab({ locks: () => null }).get("u1", share, load);
  await b.tab({ storage: () => null }).get("u1", share, load);
  assert.equal(calls, 2);
  assert.equal(b.data.size, 0);
});

test("fuldt lager: spilleren får stadig svaret", async () => {
  const b = browser();
  const full = { ...b.storage, length: 0, setItem: () => { throw new Error("QuotaExceededError"); } };
  assert.equal((await b.tab({ storage: () => full }).get("u1", share, async () => ok("svar"))).data, "svar");
});

test("kontoskift glemmer alt, også et svar undervejs", async () => {
  const b = browser();
  const tab = b.tab();
  b.data.set("andet", "bliver");
  await tab.get("u1", share, async () => ok("svar"));
  let answer: (r: ApiFetchResult) => void = () => {};
  const pending = tab.get("u1", { ...share, name: "andet-svar" }, () => new Promise((r) => { answer = r; }));
  await new Promise((r) => setTimeout(r, 1));
  tab.clear();
  answer(ok("for sent"));
  await pending;
  assert.deepEqual([...b.data.keys()], ["andet"]);
});

test("drop glemmer kun det ene svar", async () => {
  const b = browser();
  const tab = b.tab();
  await tab.get("u1", share, async () => ok(1));
  await tab.get("u1", { ...share, name: "andet" }, async () => ok(2));
  tab.drop("u1", "inbox");
  assert.equal(b.data.size, 1);
});

test("spillerens id læses fra login, og ukendt login deler ikke", () => {
  const token = `x.${btoa(JSON.stringify({ sub: "u1" }))}.y`;
  assert.equal(viewerIdFromHeaders({ Authorization: `Bearer ${token}` }), "u1");
  assert.equal(viewerIdFromHeaders({ Authorization: "Bearer noget" }), null);
  assert.equal(viewerIdFromHeaders({}), null);
});

function doc(hidden: boolean) {
  const listeners = new Set<() => void>();
  return {
    hidden,
    addEventListener: (_: string, l: () => void) => { listeners.add(l); },
    removeEventListener: (_: string, l: () => void) => { listeners.delete(l); },
    show() { this.hidden = false; for (const l of [...listeners]) l(); },
    hide() { this.hidden = true; for (const l of [...listeners]) l(); },
    listeners,
  };
}

test("en skjult fane venter og kører én gang, når den vises", () => {
  const d = doc(true);
  let runs = 0;
  const work = coalesceUntilVisible(() => { runs += 1; }, d);
  work.call(); work.call(); work.call();
  assert.equal(runs, 0);
  d.show();
  assert.equal(runs, 1);
  d.hide(); d.show();
  assert.equal(runs, 1);
  work.call();
  assert.equal(runs, 2);
});

test("en annulleret venten kører aldrig", () => {
  const d = doc(true);
  let runs = 0;
  whenTabVisible(() => { runs += 1; }, d)();
  d.show();
  assert.equal(runs, 0);
  assert.equal(d.listeners.size, 0);
});
