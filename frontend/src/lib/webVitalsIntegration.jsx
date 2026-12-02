import { useEffect } from "react";
import { onCLS, onINP, onLCP, onFCP, onTTFB } from "web-vitals";
import {
  onCLS as onCLSWithAttribution,
  onINP as onINPWithAttribution,
  onLCP as onLCPWithAttribution,
} from "web-vitals/attribution";
import { readStoredConsent, useConsent } from "./consent.jsx";
import { capturePosthogWebVital, POSTHOG_ENABLED } from "./posthogClient.js";
import { deviceType } from "./trafficBeacon.js";
import { buildWebVitalProperties, WEB_VITALS_PRODUCTION_ORIGIN } from "./webVitalsPosthog.ts";
import { useUserProfile } from "./userProfile.jsx";

const ENABLED = import.meta.env.PROD;

// Modul-scope guard: lytterne registreres kun én gang pr. page load, så et
// consent-toggle der remounter komponenten ikke dobbelt-abonnerer.
let registered = false;
/** @type {{ userId: string } | null} */
let activeAccount = null;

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

function sendToPosthog(metric) {
  const account = activeAccount;
  if (!account) return;
  const properties = buildWebVitalProperties(metric, deviceType());
  if (properties) capturePosthogWebVital(properties, account.userId, () =>
    activeAccount === account && readStoredConsent()?.analytics === true,
  );
}

function registerWebVitals() {
  if (registered || !ENABLED) return;
  registered = true;
  onCLS(sendToGa);
  onINP(sendToGa);
  onLCP(sendToGa);
  onFCP(sendToGa);
  onTTFB(sendToGa);

  if (POSTHOG_ENABLED && window.location.origin === WEB_VITALS_PRODUCTION_ORIGIN) {
    const options = { reportSoftNavs: true };
    onCLSWithAttribution(sendToPosthog, options);
    onINPWithAttribution(sendToPosthog, options);
    onLCPWithAttribution(sendToPosthog, options);
  }
}

// Mounted inside ConsentProvider. Sender anonyme field Core Web Vitals (LCP/INP/
// CLS/FCP/TTFB) til GA4, kun når analytics-samtykke er givet — samme gate som
// GA4/Clarity/Vercel Analytics, så "Kun nødvendige" tavsgør alle vendors. Gratis
// erstatning for den betalte Vercel Speed Insights (vi router gennem GA4-streamen
// vi i forvejen ikke betaler for). Ingen teardown ved revoke: web-vitals har ingen
// unsubscribe, og næste page load respekterer det nye valg.
export default function WebVitalsIntegration() {
  const { hasConsent } = useConsent();
  const { userId } = useUserProfile();
  const analyticsOn = hasConsent("analytics");

  useEffect(() => {
    if (!analyticsOn) return;
    const account = userId ? { userId: String(userId) } : null;
    activeAccount = account;
    registerWebVitals();
    return () => {
      if (activeAccount === account) activeAccount = null;
    };
  }, [analyticsOn, userId]);

  return null;
}
