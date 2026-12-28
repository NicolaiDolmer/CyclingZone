import { useState, useEffect, useCallback, useId } from "react";
import { supabase } from "../lib/supabase";
import { sharedApiFetch, TAB_SHARE_MS } from "../lib/tabShare.ts"; // #5242: apiFetch (Retry-After + 401) · #9369: delt mellem faner
import { useRealtimeRefetch } from "./useRealtimeRefetch";
import { normalizeActionSummary } from "../lib/actionSummaryShape.js";

const API = import.meta.env.VITE_API_URL;

const EMPTY = {
  transfer_offers: [],
  swap_offers: [],
  counts: { transfer_offers: 0, swap_offers: 0, total: 0 },
};

// Tabeller hvis ændringer kan påvirke "kræver handling"-summen. Modul-konstant
// (stabil reference) så useRealtimeRefetch ikke re-subscriber hver render.
const PENDING_TABLES = ["transfer_offers", "swap_offers"];

/**
 * Kanonisk "kræver handling"-summary for det indloggede team. Komponerer
 * `/api/inbox/pending` — pending transfer-/swap-/lejebeslutninger hvor JEG er den
 * part der mangler at handle. Én kilde til sandhed for alle action-badges
 * (Indbakke "Skal handles", Dashboard "Næste træk", …) så de aldrig divergerer
 * (#271 Slice A). Definitionen ligger i backend (`lib/inboxPending.js`); hooket
 * må ikke gen-implementere den klient-side.
 *
 * Auktioner indgår bevidst IKKE — de er ikke "pending decisions" i FM-forstand
 * (se inboxPending.js). Tids-pres-signaler som "auktion slutter snart" håndteres
 * separat af forbrugeren (fx Dashboard "Næste træk").
 *
 * `confirmed` er først sand, når tallet er et rigtigt svar (#8784): `loaded` bliver
 * også sand efter en fejlet hentning, og så er 0 ikke et svar.
 *
 * @returns {{ pending: typeof EMPTY, loading: boolean, loaded: boolean, confirmed: boolean, refetch: () => Promise<void> }}
 */
export function useActionSummary() {
  const [pending, setPending] = useState(EMPTY);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  // #3521: Layout (nav-badge) mounter dette hook SAMTIDIG med sider der også
  // konsumerer det direkte (DashboardPage, NotificationsPage) — et delt,
  // hardkodet kanalnavn kolliderede da to instanser abonnerede på samme
  // Supabase realtime-topic ("cannot add postgres_changes callbacks ...
  // after subscribe()", Layout crashede via ErrorBoundary). useId() giver
  // hver hook-instans sit eget topic, så flere samtidige mounts er sikre.
  const instanceId = useId();

  // #9369: `fresh` = efter en handling eller en ændring. Så godtages kun et svar, der er hentet bagefter.
  const load = useCallback(async (/** @type {boolean} */ fresh) => {
    const notBefore = fresh ? Date.now() : 0;
    setLoading(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) { setPending(EMPTY); return; }
      const res = await sharedApiFetch(`${API}/api/inbox/pending`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
      }, { name: "inbox-pending", maxAgeMs: TAB_SHARE_MS.inbox, notBefore });
      // #5242: kun et ægte 2xx opdaterer state — et limited (429-vindue),
      // unauthorized eller networkError lader den forrige liste stå, præcis som
      // den kastede fetch-fejl gjorde før.
      // CYCLINGZONE-66/67: et 2xx uden gyldig JSON-krop giver res.data === null;
      // formvagten afviser det, så forrige liste bliver stående (som før #5372).
      if (res.ok) {
        const next = normalizeActionSummary(res.data);
        if (next) { setPending(next); setConfirmed(true); }
      }
    } catch { /* silent — UI viser tom-state */ }
    finally { setLoading(false); setLoaded(true); }
  }, []);

  const refetch = useCallback(() => load(true), [load]);

  useEffect(() => { load(false); }, [load]);
  useRealtimeRefetch(`action-summary-live-${instanceId}`, PENDING_TABLES, refetch);

  return { pending, loading, loaded, confirmed, refetch };
}
