// useScouting — frontend-state for progression L1 (#1138) + server-estimater (#1162)
// + job-model-tilstand (#2244 Fase 3 Slice C).
//
// Henter holdets scout-state (slots + per-rytter niveau + eget team-id) fra
// backend én gang, og eksponerer:
//   • scout(riderId)        — start en scouting-handling på rytteren. Når
//                             scoutSystemEnabled er 'on' starter dette en job-model
//                             målrettet opgave (POST /api/scouting/assignments) der
//                             modner over dage (ingen øjeblikkelig niveau-ændring);
//                             ellers falder den tilbage til det gamle slots-kald
//                             (POST /api/scouting/:riderId).
//   • pendingFor(riderId)   — aktiv målrettet job-model-opgave på rytteren
//                             ({ readyOn, readyAt, days }) eller undefined.
//                             readyAt (#3548) er serverens præcise klar-tidspunkt
//                             (ISO UTC) og driver nedtællingen; readyOn/days er
//                             det gamle dags-granulære felt.
//   • requestEstimates(ids) — batched fetch af viewer-maskerede potentiale-
//                             estimater (POST /api/scouting/estimates). Den rå
//                             riders.potentiale findes IKKE i klienten længere —
//                             serveren beregner { lo, hi, level } pr.
//                             (rytter, hold) og kun det sendes.
//   • estimateFor(riderId)  — undefined = ikke hentet (endnu), null = rytter
//                             uden potentiale, ellers estimat-objektet.
//
// Batching: ScoutablePotentiale kalder requestEstimates([id]) pr. række; hooket
// samler ids i en kort timer-vindue og sender ÉT request pr. side-load.

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { authHeaders } from "./supabase"; // #4348: kanonisk kopi
import { daysUntil } from "./scoutingCentralDisplay.js";
import { mergeReportPrognoses, rememberReportPrognosis } from "./scouting.js"; // #9511
import { earliestReadyAt } from "./scoutCountdown.js";
import { sharedRequestCache, SHARED_KEYS, SHARED_TTL_MS } from "./sharedRequestCache.js";
import { apiFetch } from "./apiFetch.ts"; // #5242: Retry-After-respekt paa 429 + centraliseret 401-vej

const API = import.meta.env.VITE_API_URL;
const BATCH_DELAY_MS = 25;
const BATCH_MAX = 400; // server capper på 500 — hold os under med margin

export function useScouting() {
  const [slots, setSlots] = useState(null);     // { total, used, remaining } | null
  const [maxLevel, setMaxLevel] = useState(3);
  const [levels, setLevels] = useState({});     // { <rider_id>: level }
  const [looks, setLooks] = useState({});       // #8878: { <rider_id>: antal kig }, kan være over maxLevel
  const [teamId, setTeamId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [scoutingId, setScoutingId] = useState(null); // rytter under aktiv scout
  const [fetchedEstimates, setEstimates] = useState({}); // { <rider_id>: {lo,hi,exact,level} | null }
  // #9511: Scouting-fanens prognose pr. rytter; lægges oven på skønnet, uanset rækkefølgen.
  const [reportPrognoses, setReportPrognoses] = useState({});
  const estimates = useMemo(() => mergeReportPrognoses(fetchedEstimates, reportPrognoses), [fetchedEstimates, reportPrognoses]);
  const [scoutSystemEnabled, setScoutSystemEnabled] = useState(false);
  // #8024: egne ryttere kan ikke scoutes (kontakten bought_keeps_knowledge_8024).
  const [ownRidersLearnOnly, setOwnRidersLearnOnly] = useState(false);
  const [pendingTargets, setPendingTargets] = useState({}); // { <rider_id>: { readyOn, readyAt } }
  const [jobCapacity, setJobCapacity] = useState(1);
  const [jobActiveCount, setJobActiveCount] = useState(0);
  const [nextFreeAt, setNextFreeAt] = useState(null); // #5852: tidligste ready_at blandt ALLE aktive opgaver (ogsaa missioner)
  const [jobConfig, setJobConfig] = useState(null); // { targetEtaMinutes, targetCostPerLevel, missionDays, missionCost } | null (før første fetch)

  const requestedRef = useRef(new Set()); // ids vi allerede har bedt om (dedup)
  const pendingRef = useRef(new Set());   // ids der venter på næste batch
  const timerRef = useRef(null);
  const mountedRef = useRef(true);
  // #3746-følgefund: effekten havde INGEN setup-fase, kun cleanup. Under React
  // StrictMode (dev) kører React setup→cleanup→setup for effekter med tom deps
  // — cleanup'en satte mountedRef.current = false, men intet satte den tilbage
  // til true ved gen-mount, så den stod PERMANENT false resten af komponentens
  // levetid. `flushEstimates`s `while (mountedRef.current && ...)`-loop blev
  // dermed et evigt no-op: POST /api/scouting/estimates blev aldrig sendt, og
  // ethvert potentiale-bånd der afhænger af useScouting (hero, ScoutablePotentiale
  // i tabeller/kort) stod tomt i dev/preview. Rettelsen sætter mountedRef.current
  // = true i SETUP-fasen, så StrictMode's gen-mount nulstiller flaget korrekt.
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; clearTimeout(timerRef.current); };
  }, []);

  const refresh = useCallback(async () => {
    const headers = await authHeaders();
    if (!headers) { setLoading(false); return; }
    try {
      // #5089: /api/scouting/me er GLOBAL holdtilstand (slots, niveauer,
      // job-model) — den svarer det samme uanset hvilken side der mounter
      // hooken, men blev hentet forfra ved HVER mount. Rytterprofilen alene
      // mountede den to gange pr. besoeg. Deles nu; scout-handlingerne nedenfor
      // invaliderer, saa et brugt slot aldrig kan vises fra en TTL-kopi.
      const data = await sharedRequestCache.get(
        SHARED_KEYS.scoutingMe,
        async () => {
          // catch-ok: loaderens rejection bobler ud gennem sharedRequestCache.get()
          // og fanges af refresh()s egen try/catch nedenfor (som ogsaa rydder loading).
          const res = await apiFetch(`${API}/api/scouting/me`, { headers }); // catch-ok
          if (!res.ok) throw new Error("scouting_me_failed"); // apiFetch: ok:false ogsaa ved networkError, saa uaendret
          return res.data;
        },
        SHARED_TTL_MS.scoutingMe,
      );
      setSlots(data.slots ?? null);
      setMaxLevel(data.maxLevel ?? 3);
      setLevels(data.levels ?? {});
      setLooks(data.looks ?? {});
      setTeamId(data.teamId ?? null);
      setScoutSystemEnabled(Boolean(data.scoutSystemEnabled));
      setOwnRidersLearnOnly(data.ownRidersLearnOnly === true);
      const active = data.jobModel?.active ?? [];
      const nextPending = {};
      for (const a of active) {
        // #3548: ready_at er serverens præcise klar-tidspunkt (created_at +
        // etaMinutes) — null på ældre rækker, hvor UI'et falder tilbage til
        // den flade ETA-copy.
        if (a.kind === "target" && a.rider_id) {
          nextPending[a.rider_id] = { readyOn: a.ready_on, readyAt: a.ready_at ?? null };
        }
      }
      setPendingTargets(nextPending);
      setJobActiveCount(active.length);
      setNextFreeAt(earliestReadyAt(active.map((a) => ({ readyAt: a.ready_at ?? null }))));
      setJobCapacity(data.jobModel?.capacity ?? 1);
      setJobConfig(data.jobModel?.jobConfig ?? null);
    } catch {
      /* netværk — behold tidligere state, UI falder tilbage til uscoutet */
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  // Tømmer pending-køen i batches. While-loopet (frem for selv-genplanlægning)
  // dækker ids der kommer til MENS et fetch er i gang — ingen self-reference.
  const flushEstimates = useCallback(async () => {
    timerRef.current = null;
    while (mountedRef.current && pendingRef.current.size > 0) {
      const batch = [...pendingRef.current].slice(0, BATCH_MAX);
      batch.forEach((id) => pendingRef.current.delete(id));
      const headers = await authHeaders();
      if (!headers) return;
      try {
        const res = await apiFetch(`${API}/api/scouting/estimates`, {
          method: "POST",
          headers,
          body: JSON.stringify({ riderIds: batch }),
        });
        if (!res.ok) throw new Error("estimates_failed"); // apiFetch: ok:false ogsaa ved networkError, saa uaendret
        const data = res.data;
        if (!mountedRef.current || !data?.estimates) return;
        setEstimates((prev) => ({ ...prev, ...data.estimates }));
        if (data.maxLevel) setMaxLevel(data.maxLevel);
        if (data.teamId) setTeamId((prev) => prev ?? data.teamId);
      } catch {
        // Netværk/serverfejl — tillad nyt forsøg for batchens ids senere.
        batch.forEach((id) => requestedRef.current.delete(id));
        return;
      }
    }
  }, []);

  // Bed om estimater for en liste rytter-ids (dedupes; batched).
  const requestEstimates = useCallback((riderIds) => {
    let added = false;
    for (const id of riderIds ?? []) {
      if (!id || requestedRef.current.has(id)) continue;
      requestedRef.current.add(id);
      pendingRef.current.add(id);
      added = true;
    }
    if (added && !timerRef.current) {
      timerRef.current = setTimeout(flushEstimates, BATCH_DELAY_MS);
    }
  }, [flushEstimates]);

  // #9568: hent skønnet igen, når holdet har fået et nyt kig på rytteren.
  const reloadEstimate = useCallback((riderId) => {
    requestedRef.current.delete(riderId);
    requestEstimates([riderId]);
  }, [requestEstimates]);

  // undefined = ikke hentet, null = intet potentiale, ellers { lo, hi, exact, level }.
  const estimateFor = useCallback((riderId) => (riderId ? estimates[riderId] : undefined), [estimates]);

  // Start en målrettet job-model-opgave (#2244): koster rejsepenge, modner over
  // dage via den daglige sweep — INGEN øjeblikkelig niveau-ændring. Returnerer
  // { ok, error? } | { ok:true, assignment }.
  // #8878: et dobbelttryk når at komme, før `scoutingId` har slået knappen fra. Kun ét
  // kald pr. rytter ad gangen; serveren og databasen er det egentlige værn.
  const inFlightRef = useRef(new Set());
  const startTargetJob = useCallback(async (riderId) => {
    if (inFlightRef.current.has(riderId)) return { ok: true };
    inFlightRef.current.add(riderId);
    try {
      const headers = await authHeaders();
      if (!headers) return { ok: false, error: "auth" };
      setScoutingId(riderId);
      const res = await apiFetch(`${API}/api/scouting/assignments`, {
        method: "POST", headers, body: JSON.stringify({ kind: "target", riderId }),
      });
      // #5242: catch'en herunder returnerede foer {error:"network"} FOER
      // sharedRequestCache blev invalideret (fetch() kastede aldrig saa langt);
      // apiFetch kaster ikke laengere (#5322), saa grenen genindfoeres eksplicit
      // FOER invalideringen for at holde raekkefoelgen/adfaerden uaendret.
      if (res.networkError) return { ok: false, error: "network" };
      // #8878: svaret fra POST /scouting/assignments (alreadyActive = kigget var allerede i gang).
      const data = /** @type {{ ok?: boolean, error?: string, alreadyActive?: boolean, assignment?: { readyOn?: string, readyAt?: string | null } }} */ (res.data || {});
      // #5089: holdets scout-tilstand har aendret sig — ryd den delte kopi, saa
      // naeste mount henter den nye kapacitet frem for en TTL-kopi.
      sharedRequestCache.invalidate(SHARED_KEYS.scoutingMe);
      if (!res.ok || data.ok === false) return { ok: false, error: data.error || "failed" };
      const assignment = data.assignment;
      // #8878: kigget var allerede i gang (to faner, kø). Denne fane ved ikke, om det er
      // talt med, så serverens tilstand hentes i stedet for at gætte på tællere.
      if (data.alreadyActive) {
        await refresh();
        return { ok: true, assignment };
      }
      if (assignment?.readyOn) {
        setPendingTargets((prev) => ({
          ...prev,
          // #3548: readyAt kommer med i POST-svaret, så nedtællingen starter med
          // det samme i stedet for først ved næste GET /scouting/me.
          [riderId]: { readyOn: assignment.readyOn, readyAt: assignment.readyAt ?? null },
        }));
        setJobActiveCount((prev) => prev + 1);
        // #5852: ny opgave kan vaere den tidligste ledige spejder — hold ledig-om i takt uden refetch.
        setNextFreeAt((prev) => earliestReadyAt([{ readyAt: prev }, { readyAt: assignment.readyAt ?? null }]));
      }
      return { ok: true, assignment: data.assignment };
    } catch {
      return { ok: false, error: "network" };
    } finally {
      setScoutingId(null);
      inFlightRef.current.delete(riderId);
    }
  }, [refresh]);

  // Brug ét scout-slot på en rytter (legacy-model, kun mens scoutSystemEnabled
  // er 'off'). Returnerer { ok, error?, level? }.
  const scoutLegacy = useCallback(async (riderId) => {
    const headers = await authHeaders();
    if (!headers) return { ok: false, error: "auth" };
    setScoutingId(riderId);
    try {
      const res = await apiFetch(`${API}/api/scouting/${riderId}`, { method: "POST", headers });
      // #5242: samme netvaerksfejl-fix som startTargetJob() ovenfor — eksplicit
      // FOER invalideringen, saa en transportfejl fortsat giver error:"network"
      // uden at invalidere den delte cache.
      if (res.networkError) return { ok: false, error: "network" };
      const data = res.data || {};
      sharedRequestCache.invalidate(SHARED_KEYS.scoutingMe); // #5089: slot brugt
      if (!res.ok) return { ok: false, error: data.error || "failed" };
      if (data.slots) setSlots(data.slots);
      if (data.maxLevel) setMaxLevel(data.maxLevel);
      setLevels((prev) => ({ ...prev, [riderId]: data.level ?? (prev[riderId] ?? 0) + 1 }));
      if (data.estimate !== undefined) {
        setEstimates((prev) => ({ ...prev, [riderId]: data.estimate }));
      }
      return { ok: true, level: data.level };
    } catch {
      return { ok: false, error: "network" };
    } finally {
      setScoutingId(null);
    }
  }, []);

  // Dispatcher: job-model når 'on', ellers det gamle slots-kald.
  const scout = useCallback((riderId) => (
    scoutSystemEnabled ? startTargetJob(riderId) : scoutLegacy(riderId)
  ), [scoutSystemEnabled, startTargetJob, scoutLegacy]);

  // #9511: Scouting-fanens rapport er sidens nyeste læsning; profilhovedet viser dens prognose.
  const adoptReport = useCallback((riderId, report) => {
    setReportPrognoses((prev) => rememberReportPrognosis(prev, riderId, report));
  }, []);

  const levelFor = useCallback((riderId) => levels[riderId] ?? 0, [levels]);
  const looksFor = useCallback((riderId) => looks[riderId] ?? 0, [looks]);

  // Aktiv målrettet job-model-opgave på en rytter, eller undefined. `days` er et
  // afledt bekvemmelighedsfelt (hele dage til ready_on) — se scoutingCentralDisplay.js.
  // `readyAt` (#3548) er serverens præcise klar-tidspunkt og videregives uændret.
  const pendingFor = useCallback((riderId) => {
    const pending = riderId ? pendingTargets[riderId] : undefined;
    if (!pending) return undefined;
    return { ...pending, days: daysUntil(pending.readyOn) };
  }, [pendingTargets]);

  return {
    slots, maxLevel, levels, teamId, loading, scoutingId, scoutSystemEnabled, ownRidersLearnOnly,
    jobCapacity, jobActiveCount, jobConfig,
    nextFreeAt, // #5852
    scout, refresh, levelFor, looksFor, pendingFor, requestEstimates, estimateFor, estimates, adoptReport, reloadEstimate,
  };
}
