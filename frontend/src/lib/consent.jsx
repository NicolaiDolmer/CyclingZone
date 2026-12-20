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
import {
  mergeConsentDraft, newerTimestamp, optionalCategories, recordWithdrawals,
  resolveConsentSync, revokeStoredGrants, supersededWithdrawals, withConsentLock, withPendingWithdrawals,
} from "./consentSync.ts";
import { supabase } from "./supabase";
import { useUserProfile } from "./userProfile.jsx";

const STORAGE_KEY = "cz_consent_v1";
const CONSENT_VERSION = 1;

export const CONSENT_CATEGORIES = ["necessary", ...optionalCategories];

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

function readSnapshot() {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (!v) return null;
    return normalize(JSON.parse(v));
  } catch {
    return null;
  }
}

export function readStoredConsent() {
  try {
    const stored = readSnapshot();
    return stored && withPendingWithdrawals(stored, localStorage);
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

// player_events kræver et gemt ja. Et nej i denne fane gælder også, mens
// Web Lock venter, eller hvis lageret afviste at gemme tilbagetrækningen.
export function hasAnalyticsConsent() {
  return liveConsent?.analytics !== false && readStoredConsent()?.analytics === true;
}

// #9020 (kontrol 5, GDPR art. 7(3)): en tilbagetrækning gælder også i andre
// åbne faner. Ændringen sendes på en BroadcastChannel (virker, også når
// localStorage afviser at gemme), og storage-eventet fanger faner med en ældre
// browser. Et nej vinder altid over et ja, uanset tidsstempel (kontrol 6): et
// ur, der går bagud i en af fanerne, må aldrig holde afsendelsen i gang efter en
// tilbagetrækning, og en forsinket besked genindfører aldrig et ja. Tidsstempler
// afgør kun mellem to ens valg.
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

/**
 * Hvad denne fane skal bruge, når en anden fane melder et valg. null = intet.
 * Ens valg: det nyeste tidsstempel. Forskellige valg: hver kategori er kun ja,
 * hvis begge siger ja, så et nej aldrig tabes til et ja på grund af uret.
 */
export function mergeExternalConsent(next, current) {
  if (!next) return null;
  if (!current) return next;
  if (optionalCategories.every((category) => next[category] === current[category])) {
    return isAtLeastAsNew(next, current) ? next : null;
  }
  const merged = { ...current, updated_at: newerTimestamp(next.updated_at, current.updated_at) };
  let revoked = false;
  for (const category of optionalCategories) {
    if (current[category] === true && next[category] !== true) {
      merged[category] = false;
      revoked = true;
    }
  }
  return revoked ? merged : null;
}

function adoptExternalConsent(raw) {
  const incoming = normalize(raw);
  if (!incoming) return;
  const next = mergeExternalConsent(incoming, liveConsent);
  if (next) {
    liveConsent = next;
    for (const listener of externalListeners) listener(next);
  }
  // Kontrol 6b-10: et nej fra en anden fane må kun SLUKKE i det gemte, aldrig
  // tænde. Står der stadig ja i localStorage til noget, beskeden siger nej til
  // (fx fordi en skrivning fejlede), sættes netop de kategorier til false; alle
  // andre bliver som i det gemte, ikke som i fanen. Så kan et nej hverken rulle
  // en accept tilbage eller genaktivere en anden kategori, og en genindlæsning
  // tænder aldrig telemetrien igen. Intet at slukke: ingen skrivning (ingen ping-pong).
  void revokeStoredGrants(incoming, readSnapshot, writeStored);
}

channel?.addEventListener("message", (event) => adoptExternalConsent(event.data));
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== STORAGE_KEY || !event.newValue) return;
    try { adoptExternalConsent(JSON.parse(event.newValue)); } catch { /* ugyldig værdi fra en anden fane */ }
  });
}

/** @param {ReturnType<typeof normalize>} [previous] */
function applyConsent(next, setConsent, previous = null, replaceAll = false) {
  liveConsent = next;
  setConsent(next);
  let superseded;
  if (previous) {
    try {
      if (typeof globalThis.navigator?.locks?.request === "function") {
        recordWithdrawals(previous, next, localStorage);
        superseded = supersededWithdrawals(previous, next, replaceAll, localStorage);
      }
    } catch { /* Lageret kan være spærret. Valget i hukommelsen gælder stadig. */ }
  }
  const saved = withConsentLock((locked) => {
    if (!locked) {
      writeStored(next);
      return;
    }
    const stored = !replaceAll && (previous ? readSnapshot() : readStoredConsent());
    let merged = next;
    if (stored) {
      merged = previous
        ? mergeConsentDraft(previous, next, stored)
        : resolveConsentSync(stored, next) === "push-local" ? stored : next;
    }
    try {
      // Også en fuld accept kan have ventet bag en anden fanes afslag.
      merged = withPendingWithdrawals(merged, localStorage, superseded);
      if (writeStored(merged) && superseded) {
        for (const name of superseded) localStorage.removeItem(name);
      }
    } catch { /* En usikker afvisning bliver stående. */ }
    // Et afslag kan også være kommet under skrivningen. Brug det samme
    // resultat i hukommelsen og til profilsynk som ved en genindlæsning.
    try {
      merged = withPendingWithdrawals(merged, localStorage);
    } catch { /* Lageret er spærret. Behold valget i hukommelsen. */ }
    if (liveConsent === next) {
      liveConsent = merged;
      setConsent(merged);
    }
    next = merged;
  });
  try { channel?.postMessage(next); } catch { /* lukket kanal: storage-eventet er fallback */ }
  return saved.then(() => next);
}

function writeStored(value) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
    return true;
  } catch { return false; /* private mode / quota — runtime state still authoritative */ }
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
      void applyConsent(remote, setConsent);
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

  const saveConsent = useCallback(async (partial, replaceAll = false) => {
    const draft = normalize({ ...(consent || DEFAULT_DENIED), ...partial, updated_at: nowIso() });
    const saved = applyConsent(draft, setConsent, consent, replaceAll);
    setBannerOpen(false);
    const next = await saved;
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

  const acceptAll = useCallback(() => saveConsent({ analytics: true, marketing: true, email_marketing: true }, true), [saveConsent]);
  const rejectAll = useCallback(() => saveConsent({ analytics: false, marketing: false, email_marketing: false }, true), [saveConsent]);

  const hasConsent = useCallback((category) => {
    if (category === "necessary") return true;
    if (!consent) return false;
    return consent[category] === true && liveConsent?.[category] !== false;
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
