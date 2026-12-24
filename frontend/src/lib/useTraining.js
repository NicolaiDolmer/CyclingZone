// useTraining — frontend-state for progression L2 teaser (#1163) + daglig træning (#1305).
//
// Henter holdets træningsstate (slots + per-rytter aktiv plan + eget team-id + daglig
// kørsel + condition + progress) fra backend, og eksponerer setPlan/clearPlan/runToday.
// Spejler useScouting (#1138). Effekten lander ved sæson-skift (gated bag #1137).

import { useState, useEffect, useCallback, useRef } from "react";
import { authHeaders } from "./supabase"; // #4348: kanonisk kopi
import { apiFetch } from "./apiFetch.ts"; // #5242: Retry-After-respekt + centraliseret 401-vej
import { logEvent } from "./logEvent";
import { aggregateTrainingRuns } from "./trainingDailyReceipt.ts";

import { TrainingPlanWrites } from "./instantFeedback.ts";

const API = import.meta.env.VITE_API_URL;

export function useTraining() {
  const [slots, setSlots] = useState(null);       // { total, used, remaining } | null
  const [plans, setPlans] = useState({});         // { <rider_id>: { focus, intensity } }
  const [teamId, setTeamId] = useState(null);
  const [enabled, setEnabled] = useState(false);  // daglig træning aktiveret
  const [todayRun, setTodayRun] = useState(null); // { executed_by, bonus_applied, report, tick_date, created_at } | null
  const [condition, setCondition] = useState({}); // { <rider_id>: { form, fatigue, injured_until, risk } }
  const [progress, setProgress] = useState({});   // { <rider_id>: { ability } }
  const [capped, setCapped] = useState({});       // { <rider_id>: [ability] } — evner på livstidsloftet (#2578; kun nøgler, aldrig tal)
  // #7947: { <rider_id>: { <evne>: { xp, price } } } kun når XP er tændt; null = dagens procent-visning.
  const [xpBar, setXpBar] = useState(/** @type {Record<string, Record<string, { xp: number, price: number }>> | null} */ (null));
  const [trainability, setTrainability] = useState({}); // { <rider_id>: { <focus>: 'strength'|'limited'|'blocked' } } (#1974)
  const [smartDefaultFocus, setSmartDefaultFocus] = useState({}); // { <rider_id>: <focus> } — type-matchet default (#1894)
  const [weekPlan, setWeekPlanState] = useState(null); // holdets ugerytme { mon:{intensity}, ..., sun:{intensity} } | null (#1895)
  const [riderWeekPlans, setRiderWeekPlansState] = useState({}); // { <rider_id>: {mon:{intensity},...} } — pr-rytter-override (#1895 PR 2)
  const [racingToday, setRacingToday] = useState({}); // { <rider_id>: { race } } - #3459 V3, leveres kun bag race_day_development_enabled (#4375)
  // #4851: { <rider_id>: { today, todayIsRaceDay, spark[], avg, best, days,
  // contributions } }. Feltet UDELADES helt af /api/training/me naar
  // training_score_visible er off, saa null = "fladen viser ingen score".
  const [trainingScore, setTrainingScore] = useState(null);
  // #4847: knappens aabne-tilstand. null = `training_tick_per_race_day` er OFF (feltet
  // leveres slet ikke af /api/training/me), altsaa den gamle "Train today"-adfaerd.
  // Sat = { open, reason, gameDays, opensAtHour }: knappen aabner foerst naar dagens
  // sidste loeb er lukket — PRAECIS samme betingelse som cron-sweepen.
  const [dayClose, setDayClose] = useState(null);
  // #3643 (ejer 19/9): true = telefonen tegner den NYE loebsdags-tabel, false =
  // den mobil-visning der staar i prod i dag. Serveren evaluerer flaget
  // (training_mobile_table, stadie beta) mod viewerens beta-status; klienten
  // beder aldrig om en bestemt visning. Default false = fail-safe gammel visning.
  const [mobileTable, setMobileTable] = useState(false);
  const [dailyReceiptEnabled, setDailyReceiptEnabled] = useState(false);
  // #6110 S26: true = Today-fanen faar "Dagens beslutning"-kortet. Default false.
  const [decisionCard, setDecisionCard] = useState(false);
  // #6110 S26: { <rider_id>: dage i traek >= 70 } | null (kun med flaget on; null = vis streg).
  const [fatigueDays70, setFatigueDays70] = useState(/** @type {Record<string, number> | null} */ (null));
  // #7947 PR 3: true = serveren tillader Let/Mellem/Haard pr. session (training_effort_levels).
  // Feltet `effortLevels` mangler indtil API'et sender det; saa er det false = som i dag.
  const [effortLevels, setEffortLevels] = useState(false);
  const [loading, setLoading] = useState(true);
  // Spor 9 (5/12): true when the first read failed and nothing has loaded yet. Without it a
  // failed read left `enabled` false, and the page said training was paused (wrong info).
  const [loadError, setLoadError] = useState(false);
  const hasLoaded = useRef(false);
  const [savingIds, setSavingIds] = useState(() => new Set());
  const [pendingChoices, setPendingChoices] = useState(() => new Map());
  const [planWrites] = useState(() => new TrainingPlanWrites());
  const readGeneration = useRef(0);
  const queuePlanWrite = useCallback((ids, action) =>
    planWrites.enqueue(ids, action, () => setSavingIds(planWrites.savingIds)), [planWrites]);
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

  const refresh = useCallback(async () => {
    const read = ++readGeneration.current;
    const revision = planWrites.revision;
    const headers = await authHeaders();
    if (!headers) { setLoading(false); return; }
    try {
      // #5242: apiFetch — en 429/401-byge (rytterskift, mange faner) skal ikke
      // overskrive den viste state; "limited"/"unauthorized" beholder den bare.
      const res = await apiFetch(`${API}/api/training/me`, { headers });
      if (res.limited || res.unauthorized) return;
      if (!res.ok && !hasLoaded.current) setLoadError(true);
      if (res.ok && read === readGeneration.current) {
        hasLoaded.current = true;
        setLoadError(false);
        const data = res.data;
        if (planWrites.acceptsRead(revision)) {
          setSlots(data.slots ?? null);
          setPlans(data.plans ?? {});
        }
        setTeamId(data.teamId ?? null);
        setEnabled(data.enabled ?? false);
        setDailyReceiptEnabled(data.dailyReceiptEnabled === true);
        // #6030 removed the raw-run renderer. A missing/off legacy flag must not
        // change the shape consumed by the remaining daily receipt (#6314).
        setTodayRun(aggregateTrainingRuns(data.todayRuns ?? (data.todayRun ? [data.todayRun] : []))[0] ?? null);
        setCondition(data.condition ?? {});
        setProgress(data.progress ?? {});
        setCapped(data.capped ?? {});
        setXpBar(/** @type {{ xp_bar?: Record<string, Record<string, { xp: number, price: number }>> }} */ (data).xp_bar ?? null);
        setTrainability(data.trainability ?? {});
        setSmartDefaultFocus(data.smartDefaultFocus ?? {});
        setWeekPlanState(data.weekPlan ?? null);
        setRiderWeekPlansState(data.riderWeekPlans ?? {});
        // #3459 V3 / #4375: feltet er kun til stede når race_day_development_enabled
        // er on for brugeren (api.js udelader det helt ellers) - `?? {}` giver samme
        // "ingen badge for nogen" tomme-state uanset om feltet mangler eller er tomt.
        setRacingToday(data.racingToday ?? {});
        // #4851: null naar feltet mangler (flag off) — IKKE {} — saa fladerne
        // kan skelne "slukket" fra "taendt, men ingen data endnu".
        setTrainingScore(data.trainingScore ?? null);
        // #4847: feltet mangler HELT naar flaget er off → null = gammel adfaerd.
        setDayClose(data.dayClose ?? null);
        // #3643: `=== true` og ikke `?? false` — et aeldre backend-svar uden
        // feltet, eller en vaerdi der ikke er en boolean, skal give den GAMLE
        // visning, ikke en halv ny flade.
        setMobileTable(data.mobileTable === true);
        setDecisionCard(/** @type {{ decisionCard?: boolean }} */ (data).decisionCard === true);
        setFatigueDays70(/** @type {{ fatigueDays70?: Record<string, number> }} */ (data).fatigueDays70 ?? null);
        setEffortLevels(/** @type {{ effortLevels?: boolean }} */ (data).effortLevels === true);
      }
    } catch {
      /* netværk — behold tidligere state */
      if (!hasLoaded.current) setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [planWrites]);

  useEffect(() => { refresh(); }, [refresh]);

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
    if (data.slots) setSlots(data.slots);
    // Serveren returnerer det par den faktisk skrev — vi gætter ikke på det
    // lokalt, netop fordi udledningen (fx hvilket fokus en hviledag bevarer)
    // bor server-side.
    if (data.plan) setPlans((prev) => ({ ...prev, [riderId]: data.plan }));
    // Pillar-event (#1168): trænings-funnellen til go/no-go. Consent-gated i logEvent.
    logEvent("training_focus_set", { dayType, session });
    return { ok: true };
  }), [writeWithDraft]);

  // Fjern en træningsfokus (frigør slottet). Returnerer { ok, error? }.
  const clearPlan = useCallback((riderId) => queuePlanWrite([riderId], async () => {
    try {
      const headers = await authHeaders();
      if (!headers) return { ok: false, error: "auth" };
      const res = await apiFetch(`${API}/api/training/${riderId}`, { method: "DELETE", headers });
      const data = res.data || {};
      if (!res.ok) return { ok: false, error: data.error || "failed" };
      if (data.slots) setSlots(data.slots);
      setPlans((prev) => { const next = { ...prev }; delete next[riderId]; return next; });
      return { ok: true };
    } catch {
      return { ok: false, error: "network" };
    }
  }), [queuePlanWrite]);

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
      return await queuePlanWrite(ids, async () => {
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
        if (data.plans) setPlans(data.plans);
        if (data.slots) setSlots(data.slots);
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
    } catch {
      return { ok: false, applied: 0, failed: ids.map((riderId) => ({ riderId, error: "network" })), error: "network" };
    } finally {
      setBulkApplying(false);
    }
  }, [queuePlanWrite]);

  const planFor = useCallback((riderId) => plans[riderId] ?? null, [plans]);

  // #1895 PR 1: sæt/opdatér holdets ugentlige træningsrytme (7 ugedags-nøgler,
  // valideret backend-side). Rører ALDRIG fokus. Returnerer { ok, error? }.
  const [savingWeekPlan, setSavingWeekPlan] = useState(false);
  const setWeekPlan = useCallback(async (days) => {
    const headers = await authHeaders();
    if (!headers) return { ok: false, error: "auth" };
    setSavingWeekPlan(true);
    try {
      const res = await apiFetch(`${API}/api/training/week-plan`, {
        method: "PUT", headers, body: JSON.stringify({ days }),
      });
      const data = res.data || {};
      if (!res.ok) return { ok: false, error: data.error || "failed" };
      setWeekPlanState(data.weekPlan ?? days);
      logEvent("training_week_plan_set", {});
      return { ok: true };
    } catch {
      return { ok: false, error: "network" };
    } finally {
      setSavingWeekPlan(false);
    }
  }, []);

  // Fjern holdets ugerytme (tilbage til flad sæson-intensitet hver dag). Returnerer { ok, error? }.
  const clearWeekPlan = useCallback(async () => {
    const headers = await authHeaders();
    if (!headers) return { ok: false, error: "auth" };
    setSavingWeekPlan(true);
    try {
      const res = await apiFetch(`${API}/api/training/week-plan`, { method: "DELETE", headers });
      const data = res.data || {};
      if (!res.ok) return { ok: false, error: data.error || "failed" };
      setWeekPlanState(null);
      return { ok: true };
    } catch {
      return { ok: false, error: "network" };
    } finally {
      setSavingWeekPlan(false);
    }
  }, []);

  // #1895 PR 2: sæt/opdatér ÉN rytters egen ugerytme-override (vinder over holdets
  // rytme for netop denne rytter). Rører ALDRIG fokus. Returnerer { ok, error? }.
  const [savingRiderWeekPlanId, setSavingRiderWeekPlanId] = useState(null);
  const setRiderWeekPlan = useCallback(async (riderId, days) => {
    const headers = await authHeaders();
    if (!headers) return { ok: false, error: "auth" };
    setSavingRiderWeekPlanId(riderId);
    try {
      const res = await apiFetch(`${API}/api/training/week-plan/${riderId}`, {
        method: "PUT", headers, body: JSON.stringify({ days }),
      });
      const data = res.data || {};
      if (!res.ok) return { ok: false, error: data.error || "failed" };
      setRiderWeekPlansState((prev) => ({ ...prev, [riderId]: data.days ?? days }));
      logEvent("training_rider_week_plan_set", {});
      return { ok: true };
    } catch {
      return { ok: false, error: "network" };
    } finally {
      setSavingRiderWeekPlanId(null);
    }
  }, []);

  // Fjern én rytters egen ugerytme-override (tilbage til holdets rytme). Returnerer { ok, error? }.
  const clearRiderWeekPlan = useCallback(async (riderId) => {
    const headers = await authHeaders();
    if (!headers) return { ok: false, error: "auth" };
    setSavingRiderWeekPlanId(riderId);
    try {
      const res = await apiFetch(`${API}/api/training/week-plan/${riderId}`, { method: "DELETE", headers });
      const data = res.data || {};
      if (!res.ok) return { ok: false, error: data.error || "failed" };
      setRiderWeekPlansState((prev) => { const next = { ...prev }; delete next[riderId]; return next; });
      return { ok: true };
    } catch {
      return { ok: false, error: "network" };
    } finally {
      setSavingRiderWeekPlanId(null);
    }
  }, []);

  // Kør daglig træning (POST /api/training/run-today). Returnerer { ok, tickDate, report }
  // ved succes, null ved 409 (allerede kørt / deaktiveret / ingen sæson), eller { ok: false }.
  const runToday = useCallback(async () => {
    const headers = await authHeaders();
    if (!headers) return { ok: false, error: "auth" };
    setRunning(true);
    try {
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
  }, [refresh]);

  return {
    slots, plans, teamId, enabled, todayRun, condition, progress, capped, xpBar, trainability, smartDefaultFocus, trainingScore,
    weekPlan, savingWeekPlan, loading, loadError, savingIds, pendingChoices, running, bulkApplying,
    riderWeekPlans, savingRiderWeekPlanId, racingToday, dayClose, mobileTable, decisionCard, fatigueDays70, dailyReceiptEnabled, effortLevels,
    setPlan, setPlanBulk, clearPlan, planFor, runToday, refresh, setWeekPlan, clearWeekPlan,
    queuePlanWrite, writeWithDraft, // #9173: dagens valg gemmes i samme kø
    setRiderWeekPlan, clearRiderWeekPlan,
  };
}
