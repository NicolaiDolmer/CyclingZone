type PosthogCapture = {
  isCapturing: () => boolean;
  capture: (name: string, properties?: Record<string, unknown>, options?: { userId?: string | null }) => void;
};

// #9081: events der KUN sendes til PostHog (aldrig player_events, fordi hver
// player_events-raekke taeller som aktivitet i retention-RPC'erne). Hvert navn
// skal have en raekke i docs/ANALYTICS_STACK.md §3 og et kaldssted i koden;
// scripts/check-event-catalog.mjs fejler i CI ellers (ogsaa ved doede events).
export const POSTHOG_ONLY_EVENTS = Object.freeze([
  "dashboard_card_viewed",
  "dashboard_card_clicked",
  "race_view_summary",
]);

let sink: PosthogCapture | undefined;

// The optional PostHog runtime registers its existing consent and identity gate.
// Eager telemetry callers can check availability without loading that runtime.
export function registerPosthogCapture(runtime: PosthogCapture) {
  sink = runtime;
}

export function isPosthogCapturing() {
  return sink?.isCapturing() ?? false;
}

export function capturePosthogEvent(name: string, properties?: Record<string, unknown>, options?: { userId?: string | null }) {
  if (sink?.isCapturing()) sink.capture(name, properties, options);
}
