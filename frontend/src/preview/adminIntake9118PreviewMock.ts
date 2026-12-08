// #9138 · preview (`?adminIntake=1`): rytterdatabasen set som admin, mens to
// akademi-kandidater er tilbudt et andet hold. I prod giver RLS admin disse
// rækker i den rå tabel. Det filtrerede view afgør hvad rytterdatabasen får.
import { RIDERS } from "./seedData.js";

const STORAGE_KEY = "cz-preview-admin-intake-9118";

export const ADMIN_INTAKE_CANDIDATE_IDS = ["preview-intake-1", "preview-intake-2"];

// "cap" simulerer flere tilbud end det tidligere klientloft.
function adminIntakePreviewMode(): "1" | "cap" | null {
  try {
    if (typeof window === "undefined") return null;
    const fromUrl = new URLSearchParams(window.location.search).get("adminIntake");
    if (fromUrl === "1" || fromUrl === "cap") {
      window.sessionStorage.setItem(STORAGE_KEY, fromUrl);
      return fromUrl;
    }
    const stored = window.sessionStorage.getItem(STORAGE_KEY);
    return stored === "1" || stored === "cap" ? stored : null;
  } catch {
    return null;
  }
}

export function adminIntakePreviewActive(): boolean {
  return adminIntakePreviewMode() !== null;
}

/** Svar for scenariet, eller undefined når det ikke gælder forespørgslen. */
export function adminIntakePreviewRoute(method: string, url: string): unknown {
  const mode = adminIntakePreviewMode();
  if (mode === null || method !== "GET") return undefined;
  if (/\/rest\/v1\/users\?/.test(url) && window.location.pathname.startsWith("/riders")) {
    return [{ id: "preview-user", role: "admin" }];
  }
  if (/\/rest\/v1\/riders\?/.test(url) && window.location.pathname === "/riders"
    && !/[?&]id=(eq|in)\./.test(url)) {
    const ids = mode === "cap"
      ? [...ADMIN_INTAKE_CANDIDATE_IDS, ...Array.from({ length: 300 }, (_, i) => `preview-intake-extra-${i}`)]
      : ADMIN_INTAKE_CANDIDATE_IDS;
    return [...RIDERS, ...ids.map((id) => ({
      ...RIDERS[1], id, firstname: "Jonas", lastname: "Akademisen", team_id: null, team: null,
    }))];
  }
  return undefined;
}
