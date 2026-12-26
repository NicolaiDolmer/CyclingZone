// useTraining — frontend-state for progression L2 teaser (#1163) + daglig træning (#1305).
//
// Henter holdets træningsstate (slots + per-rytter aktiv plan + eget team-id + daglig
// kørsel + condition + progress) fra backend, og eksponerer setPlan/clearPlan/runToday.
// Spejler useScouting (#1138). Effekten lander ved sæson-skift (gated bag #1137).

import { useState, useCallback, useMemo } from "react";
import { authHeaders } from "./supabase"; // #4348: kanonisk kopi
import { apiFetch } from "./apiFetch.ts"; // #5242: Retry-After-respekt + centraliseret 401-vej
import { logEvent } from "./logEvent";
import { trainingView, without } from "./trainingView.ts";
import { useTrainingData } from "../data/trainingData.ts";

const API = import.meta.env.VITE_API_URL;

export function useTraining() {
  // #8389: svaret bor i datalaget. Det sidst sete vises straks, det friske hentes ved hvert besøg,
  // og et gem retter det huskede svar (`patch`), så siden aldrig viser en plan fra før gemmet.
  const { data, fresh, loading, failed: loadError, refreshFailed, reading, readAt, refresh, whenFresh, patch, writes: planWrites } = useTrainingData();
  const view = useMemo(() => trainingView(data), [data]);
  const { plans } = view;
  const [queuedIds, setSavingIds] = useState(() => new Set());
  const [waitingIds, setWaitingIds] = useState(/** @type {string[]} */ ([]));
  const savingIds = useMemo(() => (waitingIds.length ? new Set([...queuedIds, ...waitingIds]) : queuedIds), [queuedIds, waitingIds]);
  const [pendingChoices, setPendingChoices] = useState(() => new Map());
  // #8389: intet gemmes oven på et gammelt svar. Alle gem venter på besøgets friske svar først.
  // Er det allerede friskt, lægges gemmet i køen med det samme, præcis som før.
  const queuePlanWrite = useCallback((ids, action) => {
    const enqueue = () => planWrites.enqueue(ids, action, () => setSavingIds(planWrites.savingIds));
    const ready = whenFresh();
    if (ready === true) return enqueue();
    // Rytteren står som "gemmer" fra trykket, også mens der ventes.
    setWaitingIds((previous) => [...previous, ...ids]);
    return ready.then((ok) => (ok ? enqueue() : { ok: false, error: "network" })).finally(() => setWaitingIds((previous) => {
      const next = [...previous];
      for (const id of ids) next.splice(next.indexOf(id), 1);
      return next;
    }));
  }, [planWrites, whenFresh]);
  // Vælgeren viser det trykkede, til svaret er her (#8714). Delt af det faste valg og dagens valg (#9173).
  // `choice` udeladt = trykket skifter ikke træningen, så vælgeren står, som den er.
  const writeWithDraft = useCallback(async (riderId, choice, action) => {
    const draft = { choice };
    if (choice) setPendingChoices((previous) => new Map(previous).set(riderId, draft));
    try {
      return await queuePlanWrite([riderId], action);
    } catch {
      return { ok: false, error: "network" };
    } finally {
      setPendingChoices((previous) => {
        if (previous.get(riderId) !== draft) return previous;
        const next = new Map(previous);
        next.delete(riderId);
        return next;
      });
    }
  }, [queuePlanWrite]);
  const [running, setRunning] = useState(false);  // runToday kører
  const [bulkApplying, setBulkApplying] = useState(false); // bulk-apply kører (#1480)

  // Sæt/ændr rytterens DAG (#3762). Returnerer { ok, error? }.
  //   dayType : "rest" | "recovery" | "skill" | "training"
  //   session : sessionens nøgle, eller null på hvile-/restitutionsdage
  // Serveren udleder (focus, intensity) — intensiteten er ikke længere et frit
  // valg, den er en egenskab ved sessionen. Vi sender derfor ALDRIG en
  // intensitet herfra; ellers ville fladen kunne bede om et par der ikke findes.
  // #7947 PR 3: `effort` ("easy" | "normal" | "hard") sendes KUN naar indsatsvaelgeren valgte
  // et niveau; uden den er kaldet praecis som foer.
  /** @type {(riderId: string, dayType: string, session?: string | null, effort?: "easy" | "normal" | "hard" | null) => Promise<{ ok: boolean, error?: string }>} */
  const setPlan = useCallback((riderId, dayType, session = null, effort = null) => writeWithDraft(riderId, session ?? dayType, async () => {
    const headers = await authHeaders();
    if (!headers) return { ok: false, error: "auth" };
    const res = await apiFetch(`${API}/api/training/${riderId}`, {
      method: "POST", headers, body: JSON.stringify(effort ? { dayType, session, effort } : { dayType, session }),
    });
    const data = res.data || {};
    if (!res.ok) return { ok: false, error: data.error || "failed" };
    if (data.slots) patch((d) => ({ ...d, slots: data.slots }));
    // Serveren returnerer det par den faktisk skrev — vi gætter ikke på det
    // lokalt, netop fordi udledningen (fx hvilket fokus en hviledag bevarer)
    // bor server-side.
    if (data.plan) patch((d) => ({ ...d, plans: { ...d.plans, [riderId]: data.plan } }));
    // Pillar-event (#1168): trænings-funnellen til go/no-go. Consent-gated i logEvent.
    logEvent("training_focus_set", { dayType, session });
    return { ok: true };
  }), [writeWithDraft, patch]);

  // Fjern en træningsfokus (frigør slottet). Returnerer { ok, error? }.
  const clearPlan = useCallback((riderId) => queuePlanWrite([riderId], async () => {
    try {
      const headers = await authHeaders();
      if (!headers) return { ok: false, error: "auth" };
      const res = await apiFetch(`${API}/api/training/${riderId}`, { method: "DELETE", headers });
      const data = res.data || {};
      if (!res.ok) return { ok: false, error: data.error || "failed" };
      patch((d) => ({ ...d, slots: data.slots ?? d.slots, plans: without(d.plans, riderId) }));
      return { ok: true };
    } catch {
      return { ok: false, error: "network" };
    }
  }).catch(() => ({ ok: false, error: "network" })), [queuePlanWrite, patch]);

  // Bulk-anvend samme fokus+intensitet på flere ryttere (#1480/#1885). ÉT POST
  // mod /api/training/bulk — backend partitionerer mod ejerskab + slots og
  // upserter alle gyldige i én batch. Tidligere loopede vi ét POST pr. rytter,
  // hvilket sprængte marketWriteLimiter (30/min) på en fuld trup (30+) → de
  // sidste ryttere fik 429 og blev tabt ("det åd den ikke"). Returnerer
  // { ok, applied, failed: [{ riderId, error }] } — uændret kontrakt mod
  // TrainingPage, hvor failed = de oversprungne (ikke-ejet / ingen slots).
  // #3762: bulk saetter DAGEN paa en markering. `session` er enten en session,
  // null (hvile/restitution har ingen) eller "smart" (assistenten vaelger pr.
  // rytter, server-side, og roerer aldrig en rytter der har sit eget valg).
  /** @type {(riderIds: string[], dayType: string, session?: string | null, effort?: "easy" | "normal" | "hard" | null) => Promise<{ ok: boolean, applied: number, failed: { riderId: string, error: string }[], skippedHasPlan?: string[], error?: string }>} */
  const setPlanBulk = useCallback(async (riderIds, dayType, session = null, effort = null) => {
    const ids = Array.isArray(riderIds) ? riderIds : [];
    if (ids.length === 0) return { ok: true, applied: 0, failed: [] };
    setBulkApplying(true);
    try {
      const answer = await queuePlanWrite(ids, async () => {
        const headers = await authHeaders();
        if (!headers) return { ok: false, applied: 0, failed: [], error: "auth" };
        const res = await apiFetch(`${API}/api/training/bulk`, {
          method: "POST", headers, body: JSON.stringify(effort ? { riderIds: ids, dayType, session, effort } : { riderIds: ids, dayType, session }),
        });
        const data = res.data || {};
        if (!res.ok) {
          // Hele requestet fejlede (auth/validering/rate/5xx) → alle markeres fejlet,
          // så UI'et beholder dem valgt til et nyt forsøg.
          const error = data.error || "failed";
          return { ok: false, applied: 0, failed: ids.map((riderId) => ({ riderId, error })), error };
        }
        patch((d) => ({ ...d, plans: data.plans ?? d.plans, slots: data.slots ?? d.slots }));
        const applied = data.applied ?? 0;
        const skippedHasPlan = (data.skipped?.hasPlan) ?? []; // #1894 smart-mode: har allerede en plan
        const skipped = [
          ...((data.skipped?.notOwned) ?? []),
          ...((data.skipped?.noSlots) ?? []),
        ];
        const failed = skipped.map((riderId) => ({ riderId, error: "skipped" }));
        if (applied > 0) logEvent("training_focus_set_bulk", { dayType, session, applied });
        return { ok: failed.length === 0, applied, failed, skippedHasPlan };
      });
      // Kom det friske svar ikke, er intet sendt: så er alle fejlet, og siden siger det som ved en netfejl.
      if (!answer.failed) throw new Error("no fresh answer");
      return answer;
    } catch {
      return { ok: false, applied: 0, failed: ids.map((riderId) => ({ riderId, error: "network" })), error: "network" };
    } finally {
      setBulkApplying(false);
    }
  }, [queuePlanWrite, patch]);

  const planFor = useCallback((riderId) => plans[riderId] ?? null, [plans]);

  // #1895 PR 1: sæt/opdatér holdets ugentlige træningsrytme (7 ugedags-nøgler,
  // valideret backend-side). Rører ALDRIG fokus. Returnerer { ok, error? }.
  const [savingWeekPlan, setSavingWeekPlan] = useState(false);
  const setWeekPlan = useCallback(async (days) => {
    const headers = await authHeaders();
    if (!headers) return { ok: false, error: "auth" };
    setSavingWeekPlan(true);
    try {
      if (!(await whenFresh())) return { ok: false, error: "network" };
      const res = await apiFetch(`${API}/api/training/week-plan`, {
        method: "PUT", headers, body: JSON.stringify({ days }),
      });
      const data = res.data || {};
      if (!res.ok) return { ok: false, error: data.error || "failed" };
      patch((d) => ({ ...d, weekPlan: data.weekPlan ?? days }));
      logEvent("training_week_plan_set", {});
      return { ok: true };
    } catch {
      return { ok: false, error: "network" };
    } finally {
      setSavingWeekPlan(false);
    }
  }, [patch, whenFresh]);

  // Fjern holdets ugerytme (tilbage til flad sæson-intensitet hver dag). Returnerer { ok, error? }.
  const clearWeekPlan = useCallback(async () => {
    const headers = await authHeaders();
    if (!headers) return { ok: false, error: "auth" };
    setSavingWeekPlan(true);
    try {
      if (!(await whenFresh())) return { ok: false, error: "network" };
      const res = await apiFetch(`${API}/api/training/week-plan`, { method: "DELETE", headers });
      const data = res.data || {};
      if (!res.ok) return { ok: false, error: data.error || "failed" };
      patch((d) => ({ ...d, weekPlan: null }));
      return { ok: true };
    } catch {
      return { ok: false, error: "network" };
    } finally {
      setSavingWeekPlan(false);
    }
  }, [patch, whenFresh]);

  // #1895 PR 2: sæt/opdatér ÉN rytters egen ugerytme-override (vinder over holdets
  // rytme for netop denne rytter). Rører ALDRIG fokus. Returnerer { ok, error? }.
  const [savingRiderWeekPlanId, setSavingRiderWeekPlanId] = useState(null);
  const setRiderWeekPlan = useCallback(async (riderId, days) => {
    const headers = await authHeaders();
    if (!headers) return { ok: false, error: "auth" };
    setSavingRiderWeekPlanId(riderId);
    try {
      if (!(await whenFresh())) return { ok: false, error: "network" };
      const res = await apiFetch(`${API}/api/training/week-plan/${riderId}`, {
        method: "PUT", headers, body: JSON.stringify({ days }),
      });
      const data = res.data || {};
      if (!res.ok) return { ok: false, error: data.error || "failed" };
      patch((d) => ({ ...d, riderWeekPlans: { ...d.riderWeekPlans, [riderId]: data.days ?? days } }));
      logEvent("training_rider_week_plan_set", {});
      return { ok: true };
    } catch {
      return { ok: false, error: "network" };
    } finally {
      setSavingRiderWeekPlanId(null);
    }
  }, [patch, whenFresh]);

  // Fjern én rytters egen ugerytme-override (tilbage til holdets rytme). Returnerer { ok, error? }.
  const clearRiderWeekPlan = useCallback(async (riderId) => {
    const headers = await authHeaders();
    if (!headers) return { ok: false, error: "auth" };
    setSavingRiderWeekPlanId(riderId);
    try {
      if (!(await whenFresh())) return { ok: false, error: "network" };
      const res = await apiFetch(`${API}/api/training/week-plan/${riderId}`, { method: "DELETE", headers });
      const data = res.data || {};
      if (!res.ok) return { ok: false, error: data.error || "failed" };
      patch((d) => ({ ...d, riderWeekPlans: without(d.riderWeekPlans, riderId) }));
      return { ok: true };
    } catch {
      return { ok: false, error: "network" };
    } finally {
      setSavingRiderWeekPlanId(null);
    }
  }, [patch, whenFresh]);

  // Kør daglig træning (POST /api/training/run-today). Returnerer { ok, tickDate, report }
  // ved succes, null ved 409 (allerede kørt / deaktiveret / ingen sæson), eller { ok: false }.
  const runToday = useCallback(async () => {
    const headers = await authHeaders();
    if (!headers) return { ok: false, error: "auth" };
    setRunning(true);
    try {
      if (!(await whenFresh())) return { ok: false, error: "network" };
      const res = await apiFetch(`${API}/api/training/run-today`, { method: "POST", headers });
      const data = res.data || {};
      if (res.status === 409) {
        await refresh();
        return null;
      }
      if (!res.ok) return { ok: false, error: data.error || "failed" };
      // The POST report is a raw tick, not a date receipt. Retain the last
      // valid receipt until refresh publishes the normalized GET result.
      logEvent("training_run_today", { tickDate: data.tickDate, bonus_applied: data.bonus_applied });
      await refresh();
      return data;
    } catch {
      return { ok: false, error: "network" };
    } finally {
      setRunning(false);
    }
  }, [refresh, whenFresh]);

  return {
    ...view,
    // `fresh`: svaret er hentet til dette besøg. `refreshFailed`: det viste er fra sidst, og det friske udeblev.
    fresh, refreshFailed, reading, readAt,
    loading, loadError, savingIds, pendingChoices, running, bulkApplying, savingWeekPlan, savingRiderWeekPlanId,
    setPlan, setPlanBulk, clearPlan, planFor, runToday, refresh, setWeekPlan, clearWeekPlan,
    queuePlanWrite, writeWithDraft, // #9173: dagens valg gemmes i samme kø
    setRiderWeekPlan, clearRiderWeekPlan,
  };
}
