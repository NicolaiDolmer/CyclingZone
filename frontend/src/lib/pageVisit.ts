// Et svar fra serveren må kun flytte spilleren, hvis man stadig står på den side, hvor
// man klikkede. Siden kan være væk på tre måder: komponenten er fjernet, et helt nyt
// dokument er på vej, eller adressen er skiftet, mens den næste sides kode hentes.
// `beforeunload` kommer, når den nye side bestilles, og `pagehide` først, når den tager over.
const LEAVING = ["beforeunload", "pagehide"] as const;

type VisitWindow = Pick<Window, "addEventListener" | "removeEventListener"> & { location: { pathname: string } };

export type PageVisit = { signal: AbortSignal; isHere: () => boolean; leave: () => void };

export function startPageVisit(win: VisitWindow = window): PageVisit {
  const controller = new AbortController();
  const path = win.location.pathname;
  const leave = () => {
    for (const type of LEAVING) win.removeEventListener(type, leave);
    controller.abort();
  };
  for (const type of LEAVING) win.addEventListener(type, leave);
  return {
    signal: controller.signal,
    isHere: () => !controller.signal.aborted && win.location.pathname === path,
    leave,
  };
}
