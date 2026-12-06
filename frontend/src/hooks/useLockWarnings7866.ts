// #7866 (ejer 5/12): forsidens "Næste træk" får et punkt, når en af dagens etaper for holdet
// låser inden for 30 min og står "Ikke gemt" (ingen gemt plan og ingen kaptajn). Samme regel
// og samme kilder som løbssidens fristlinje: stage-roles (opstilling og rolle-undtagelser) og
// team-orders (gemte etaper), sat sammen af v6PlanState.
//
// Kun etaper inden for vinduet hentes, så en almindelig dag koster ingen ekstra kald. Fejler en
// hentning, vises intet punkt for det løb (aldrig en advarsel ud fra halve data).
import { useEffect, useMemo, useState } from "react";
import { authHeaders } from "../lib/supabase";
import { apiFetch } from "../lib/apiFetch.ts";
import { fetchTeamOrders } from "../lib/tacticsOrdersAdapter.js";
import { inLockWarningWindow, showLockWarning } from "../lib/lockWarning7866.ts";
import { v6PlanState, v6SavedStages } from "../components/race/v6/racePageV6Model.ts";
import { activeRiders } from "../components/race/stagePageV2/stagePageV2Model.ts";

const API = import.meta.env.VITE_API_URL;

export interface LockWarningCard {
  raceId: string;
  raceName: string;
  stageNumber: number | null;
  isStageRace: boolean;
  locksAtMs: number;
}

type TodayCard = Record<string, unknown>;

/** Dagens kort, der låser inden for vinduet (kun kommende etaper med en kendt starttid). */
export function lockWarningCandidates(cards: readonly TodayCard[], nowMs: number): LockWarningCard[] {
  const out: LockWarningCard[] = [];
  for (const c of cards) {
    if (c.state !== "upcoming" || typeof c.raceId !== "string" || typeof c.scheduledMs !== "number") continue;
    if (!inLockWarningWindow(c.scheduledMs, nowMs)) continue;
    out.push({
      raceId: c.raceId,
      raceName: typeof c.raceName === "string" ? c.raceName : "",
      stageNumber: typeof c.stageNumber === "number" ? c.stageNumber : null,
      isStageRace: c.isStageRace === true,
      locksAtMs: c.scheduledMs,
    });
  }
  return out;
}

async function planStateFor(card: { raceId: string; stageNumber: number | null }): Promise<ReturnType<typeof v6PlanState>> {
  const headers = await authHeaders({ json: false });
  if (!headers) return null;
  const [rolesRes, orders] = await Promise.all([
    apiFetch(`${API}/api/races/${card.raceId}/stage-roles`, { headers }), // catch-ok: kaldstedet fanger
    fetchTeamOrders({ raceId: card.raceId }),
  ]);
  if (!rolesRes.ok) return null;
  const roles = (rolesRes.data ?? {}) as { riders?: unknown[]; overrides?: unknown[] };
  const riders = (roles.riders ?? []) as Parameters<typeof v6PlanState>[0]["riders"];
  // Samme regel som løbssiden (tacticsCta): er alle holdets ryttere udgået, kan
  // intet gøres i Taktik, så der advares ikke.
  if (activeRiders(riders).length === 0) return null;
  return v6PlanState({
    stage: card.stageNumber ?? 1,
    savedStages: v6SavedStages(orders),
    riders,
    overrides: (roles.overrides ?? []) as Parameters<typeof v6PlanState>[0]["overrides"],
  });
}

/** Etaperne der skal advare nu. Tom liste, mens der hentes, og ved fejl. */
export function useLockWarnings7866(cards: readonly TodayCard[], nowMs: number): LockWarningCard[] {
  const candidates = useMemo(() => lockWarningCandidates(cards, nowMs), [cards, nowMs]);
  // Nøglen bærer alt, hentningen skal bruge, så den kun gentages, når sættet af etaper i vinduet
  // ændrer sig (ikke hvert minut).
  const key = JSON.stringify(candidates.map((c) => [c.raceId, c.stageNumber]));
  const [notSaved, setNotSaved] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const wanted = (JSON.parse(key) as [string, number | null][]).map(([raceId, stageNumber]) => ({ raceId, stageNumber }));
    if (wanted.length === 0) { setNotSaved(new Set()); return undefined; }
    let active = true;
    Promise.all(wanted.map(async (c) => {
      try {
        return (await planStateFor(c)) === "not_saved" ? `${c.raceId}:${c.stageNumber}` : null;
      } catch {
        return null;
      }
    })).then((hits) => { if (active) setNotSaved(new Set(hits.filter((h): h is string => h !== null))); });
    return () => { active = false; };
  }, [key]);
  return candidates.filter((c) => notSaved.has(`${c.raceId}:${c.stageNumber}`)
    && showLockWarning({ locksAt: c.locksAtMs, nowMs, planState: "not_saved" }));
}
