import { normalizeUnknownPath } from "./routeNotFound.ts";

const MAX_ROUTE_COMMITS = 32;

export function createVitalRouteHistory() {
  const routes: Array<{ startTime: number; route: string }> = [];
  return {
    record(pathname: string, startTime: number) {
      const route = normalizeUnknownPath(pathname);
      if (routes.at(-1)?.route === route) return;
      routes.push({ startTime, route });
      if (routes.length > MAX_ROUTE_COMMITS) routes.shift();
    },
    routeAt(startTime: number) {
      if (!Number.isFinite(startTime)) return undefined;
      for (let i = routes.length - 1; i >= 0; i--) {
        if (routes[i].startTime <= startTime) return routes[i].route;
      }
      return undefined;
    },
  };
}

export const vitalRouteHistory = createVitalRouteHistory();
