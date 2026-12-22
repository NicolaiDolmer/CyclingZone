// #9173 og #8026 · Dagens valg på I dag (ejer 16/12: med eget program gælder en ændring kun i dag).
//
// `useTodayChoices` henter holdets dagsvalg én gang og er sidens ene kilde til dem. `useTodaySaves` er
// stedet, hvor det afgøres, om et tryk er dagens valg (rytteren har eget program) eller hans faste valg
// (uden program), så alle knapper på siden følger samme regel. Et gem er først færdigt, når prognosen er
// hentet igen: så viser rækken, hvad der trænes, i samme øjeblik som "Gemt".
import { useCallback, useEffect, useRef, useState } from "react";
import { authHeaders } from "../../../lib/supabase";
import { apiFetch } from "../../../lib/apiFetch.ts";
import { saveResultOf } from "../../../lib/previousDateSettling.ts";
import type { RecentOverride } from "./dayOverrideModel.ts";
import {
  choicesOn, inChunks, withSavedChoices, withoutChoices, writeForPlanToday, type ChoiceRow, type TodayCall, type TodayChoices, type TodayWrite,
} from "./todayChoiceModel.ts";
import { PROGRAM_CHOICE, type EffortLevel } from "./todayR5Model.ts";

const API = "/api/training/programs/day-overrides";
const SOURCE = { source: "training-day-override" };

export type SaveResult = { ok: boolean; error?: string };
type Answer = { enabled?: boolean; today?: string; overrides?: ChoiceRow[]; recent?: RecentOverride[] } | null;
type Loaded = { enabled: boolean | null; today: string | null; choices: TodayChoices | null; recent: RecentOverride[] };

export type TodayChoicesState = Loaded & {
  /** Datoen, siden viser, og den eneste, et tryk gemmes for (ID-38). */
  date: string | null;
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
    const res = await apiFetch(API, { headers }, SOURCE);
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

  useEffect(() => { void reload(); }, [reload]);
  useEffect(() => {
    if (forecastDate && now.current.today && forecastDate !== now.current.today) void reload();
  }, [forecastDate, reload]);

  /** Gem ét valg for rytterne på `date`, eller fjern det (null). */
  const save = useCallback(async (riderIds: string[], write: TodayWrite | null, date: string | null): Promise<SaveResult> => {
    if (!date) return { ok: false, error: "failed" };
    version.current += 1;
    const headers = await authHeaders();
    if (!headers) return { ok: false, error: "auth" };
    const res = await apiFetch(API, {
      method: write ? "PUT" : "DELETE", headers, body: JSON.stringify({ riderIds, date, ...(write ?? {}) }),
    }, SOURCE);
    const result = saveResultOf(res);
    version.current += 1;
    const { choices, today } = now.current;
    if (!choices || !today) await reload();
    else if (result.ok && today === date) {
      const rows = (res.data as { overrides?: ChoiceRow[] } | null)?.overrides ?? [];
      apply({ ...now.current, choices: write ? withSavedChoices(choices, rows, date) : withoutChoices(choices, riderIds) });
    }
    return result;
  }, [apply, reload]);

  return { ...loaded, date: loaded.today ?? forecastDate ?? null, save, reload };
}

/** Sidens gemme-kald for det faste valg og køen (useTraining). */
export type PlanWrites = {
  setPlan: (riderId: string, dayType: string, session: string | null, effort: EffortLevel | null) => Promise<SaveResult>;
  clearPlan: (riderId: string) => Promise<SaveResult>;
  setPlanBulk: (riderIds: string[], dayType: string, session: string | null, effort: EffortLevel | null) =>
    Promise<{ applied: number; failed: Array<{ riderId: string; error: string }> }>;
  queuePlanWrite: <T>(riderIds: string[], action: () => Promise<T>) => Promise<T>;
  writeWithDraft: (riderId: string, choice: string | undefined, action: () => Promise<SaveResult>) => Promise<SaveResult>;
  refresh: () => Promise<void>;
};
export type TeamPlan = { ids: string[]; dayType: string; session: string | null; effort: EffortLevel | null };
export type TeamResult = { applied: number; failed: Array<{ riderId: string; error: string }> };

export function useTodaySaves({ choices, plans, onProgram, hasToday, reloadForecast, reloadWeek }: {
  choices: TodayChoicesState;
  plans: PlanWrites;
  /** Har rytteren sit eget program (ugeprogram, gruppe, ugeblokke, rotation eller ugerytme)? */
  onProgram: (riderId: string) => boolean;
  /** Har rytteren et valg for i dag? */
  hasToday: (riderId: string) => boolean;
  reloadForecast: () => Promise<void>;
  reloadWeek: () => Promise<void>;
}) {
  const { date, save, reload } = choices;
  const [teamBusy, setTeamBusy] = useState(false);

  // Efter et gem: rækken, de fem pas og linjen om løb eller grænse regnes af prognosen. Blev noget afvist, kan alt
  // være skiftet (midnat, Træn nu, en anden enhed), så siden hentes igen og viser det, der stadig gælder.
  const settle = async (ok: boolean) => {
    void reloadWeek();
    await Promise.all(ok ? [reloadForecast()] : [reloadForecast(), reload(), plans.refresh()]);
  };

  const saveToday = async (riderId: string, write: TodayWrite | null): Promise<SaveResult> => {
    const picked = write === null ? PROGRAM_CHOICE : "session" in write ? write.session : undefined;
    const result = await plans.writeWithDraft(riderId, picked, () => save([riderId], write, date));
    await settle(result.ok);
    return result;
  };

  // Uden program er trykket hans faste valg. Et ældre "Kun denne dag"-valg for i dag viger for det (ID-17).
  const dropOlder = async (riderIds: string[]): Promise<SaveResult> => {
    const older = riderIds.filter(hasToday);
    if (older.length === 0) return { ok: true };
    const result = await plans.queuePlanWrite(older, () => save(older, null, date));
    await settle(result.ok);
    return result;
  };

  const savePlan = async (riderId: string, dayType: string, session: string | null = null, effort: EffortLevel | null = null): Promise<SaveResult> => {
    if (onProgram(riderId)) {
      const write = writeForPlanToday(dayType, session, effort);
      return write ? saveToday(riderId, write) : { ok: false, error: "failed" };
    }
    const result = await plans.setPlan(riderId, dayType, session, effort);
    return result.ok ? dropOlder([riderId]) : result;
  };

  const removePlan = async (riderId: string): Promise<SaveResult> => {
    if (onProgram(riderId)) return saveToday(riderId, null);
    const result = await plans.clearPlan(riderId);
    return result.ok ? dropOlder([riderId]) : result;
  };

  /** Holdlinjen og "Sæt for gruppe": de faste valg og dagens valg efter hinanden, og ét samlet svar. */
  const saveTeam = async (fixed: TeamPlan[], today: TodayCall[]): Promise<TeamResult> => {
    const failed: TeamResult["failed"] = [];
    const saved: string[] = [];
    const count = (ids: string[], refused: TeamResult["failed"]) => {
      const out = new Set(refused.map((f) => f.riderId));
      failed.push(...refused);
      saved.push(...ids.filter((id) => !out.has(id)));
    };
    setTeamBusy(true);
    try {
      for (const call of fixed) count(call.ids, (await plans.setPlanBulk(call.ids, call.dayType, call.session, call.effort)).failed);
      const older = saved.splice(0);
      const dated: TodayCall<TodayWrite | null>[] = [...inChunks({ ids: older.filter(hasToday), write: null }), ...today];
      saved.push(...older.filter((id) => !hasToday(id)));
      for (const { ids, write } of dated) {
        const result = await plans.queuePlanWrite(ids, () => save(ids, write, date));
        count(ids, result.ok ? [] : ids.map((riderId) => ({ riderId, error: result.error ?? "failed" })));
      }
      if (dated.length > 0) await settle(failed.length === 0);
    } finally {
      setTeamBusy(false);
    }
    return { applied: saved.length, failed };
  };

  return { saveToday, savePlan, removePlan, saveTeam, teamBusy };
}
