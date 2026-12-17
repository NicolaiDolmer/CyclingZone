// #9504: spørgsmålet, før spilleren forlader en side med noget ugemt, uanset vejen. BrowserRouter har
// ingen useBlocker, så vagten sidder to steder:
//   - routerens egen `push`: alle links og knapper i appen (menuen, Holdstrategi, søgningen, rytterkort)
//   - browserens tilbage/frem (popstate), før routeren hører det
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

/** `mayLeave` spørger spilleren, hvis noget er ugemt. Skift på samme side (visning, dag) går altid igennem. */
export function guardLeave(navigator: LeaveNavigator, win: LeaveWindow, mayLeave: () => boolean): () => void {
  const home = win.location.pathname;
  const original = navigator.push;
  let index = indexOf(win);
  const push: Push = (to, ...rest) => {
    const path = pathOf(to, win);
    if (path !== undefined && path !== home && !mayLeave()) return;
    original.call(navigator, to, ...rest);
    index = indexOf(win);
  };
  navigator.push = push;
  let returning = false;
  const onPop = (e: Event) => {
    if (returning) {
      // Vores eget skridt tilbage til siden efter et nej: routeren har aldrig forladt den.
      returning = false;
      e.stopImmediatePropagation();
      return;
    }
    const next = indexOf(win);
    if (win.location.pathname !== home && index != null && next != null && next !== index && !mayLeave()) {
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
