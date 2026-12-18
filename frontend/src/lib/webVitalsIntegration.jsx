import { useEffect } from "react";
import { onCLS, onINP, onLCP, onFCP, onTTFB } from "web-vitals";
import { useConsent } from "./consent.jsx";
import { makeAnonVitalReporter } from "./webVitalsAnon.ts";

const ENABLED = import.meta.env.PROD;

// Modul-scope guard: lytterne registreres kun én gang pr. page load, så et
// consent-toggle der remounter komponenten ikke dobbelt-abonnerer.
let registered = false;

// Sender hver Core Web Vital til GA4 som event via den delte gtag-pipeline
// (samme stream som gaIntegration). GA4 forventer en heltals-`value`: CLS ganges
// med 1000 (ellers afrundes 0.0x til 0), de øvrige rundes til ms. `metric_id`
// giver dedup + distribution i GA4; `non_interaction` holder CWV-events ude af
// bounce/engagement-tallene. Guard på window.gtag: hvis GA endnu ikke er startet
// (rækkefølge mellem de to consent-gatede komponenter er ikke garanteret) droppes
// målingen hellere end at fejle — næste metrik/page load fanger den.
function sendToGa({ name, delta, value, id }) {
  if (typeof window.gtag !== "function") return;
  window.gtag("event", name, {
    value: Math.round(name === "CLS" ? delta * 1000 : delta),
    metric_id: id,
    metric_value: value,
    metric_delta: delta,
    non_interaction: true,
  });
}

// #9020: providerens aktuelle analytics-samtykke, spejlet af komponenten
// herunder. Den anonyme afsender spørger ved hver afsendelse. Providerens
// tilstand (ikke localStorage) er sandheden: afviser browseren at gemme en
// tilbagetrækning, gælder den alligevel straks (kontrol 18/12).
let analyticsConsentNow = false;

function analyticsAllowedNow() {
  return analyticsConsentNow;
}

// #9020: LCP/INP/CLS også anonymt til PostHog (ejer 17/12, "A: Anonymt til
// PostHog (Anbefalet)"). Direkte event uden SDK: tilfældigt id pr. måling,
// ingen person, session, cookie eller fuld adresse, kun rute-skabelon. Se
// webVitalsAnon.ts og docs/ANALYTICS_STACK.md. Samme fem web-vitals-callbacks
// som før: ingen ekstra observatører, kun en ekstra modtager på tre af dem.
function makeReporter() {
  const posthogKey = import.meta.env.VITE_POSTHOG_KEY;
  if (!posthogKey) return sendToGa;
  const anon = makeAnonVitalReporter({ apiKey: posthogKey, isAllowed: analyticsAllowedNow });
  return (metric) => {
    sendToGa(metric);
    anon(metric);
  };
}

function registerWebVitals() {
  if (registered || !ENABLED) return;
  registered = true;
  const report = makeReporter();
  onCLS(report);
  onINP(report);
  onLCP(report);
  onFCP(sendToGa);
  onTTFB(sendToGa);
}

// Kun e2e-bygget: prøven 9020-anon-web-vitals-transport.spec.ts sender gennem
// den rigtige afsender og tjekker browserens faktiske headers. Kun præcis "1"
// tæller. Fjernes af bygget i prod (import.meta.env.VITE_E2E er en konstant).
if (import.meta.env.VITE_E2E === "1" && typeof window !== "undefined") {
  Object.assign(window, { __czAnonVitalSend: makeAnonVitalReporter({ apiKey: "e2e-key", isAllowed: () => true }) });
}

// Mounted inside ConsentProvider. Sender field Core Web Vitals (LCP/INP/
// CLS/FCP/TTFB) til GA4, kun når analytics-samtykke er givet — samme gate som
// GA4/Clarity/Vercel Analytics, så "Kun nødvendige" tavsgør alle vendors. Gratis
// erstatning for den betalte Vercel Speed Insights (vi router gennem GA4-streamen
// vi i forvejen ikke betaler for). Ingen teardown ved revoke: web-vitals har ingen
// unsubscribe, og næste page load respekterer det nye valg.
export default function WebVitalsIntegration() {
  const { hasConsent } = useConsent();
  const analyticsOn = hasConsent("analytics");

  useEffect(() => {
    analyticsConsentNow = analyticsOn;
    if (!analyticsOn) return;
    registerWebVitals();
  }, [analyticsOn]);

  return null;
}
