// Et svar fra serveren må kun flytte spilleren, hvis man stadig står på den side, hvor
// man klikkede. Siden kan være væk på tre måder: komponenten er fjernet, et helt nyt
// dokument er på vej, eller adressen er skiftet, mens den næste sides kode hentes.
type VisitWindow = Pick<Window, "addEventListener" | "removeEventListener"> & { location: { pathname: string } };

export type PageVisit = { signal: AbortSignal; isHere: () => boolean; leave: () => void };

export function startPageVisit(win: VisitWindow = window): PageVisit {
  const controller = new AbortController();
  const path = win.location.pathname;
  const leave = () => {
    win.removeEventListener("pagehide", leave);
    controller.abort();
  };
  win.addEventListener("pagehide", leave);
  return {
    signal: controller.signal,
    isHere: () => !controller.signal.aborted && win.location.pathname === path,
    leave,
  };
}
