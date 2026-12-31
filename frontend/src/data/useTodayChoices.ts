// #9173 og #8026 · Dagens valg på I dag (ejer 16/12: med eget program gælder en ændring kun i dag).
//
// Henter og gemmer holdets dagsvalg og er sidens ene kilde til dem. Om et tryk er dagens valg eller rytterens faste
// valg, afgøres i components/training/r5/useTodaySaves.ts. Træningssiden er ikke flyttet til Query endnu
// (docs/FRONTEND_DATA_RULES.md), så hooken holder selv svaret; kaldene bor her, så siden ikke selv henter.
import { useCallback, useEffect, useRef, useState } from "react";
import { authHeaders } from "../lib/supabase.ts";
import { planSaveFetch } from "../lib/planSaveFetch.ts";
import { saveResultOf } from "../lib/previousDateSettling.ts";
import type { RecentOverride } from "../components/training/r5/dayOverrideModel.ts";
import {
  choicesOn, withSavedChoices, withoutChoices, type ChoiceRow, type TodayChoices, type TodayWrite,
} from "../components/training/r5/todayChoiceModel.ts";

const API = "/api/training/programs/day-overrides";
const SOURCE = { source: "training-day-override" };

export type SaveResult = { ok: boolean; error?: string };
type Answer = { enabled?: boolean; today?: string; overrides?: ChoiceRow[]; recent?: RecentOverride[] } | null;
type Loaded = { enabled: boolean | null; today: string | null; choices: TodayChoices | null; recent: RecentOverride[] };

export type TodayChoicesState = Loaded & {
  /** Datoen, siden viser, og den eneste, et tryk gemmes for (ID-38). */
  date: string | null;
  /** Valgene og datoen lige nu. Er de ikke hentet endnu, ventes der på dem; kunne de ikke hentes, prøves der igen. */
  latest: () => Promise<{ choices: TodayChoices | null; date: string | null }>;
  save: (riderIds: string[], write: TodayWrite | null, date: string | null) => Promise<SaveResult>;
  reload: () => Promise<void>;
};

const WAITING: Loaded = { enabled: null, today: null, choices: null, recent: [] };

/** `forecastDate` er prognosens dato: den bruges, til serveren har svaret, og et skifte dér henter valgene igen. */
export function useTodayChoices({ forecastDate }: { forecastDate: string | null | undefined }): TodayChoicesState {
  const [loaded, setLoaded] = useState<Loaded>(WAITING);
  const now = useRef<Loaded>(WAITING);
  // Et svar, der blev bedt om før et gem eller en nyere hentning, er gammelt og smides væk.
  const version = useRef(0);
  const apply = useCallback((next: Loaded) => { now.current = next; setLoaded(next); }, []);

  const reload = useCallback(async () => {
    const mine = ++version.current;
    const headers = await authHeaders();
    if (!headers) return;
    // Samme tidsgrænse som et gem: hentningen kan ske inde i et gem og må ikke holde køen (#8389).
    const res = await planSaveFetch(API, { headers }, SOURCE);
    if (mine !== version.current) return;
    const data = res.data as Answer;
    if (!res.ok || typeof data?.enabled !== "boolean") {
      // Kunne ikke hentes: knapperne virker stadig, serveren afgør trykket, og valgene læses fra prognosen.
      if (now.current.enabled === null) apply({ ...WAITING, enabled: true });
      return;
    }
    const today = data.today ?? null;
    apply({
      enabled: data.enabled, today, choices: data.enabled && today ? choicesOn(data.overrides, today) : new Map(),
      recent: Array.isArray(data.recent) ? data.recent : [],
    });
  }, [apply]);

  const first = useRef<Promise<void> | null>(null);
  useEffect(() => { first.current = reload(); }, [reload]);
  useEffect(() => {
    if (forecastDate && now.current.today && forecastDate !== now.current.today) void reload();
  }, [forecastDate, reload]);

  const latest = useCallback(async () => {
    await first.current;
    if (!now.current.choices) await reload();
    return { choices: now.current.choices, date: now.current.today ?? forecastDate ?? null };
  }, [forecastDate, reload]);

  /** Gem ét valg for rytterne på `date`, eller fjern det (null). */
  const save = useCallback(async (riderIds: string[], write: TodayWrite | null, date: string | null): Promise<SaveResult> => {
    if (!date) return { ok: false, error: "failed" };
    version.current += 1;
    const headers = await authHeaders();
    if (!headers) return { ok: false, error: "auth" };
    const res = await planSaveFetch(API, {
      method: write ? "PUT" : "DELETE", headers, body: JSON.stringify({ riderIds, date, ...(write ?? {}) }),
    }, SOURCE);
    const result = saveResultOf(res);
    version.current += 1;
    const { choices, today } = now.current;
    // Kender siden ikke valgene, eller siger serveren, at datoen ikke gælder mere, hentes dagen og valgene igen.
    if (!choices || !today || result.error === "invalid_date") await reload();
    else if (result.ok && today === date) {
      const rows = (res.data as { overrides?: ChoiceRow[] } | null)?.overrides ?? [];
      apply({ ...now.current, choices: write ? withSavedChoices(choices, rows, date) : withoutChoices(choices, riderIds) });
    }
    return result;
  }, [apply, reload]);

  return { ...loaded, date: loaded.today ?? forecastDate ?? null, latest, save, reload };
}
