import { test } from "node:test";
import assert from "node:assert/strict";
import { listenForPageIntent, mayPrefetch, pageIntent, type PageIntent } from "./pageIntent.ts";
import { changesSelection } from "./selectionChanged.ts";

const ORIGIN = "https://spil.test";

test("kun Træning og holdets udtagelse hentes på forhånd", () => {
  assert.deepEqual(pageIntent("/training?tab=report", ORIGIN), { page: "training" });
  assert.deepEqual(pageIntent("/races/r1#selection", ORIGIN), { page: "selection", raceId: "r1" });
  assert.deepEqual(pageIntent("/races/r1?tab=team", ORIGIN), { page: "selection", raceId: "r1" });
  for (const href of ["/races/r1", "/races/r1?tab=results", "/dashboard", "https://andet.test/training", null, "#x"]) {
    assert.equal(pageIntent(href, ORIGIN), null, String(href));
  }
});

test("databesparelse og langsom forbindelse henter intet på forhånd", () => {
  assert.equal(mayPrefetch(undefined), true);
  assert.equal(mayPrefetch({ effectiveType: "4g" }), true);
  assert.equal(mayPrefetch({ saveData: true, effectiveType: "4g" }), false);
  for (const effectiveType of ["slow-2g", "2g", "3g"]) assert.equal(mayPrefetch({ effectiveType }), false);
});

test("musen skal hvile på linket; et tryk tæller med det samme", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const handlers: Record<string, (event: unknown) => void> = {};
  const doc = {
    location: { origin: ORIGIN, pathname: "/dashboard" },
    addEventListener: (name: string, handler: (event: unknown) => void) => { handlers[name] = handler; },
    removeEventListener: (name: string) => { delete handlers[name]; },
  };
  const seen: PageIntent[] = [];
  const stop = listenForPageIntent(doc as unknown as Document, (intent) => seen.push(intent), () => undefined);
  const link = (href: string) => ({ closest: () => ({ getAttribute: (name: string) => (name === "href" ? href : null) }) });
  const none = { closest: () => null };
  handlers.pointerover?.({ pointerType: "mouse", target: link("/training") });
  t.mock.timers.tick(40);
  handlers.pointerover?.({ pointerType: "mouse", target: none });
  t.mock.timers.tick(500);
  assert.equal(seen.length, 0, "musen gik bare forbi");
  handlers.pointerover?.({ pointerType: "mouse", target: link("/training") });
  t.mock.timers.tick(80);
  assert.equal(seen.length, 1);
  handlers.pointerover?.({ pointerType: "touch", target: link("/training") });
  t.mock.timers.tick(500);
  assert.equal(seen.length, 1);
  handlers.pointerdown?.({ pointerType: "touch", target: link("/races/r1#selection") });
  assert.equal(seen.length, 2);
  stop();
  assert.deepEqual(Object.keys(handlers), []);
});

test("hvert gem, der ændrer en udtagelse, meldes; læsninger og forslag gør ikke", () => {
  const api = "https://api.test/api/races";
  for (const [method, path] of [["PUT", "/r1/selection"], ["POST", "/r1/selection/auto"], ["PUT", "/selection/bulk"], ["POST", "/withdrawals/bulk"], ["POST", "/r1/withdrawal"], ["DELETE", "/r1/withdrawal"], ["POST", "/distribution/regenerate?day=3&mode=all"]] as const) {
    assert.equal(changesSelection(api + path, method), true, path);
  }
  assert.equal(changesSelection(`${api}/r1/selection`, undefined), false);
  assert.equal(changesSelection(`${api}/selection/auto/propose`, "POST"), false);
  assert.equal(changesSelection(`${api}/r1/tactics`, "PUT"), false);
});
