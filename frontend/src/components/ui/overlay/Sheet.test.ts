// #8737 · Panelet nedefra: hvornår lukker et slip, hvornår er et stryg vandret, og de regler
// i koden, der holder rul inde i panelet adskilt fra at trække panelet ned.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { transformSync } from "rolldown/utils";

const loader = registerHooks({
  load(url, context, nextLoad) {
    if (!url.startsWith("file:") || !/\.[jt]sx$/.test(url)) return nextLoad(url, context);
    const source = readFileSync(new URL(url), "utf8");
    return { format: "module", shortCircuit: true, source: transformSync(new URL(url).pathname, source, { lang: "tsx", jsx: { runtime: "automatic" } }).code };
  },
});
const { holdInPlace, releaseCloses, swipeSide } = await import("./Sheet.tsx");
loader.deregister();

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const SHEET = read("./Sheet.tsx");
const PANEL = 600;

test("et kort, roligt træk falder på plads", () => {
  assert.equal(releaseCloses(120, 0.13, PANEL), false);
  assert.equal(releaseCloses(199, 0.1, PANEL), false);
});

test("et træk på en tredjedel af panelet lukker, uanset hvor langsomt", () => {
  assert.equal(releaseCloses(200, 0, PANEL), true);
  assert.equal(releaseCloses(120, 0, 300), true, "et lavt panel kræver et kortere træk");
});

test("et hurtigt svirp lukker, men et tryk, der rykker sig, gør ikke", () => {
  assert.equal(releaseCloses(90, 0.75, PANEL), true);
  assert.equal(releaseCloses(40, 2, PANEL), false);
  assert.equal(releaseCloses(30, 0, 60), false, "også på et meget lavt panel");
});

test("et træk opad lukker aldrig", () => {
  assert.equal(releaseCloses(-300, -6, PANEL), false);
  assert.equal(releaseCloses(0, 0, PANEL), false);
});

test("er fingeren på vej op igen, lukker slippet ikke, heller ikke langt nede", () => {
  assert.equal(releaseCloses(300, -0.75, PANEL), false);
});

// En rulleflade uden browser: 800 er panelets plads, 0 er helt væk. Uret flyttes i hånden.
function fakePanel(t: { mock: { method: (o: object, n: string, f: () => unknown) => unknown } }) {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const frames: (() => void)[] = [];
  const win = { requestAnimationFrame: (f: () => void) => frames.push(f), cancelAnimationFrame: () => { frames.length = 0; }, matchMedia: () => ({ matches: false }) };
  Object.assign(globalThis, { window: win });
  const overlay = Object.assign(new EventTarget(), { hasAttribute: () => false });
  const scroller = Object.assign(new EventTarget(), { scrollTop: 800, scrollHeight: 1600, clientHeight: 800, style: { scrollSnapType: "" } as Record<string, string>, scrollTo({ top }: { top: number }) { this.scrollTop = top; } });
  const mover = holdInPlace(overlay as unknown as HTMLElement, scroller as unknown as HTMLElement);
  const run = (ms: number) => { now += ms; for (const f of frames.splice(0)) f(); };
  const scrollTo = (top: number) => { scroller.scrollTop = top; scroller.dispatchEvent(new Event("scroll")); };
  const finger = (down: boolean) => overlay.dispatchEvent(Object.assign(new Event(down ? "touchstart" : "touchend"), { touches: down ? [{}] : [] }));
  return { mover, scroller, run, scrollTo, finger };
}

test("rul uden en finger på panelet (scrollIntoView, piletaster) sætter det straks på plads", (t) => {
  const { scroller, scrollTo } = fakePanel(t);
  scrollTo(300);
  assert.equal(scroller.scrollTop, 800);
});

test("en finger kan flytte panelet, og et afvist slip glider på plads og holder igen", (t) => {
  const { mover, scroller, run, scrollTo, finger } = fakePanel(t);
  run(2000);
  finger(true);
  scrollTo(700);
  assert.equal(scroller.scrollTop, 700);
  finger(false);
  mover.slide("rest");
  run(300);
  assert.equal(scroller.scrollTop, 800);
  scrollTo(300);
  assert.equal(scroller.scrollTop, 800);
});

test("glider panelet væk, kan browserens egen bevægelse ikke trække det tilbage", (t) => {
  const { mover, scroller, run, scrollTo, finger } = fakePanel(t);
  run(2000);
  finger(true);
  scrollTo(500);
  finger(false);
  mover.slide("away");
  run(100);
  scrollTo(800);
  run(200);
  assert.equal(scroller.scrollTop, 0);
});

test("farten er slippets, ikke hele trækkets: ned og hurtigt op igen er negativ, en pause er nul", (t) => {
  const { mover, run, scrollTo, finger } = fakePanel(t);
  run(2000);
  finger(true);
  assert.equal(mover.speed(), null, "intet flyttet endnu");
  for (const [ms, top] of [[40, 725], [50, 650], [30, 670], [50, 710]]) { run(ms); scrollTo(top); }
  assert.ok((mover.speed() ?? 0) < -0.2);
  run(400);
  assert.equal(mover.speed(), 0);
});

test("vandret stryg: næste mod venstre, forrige mod højre, lodret er hverken eller", () => {
  const from = { x: 200, y: 100 };
  assert.equal(swipeSide(from, { x: 90, y: 110 }), "next");
  assert.equal(swipeSide(from, { x: 310, y: 90 }), "prev");
  assert.equal(swipeSide(from, { x: 150, y: 100 }), null, "for kort");
  assert.equal(swipeSide(from, { x: 290, y: 260 }), null, "mest lodret");
});

test("kroppen beholder rulningen, og bundlinjen kan ikke trækkes lodret", () => {
  assert.match(SHEET, /overflow-y-auto overscroll-contain/);
  assert.match(SHEET, /any-pointer-coarse:after:top-full/, "uden den ekstra pixel flytter et træk i kort indhold hele panelet");
  assert.match(SHEET, /<header className=\{`shrink-0 touch-pan-y /);
  assert.match(SHEET, /\{footer && \(\s*<div className="shrink-0 touch-pan-x /);
});

test("React Aria har stadig de kroge, panelet bygger på", () => {
  // Interne navne i react-aria-components: skifter de ved en opgradering, skal Sheet.tsx rettes.
  const entry = createRequire(import.meta.url).resolve("react-aria-components");
  const root = entry.slice(0, entry.lastIndexOf("react-aria-components") + "react-aria-components".length);
  const source = readFileSync(`${root}/dist/private/Sheet.mjs`, "utf8");
  for (const hook of ["data-sheet-scroll", "data-sheet-content", "--sheet-scroll-padding-y", "scrollend"]) {
    assert.ok(source.includes(hook), hook);
  }
});

test("PhoneSheet og RaceSheet vælger den fælles del bag phone_nav_9465, og ellers dagens ark", () => {
  for (const [path, name] of [["../../tactics/mobile/PhoneSheet.tsx", "PhoneSheet"], ["../../planning/RaceSheet.tsx", "RaceSheet"]]) {
    const source = read(path);
    assert.ok(source.includes(`return usePhoneNavAtOpen() ? <${name}FollowingFinger {...props} /> : <${name}Fixed {...props} />;`), path);
    const following = source.slice(source.indexOf(`function ${name}FollowingFinger`));
    assert.match(following, /<BottomSheet/, path);
    assert.doesNotMatch(following, /useModalA11y|onTouchStart|<Portal/, path);
  }
});
