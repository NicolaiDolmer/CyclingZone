// #9504: spørgsmålet, før spilleren forlader en side med noget ugemt, uanset vejen. BrowserRouter har
// ingen useBlocker, så vagten sidder to steder:
//   - routerens egen `push`: alle links og knapper i appen (menuen, Holdstrategi, søgningen, rytterkort)
//   - browserens tilbage/frem (popstate), før routeren hører det
// En handling, der ikke kan fortrydes, før den navigerer (Log ud), spørger selv først med confirmLeave.
// Luk og genindlæsning er stadig browserens eget spørgsmål (guardUnload i planningWorkbench.ts).
import { useContext, useEffect, useRef } from "react";
import { UNSAFE_NavigationContext } from "react-router";

type Push = (to: unknown, ...rest: unknown[]) => void;
export interface LeaveNavigator {
  push: Push;
}
/** Den del af window, vagten bruger. */
export interface LeaveWindow {
  location: { pathname: string; href: string };
  history: { state: unknown; go: (delta: number) => void };
  addEventListener: (type: "popstate", handler: (e: Event) => void, capture: boolean) => void;
  removeEventListener: (type: "popstate", handler: (e: Event) => void, capture: boolean) => void;
}

function pathOf(to: unknown, win: LeaveWindow): string | undefined {
  if (typeof to !== "string") return (to as { pathname?: string } | null)?.pathname;
  return new URL(to, win.location.href).pathname;
}
const indexOf = (win: LeaveWindow) => (win.history.state as { idx?: number } | null)?.idx;

/** Vagten på den side, der vises nu. */
let active: { confirm: () => boolean; forget: () => void } | null = null;

/** Må spilleren forlade siden? Et ja gælder også den navigation, der følger, så der kun spørges én gang. */
export function confirmLeave(): boolean {
  return active === null || active.confirm();
}

/** Blev der ikke navigeret alligevel (Log ud fejlede), gælder ja'et ikke længere: spørg igen næste gang. */
export function forgetLeave(): void {
  active?.forget();
}

/** `mayLeave` spørger spilleren, hvis noget er ugemt. Skift på samme side (visning, dag) går altid igennem. */
export function guardLeave(navigator: LeaveNavigator, win: LeaveWindow, mayLeave: () => boolean): () => void {
  const home = win.location.pathname;
  const original = navigator.push;
  let index = indexOf(win);
  let returning = false;
  let confirmed = false;
  const ask = () => confirmed || mayLeave();
  const guard = { confirm: () => (confirmed = ask()), forget: () => { confirmed = false; } };
  active = guard;
  const push: Push = (to, ...rest) => {
    const path = pathOf(to, win);
    if (path !== undefined && path !== home && !ask()) return;
    original.call(navigator, to, ...rest);
    index = indexOf(win);
    returning = false;
  };
  navigator.push = push;
  const onPop = (e: Event) => {
    const next = indexOf(win);
    // Vores eget skridt tilbage til siden efter et nej: routeren har aldrig forladt den. Det kendes på,
    // at det lander på siden igen; kommer det aldrig, er næste tryk spillerens og behandles som ethvert andet.
    const back = returning && next === index;
    returning = false;
    if (back) {
      e.stopImmediatePropagation();
      return;
    }
    if (win.location.pathname !== home && index != null && next != null && next !== index && !ask()) {
      e.stopImmediatePropagation();
      returning = true;
      win.history.go(index - next);
      return;
    }
    index = next;
  };
  // Capture: kører før routerens egen lytter på samme vindue.
  win.addEventListener("popstate", onPop, true);
  return () => {
    if (navigator.push === push) navigator.push = original;
    if (active === guard) active = null;
    win.removeEventListener("popstate", onPop, true);
  };
}

export function useLeaveGuard(mayLeave: () => boolean): void {
  const { navigator } = useContext(UNSAFE_NavigationContext);
  const latest = useRef(mayLeave);
  useEffect(() => {
    latest.current = mayLeave;
  });
  useEffect(
    () => guardLeave(navigator as unknown as LeaveNavigator, window as unknown as LeaveWindow, () => latest.current()),
    [navigator],
  );
}
