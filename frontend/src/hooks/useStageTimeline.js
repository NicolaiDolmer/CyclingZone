import { useState, useEffect } from "react";
import { supabase } from "../lib/supabase";

const API = import.meta.env.VITE_API_URL;

// #3859 (bølge 2 — løbsfilm-afspilleren): henter spec §2.4's afspilnings-API
// (docs/superpowers/specs/2026-08-17-race-event-log-stage-timeline-design.md)
// — `GET /api/races/:raceId/timeline?stage=N` → { timeline_version, stage_number,
// events }. Bygget mod SPEC-KONTRAKTEN mens backenden (#3860) landede samtidig i
// en anden worktree; kalder det ægte endpoint her (samme fetch-mønster som
// useActionSummary.js), men tests mocker det (aldrig ægte netværkskald i tests).
//
// 404 (ingen tidslinje for denne etape/dette løb endnu — S3-forward-only, spec
// §4 valg 3A) degraderer PÆNT til `timeline: null`. Forbrugeren (StoryOfTheStage-
// Section) renderer da INTET i stedet for en fejlmelding — samme princip som
// FinalKilometrePlayback's `available: false`.
//
// #6570: `{ story: true }` beder om loebshistorien (`&story=1`, kontrakt:
// docs/superpowers/specs/2026-10-14-race-story-contract.md); svaret faar da et
// `story`-felt. Uden option er kaldet og svaret praecis som foer.
//
// #9723: `{ retry: { everyMs, times, thenEveryMs } }` henter igen, når tidslinjen mangler eller
// kaldet fejler (motoren skriver resultatet før tidslinjen): først `times` gange, derefter i
// `thenEveryMs`-takt, så længe forbrugeren er på skærmen. Uden option hentes der én gang som før.
/** @param {string|null|undefined} raceId @param {number|null|undefined} stageNumber @param {{story?: boolean, retry?: {everyMs: number, times: number, thenEveryMs?: number}|null}} [options] */
export function useStageTimeline(raceId, stageNumber, { story = false, retry = null } = {}) {
  const retryEveryMs = retry?.everyMs ?? 0;
  const retryTimes = retry?.times ?? 0;
  const retryThenEveryMs = retry?.thenEveryMs ?? 0;
  const [timelineState, setTimelineState] = useState(null);
  const timeline = timelineState && timelineState.raceId === raceId && timelineState.stageNumber === stageNumber && timelineState.story === story ? timelineState.data : null;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    /** @type {ReturnType<typeof setTimeout>|undefined} */
    let timer;
    if (!raceId || !stageNumber) { setTimelineState(null); return undefined; }

    const load = async (left) => {
      const again = () => {
        const wait = left > 0 ? retryEveryMs : retryThenEveryMs;
        if (wait && !cancelled) timer = setTimeout(() => load(left - 1), wait);
      };
      // Kun første forsøg viser indlæsning, så teksten ikke blinker ved genforsøg.
      if (left === retryTimes) setLoading(true);
      setError(false);
      try {
        const { data: { session } } = await supabase.auth.getSession();
        const headers = session ? { Authorization: `Bearer ${session.access_token}` } : {};
        const res = await fetch(
          `${API}/api/races/${encodeURIComponent(raceId)}/timeline?stage=${encodeURIComponent(stageNumber)}${story ? "&story=1" : ""}`,
          { headers },
        );
        if (cancelled) return;
        if (res.status === 404) { setTimelineState(null); again(); return; }
        if (!res.ok) { setError(true); setTimelineState(null); again(); return; }
        const data = await res.json().catch(() => null);
        if (cancelled) return;
        // Degraderer ærligt hvis kontrakten ikke er opfyldt (fx en flad {} fra
        // en endnu-ikke-live backend) — ingen events-liste = ingen film/historie.
        setTimelineState(data && Array.isArray(data.events) ? { raceId, stageNumber, story, data } : null);
      } catch {
        if (!cancelled) { setError(true); setTimelineState(null); again(); }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load(retryTimes);

    return () => { cancelled = true; clearTimeout(timer); };
  }, [raceId, stageNumber, story, retryEveryMs, retryTimes, retryThenEveryMs]);

  return { timeline, loading, error };
}
