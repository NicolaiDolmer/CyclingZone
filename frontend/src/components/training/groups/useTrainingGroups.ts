// useTrainingGroups — klienten bag traeningsgrupper (#6000, beta).
//
// Serveren afgoer om funktionen findes for viewereren (stadie-flaget
// `training_groups` + felterne, evalueret mod beta-status server-side).
// `enabled` false = Plan-fanen er praecis som i dag.
//
// Efter en skrivning genindlaeses baade grupperne og useTraining (`onChanged`),
// saa rytternes felter har een sandhed paa siden (riderWeekPlans).
import { useCallback, useEffect, useState } from "react";
import { authHeaders } from "../../../lib/supabase";
import { apiFetch } from "../../../lib/apiFetch.ts";
import type { TrainingGroup } from "./trainingGroupsModel.ts";
import type { RotationWrite, WeekCellWrite } from "../r5/programR5Model.ts";

type GroupsResponse = { enabled?: boolean; groups?: TrainingGroup[] };
export type GroupsResult = { ok: boolean; error?: string; groups?: TrainingGroup[] };
export type GroupFatigueMode = "team" | "own" | "off";

export function useTrainingGroups({ onChanged }: { onChanged?: () => Promise<unknown> | void } = {}) {
  const [enabled, setEnabled] = useState(false);
  const [groups, setGroups] = useState<TrainingGroup[]>([]);
  const [busy, setBusy] = useState(false);
  // Spor 9 (5/12): until the first answer the tab must not say groups are off (wrong info).
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");

  const load = useCallback(async () => {
    const headers = await authHeaders();
    if (!headers) { setStatus((prev) => (prev === "ready" ? prev : "error")); return; }
    const res = await apiFetch("/api/training/groups", { headers }, { source: "training-groups" });
    if (!res.ok) { setStatus((prev) => (prev === "ready" ? prev : "error")); return; }
    setStatus("ready");
    const data = (res.data ?? {}) as GroupsResponse;
    setEnabled(data.enabled === true);
    setGroups(Array.isArray(data.groups) ? data.groups : []);
  }, []);

  useEffect(() => { load(); }, [load]);

  const send = useCallback(async (path: string, method: string, body?: unknown): Promise<GroupsResult> => {
    const headers = await authHeaders();
    if (!headers) return { ok: false, error: "auth" };
    setBusy(true);
    try {
      const res = await apiFetch(
        `/api/training/groups${path}`,
        { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
        { source: "training-groups" },
      );
      const data = (res.data ?? {}) as { error?: string; groups?: TrainingGroup[] };
      if (!res.ok) return { ok: false, error: data.error || "failed" };
      if (Array.isArray(data.groups)) setGroups(data.groups);
      else await load();
      await onChanged?.();
      return { ok: true, groups: data.groups };
    } catch {
      return { ok: false, error: "network" };
    } finally {
      setBusy(false);
    }
  }, [load, onChanged]);

  const create = useCallback((name: string, riderIds: string[]) => send("", "POST", { name, riderIds }), [send]);
  const update = useCallback(
    (id: string, patch: { name?: string; riderIds?: string[] }) => send(`/${id}`, "PATCH", patch), [send]);
  const remove = useCallback((id: string) => send(`/${id}`, "DELETE"), [send]);
  // slotIndex null = hele ugedagen; 0-4 = een loebsdag.
  const setCell = useCallback(
    (id: string, weekday: string, slotIndex: number | null, session: string, plan?: WeekCellWrite) =>
      send(`/${id}/cell`, "PUT", { weekday, slotIndex, session, ...plan }),
    [send],
  );
  const putProgram = useCallback((id: string, programKey: string) =>
    send(`/${id}/program`, "POST", { programKey }), [send]);
  const follow = useCallback((id: string, riderIds: string[]) => send(`/${id}/follow`, "POST", { riderIds }), [send]);
  const setFatigue = useCallback(
    (id: string, mode: GroupFatigueMode, own?: { threshold: number; fallback: string }) =>
      send(`/${id}/fatigue`, "PUT", mode === "own" ? { mode, ...own } : { mode }),
    [send],
  );

  const setRotation = useCallback(
    (id: string, change: RotationWrite) => send(`/${id}/rotation`, "PUT", change),
    [send],
  );

  const retry = useCallback(async () => { setStatus("loading"); await load(); }, [load]);

  return { enabled, status, retry, groups, busy, create, update, remove, setCell, putProgram, follow, setFatigue, setRotation, reload: load };
}

export type TrainingGroupsClient = ReturnType<typeof useTrainingGroups>;
