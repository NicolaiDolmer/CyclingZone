// #6584 · Badge paa app-ikonet (Badging API).
//
// #8784 (ejer 5/12): tallet taeller kun det, der staar under "Skal handles",
// ikke alle ulaeste. Kilden er den SAMME som forsiden og indbakkens fane
// (useActionSummary → /api/inbox/pending). Ingen ny forespoergsel, ingen ny
// sandhed. Kommer der en push, saetter service workeren samme tal (backendens
// getPendingInboxItems), saa de to aldrig er uenige.
//
// Browsere uden API'et (Firefox, aeldre Safari) og ikke-installerede faner
// ignorerer kaldet; afviste promises sluges, fordi et manglende badge aldrig
// maa blive til en fejl i appen.
import { useEffect } from "react";

interface BadgeNavigator {
  setAppBadge?: (contents?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
}

function defaultNavigator(): BadgeNavigator | null {
  return typeof navigator === "undefined" ? null : (navigator as unknown as BadgeNavigator);
}

/** Normaliserer til et heltal >= 0; alt ugyldigt bliver 0 (= ryd badget). */
export function normalizeBadgeCount(count: unknown): number {
  const n = typeof count === "number" ? count : Number(count);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n);
}

/**
 * Saetter (count > 0) eller rydder (count = 0) app-badget.
 * @returns "set" | "cleared" | "unsupported" (ingen fejl kastes nogensinde)
 */
export function syncAppBadge(count: unknown, nav: BadgeNavigator | null = defaultNavigator()): "set" | "cleared" | "unsupported" {
  if (!nav || typeof nav.setAppBadge !== "function" || typeof nav.clearAppBadge !== "function") return "unsupported";
  const n = normalizeBadgeCount(count);
  try {
    const op = n > 0 ? nav.setAppBadge(n) : nav.clearAppBadge();
    if (op && typeof op.catch === "function") op.catch(() => {});
  } catch {
    return "unsupported";
  }
  return n > 0 ? "set" : "cleared";
}

/**
 * Holder ikon-badget lig `count` og rydder det naar komponenten forsvinder (log ud).
 * null = tallet kendes ikke endnu (eller kunne ikke hentes): ikonet roeres ikke, saa
 * et tal fra den seneste push ikke forsvinder, mens spillet aabner.
 */
export function useAppBadge(count: number | null): void {
  useEffect(() => {
    if (count !== null) syncAppBadge(count);
  }, [count]);
  useEffect(() => () => {
    syncAppBadge(0);
  }, []);
}
