// #9504: spørgsmålet før spilleren forlader siden med noget ugemt, uanset vejen.
import test from "node:test";
import assert from "node:assert/strict";
import { confirmLeave, forgetLeave, guardLeave, type LeaveWindow } from "./leaveGuard.ts";

const HOME = "/planning/workbench";

/** En lille browser: historikken med routerens `idx`, og to lyttere (vagtens først, så routerens). */
function browser(answer: boolean, { lostReturn = false } = {}) {
  const pages = ["/dashboard", HOME];
  let at = 1;
  const guards: Array<(e: Event) => void> = [];
  const log = { asked: 0, routed: [] as string[] };
  const win = {
    location: { get pathname() { return pages[at].split("?")[0]; }, get href() { return `https://x.test${pages[at]}`; } },
    history: { get state() { return { idx: at }; }, go: (delta: number) => { if (!lostReturn) pop(delta); } },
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

test("kommer vagtens eget skridt aldrig tilbage, spørger næste tryk på tilbage stadig", () => {
  const b = browser(false, { lostReturn: true });
  b.navigator.push(`${HOME}?mode=season`);
  b.navigator.push(`${HOME}?mode=month`);
  b.pop(-3); // til /dashboard; nej, men browseren flytter ikke tilbage
  assert.equal(b.log.asked, 1);
  b.pop(+1); // et rigtigt tryk: siden selv, en anden visning. Routeren skal høre det.
  assert.deepEqual(b.log.routed.slice(2), [HOME], "trykket blev ikke slugt");
  b.pop(-1);
  assert.equal(b.log.asked, 2);
});

test("Log ud: et nej kendes, før der logges ud, og et ja spørger ikke igen ved navigationen", () => {
  const no = browser(false);
  assert.equal(confirmLeave(), false);
  no.stop();
  const yes = browser(true);
  assert.equal(confirmLeave(), true);
  yes.navigator.push("/login");
  assert.deepEqual(yes.log, { asked: 1, routed: ["/login"] });
  yes.stop();
  assert.equal(confirmLeave(), true, "uden en side med vagt er der intet at spørge om");
  assert.equal(yes.log.asked, 1);
});

test("Log ud fejler: ja'et glemmes, så siden spørger igen, næste gang spilleren forlader den", () => {
  const b = browser(true);
  assert.equal(confirmLeave(), true);
  forgetLeave();
  b.navigator.push("/dashboard");
  assert.equal(b.log.asked, 2);
  b.stop();
  forgetLeave(); // uden en side med vagt er der intet at glemme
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
