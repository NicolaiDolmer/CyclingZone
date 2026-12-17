// #9504: spørgsmålet, før spilleren forlader en side med noget ugemt, uanset vejen. BrowserRouter har
// ingen useBlocker, så vagten sidder to steder:
//   - routerens egen `push`: alle links og knapper i appen (menuen, Holdstrategi, søgningen, rytterkort)
//   - browserens tilbage/frem (popstate), før routeren hører det
// Skifter kun adressens parametre, afgør siden selv med `mayMove`, om skiftet koster en kladde.
// En handling, der ikke kan fortrydes, før den navigerer (Log ud), spørger selv først med confirmLeave.
// Luk og genindlæsning er stadig browserens eget spørgsmål (guardUnload i planningWorkbench.ts).
import { useContext, useEffect, useLayoutEffect, useRef } from "react";
import { UNSAFE_NavigationContext } from "react-router";

type Push = (to: unknown, ...rest: unknown[]) => void;
export interface LeaveNavigator {
  push: Push;
}
/** Den del af window, vagten bruger. */
export interface LeaveWindow {
  location: { pathname: string; search: string; href: string };
  history: { state: unknown; go: (delta: number) => void };
  addEventListener: (type: "popstate", handler: (e: Event) => void, capture: boolean) => void;
}

function targetOf(to: unknown, win: LeaveWindow): { pathname?: string; search?: string } {
  if (typeof to !== "string") return (to as { pathname?: string; search?: string } | null) ?? {};
  return new URL(to, win.location.href);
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

let onPop: ((e: Event) => void) | null = null;

/**
 * Kaldes i main.jsx, FØR routeren sættes op. Chrome kører lyttere på window i den rækkefølge, de er sat op
 * (målt i Chromium 159, også med capture). Kommer routeren først, er fladen og dens kladde væk, før vagten spørger.
 */
export function installLeaveGuard(win: Pick<LeaveWindow, "addEventListener">): void {
  win.addEventListener("popstate", (e) => onPop?.(e), true);
}

/** Må adressen skifte til `search` på samme side? Spørger kun, når en kladde går tabt eller forlades. */
export type MayMove = (search: string) => boolean;

/** `mayLeave` spørger spilleren, hvis noget er ugemt, når siden forlades; `mayMove` ved et nyt trin på samme side. */
export function guardLeave(navigator: LeaveNavigator, win: LeaveWindow, mayLeave: () => boolean, mayMove: MayMove = () => true): () => void {
  const home = win.location.pathname;
  const original = navigator.push;
  let index = indexOf(win);
  let returning = false;
  let confirmed = false;
  const ask = () => confirmed || mayLeave();
  const guard = { confirm: () => (confirmed = ask()), forget: () => { confirmed = false; } };
  active = guard;
  const push: Push = (to, ...rest) => {
    const { pathname = home, search = "" } = targetOf(to, win);
    if (!(pathname === home ? mayMove(search) : ask())) return;
    original.call(navigator, to, ...rest);
    index = indexOf(win);
    returning = false;
  };
  navigator.push = push;
  const pop = (e: Event) => {
    const next = indexOf(win);
    // Vores eget skridt tilbage til siden efter et nej: routeren har aldrig forladt den. Det kendes på,
    // at det lander på siden igen; kommer det aldrig, er næste tryk spillerens og behandles som ethvert andet.
    const back = returning && next === index;
    returning = false;
    if (back) {
      e.stopImmediatePropagation();
      return;
    }
    const may = () => (win.location.pathname === home ? mayMove(win.location.search) : ask());
    if (index != null && next != null && next !== index && !may()) {
      e.stopImmediatePropagation();
      returning = true;
      win.history.go(index - next);
      return;
    }
    index = next;
  };
  onPop = pop;
  return () => {
    if (navigator.push === push) navigator.push = original;
    if (active === guard) active = null;
    if (onPop === pop) onPop = null;
  };
}

export function useLeaveGuard(mayLeave: () => boolean, mayMove: MayMove): void {
  const { navigator } = useContext(UNSAFE_NavigationContext);
  const latest = useRef({ mayLeave, mayMove });
  useLayoutEffect(() => {
    latest.current = { mayLeave, mayMove };
  });
  useEffect(
    () => guardLeave(navigator as unknown as LeaveNavigator, window as unknown as LeaveWindow, () => latest.current.mayLeave(), (search) => latest.current.mayMove(search)),
    [navigator],
  );
}
