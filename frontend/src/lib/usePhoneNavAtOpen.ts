// #8737 · Panelerne nedefra følger fingeren, når telefonens nye navigation er tændt
// (phone_nav_9465); ellers er de som før. Svaret læses én gang, når panelet åbner, så et
// åbent panel aldrig skiftes ud under fingeren. Er kontakten ukendt, er den slukket.
import { useState } from "react";
import { readPlayerFeatureFlags } from "./featureFlagRequests.ts";
import { PHONE_NAV_FLAG_KEY } from "./phoneNav.ts";

export function usePhoneNavAtOpen(): boolean {
  // Et ældre svar er godt nok her: det vælger kun panelets udgave.
  const [on] = useState(() => readPlayerFeatureFlags.peek(Infinity)?.[PHONE_NAV_FLAG_KEY] === true);
  return on;
}
