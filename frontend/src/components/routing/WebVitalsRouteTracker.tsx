import { useLayoutEffect } from "react";
import { useLocation } from "react-router";
import { vitalRouteHistory } from "../../lib/webVitalsRouteHistory.ts";

export default function WebVitalsRouteTracker() {
  const { pathname } = useLocation();

  useLayoutEffect(() => {
    // Rutens React-commit (evt. dens loading-visning) lige før paint er
    // vores skæringspunkt. Browseren kan tidsstemple et hop ved selve paint.
    vitalRouteHistory.record(pathname, performance.now());
  }, [pathname]);

  return null;
}
