import { useEffect, useRef } from "react";
import { Navigate, useLocation } from "react-router";
import { capturePosthogEventWhenReady } from "../../lib/posthogCapture.ts";
import { normalizeUnknownPath } from "../../lib/routeNotFound.ts";

// #9081: catch-all-ruten. Samme omdirigering som foer (`Navigate replace`), men
// den doede adresse logges foerst som `route_not_found` (kun PostHog, samme gate).
export default function UnknownRoute({ to, authed }: { to: string; authed: boolean }) {
  const location = useLocation();
  const logged = useRef(false);
  useEffect(() => {
    if (logged.current) return;
    logged.current = true;
    capturePosthogEventWhenReady("route_not_found", {
      path_pattern: normalizeUnknownPath(location.pathname),
      fallback: to,
      authed,
    });
  }, [location.pathname, to, authed]);
  return <Navigate to={to} replace />;
}
