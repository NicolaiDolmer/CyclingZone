// #9504: spørgsmålet før spilleren forlader siden med noget ugemt, uanset vejen.
import test from "node:test";
import assert from "node:assert/strict";
import { guardLeave, type LeaveWindow } from "./leaveGuard.ts";

const HOME = "/planning/workbench";

/** En lille browser: historikken med routerens `idx`, og to lyttere (vagtens først, så routerens). */
function browser(answer: boolean) {
  const pages = ["/dashboard", HOME];
  let at = 1;
  const guards: Array<(e: Event) => void> = [];
  const log = { asked: 0, routed: [] as string[] };
  const win = {
    location: { get pathname() { return pages[at].split("?")[0]; }, get href() { return `https://x.test${pages[at]}`; } },
    history: { get state() { return { idx: at }; }, go: (delta: number) => pop(delta) },
    addEventListener: (_t: string, handler: (e: Event) => void, capture: boolean) => { assert.equal(capture, true); guards.push(handler); },
    removeEventListener: (_t: string, handler: (e: Event) => void) => { guards.splice(guards.indexOf(handler), 1); },
  } as unknown as LeaveWindow;
  function pop(delta: number) {
    at += delta;
    let stopped = false;
    const event = { stopImmediatePropagation: () => { stopped = true; } } as unknown as Event;
    for (const guard of [...guards]) guard(event);
    if (!stopped) log.routed.push(pages[at]);
  }
  const navigator = { push: (to: unknown) => { pages.splice(++at, pages.length, typeof to === "string" ? to : `${(to as { pathname: string }).pathname}`); log.routed.push(pages[at]); } };
  const original = navigator.push;
  const stop = guardLeave(navigator, win, () => { log.asked += 1; return answer; });
  return { navigator, original, stop, log, pop, here: () => pages[at] };
}

test("et nej bliver på siden, både ved et link og ved browserens tilbage", () => {
  const b = browser(false);
  b.navigator.push("/planning?tab=strategy");
  b.navigator.push({ pathname: "/races/r1" });
  b.pop(-1);
  assert.equal(b.log.asked, 3);
  assert.deepEqual(b.log.routed, [], "routeren har aldrig forladt siden");
  assert.equal(b.here(), HOME);
  b.pop(-1);
  assert.equal(b.log.asked, 4, "næste tilbage spørger igen");
});

test("et ja går videre", () => {
  const b = browser(true);
  b.pop(-1);
  assert.deepEqual(b.log, { asked: 1, routed: ["/dashboard"] });
});

test("skift på samme side spørger ikke, og tilbage derfra til siden selv heller ikke", () => {
  const b = browser(false);
  b.navigator.push(`${HOME}?mode=season`);
  b.pop(-1);
  assert.equal(b.log.asked, 0);
  assert.equal(b.here(), HOME);
  b.pop(-1);
  assert.equal(b.log.asked, 1);
  assert.equal(b.here(), HOME);
});

test("når siden lukkes, er routeren som før", () => {
  const b = browser(false);
  b.stop();
  assert.equal(b.navigator.push, b.original);
  b.pop(-1);
  assert.deepEqual(b.log, { asked: 0, routed: ["/dashboard"] });
});
