// Kontrol af tælleren for komponentarbejde mod kendte renderantal (#9089, kontrol 18/12).
// Her kalder hver komponent render én gang pr. commit, så komponentarbejde pr.
// commit og antal kald er det samme. Det er de ikke altid (se renderCounter.ts).
//
// Komponenterne tæller selv, hvor mange gange deres render-funktion kaldes, og
// tælleren skal give præcis samme tal. Prøven bruger Reacts prod-build (som
// målingen), en DOM fra jsdom og flushSync, så hver opdatering er én commit.
// MemoComponent-skallen (memo med egen sammenligning) må ikke tælle med.
import { test } from "node:test";
import assert from "node:assert/strict";
import process from "node:process";
import { JSDOM } from "jsdom";
import { installRenderCounter, type Stats } from "./renderCounter.ts";

test("tælleren giver samme antal som komponenternes egne kald", async () => {
  const dom = new JSDOM("<!doctype html><div id=root></div>");
  const g = globalThis as unknown as Record<string, unknown>;
  g.window = globalThis;
  g.document = dom.window.document;
  g.HTMLElement = dom.window.HTMLElement;
  g.HTMLIFrameElement = dom.window.HTMLIFrameElement;
  process.env.NODE_ENV = "production";
  installRenderCounter();

  const { createElement: h, memo, forwardRef, useState, Component } = await import("react");
  const { flushSync } = await import("react-dom");
  const { createRoot } = await import("react-dom/client");

  const calls: Record<string, number> = {};
  const seen = (name: string) => {
    calls[name] = (calls[name] || 0) + 1;
  };
  function Plain() {
    seen("Plain");
    return h("span", null, "p");
  }
  function Inner({ v }: { v: number }) {
    seen("Inner");
    return h("b", null, v);
  }
  // Egen sammenligning: React laver en MemoComponent-skal (tag 14) om Inner (tag 0).
  const MemoInner = memo(Inner, (a, b) => a.v === b.v);
  function Simple({ v }: { v: number }) {
    seen("Simple");
    return h("i", null, v);
  }
  const MemoSimple = memo(Simple); // SimpleMemoComponent (tag 15)
  const Forward = forwardRef<HTMLElement, { n: number }>(function Forward({ n }, ref) {
    seen("Forward");
    return h("em", { ref }, n);
  });
  class Klass extends Component<{ n: number }> {
    render() {
      seen("Klass");
      return h("u", null, this.props.n);
    }
  }
  let setState: (s: { n: number; v: number }) => void = () => {};
  function Parent() {
    const [state, set] = useState({ n: 0, v: 0 });
    setState = set;
    seen("Parent");
    return h("div", null, h(Plain), h(MemoInner, { v: state.v }), h(MemoSimple, { v: state.v }), h(Forward, { n: state.n }), h(Klass, { n: state.n }));
  }

  const counter = (window as unknown as { __czRenders: { stats: Stats; reset: () => void } }).__czRenders;
  const root = createRoot(dom.window.document.getElementById("root") as unknown as Element);
  const step = (fn: () => void) => {
    for (const key of Object.keys(calls)) delete calls[key];
    counter.reset();
    flushSync(fn);
    return { counted: { ...counter.stats.byName }, actual: { ...calls }, commitWork: counter.stats.commitWork };
  };

  const mount = step(() => root.render(h(Parent)));
  assert.deepEqual(mount.counted, mount.actual);
  assert.deepEqual(mount.actual, { Parent: 1, Plain: 1, Inner: 1, Simple: 1, Forward: 1, Klass: 1 });

  // Samme v: begge memo-komponenter springes over, og skallen må ikke tælle.
  const same = step(() => setState({ n: 1, v: 0 }));
  assert.deepEqual(same.counted, same.actual);
  assert.deepEqual(same.actual, { Parent: 1, Plain: 1, Forward: 1, Klass: 1 });
  assert.equal(same.commitWork, 4);

  // Nyt v: memo-komponenterne kører igen, én gang hver.
  const changed = step(() => setState({ n: 1, v: 1 }));
  assert.deepEqual(changed.counted, changed.actual);
  assert.equal(changed.commitWork, 6);

  flushSync(() => root.unmount());
});
