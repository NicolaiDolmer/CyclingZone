// Gengivelsestælleren (#9089) som eget modul, så den kan prøves mod kendte
// renderantal (renderCounter.test.ts) og bruges af render-count.spec.ts.
//
// Hvad tallet er: KOMPONENTARBEJDE REGISTRERET VED COMMIT, ikke antal kald af
// render-funktionen. En stub af React DevTools' globale hook (som også
// prod-buildet kalder) får hver commit, og en komponent tæller én gang pr.
// commit, hvis React satte PerformedWork-flaget på dens fiber. Kun de fibre,
// React arbejdede på i commit'en, besøges (et urørt undertræ genbruger
// forældrens gamle child-fiber). Kalder React render to gange i samme commit
// (fx en state-opdatering under render eller en afbrudt og genstartet
// gengivelse), tæller det stadig som én (kontrol 18/12).
//
// Funktionen sendes til browseren med page.addInitScript og må derfor ikke
// bruge noget uden for sin egen krop.

// Den del af Reacts interne fiber, tælleren læser (ingen offentlig type).
type Fiber = { tag: number; flags: number; type: unknown; child: Fiber | null; sibling: Fiber | null; alternate: Fiber | null };
type Named = { displayName?: string; name?: string; render?: unknown; type?: unknown };
export type Stats = { commits: number; commitWork: number; byName: Record<string, number> };

export function installRenderCounter() {
  // Function, Class, ForwardRef og SimpleMemo. MemoComponent (tag 14) tælles
  // IKKE: React sætter PerformedWork på memo-skallen uden at kalde nogen
  // render-funktion, og den indpakkede komponent har sin egen fiber (tag 0),
  // som tælles. Kontrol 18/12, se renderCounter.test.ts.
  const COMPONENT_TAGS = new Set([0, 1, 11, 15]);
  const PERFORMED_WORK = 1;
  const stats: Stats = { commits: 0, commitWork: 0, byName: {} };
  const w = window as unknown as Record<string, unknown>;
  const nameOf = (fiber: Fiber): string => {
    let type = fiber.type as Named | null;
    if (type && typeof type === "object") type = (type.render || type.type || type) as Named;
    if (type && typeof type === "object" && type.render) type = type.render as Named;
    return (type && (type.displayName || type.name)) || "anonymous";
  };
  const visit = (fiber: Fiber): void => {
    if (COMPONENT_TAGS.has(fiber.tag) && (fiber.flags & PERFORMED_WORK) === PERFORMED_WORK) {
      stats.commitWork += 1;
      const name = nameOf(fiber);
      stats.byName[name] = (stats.byName[name] || 0) + 1;
    }
    // Urørt undertræ: forælderen beholdt sin gamle child-fiber.
    if (fiber.alternate && fiber.child === fiber.alternate.child) return;
    for (let child = fiber.child; child; child = child.sibling) visit(child);
  };
  w.__czRenders = {
    stats,
    reset() {
      stats.commits = 0;
      stats.commitWork = 0;
      stats.byName = {};
    },
  };
  w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject(this: { renderers: Map<number, unknown> }, renderer: unknown) {
      const id = this.renderers.size + 1;
      this.renderers.set(id, renderer);
      return id;
    },
    onCommitFiberRoot(_id: number, root: { current: Fiber }) {
      stats.commits += 1;
      const current = root.current;
      if (current.alternate && current.child === current.alternate.child) return;
      for (let child = current.child; child; child = child.sibling) visit(child);
    },
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
  };
}
