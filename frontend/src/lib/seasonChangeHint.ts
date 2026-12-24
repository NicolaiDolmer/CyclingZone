import type { SeasonChangeStatus } from "../data/seasonChange.ts";

// #9785 · Samme mønster som dashboardReserveHints.ts (#9181): det seneste svar om sæsonskiftet huskes pr. spiller på
// enheden. Er det nye svar ikke hentet endnu, holdes der plads til linjen, så siden ikke rykker, når den kommer.
// Det huskede vises aldrig, for kontakten kan være slukket og datoen flyttet siden.
export const SEASON_CHANGE_HINT_KEY = "cz_season_change_9785";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Det huskede skifte, hvis det stadig ligger forude. null = ukendt eller overstået: så holdes der ikke plads. */
export function readSeasonChangeHint(viewerId: string | null, nowMs: number, storage?: Store): SeasonChangeStatus | null {
  if (!viewerId) return null;
  try {
    const saved = JSON.parse((storage ?? globalThis.localStorage).getItem(SEASON_CHANGE_HINT_KEY) ?? "null") as
      { viewerId?: string; status?: SeasonChangeStatus } | null;
    return saved?.viewerId === viewerId && saved.status && Date.parse(saved.status.changeAt) > nowMs ? saved.status : null;
  } catch {
    return null; // blokeret lager eller en gammel form: som en enhed, der intet husker
  }
}

export function writeSeasonChangeHint(viewerId: string, status: SeasonChangeStatus | null, storage?: Store): void {
  try {
    const store = storage ?? globalThis.localStorage;
    if (status) store.setItem(SEASON_CHANGE_HINT_KEY, JSON.stringify({ viewerId, status }));
    else store.removeItem(SEASON_CHANGE_HINT_KEY);
  } catch {
    // blokeret lager: intet huskes
  }
}
