import test from "node:test";
import assert from "node:assert/strict";
import { holdInputDuringReload, RELOAD_LOCK_MS } from "./reloadLock.ts";
import { installReleaseWatchHandlers } from "./releaseWatch.js";
// @ts-expect-error jsdom har ingen typer installeret; kun testen bruger det.
import { JSDOM } from "jsdom";

type Listener = Parameters<NonNullable<NonNullable<Parameters<typeof holdInputDuringReload>[0]>["addEventListener"]>>[1];

function fakeWindow() {
  const root = { inert: false };
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const listeners = new Map<string, Set<Listener>>();
  const field = { isConnected: true, focused: 0, focus() { this.focused += 1; } };
  return {
    root, timers, listeners, field,
    fire: (type: string, event: Parameters<Listener>[0] = {}) => [...(listeners.get(type) ?? [])].forEach((fn) => fn(event)),
    win: {
      document: { documentElement: root, activeElement: field as unknown, body: {} } as { documentElement: { inert: boolean }; activeElement: object; body: object },
      setTimeout: (fn: () => void, ms: number) => timers.push({ fn, ms }),
      addEventListener: (type: string, fn: Listener) => { listeners.set(type, (listeners.get(type) ?? new Set()).add(fn)); },
      removeEventListener: (type: string, fn: Listener) => { listeners.get(type)?.delete(fn); },
    },
  };
}

test("siden låses én gang og slippes selv efter kort tid, hvis den nye side aldrig kommer", () => {
  const { win, root, timers, field, listeners } = fakeWindow();
  holdInputDuringReload(win);
  holdInputDuringReload(win);
  assert.equal(root.inert, true);
  assert.deepEqual(timers.map((timer) => timer.ms), [RELOAD_LOCK_MS]);
  assert.ok(RELOAD_LOCK_MS <= 5000);
  win.document.activeElement = win.document.body; // Chrome har flyttet markøren.
  timers[0].fn();
  assert.equal(root.inert, false);
  assert.equal(field.focused, 1, "markøren er tilbage i feltet");
  assert.equal([...listeners.values()].reduce((sum, set) => sum + set.size, 0), 0, "intet hænger ved");
});

test("spørger browseren, om spilleren vil forlade siden, slippes låsen med det samme", () => {
  const { win, root, fire, timers, field } = fakeWindow();
  holdInputDuringReload(win);
  win.document.activeElement = win.document.body;
  fire("beforeunload", { defaultPrevented: false });
  assert.equal(root.inert, true, "ingen vagt: låsen bliver");
  fire("beforeunload", { defaultPrevented: true });
  assert.equal(root.inert, false);
  timers[0].fn();
  assert.equal(field.focused, 1, "slippes kun én gang");
});

test("kun en side fra browserens hukommelse slipper låsen, ikke en almindelig indlæsning", () => {
  const { win, root, fire } = fakeWindow();
  holdInputDuringReload(win);
  fire("pageshow", { persisted: false });
  assert.equal(root.inert, true);
  fire("pageshow", { persisted: true });
  assert.equal(root.inert, false);
});

test("taster stoppes, men browserens egne genveje virker stadig", () => {
  const { win, fire, timers } = fakeWindow();
  const press = (type: string, event: object) => {
    const log: string[] = [];
    fire(type, { ...event, preventDefault: () => { log.push("stoppet"); }, stopImmediatePropagation: () => { log.push("skjult"); } });
    return log.join("+");
  };
  holdInputDuringReload(win);
  assert.equal(press("keydown", { key: "Enter" }), "skjult+stoppet");
  assert.equal(press("beforeinput", {}), "skjult+stoppet");
  assert.equal(press("keydown", { key: "r", ctrlKey: true }), "skjult");
  assert.equal(press("keydown", { key: "F5" }), "skjult");
  timers[0].fn();
  assert.equal(press("keydown", { key: "Enter" }), "", "efter låsen virker alt som før");
});

test("låsen bruger ikke en ekstra genindlæsning: releaseWatch hører ikke, at markøren flyttes", () => {
  const { window: win } = new JSDOM('<input id="a"><input id="b">', { url: "https://cyclingzone.org/training", pretendToBeVisual: true });
  const doc = win.document;
  const saved: string[] = [];
  let checks = 0;
  const options = { target: win, doc, runCheck: () => { checks += 1; }, hasPending: () => true, timers: { set: () => 0, clear: () => {} } };
  installReleaseWatchHandlers(options as object as Parameters<typeof installReleaseWatchHandlers>[0]);
  const field = doc.getElementById("a");
  field.addEventListener("blur", () => saved.push("a"));
  let unlock = () => {};
  win.setTimeout = (fn: () => void) => { unlock = fn; return 0; };

  field.focus();
  holdInputDuringReload(win);
  field.blur(); // som Chrome selv gør, når siden bliver `inert`
  unlock();
  assert.equal(doc.activeElement, field, "markøren er tilbage");
  assert.deepEqual([checks, saved], [0, []]);

  doc.getElementById("b").focus();
  assert.deepEqual([checks, saved], [1, ["a"]], "bagefter virker begge som før");
});

test("skifter spilleren fane, mens siden er låst, hører siden det stadig", () => {
  const { win, fire } = fakeWindow();
  holdInputDuringReload(win);
  let hidden = 0;
  const stopImmediatePropagation = () => { hidden += 1; };
  fire("blur", { target: win, stopImmediatePropagation });
  assert.equal(hidden, 0);
  fire("blur", { target: {}, stopImmediatePropagation });
  assert.equal(hidden, 1);
});

test("siden kan låses igen ved en senere genindlæsning", () => {
  const { win, root, timers } = fakeWindow();
  holdInputDuringReload(win);
  timers[0].fn();
  holdInputDuringReload(win);
  timers[0].fn();
  assert.equal(root.inert, true, "den gamle timer slipper ikke den nye lås");
});

test("uden dokument sker der intet", () => {
  assert.doesNotThrow(() => holdInputDuringReload(undefined));
  assert.doesNotThrow(() => holdInputDuringReload({}));
});
