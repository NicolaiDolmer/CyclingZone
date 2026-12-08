// #9118 · preview (`?adminIntake=1`): rytterdatabasen set som admin, mens to
// akademi-kandidater er tilbudt et andet hold. I prod giver RLS admin disse
// rækker; siden skal skjule dem igen, så admin ser spillerens liste. Mocken
// svarer som prod: rollen "admin", RPC'en offered_intake_rider_ids og
// kandidaterne i rytterlisten, indtil forespørgslen udelukker dem med id=not.in.
import { RIDERS } from "./seedData.js";

const STORAGE_KEY = "cz-preview-admin-intake-9118";

export const ADMIN_INTAKE_CANDIDATE_IDS = ["preview-intake-1", "preview-intake-2"];

// "1": to kandidater (under loftet). "cap": flere kandidater end loftet, så
// admin-noten vises (#9118, loft i riderDbScope.ts).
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

function candidateRows() {
  const base = RIDERS[1] as Record<string, unknown>;
  const names = [["Jonas", "Akademisen"], ["Lars", "Kandidatsen"]];
  return ADMIN_INTAKE_CANDIDATE_IDS.map((id, index) => ({
    ...base,
    id,
    firstname: names[index][0],
    lastname: names[index][1],
    team_id: null,
    team: null,
    pending_team: null,
  }));
}

function excludedIds(url: string): Set<string> {
  const match = decodeURIComponent(url).match(/[?&]id=not\.in\.\(([^)]*)\)/);
  if (!match) return new Set();
  return new Set(match[1].split(",").map((s) => s.trim().replace(/^"|"$/g, "")).filter(Boolean));
}

/** Svar for scenariet, eller undefined når det ikke gælder forespørgslen. */
export function adminIntakePreviewRoute(method: string, url: string): unknown {
  const mode = adminIntakePreviewMode();
  if (mode === null) return undefined;
  if (method === "GET" && /\/rest\/v1\/users\?/.test(url) && window.location.pathname.startsWith("/riders")) {
    return [{ id: "preview-user", role: "admin" }];
  }
  if (method === "POST" && /\/rest\/v1\/rpc\/offered_intake_rider_ids/.test(url)) {
    if (mode === "cap") {
      return [...ADMIN_INTAKE_CANDIDATE_IDS, ...Array.from({ length: 300 }, (_, i) => `preview-intake-extra-${i}`)];
    }
    return ADMIN_INTAKE_CANDIDATE_IDS;
  }
  if (method === "GET" && /\/rest\/v1\/riders\?/.test(url) && window.location.pathname === "/riders"
    && !/[?&]id=(eq|in)\./.test(url)) {
    const hidden = excludedIds(url);
    return [...RIDERS, ...candidateRows()].filter((rider) => !hidden.has(rider.id as string));
  }
  return undefined;
}
