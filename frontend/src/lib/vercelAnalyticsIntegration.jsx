import { track } from "@vercel/analytics";
import { Analytics } from "@vercel/analytics/react";
import { useConsent } from "./consent.jsx";

const ENABLED = import.meta.env.PROD;
const PRIVATE_TACTICS = /^\/(?:races\/[^/]+\/?$|planning\/workbench\/?$)/;
const HUNT_TASKS = new Set(["hunt_points", "breakaway+hunt_points", "breakaway+hunt_kom"]);

export function trackJerseyHuntSelection(task, hasAnalyticsConsent) {
  if (!ENABLED || !hasAnalyticsConsent || !HUNT_TASKS.has(task)) return;
  track("jersey_hunt_order_selected", { task });
}

function redactTacticsEventUrl(event) {
  if (event.type !== "event") return event;
  const url = new URL(event.url, window.location.origin);
  // beforeSend exposes the event type and URL, so match the two tactics surfaces.
  return PRIVATE_TACTICS.test(url.pathname) ? { ...event, url: `${url.origin}/` } : event;
}

// Mounted inside ConsentProvider. Sends anonymous page views to Vercel
// Web Analytics only when analytics consent is granted, mirroring the
// Clarity and Speed Insights gates so a "Kun nødvendige" choice silences
// all three vendors.
export default function VercelAnalyticsIntegration() {
  const { hasConsent } = useConsent();
  if (!ENABLED || !hasConsent("analytics")) return null;
  return <Analytics beforeSend={redactTacticsEventUrl} />;
}
