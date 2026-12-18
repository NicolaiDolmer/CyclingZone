// #9085 · jsdom har ingen skærm: `window.matchMedia` findes ikke, og intet har
// en størrelse. Prøverne vælger selv skærmen med `setViewport`, og de
// media queries appen bruger (min/max-width, min-height) svarer efter den.
// Andre queries (fx prefers-reduced-motion) svarer "nej".

interface Viewport { width: number; height: number }

export const DESKTOP: Viewport = { width: 1280, height: 800 };
export const PHONE: Viewport = { width: 390, height: 844 };

let viewport: Viewport = DESKTOP;
const lists = new Set<{ query: string; listeners: Set<(event: MediaQueryListEvent) => void> }>();

function evaluate(query: string): boolean {
  return query.split(/\s+and\s+/).every((part) => {
    const m = part.trim().match(/^\((min|max)-(width|height):\s*(\d+)px\)$/);
    if (!m) return false;
    const actual = m[2] === "width" ? viewport.width : viewport.height;
    return m[1] === "min" ? actual >= Number(m[3]) : actual <= Number(m[3]);
  });
}

/** Sæt skærmens størrelse og giv besked til alle lyttere (som en rotation eller resize). */
export function setViewport(next: Viewport): void {
  viewport = next;
  for (const { query, listeners } of lists) {
    const event = { matches: evaluate(query), media: query } as MediaQueryListEvent;
    for (const fn of listeners) fn(event);
  }
}

/** Kaldes fra setup.ts før hver prøve: computer-skærm og ingen gamle lyttere. */
export function installMatchMedia(): void {
  viewport = DESKTOP;
  lists.clear();
  window.matchMedia = (query: string) => {
    const entry = { query, listeners: new Set<(event: MediaQueryListEvent) => void>() };
    lists.add(entry);
    return {
      media: query,
      get matches() { return evaluate(query); },
      onchange: null,
      addEventListener: (_type: string, fn: (event: MediaQueryListEvent) => void) => { entry.listeners.add(fn); },
      removeEventListener: (_type: string, fn: (event: MediaQueryListEvent) => void) => { entry.listeners.delete(fn); },
      addListener: (fn: (event: MediaQueryListEvent) => void) => { entry.listeners.add(fn); },
      removeListener: (fn: (event: MediaQueryListEvent) => void) => { entry.listeners.delete(fn); },
      dispatchEvent: () => true,
    } as MediaQueryList;
  };
}
