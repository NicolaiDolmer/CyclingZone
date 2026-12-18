// ConsentProvider — Refs #3034.
//
// #3034: userId og consent_preferences kommer nu fra UserProfileProvider
// (delt context, ét Supabase-kald pr. session, se lib/userProfile.jsx) i
// stedet for providerens egen `.from("users").select("consent_preferences")`-
// opslag + egen onAuthStateChange-lytter. Skrivningerne (saveConsent, samt
// "upload local til DB"-grenen nedenfor) sker stadig direkte til DB som før,
// men opdaterer bagefter den delte cache via updateProfile() så andre
// forbrugere ikke sidder med en stale værdi.

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { resolveConsentSync } from "./consentSync.ts";
import { supabase } from "./supabase";
import { useUserProfile } from "./userProfile.jsx";

const STORAGE_KEY = "cz_consent_v1";
const CONSENT_VERSION = 1;

export const CONSENT_CATEGORIES = ["necessary", "analytics", "marketing", "email_marketing"];

const DEFAULT_DENIED = Object.freeze({
  version: CONSENT_VERSION,
  necessary: true,
  analytics: false,
  marketing: false,
  email_marketing: false,
  updated_at: null,
});

function nowIso() {
  return new Date().toISOString();
}

function normalize(raw) {
  if (!raw || typeof raw !== "object") return null;
  return {
    version: CONSENT_VERSION,
    necessary: true,
    analytics: raw.analytics === true,
    marketing: raw.marketing === true,
    email_marketing: raw.email_marketing === true,
    updated_at: typeof raw.updated_at === "string" ? raw.updated_at : null,
  };
}

export function readStoredConsent() {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (!v) return null;
    return normalize(JSON.parse(v));
  } catch {
    return null;
  }
}

// #9020 (kontrol 18/12): providerens samtykke, sat synkront i samme handler som
// ændringen, før React når at gengive. Den anonyme Web Vitals-afsender spørger
// her ved hvert kald, så et callback lige efter en tilbagetrækning aldrig sender
// med det gamle ja, og en tilbagetrækning gælder, også hvis localStorage afviser
// at gemme den.
let liveConsent = readStoredConsent();

/** Det aktuelle samtykke til en kategori, læst synkront (ikke fra localStorage). */
export function consentAllowsNow(category) {
  if (category === "necessary") return true;
  return liveConsent?.[category] === true;
}

// #9020 (kontrol 5, GDPR art. 7(3)): en tilbagetrækning gælder også i andre
// åbne faner. Ændringen sendes på en BroadcastChannel (virker, også når
// localStorage afviser at gemme), og storage-eventet fanger faner med en ældre
// browser. Den modtagende fane tager kun et valg, der er mindst lige så nyt som
// sit eget, så en forsinket besked aldrig genindfører et gammelt ja.
const CHANNEL_NAME = "cz_consent_v1";
const externalListeners = new Set();
const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(CHANNEL_NAME) : null;
// Holder ikke processen i live (Node/test); i browseren er det en no-op.
/** @type {any} */ (channel)?.unref?.();

function isAtLeastAsNew(next, current) {
  if (!current?.updated_at) return true;
  if (!next?.updated_at) return false;
  return Date.parse(next.updated_at) >= Date.parse(current.updated_at);
}

function adoptExternalConsent(raw) {
  const next = normalize(raw);
  if (!next || !isAtLeastAsNew(next, liveConsent)) return;
  liveConsent = next;
  for (const listener of externalListeners) listener(next);
}

channel?.addEventListener("message", (event) => adoptExternalConsent(event.data));
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== STORAGE_KEY || !event.newValue) return;
    try { adoptExternalConsent(JSON.parse(event.newValue)); } catch { /* ugyldig værdi fra en anden fane */ }
  });
}

function applyConsent(next, setConsent) {
  liveConsent = next;
  setConsent(next);
  writeStored(next);
  try { channel?.postMessage(next); } catch { /* lukket kanal: storage-eventet er fallback */ }
}

function writeStored(value) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(value)); } catch { /* private mode / quota — runtime state still authoritative */ }
}

const ConsentContext = createContext(null);

export function ConsentProvider({ children }) {
  const [consent, setConsent] = useState(readStoredConsent);
  const [bannerOpen, setBannerOpen] = useState(() => readStoredConsent() === null);
  // #3034: userId + consent_preferences kommer fra den delte
  // UserProfileProvider i stedet for providerens egen session-lytter og eget
  // users-opslag (se filens toppe-kommentar).
  const { userId, profile, loading: profileLoading, updateProfile } = useUserProfile();

  // Et valg fra en anden fane opdaterer også denne fanes provider.
  useEffect(() => {
    const listener = (next) => {
      setConsent(next);
      setBannerOpen(false);
    };
    externalListeners.add(listener);
    return () => { externalListeners.delete(listener); };
  }, []);

  // #9020 (kontrol 5): synk først, når profilen er indlæst. Mens den hentes
  // (eller hvis hentningen fejlede), er profile null, og "intet i DB" ville
  // skrive det lokale valg over et nyere valg fra en anden enhed.
  const profileReady = !profileLoading && profile != null;

  useEffect(() => {
    if (!userId || !profileReady) return;
    const remote = normalize(profile?.consent_preferences);
    // #9020 (kontrol 4, 18/12): hukommelsen er den lokale sandhed. Afviste
    // localStorage at gemme en tilbagetrækning, står der stadig et gammelt ja
    // dér; med det ville en senere synk af et ældre ja fra profilen genoptage
    // afsendelsen. Den nyere tilbagetrækning vinder nu og skubbes til DB.
    const local = liveConsent ?? readStoredConsent();
    // #9081: en lokal afvisning skal altid naa DB, saa server-events (PostHog-
    // milepaele) respekterer den. Se consentSync.ts.
    const action = resolveConsentSync(local, remote);
    if (action === "use-remote") {
      applyConsent(remote, setConsent);
      setBannerOpen(false);
    } else if (action === "push-local") {
      let cancelled = false;
      (async () => {
        const { error } = await supabase
          .from("users")
          .update({ consent_preferences: local })
          .eq("id", userId);
        if (!cancelled && !error) updateProfile({ consent_preferences: local });
      })();
      return () => { cancelled = true; };
    }
  }, [userId, profileReady, profile?.consent_preferences, updateProfile]);

  const saveConsent = useCallback(async (partial) => {
    const next = normalize({ ...(consent || DEFAULT_DENIED), ...partial, updated_at: nowIso() });
    applyConsent(next, setConsent);
    setBannerOpen(false);
    if (userId) {
      const { error } = await supabase
        .from("users")
        .update({ consent_preferences: next })
        .eq("id", userId);
      // #3034 krav 3: eksplicit ændring — invalidér den delte cache med det
      // samme i stedet for at vente på næste auth-event/refetch.
      if (!error) updateProfile({ consent_preferences: next });
    }
    return next;
  }, [consent, userId, updateProfile]);

  const acceptAll = useCallback(() => saveConsent({ analytics: true, marketing: true, email_marketing: true }), [saveConsent]);
  const rejectAll = useCallback(() => saveConsent({ analytics: false, marketing: false, email_marketing: false }), [saveConsent]);

  const hasConsent = useCallback((category) => {
    if (category === "necessary") return true;
    if (!consent) return false;
    return consent[category] === true;
  }, [consent]);

  const value = useMemo(() => ({
    consent: consent || DEFAULT_DENIED,
    hasResponded: consent !== null,
    bannerOpen,
    openBanner: () => setBannerOpen(true),
    closeBanner: () => setBannerOpen(false),
    saveConsent,
    acceptAll,
    rejectAll,
    hasConsent,
  }), [consent, bannerOpen, saveConsent, acceptAll, rejectAll, hasConsent]);

  return (
    <ConsentContext.Provider value={value}>
      {children}
    </ConsentContext.Provider>
  );
}

export function useConsent() {
  const ctx = useContext(ConsentContext);
  if (!ctx) throw new Error("useConsent must be used within ConsentProvider");
  return ctx;
}
