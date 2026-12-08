import { useEffect, useRef } from "react";
import { Navigate, useLocation } from "react-router";
import { capturePosthogEventWhenReady } from "../../lib/posthogCapture.ts";
import { normalizeUnknownPath } from "../../lib/routeNotFound.ts";

// #9081: den ene catch-all-rute, uden for den beskyttede layout-rute (ellers
// redirecter ProtectedRoute en gaest til /login, foer denne overhovedet mounter,
// og gaesters doede links blev aldrig logget). Samme omdirigering som foer:
// logget ind -> /dashboard, gaest -> /login?next=<stien> (#2042). Den doede
// adresse logges foerst som `route_not_found` (kun PostHog, samme gate);
// `fallback` er kun maalets navn, aldrig den doede sti.
export default function UnknownRoute({ authed }: { authed: boolean }) {
  const location = useLocation();
  const logged = useRef(false);
  const fallback = authed ? "/dashboard" : "/login";
  useEffect(() => {
    if (logged.current) return;
    logged.current = true;
    capturePosthogEventWhenReady("route_not_found", {
      path_pattern: normalizeUnknownPath(location.pathname),
      fallback,
      authed,
    });
  }, [location.pathname, fallback, authed]);
  const to = authed ? "/dashboard" : `/login?next=${encodeURIComponent(location.pathname + location.search)}`;
  return <Navigate to={to} replace />;
}
