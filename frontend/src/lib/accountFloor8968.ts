// #8968 · En helt ny manager skal ikke ankomme til Patch Notes, Roadmap og Forum med
// en bunke "ulæst" fra før kontoen fandtes. Ejer 3/12: alt fra før oprettelsen regnes
// som læst; kun ting efter oprettelsen kan være ulæst.
//
// Reglen er en beregning, ikke en migration: kontoens oprettelsestid (Supabase-brugerens
// created_at) er et gulv under "sidst set". Effektiv markør = den seneste af lokal/server-
// markør og gulvet. Forum gør det samme server-side (backend/lib/forum.js, isThreadUnread).
//
// Gulvet gemmes lokalt (som markørerne), så de rene læsefunktioner kan bruge det uden
// session. Det hører til én bruger og ryddes ved udlogning.
import { laterSeenMarker, SEEN_MARKERS_SYNCED_EVENT, type SeenMarkerKey, type SeenMarkers } from "./seenMarkers6515.ts";

export const ACCOUNT_FLOOR_KEY = "cz_account_created_at";

/** Gulvet for en flade: roadmap sammenligner tidsstempler, patch notes kun dage. */
export function accountFloorFor(key: SeenMarkerKey, createdAt: string | null | undefined): string | null {
  if (!createdAt || !/^\d{4}-\d{2}-\d{2}/.test(createdAt)) return null;
  return key === "patch_notes" ? createdAt.slice(0, 10) : createdAt;
}

/** Den effektive "sidst set": den seneste af markøren og kontogulvet. */
export function applyAccountFloor(
  key: SeenMarkerKey,
  lastSeen: string | null | undefined,
  createdAt: string | null | undefined,
): string | null {
  return laterSeenMarker(lastSeen, accountFloorFor(key, createdAt));
}

export function readAccountCreatedAt(): string | null {
  try { return localStorage.getItem(ACCOUNT_FLOOR_KEY); } catch { return null; }
}

/** `markers` med gulvet lagt under, til læsefunktionerne. */
export function readFlooredMarker(key: SeenMarkerKey, lastSeen: string | null | undefined): string | null {
  return applyAccountFloor(key, lastSeen, readAccountCreatedAt());
}

/** Gem gulvet for den indloggede bruger og lad åbne sider rykke deres snapshot frem. */
export function setAccountFloor(createdAt: string | null | undefined): void {
  if (!accountFloorFor("roadmap", createdAt)) return;
  try { localStorage.setItem(ACCOUNT_FLOOR_KEY, createdAt as string); } catch { /* privat tilstand */ }
  const markers: SeenMarkers = {
    roadmap: accountFloorFor("roadmap", createdAt) as string,
    patch_notes: accountFloorFor("patch_notes", createdAt) as string,
  };
  try {
    window.dispatchEvent(new CustomEvent(SEEN_MARKERS_SYNCED_EVENT, { detail: { markers, replace: false } }));
  } catch { /* ingen window */ }
}

export function clearAccountFloor(): void {
  try { localStorage.removeItem(ACCOUNT_FLOOR_KEY); } catch { /* privat tilstand */ }
}
