import { useEffect } from "react";
import { markSessionExpired } from "./sessionExpiry.js";
import { supabase } from "./supabase.ts";

/**
 * Sender til login, hvis login er slettet i browseren, mens siden er åben. Det får siden ellers ikke at
 * vide, og så viser den tomme sider. Kan login bare ikke fornyes lige nu, sker der intet.
 */
export async function leaveIfSessionLost(stillSignedIn: () => boolean = () => true) {
  try {
    const { data, error } = await supabase.auth.getSession();
    if (error || data.session || !stillSignedIn()) return;
    markSessionExpired();
    await supabase.auth.signOut({ scope: "local" });
  } catch (error) {
    console.warn("[auth] session check failed", error);
  }
}

/** Ser efter ved hvert sideskift. */
export function useLostSession(userId: string | undefined, pathname: string) {
  useEffect(() => {
    if (!userId) return undefined;
    let current = true;
    void leaveIfSessionLost(() => current);
    return () => { current = false; };
  }, [userId, pathname]);
}
