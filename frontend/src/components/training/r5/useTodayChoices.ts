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
    const res = await apiFetch(API, {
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

/** Den dag er trænet, eller dagsvalg er slået fra: et ældre valg kan ikke længere ændre noget (ID-35). */
const NOTHING_TO_CLEAR: ReadonlySet<string | undefined> = new Set(["train_now_locked", "feature_disabled"]);

export function useTodaySaves({ choices, plans, onProgram, hasToday, reloadForecast, reloadWeek }: {
  choices: TodayChoicesState;
  plans: PlanWrites;
  /** Har rytteren sit eget program (ugeprogram, gruppe, ugeblokke, rotation eller ugerytme)? */
  onProgram: (riderId: string) => boolean;
  /** Har rytteren et valg for i dag efter det, siden viser? Bruges kun, når valgene ikke kunne hentes. */
  hasToday: (riderId: string) => boolean;
  reloadForecast: () => Promise<void>;
  reloadWeek: () => Promise<void>;
}) {
  const { date, latest, save, reload } = choices;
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

  // Trykkes der, før dagens valg er hentet, ventes der på dem: ellers stod et ældre valg i vejen uden at være set.
  const olderAmong = async (riderIds: string[]) => {
    const now = await latest();
    return { day: date ?? now.date, older: riderIds.filter((id) => (now.choices ? now.choices.has(id) : hasToday(id))) };
  };

  /** Kan et ældre valg ikke fjernes, fordi dagen er trænet eller slut, er det faste valg stadig gemt (ID-35 og ID-38). */
  const afterClear = async (result: SaveResult, day: string | null): Promise<SaveResult> => {
    const harmless = NOTHING_TO_CLEAR.has(result.error) || (result.error === "invalid_date" && (await latest()).date !== day);
    return harmless ? { ok: true } : result;
  };

  /** Uden program er trykket hans faste valg. Et ældre "Kun denne dag"-valg for i dag viger for det (ID-17). */
  const dropToday = async (riderIds: string[]): Promise<SaveResult> => {
    const { day, older } = await olderAmong(riderIds);
    if (older.length === 0) return { ok: true };
    const result = await plans.queuePlanWrite(older, () => save(older, null, day));
    await settle(result.ok);
    return afterClear(result, day);
  };

  const savePlan = async (riderId: string, dayType: string, session: string | null = null, effort: EffortLevel | null = null): Promise<SaveResult> => {
    if (onProgram(riderId)) {
      const write = writeForPlanToday(dayType, session, effort);
      return write ? saveToday(riderId, write) : { ok: false, error: "failed" };
    }
    const result = await plans.setPlan(riderId, dayType, session, effort);
    return result.ok ? dropToday([riderId]) : result;
  };

  const removePlan = async (riderId: string): Promise<SaveResult> => {
    if (onProgram(riderId)) return saveToday(riderId, null);
    const result = await plans.clearPlan(riderId);
    return result.ok ? dropToday([riderId]) : result;
  };

  /** Holdlinjen og "Sæt for gruppe": de faste valg og dagens valg efter hinanden, og ét samlet svar. */
  const saveTeam = async (fixed: TeamPlan[], today: TodayCall[]): Promise<TeamResult> => {
    const errors = new Map<string, string | null>(); // null = gemt
    setTeamBusy(true);
    try {
      for (const { ids, dayType, session, effort } of fixed) {
        const answer = await plans.setPlanBulk(ids, dayType, session, effort);
        for (const id of ids) errors.set(id, null);
        for (const { riderId, error } of answer.failed) errors.set(riderId, error);
      }
      const { day, older } = await olderAmong([...errors.keys()].filter((id) => errors.get(id) === null));
      const dated: TodayCall<TodayWrite | null>[] = [...inChunks({ ids: older, write: null }), ...today];
      let refused = [...errors.values()].some((error) => error !== null);
      for (const { ids, write } of dated) {
        const answer = await plans.queuePlanWrite(ids, () => save(ids, write, day));
        refused ||= !answer.ok;
        const result = write ? answer : await afterClear(answer, day);
        for (const id of ids) errors.set(id, result.ok ? null : result.error ?? "failed");
      }
      if (dated.length > 0) await settle(!refused);
    } finally {
      setTeamBusy(false);
    }
    const failed = [...errors].flatMap(([riderId, error]) => (error === null ? [] : [{ riderId, error }]));
    return { applied: errors.size - failed.length, failed };
  };

  return { saveToday, dropToday, savePlan, removePlan, saveTeam, teamBusy };
}
