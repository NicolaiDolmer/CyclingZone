// UserProfileProvider — Refs #3034.
//
// Samler de spredte enkeltvise `users`-opslag (language, role, username,
// consent_preferences) i ÉT Supabase-kald pr. session, cachet i context.
// LanguageProvider, ConsentProvider og Layout læser herfra i stedet for hver
// at lave sit eget opslag ved hver sideload.
//
// Skal ligge OVER både ConsentProvider og LanguageProvider i AppProviders.jsx
// (de to læser fra denne context — omvendt rækkefølge giver en kreds).
//
// NB: #3034-scope dækker kun disse tre forbrugere. Seks andre steder
// (ProfilePage, ForumPage, ForumPostPage, AdminFairplayPage, AdminGrowthPage,
// AdminValueTransitionPage) har stadig deres egne isolerede `role`-opslag —
// bevidst efterladt urørt i denne PR (se PR-beskrivelsen for begrundelse).
//
// Invalidering:
//   - login/logout/token-refresh: onAuthStateChange nedenfor refetcher. Ved
//     logout ryddes cachen SYNKRONT (shouldClearProfileOnAuthChange), så en
//     ny bruger på samme faneblad aldrig kan nå at se forrige brugers
//     rolle/username i et stale render mens den nye fetch afventer (krav 4).
//   - eksplicitte ændringer (sprogskift i language.jsx, consent-gem i
//     consent.jsx): forbrugeren skriver til DB som hidtil og kalder derefter
//     updateProfile(patch) for at opdatere cachen optimistisk uden en ekstra
//     DB-læsning (krav 3).
//
// Rolle-ændringer skrives IKKE af klienten selv i dag (kun backendens
// admin/users/:id-endpoint skriver andre brugeres role — se PR-body for
// sikkerheds-fundet). Cachen for den nuværende bruger opdateres derfor kun
// via auth-events (fx TOKEN_REFRESHED efter en admin-handling), ikke via en
// dedikeret "rolle ændret"-skrivesti i denne klient.

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { invalidatePlayerReads } from "./featureFlagRequests.ts";
import { supabase } from "./supabase";
import { PROFILE_COLUMNS, shouldClearProfileOnAuthChange, mergeProfilePatch } from "./userProfileCache.js";

// Re-eksporteret for bagudkompatibilitet/bekvemmelighed for forbrugere der
// allerede importerer fra "./userProfile.jsx" — selve logikken bor i
// userProfileCache.js (ren, .js — importerbar af node:test uden JSX-transform).
export { PROFILE_COLUMNS, shouldClearProfileOnAuthChange, mergeProfilePatch };

const UserProfileContext = createContext(null);

export function UserProfileProvider({ children }) {
  const [userId, setUserId] = useState(null);
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(false);

  const viewer = useRef(/** @type {{ id: string, role?: string | null, beta?: boolean | null } | null} */ (null));
  const requestNumber = useRef(0);
  const fetchProfile = useCallback(async (uid) => {
    const request = ++requestNumber.current;
    if ((viewer.current?.id ?? null) !== uid) {
      invalidatePlayerReads();
      viewer.current = uid ? { id: uid } : null;
      setProfile(null);
    }
    if (!uid) {
      setProfile(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    // #4869: .maybeSingle() — 0 rækker er lovligt (udløbet/ugyldig session
    // giver RLS-skjult profil for egen bruger; se PR-body for RLS-analysen).
    // .single() gav 406 for dette (68 gange på én bruger, edge_logs 4-5/9).
    const { data, error } = await supabase
      .from("users")
      .select(PROFILE_COLUMNS)
      .eq("id", uid)
      .maybeSingle();
    if (request !== requestNumber.current) return;
    setLoading(false);
    if (!error) {
      const before = viewer.current;
      if (before?.role !== undefined
          && (before.role !== data?.role || before.beta !== data?.is_beta_tester)) {
        invalidatePlayerReads();
      }
      viewer.current = { id: uid, role: data?.role, beta: data?.is_beta_tester };
      setProfile(data || null);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    // #6494: ét register tømmer alle konto-bundne modul-caches, når kontoen reelt skifter
    // (også login som en anden konto uden logud imellem). Hentes dovent, så forsidens første
    // indlæsning ikke bærer det; installationen er idempotent (se viewerCaches.ts).
    void import("./viewerCacheReset.ts")
      .then(({ installViewerCacheReset }) => installViewerCacheReset())
      .catch(() => {}); // catch-ok: en manglende chunk (deploy-skew) må ikke vælte profilen

    supabase.auth.getSession().then(({ data }) => {
      const uid = data?.session?.user?.id ?? null;
      if (cancelled) return;
      setUserId(uid);
      fetchProfile(uid);
    });

    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      const uid = session?.user?.id ?? null;
      setUserId(uid);
      // #3034 krav 4: ryd cachen SYNKRONT (samme tick som setUserId) i stedet
      // for at vente på at fetchProfile(uid)'s "uid mangler"-gren rammer samme
      // resultat asynkront — ellers kunne et render nå at ske imellem med
      // forrige brugers profile stadig i state.
      if (shouldClearProfileOnAuthChange(uid)) setProfile(null);
      fetchProfile(uid);
    });

    return () => {
      cancelled = true;
      sub?.subscription?.unsubscribe();
    };
  }, [fetchProfile]);

  const updateProfile = useCallback((patch) => {
    setProfile((prev) => mergeProfilePatch(prev, patch));
  }, []);

  const refreshProfile = useCallback(() => fetchProfile(userId), [fetchProfile, userId]);

  const value = { userId, profile, loading, updateProfile, refreshProfile };

  return (
    <UserProfileContext.Provider value={value}>
      {children}
    </UserProfileContext.Provider>
  );
}

export function useUserProfile() {
  const ctx = useContext(UserProfileContext);
  if (!ctx) throw new Error("useUserProfile must be used within UserProfileProvider");
  return ctx;
}
