// useTrainNow - client for /api/training/train-now (#4847).
//
// GET is safe to ask without knowing the flag: `enabled: false` = the page stays
// exactly as today. After a press the page's own data is refreshed through
// `onSettled` (useTraining.refresh), so the receipt and history show the result.
import { useCallback, useEffect, useRef, useState } from "react";
import { authHeaders } from "../../lib/supabase";
import { apiFetch } from "../../lib/apiFetch.ts";
import {
  TRAIN_NOW_OFF, parseTrainNowStatus, parseShortRaces, trainNowPressDropped, trainNowPressLanded,
  trainNowConfirmIds, trainNowShortRacesToAsk,
  type TrainNowPressResult, type TrainNowStatus,
} from "./TrainNowState.ts";

const PATH = "/api/training/train-now";
// #6839: while the evening run holds the date, ask again this often until it is settled.
export const TRAIN_NOW_RUNNING_POLL_MS = 10_000;
export const TRAIN_NOW_RUNNING_MAX_MS = 15 * 60_000;
export const TRAIN_NOW_STATUS_TIMEOUT_MS = 8_000;
// #9156: the longest the training page waits for the first check before it shows anyway.
export const TRAIN_NOW_FIRST_CHECK_WAIT_MS = 1_500;
// #7982: after a dropped-but-landed press, refresh the page again at these delays,
// so form, fatigue and the receipt catch up once the server's training finishes.
export const TRAIN_NOW_DROP_FOLLOW_UP_MS = [15_000, 45_000] as const;
// #8933 (review): the cannot-start list a press sends is at most this old; older, the check runs again.
export const TRAIN_NOW_CHECK_MAX_AGE_MS = 15_000;
const trainNowClock = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

// `now` (#8936 review): an injectable monotonic clock, so tests control the check's age.
// `remembered` (#8389): the last answer in this login. A revisit shows it at once; the check still
// runs, and a press always asks the server again first.
export function useTrainNow({ onSettled, now = trainNowClock, remembered }: {
  onSettled?: () => Promise<unknown> | void; now?: () => number;
  remembered?: { read: () => TrainNowStatus | undefined; write: (status: TrainNowStatus) => void };
} = {}) {
  const [status, setStatus] = useState<TrainNowStatus>(() => remembered?.read() ?? TRAIN_NOW_OFF);
  const [result, setResult] = useState<TrainNowPressResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pressing, setPressing] = useState(false);
  // #6839 (owner choice A 19/10): the evening run is training the team right now.
  const [running, setRunning] = useState(false);
  // #6839 (Codex P2): did OUR press lock the date before the evening run held it?
  // Then "locked" is not a finish line. Otherwise a lock that appears while we wait
  // is a competing press (another tab) that completed: stop and show it.
  const heldWhileLocked = useRef(false);
  // #8933: the latest read-only check's races the squad can never field, sent with every press.
  const cannotStart = useRef<string[]>([]);
  // #8933 (review): order by a counter and age by a monotonic clock (a phone's wall clock can jump).
  const checkSeq = useRef(0);
  const appliedSeq = useRef(0);
  const checkedAt = useRef(0);
  const latest = useRef<TrainNowStatus | null>(null);

  const load = useCallback(async (signal?: AbortSignal): Promise<TrainNowStatus | null> => {
    // #8933 (review): the check's age counts from when it was asked, and an older answer that
    // lands after a newer one never overwrites it (the caller gets the newer status instead).
    const seq = ++checkSeq.current;
    const startedAt = now();
    const forget = () => {
      // An unconfirmed list never rides along; the press's own re-check then asks.
      if (seq >= appliedSeq.current) { cannotStart.current = []; latest.current = null; appliedSeq.current = seq; checkedAt.current = startedAt; }
    };
    const headers = await authHeaders();
    if (!headers) { forget(); return null; }
    if (signal?.aborted) return null;
    const res = await apiFetch(PATH, { headers, signal }, { source: "training-train-now" });
    if (!res.ok) forget();
    if (!res.ok || signal?.aborted) return null;
    if (seq < appliedSeq.current) return latest.current;
    const next = parseTrainNowStatus(res.data);
    cannotStart.current = next.cannotStartRaceIds;
    appliedSeq.current = seq;
    checkedAt.current = startedAt;
    latest.current = next;
    setStatus(next);
    remembered?.write(next);
    return next;
  }, [now, remembered]);

  // #9156: the page waits for this first check before it shows, because the gold
  // button and the note above the tabs depend on it; a check that lands later
  // pushed the tabs and the table down. Capped, so a slow check never holds the page.
  // #8389: with a remembered answer the page shows at once; `confirmed` is this visit's own check.
  const [checked, setChecked] = useState(() => remembered?.read() !== undefined);
  const [confirmed, setConfirmed] = useState(false);
  useEffect(() => {
    let live = true;
    let revealed = false;
    const reveal = () => {
      if (!live || revealed) return;
      revealed = true;
      // #8389: no answer from this visit's own check (failed or slow): yesterday's remembered lock must
      // not stand as today's. Fall back to off, as without a memory; a late answer still sets it.
      if (latest.current === null) setStatus(TRAIN_NOW_OFF);
      setChecked(true);
      setConfirmed(true);
    };
    const cap = setTimeout(reveal, TRAIN_NOW_FIRST_CHECK_WAIT_MS);
    load().catch(() => null).finally(() => { clearTimeout(cap); reveal(); });
    return () => { live = false; clearTimeout(cap); };
  }, [load]);

  // #6839: poll until the date is settled, then refresh the page once. The ceiling
  // is a timer of its own, so a status call that never answers cannot keep the
  // buttons locked; one call at a time, each bounded by TRAIN_NOW_STATUS_TIMEOUT_MS.
  // #9704: the same poll while the season cutover keeps training closed, so the button comes
  // back by itself. It ends when the status no longer says so, or at the ceiling.
  const opening = status.reason === "season_opening";
  useEffect(() => {
    if (!running && !opening) return undefined;
    let stopped = false;
    let polling = false;
    let controller: AbortController | null = null;
    const stop = () => {
      if (stopped) return false;
      stopped = true;
      controller?.abort();
      clearInterval(timer);
      clearTimeout(ceiling);
      setRunning(false);
      return true;
    };
    const ceiling = setTimeout(stop, TRAIN_NOW_RUNNING_MAX_MS);
    const timer = setInterval(async () => {
      if (stopped || polling) return;
      polling = true;
      controller = new AbortController();
      const request = controller;
      const timeout = setTimeout(() => request.abort(), TRAIN_NOW_STATUS_TIMEOUT_MS);
      try {
        // Keep polling=true until the actual request settles, including abort.
        const next = await load(request.signal);
        const done = running && (next?.settled === true || (next?.locked === true && !heldWhileLocked.current));
        if (done && stop()) {
          try { await onSettled?.(); } catch { /* best-effort: the next visit shows it */ }
        }
      } catch {
        // Aborted/unavailable status is retried by the next poll, without a UI error.
      } finally {
        clearTimeout(timeout);
        controller = null;
        polling = false;
      }
    }, TRAIN_NOW_RUNNING_POLL_MS);
    return () => { stopped = true; controller?.abort(); clearInterval(timer); clearTimeout(ceiling); };
  }, [running, opening, load, onSettled]);

  // #9704: the new season is open: the page's own data (plans, form, fatigue) changed with it.
  const wasOpening = useRef(false);
  useEffect(() => {
    if (opening) { wasOpening.current = true; return; }
    if (!wasOpening.current) return;
    wasOpening.current = false;
    // best-effort: the next visit shows it.
    void Promise.resolve(onSettled?.()).catch(() => null);
  }, [opening, onSettled]);

  // Synchronous in-flight guard: a second tap while the first POST is pending
  // sends nothing (state updates are not visible until the next render).
  const inFlight = useRef(false);

  // #6740: `confirmedShortRaceIds` is the explicit yes for the races the warning showed.
  // The server re-checks today's races on every first press and answers 409
  // short_races_confirm with the fresh list when a race is not covered by that yes;
  // the page then asks again (no error line: nothing failed).
  // #7982: the press landed although its answer never arrived. Counts are unknown,
  // so the note shows the locked line without them. The lock is written BEFORE the
  // server finishes training, so one refresh now can be too early: refresh again
  // after the server's remaining work (a press takes ~20 s; the drop comes late).
  const followUps = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => { followUps.current.forEach(clearTimeout); }, []);
  const landedAfterDrop = useCallback(async (): Promise<{ ok: true }> => {
    setResult(null);
    const refresh = async () => {
      try { await Promise.all([load(), onSettled?.()]); } catch { /* best-effort: the next visit shows it */ }
    };
    await refresh();
    followUps.current.forEach(clearTimeout);
    followUps.current = TRAIN_NOW_DROP_FOLLOW_UP_MS.map((ms) => setTimeout(refresh, ms));
    return { ok: true };
  }, [load, onSettled]);

  const press = useCallback(async ({ confirmedShortRaceIds = [] }: { confirmedShortRaceIds?: string[] } = {}): Promise<{ ok: boolean; error?: string }> => {
    if (inFlight.current) return { ok: false, error: "in_flight" };
    inFlight.current = true;
    setPressing(true);
    setError(null);
    try {
      const headers = await authHeaders();
      if (!headers) return { ok: false, error: "auth" };
      type PressData = {
        error?: string; locked?: boolean; lockedAt?: string; settledRiderIds?: string[]; afterRaceRiderIds?: string[]; settledGameDays?: number[]; instantRiderIds?: string[];
        shortRaces?: unknown;
      };
      const send = (ids: string[]) => apiFetch(PATH, {
        method: "POST", headers, body: JSON.stringify({ confirmedShortRaceIds: ids }),
      }, { source: "training-train-now" });
      // #8933: the yes also covers the races the squad can never field (nothing to decide there),
      // from a check that is seconds old (a dialog can stay open while the squad changes).
      if (now() - checkedAt.current > TRAIN_NOW_CHECK_MAX_AGE_MS) await load();
      let sentIds = trainNowConfirmIds(confirmedShortRaceIds, cannotStart.current);
      let res = await send(sentIds);
      let data = (res.data ?? {}) as PressData;
      if (!res.ok && data.error === "short_races_confirm") {
        // #8933: something changed since the page's check. Run the read-only check again; when
        // every race the press asks about is one the squad can never field, press once more.
        // The retry is rebuilt from the player's own yes plus the FRESH list only: a race the
        // fresh check no longer calls unstartable is asked about, never carried over (#8936 Codex).
        await load();
        const toAsk = trainNowShortRacesToAsk(parseShortRaces(data.shortRaces), cannotStart.current);
        const nextIds = trainNowConfirmIds(confirmedShortRaceIds, cannotStart.current);
        const changed = nextIds.length !== sentIds.length || nextIds.some((id) => !sentIds.includes(id));
        if (toAsk.every((race) => confirmedShortRaceIds.includes(race.id)) && changed) {
          sentIds = nextIds;
          res = await send(sentIds);
          data = (res.data ?? {}) as PressData;
        }
      }
      if (!res.ok && data.error === "training_in_progress") {
        // #6839: not an error. The page shows "Running…" and updates by itself.
        heldWhileLocked.current = data.locked === true;
        setRunning(true);
        return { ok: false, error: "training_in_progress" };
      }
      if (!res.ok && data.error === "season_opening") {
        // #9704: not an error. The season cutover began after the page was opened; the fresh status says so.
        await load();
        return { ok: false, error: "season_opening" };
      }
      if (!res.ok && data.error === "short_races_confirm") {
        const listed = parseShortRaces(data.shortRaces);
        const toAsk = trainNowShortRacesToAsk(listed, cannotStart.current);
        // Never an empty question: when the check cannot explain the press's list, show the list.
        setStatus((prev) => ({ ...prev, shortRaces: toAsk.length ? toAsk : listed }));
        return { ok: false, error: "short_races_confirm" };
      }
      if (!res.ok) {
        const code = data.error || "failed";
        const next = await load();
        // #7982: the phone gave up waiting, but the server may have finished the press.
        if (trainNowPressDropped(res) && trainNowPressLanded(next)) return await landedAfterDrop();
        setError(code);
        return { ok: false, error: code };
      }
      // The press succeeded: show the locked state now, independent of the refresh.
      setStatus((prev) => ({
        ...prev, available: false, locked: true, reason: "locked", lockedAt: data.lockedAt ?? prev.lockedAt,
      }));
      setResult({
        settledRiderIds: Array.isArray(data.settledRiderIds) ? data.settledRiderIds : [],
        afterRaceRiderIds: Array.isArray(data.afterRaceRiderIds) ? data.afterRaceRiderIds : [],
        ...(Array.isArray(data.settledGameDays) ? { settledGameDays: data.settledGameDays } : {}),
        ...(Array.isArray(data.instantRiderIds) ? { instantRiderIds: data.instantRiderIds } : {}),
      });
      try {
        await Promise.all([load(), onSettled?.()]);
      } catch {
        // best-effort: the lock is already confirmed by the POST; a failed page
        // refresh must not turn a successful press into an error line.
      }
      return { ok: true };
    } catch {
      // #7982: same as a dropped answer above: ask before calling it an error.
      try {
        if (trainNowPressLanded(await load())) return await landedAfterDrop();
      } catch { /* status unavailable too: show the error */ }
      setError("network");
      return { ok: false, error: "network" };
    } finally {
      inFlight.current = false;
      setPressing(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
  }, [load, onSettled, now]);

  return { status, checked, confirmed, result, error, pressing, running, press, reload: load };
}
