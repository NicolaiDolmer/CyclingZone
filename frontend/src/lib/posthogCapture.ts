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
  "search_no_results",
  "route_not_found",
]);

// Sendes af posthogClient.js, naar klienten er klar til at sende (efter init og
// ved fornyet samtykke). Bor her, saa ivrige kaldere ikke skal loade runtime'n.
export const POSTHOG_CAPTURE_READY_EVENT = "cz:posthog-capture-ready";
const PENDING_LIMIT = 20;

let sink: PosthogCapture | undefined;

// The optional PostHog runtime registers its existing consent and identity gate.
// Eager telemetry callers can check availability without loading that runtime.
export function registerPosthogCapture(runtime: PosthogCapture) {
  sink = runtime;
  flushPending();
}

export function isPosthogCapturing() {
  return sink?.isCapturing() ?? false;
}

/** Sandt, når eventet faktisk blev givet til PostHog (gaten var åben i selve kaldet). */
export function capturePosthogEvent(name: string, properties?: Record<string, unknown>, options?: { userId?: string | null }): boolean {
  if (!sink?.isCapturing()) return false;
  sink.capture(name, properties, options);
  return true;
}

type Pending = { name: string; properties?: Record<string, unknown> };
let pending: Pending[] = [];
let readyListenerInstalled = false;
// #9081 (Codex-fund): sand mens samtykket er afvist (eller brugeren er intern).
// Events fra den periode kasseres i stedet for at vente paa en senere accept.
let captureDenied = false;

function flushPending() {
  if (!sink?.isCapturing() || pending.length === 0) return;
  const queued = pending;
  pending = [];
  for (const event of queued) sink.capture(event.name, event.properties);
}

/**
 * #9081: til events der opstaar, foer den dovne PostHog-runtime er loadet (en
 * ukendt rute omdirigeres i foerste render). Sender straks, hvis PostHog
 * allerede sender; ellers holdes eventet i hukommelsen (maks 20) og sendes ved
 * naeste POSTHOG_CAPTURE_READY. Samme samtykke-gate: en afvist bruger faar
 * aldrig `isCapturing() === true`, saa koen doer med fanen. Ingen storage.
 */
export function capturePosthogEventWhenReady(name: string, properties?: Record<string, unknown>) {
  if (sink?.isCapturing()) {
    sink.capture(name, properties);
    return;
  }
  if (captureDenied) return;
  if (pending.length >= PENDING_LIMIT) return;
  pending.push({ name, properties });
  if (!readyListenerInstalled && typeof window !== "undefined") {
    readyListenerInstalled = true;
    window.addEventListener(POSTHOG_CAPTURE_READY_EVENT, flushPending);
  }
}

/**
 * #9081: optOutPosthog saetter denied=true (koeen toemmes, og nye events
 * kasseres), startPosthog saetter denied=false. Intet fra en afvist periode
 * sendes, heller ikke hvis brugeren accepterer igen i samme page load.
 */
export function setPosthogCaptureDenied(denied: boolean) {
  captureDenied = denied;
  if (denied) pending = [];
}

/** Kun til tests. */
export function __resetPosthogCaptureForTests() {
  sink = undefined;
  pending = [];
  captureDenied = false;
}
