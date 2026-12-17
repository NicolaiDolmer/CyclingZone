// #9504: spørgsmålet før spilleren forlader siden med noget ugemt, uanset vejen.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { confirmLeave, forgetLeave, guardLeave, installLeaveGuard, passNextMove, type LeaveWindow, type MayMove } from "./leaveGuard.ts";

const HOME = "/planning/workbench";

/** En lille browser: historikken med routerens `idx`, og lyttere i den rækkefølge, de er sat op (som Chrome). */
function browser(answer: boolean, { lostReturn = false, mayMove = undefined as MayMove | undefined } = {}) {
  const pages = ["/dashboard", HOME];
  let at = 1;
  const listeners: Array<(e: Event) => void> = [];
  const log = { asked: 0, routed: [] as string[] };
  const win = {
    location: { get pathname() { return pages[at].split("?")[0]; }, get search() { return pages[at].slice(pages[at].split("?")[0].length); }, get href() { return `https://x.test${pages[at]}`; } },
    history: { get state() { return { idx: at }; }, go: (delta: number) => { if (!lostReturn) pop(delta); } },
    addEventListener: (_t: string, handler: (e: Event) => void, capture: boolean) => { assert.equal(capture, true); listeners.push(handler); },
  } as unknown as LeaveWindow;
  function pop(delta: number) {
    at += delta;
    let stopped = false;
    const event = { stopImmediatePropagation: () => { stopped = true; } } as unknown as Event;
    for (const listener of listeners) if (!stopped) listener(event);
  }
  const navigator = { push: (to: unknown) => { pages.splice(++at, pages.length, typeof to === "string" ? to : `${(to as { pathname: string }).pathname}`); log.routed.push(pages[at]); } };
  const original = navigator.push;
  installLeaveGuard(win);
  listeners.push(() => log.routed.push(pages[at])); // routerens egen
  const stop = guardLeave(navigator, win, () => { log.asked += 1; return answer; }, mayMove);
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

test("et nyt trin på samme side: siden afgør det ud fra adressen, både ved link, tilbage og frem, og et nej bliver", () => {
  const seen: string[] = [];
  let allow = true;
  const b = browser(false, { mayMove: (search) => { seen.push(search); return allow; } });
  b.navigator.push(`${HOME}?day=4`);
  allow = false;
  b.navigator.push(`${HOME}?day=5`);
  b.pop(-1);
  assert.equal(b.here(), `${HOME}?day=4`, "nej bliver på trinnet");
  allow = true;
  b.pop(-1);
  b.pop(+1);
  assert.deepEqual(seen, ["?day=4", "?day=5", "", "", "?day=4"], "ét spørgsmål pr. trin, og ingen for vagtens eget skridt");
  assert.equal(b.log.asked, 0, "siden forlades ikke");
});

test("vagtens lytter sættes op, før routeren tegnes", () => {
  const main = readFileSync(new URL("../main.jsx", import.meta.url), "utf8");
  const at = main.indexOf("\ninstallLeaveGuard(window);");
  assert.ok(at > 0 && at < main.indexOf("<BrowserRouter>"));
});

test("når siden lukkes, er routeren som før", () => {
  const b = browser(false);
  b.stop();
  assert.equal(b.navigator.push, b.original);
  b.pop(-1);
  assert.deepEqual(b.log, { asked: 0, routed: ["/dashboard"] });
});

/** Historik, hvor nogle trin mangler routerens `idx` (lagt uden om routeren), og en router med `replace`. */
function plainBrowser(answers: boolean[], { mayMove }: { mayMove?: MayMove } = {}) {
  const entries: Array<{ url: string; idx?: number }> = [{ url: "/dashboard", idx: 0 }, { url: HOME, idx: 1 }];
  let at = 1;
  const listeners: Array<(e: Event) => void> = [];
  const log = { asked: 0, routed: [] as string[] };
  const win = {
    location: { get pathname() { return entries[at].url.split("?")[0]; }, get search() { const u = entries[at].url; return u.slice(u.split("?")[0].length); }, get href() { return `https://x.test${entries[at].url}`; } },
    history: {
      get state() { return entries[at].idx == null ? null : { idx: entries[at].idx }; },
      go: (delta: number) => pop(delta),
      pushState: (_d: unknown, _u: string, url: string) => { entries.splice(++at, entries.length, { url: new URL(url).pathname + new URL(url).search }); },
    },
    addEventListener: (_t: string, handler: (e: Event) => void) => { listeners.push(handler); },
  } as unknown as LeaveWindow;
  function pop(delta: number) {
    at += delta;
    let stopped = false;
    const event = { stopImmediatePropagation: () => { stopped = true; } } as unknown as Event;
    for (const listener of listeners) if (!stopped) listener(event);
  }
  const navigator = {
    push: (to: unknown) => { entries.splice(++at, entries.length, { url: String(to), idx: (entries[at - 1].idx ?? 0) + 1 }); log.routed.push(String(to)); },
    replace: (to: unknown) => { entries[at] = { url: String(to), idx: entries[at].idx }; log.routed.push(String(to)); },
  };
  installLeaveGuard(win);
  listeners.push(() => log.routed.push(entries[at].url));
  const stop = guardLeave(navigator, win, () => { log.asked += 1; return answers.shift() ?? false; }, mayMove);
  return { navigator, stop, log, pop, here: () => entries[at].url, add: (url: string) => entries.push({ url }) };
}

test("replace spørger som push: et nej lader adressen stå", () => {
  const b = plainBrowser([false]);
  b.navigator.replace("/races/r1");
  assert.equal(b.log.asked, 1);
  assert.deepEqual(b.log.routed, []);
  assert.equal(b.here(), HOME);
  b.stop();
});

test("replace på samme side spørger siden selv (mayMove)", () => {
  const moves: string[] = [];
  const b = plainBrowser([], { mayMove: (search) => { moves.push(search); return false; } });
  b.navigator.replace(`${HOME}?mode=season`);
  assert.deepEqual(moves, ["?mode=season"]);
  assert.equal(b.here(), HOME);
  b.stop();
});

test("har siden selv spurgt (passNextMove), spørges der ikke igen ved det skift, den laver", async () => {
  const b = plainBrowser([], { mayMove: () => { throw new Error("spurgt to gange"); } });
  passNextMove();
  b.navigator.replace(`${HOME}?mode=season`);
  assert.equal(b.here(), `${HOME}?mode=season`);
  await Promise.resolve();
  const moves: string[] = [];
  const c = plainBrowser([], { mayMove: (search) => { moves.push(search); return true; } });
  passNextMove();
  await Promise.resolve(); // et ja gælder kun det skift, der følger med det samme
  c.navigator.replace(`${HOME}?mode=month`);
  assert.deepEqual(moves, ["?mode=month"]);
  b.stop();
  c.stop();
});

test("et tilbage til et trin uden routerens idx spørger også, og et nej sætter siden igen", () => {
  const b = plainBrowser([false]);
  // Siden står på et trin lagt uden om routeren; tilbage går til routerens trin før det.
  b.pop(-1); // til /dashboard (idx 0), spørger
  assert.equal(b.log.asked, 1);
  assert.equal(b.here(), HOME, "go() tilbage til siden");
  b.add("/elsewhere"); // et trin uden idx efter siden
  b.pop(+1);
  assert.equal(b.log.asked, 2, "trinnet uden idx spørger også");
  assert.equal(b.here(), HOME, "adressen er sat igen");
  assert.deepEqual(b.log.routed, [], "routeren hørte aldrig skiftet");
  b.stop();
});
