import { track } from "@vercel/analytics";
import { Analytics } from "@vercel/analytics/react";
import { useConsent } from "./consent.jsx";
import { VERCEL_URL_KEYS, measuredUrl } from "./measuredUrl.ts";

const ENABLED = import.meta.env.PROD;
const PRIVATE_TACTICS = /^\/(?:races\/[^/]+\/?$|planning\/workbench\/?$)/;
const HUNT_TASKS = new Set(["hunt_points", "breakaway+hunt_points", "breakaway+hunt_kom"]);

export function trackJerseyHuntSelection(task, hasAnalyticsConsent) {
  if (!ENABLED || !hasAnalyticsConsent || !HUNT_TASKS.has(task)) return;
  track("jersey_hunt_order_selected", { task });
}

// #9824: søgetekst i adressen sendes ikke; alle sidevisninger tælles stadig.
function redactEventUrl(event) {
  const clean = { ...event, url: measuredUrl(event.url, VERCEL_URL_KEYS) };
  if (event.type !== "event") return clean;
  const url = new URL(event.url, window.location.origin);
  // beforeSend exposes the event type and URL, so match the two tactics surfaces.
  return PRIVATE_TACTICS.test(url.pathname) ? { ...event, url: `${url.origin}/` } : clean;
}

// Mounted inside ConsentProvider. Sends anonymous page views to Vercel
// Web Analytics only when analytics consent is granted, mirroring the
// Clarity and Speed Insights gates so a "Kun nødvendige" choice silences
// all three vendors.
export default function VercelAnalyticsIntegration() {
  const { hasConsent } = useConsent();
  if (!ENABLED || !hasConsent("analytics")) return null;
  return <Analytics beforeSend={redactEventUrl} />;
}
