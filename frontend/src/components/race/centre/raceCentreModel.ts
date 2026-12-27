// #9723 · Løbscenterets rene model: hvilket løb står øverst, hvad er resten af
// holdets dag, og hvilke løb følger spilleren. Ingen React og ingen netværk.
// Tilstanden (kommende, live, afsluttet) er den samme som i dag (lib/raceCentre.js).
import { buildRaceCentreCards, ownBestResult, stagePodium } from "../../../lib/raceCentre.js";
import { raceStageResultRows } from "../../../lib/raceWinnerResultType.ts";
import type { ReplayGroup } from "../stagePageV2/raceStoryModel.ts";

export type SquadKey = "senior" | "u23" | "junior";
export const SQUADS: readonly SquadKey[] = ["senior", "u23", "junior"];

/** NULL i databasen er et seniorløb (samme regel som seniorScope.ts). */
export function squadOf(value: unknown): SquadKey {
  return value === "u23" || value === "junior" ? value : "senior";
}

export type Absence = "withdrawn" | "didNotStart";

export interface CentreSlot {
  raceId: string;
  raceName: string;
  raceType: string | null;
  stageNumber: number;
  totalStages: number;
  stagesCompleted: number;
  scheduledMs: number;
  squad: SquadKey;
  divisionId: number | null;
  /** Løbet er slut uden at etapen er kørt: det blev aflyst. */
  cancelled: boolean;
  /** Holdets egne ryttere i løbet. */
  riderIds: string[];
  /** Ryttere, der udgik på en tidligere etape. De står i riderIds, så længe den etape afspilles. */
  outEarlier?: ReadonlyArray<{ riderId: string; stage: number }>;
  /** Holdet har eller havde ryttere udtaget til løbet, også når de siden er udgået. */
  entered: boolean;
  absence: Absence | null;
}

export type CentreState = "upcoming" | "live" | "finished" | "cancelled";
export interface CentreRace extends CentreSlot {
  state: CentreState; riding: boolean;
  /** Kommende, og holdet er med eller kan nå det: truppen låses, når løbets 1. etape begynder. */
  open: boolean;
}

export interface CentreDay {
  lead: { kind: "live" | "next"; race: CentreRace } | null;
  rest: CentreRace[];
  followed: CentreRace[];
  /** Dagens øvrige løb i divisioner, spilleren ikke følger. */
  others: CentreRace[];
  /** Har holdet overhovedet et løb i dag? Løb i divisionen, holdet ikke kører med i, tæller ikke. */
  ownToday: boolean;
}

export const raceKey = (race: Pick<CentreSlot, "raceId" | "stageNumber">): string => `${race.raceId}:${race.stageNumber}`;

const STATE_ORDER: Record<CentreState, number> = { live: 0, upcoming: 1, finished: 2, cancelled: 2 };
/** Som på det gamle Løbscenter: live først, så kommende (nærmeste øverst), så kørte (nyeste øverst). */
const byTime = (a: CentreRace, b: CentreRace) =>
  STATE_ORDER[a.state] - STATE_ORDER[b.state] ||
  (STATE_ORDER[a.state] === 2 ? b.scheduledMs - a.scheduledMs : a.scheduledMs - b.scheduledMs) ||
  SQUADS.indexOf(a.squad) - SQUADS.indexOf(b.squad) || a.raceName.localeCompare(b.raceName);
const bySquad = (a: CentreRace, b: CentreRace) =>
  SQUADS.indexOf(a.squad) - SQUADS.indexOf(b.squad) || byTime(a, b);

/** Kan holdet køre etapen? Uden ryttere kun, så længe løbets 1. etape ikke er begyndt; er alle
 * holdets ryttere udgået, kommer der ingen nye. */
export function canRide(slot: CentreSlot, slots: readonly CentreSlot[], nowMs: number): boolean {
  if (slot.absence || slot.cancelled) return false;
  if (slot.riderIds.length > 0 || slot.stageNumber === 1) return true;
  return slots.some((s) => s.raceId === slot.raceId && s.stageNumber === 1 && s.scheduledMs > nowMs);
}

/**
 * Dagens løb delt i tre: øverst holdets live-løb (senior før U23 før junior), ellers
 * holdets næste løb i dag; derunder resten af holdets dag, de fulgte divisioner og
 * dagens øvrige løb. Et løb står kun ét sted.
 */
export function buildCentreDay(slots: readonly CentreSlot[], { nowMs, ownDivisionIds, followedIds }: {
  nowMs: number; ownDivisionIds: ReadonlySet<number>; followedIds: ReadonlySet<number>;
}): CentreDay {
  const states = buildRaceCentreCards(slots as CentreSlot[], { nowMs }) as Array<CentreSlot & { state: CentreState }>;
  // Udgik en rytter på en etape, der stadig afspilles, må løbets næste etape ikke røbe det.
  const playing = new Set(states.filter((c) => c.state === "live").map(raceKey));
  const cards = states.map((card) => {
    const hidden = (card.outEarlier ?? []).filter((o) => playing.has(raceKey({ raceId: card.raceId, stageNumber: o.stage })));
    return hidden.length ? { ...card, riderIds: [...card.riderIds, ...hidden.map((o) => o.riderId)] } : card;
  });
  const races = cards.map((card): CentreRace => ({
    ...card,
    state: card.cancelled ? "cancelled" : card.state,
    riding: card.riderIds.length > 0 && !card.absence && !card.cancelled,
    open: card.state === "upcoming" && canRide(card, slots, nowMs),
  })).sort(byTime);
  const isOwn = (r: CentreRace) => r.riderIds.length > 0 || r.absence != null || (r.divisionId != null && ownDivisionIds.has(r.divisionId));
  // Et løb uden ryttere er stadig holdets, så længe der kan nås at udtages.
  const takesPart = (r: CentreRace) => r.entered || r.riderIds.length > 0 || r.absence != null || r.open;
  const isFollowed = (r: CentreRace) => r.divisionId != null && followedIds.has(r.divisionId);
  const own = races.filter(isOwn);
  const live = own.filter((r) => r.state === "live" && r.riding).sort(bySquad)[0];
  const next = own.find((r) => r.open);
  const leadRace = live ?? next ?? null;
  return {
    lead: leadRace ? { kind: live ? "live" : "next", race: leadRace } : null,
    // Som på det gamle Løbscenter: holdets egne løb først, så løb i divisionen, holdet ikke kører med i.
    rest: [...own.filter(takesPart), ...own.filter((r) => !takesPart(r))].filter((r) => r !== leadRace),
    followed: races.filter((r) => !isOwn(r) && isFollowed(r)),
    others: races.filter((r) => !isOwn(r) && !isFollowed(r)),
    ownToday: own.some(takesPart),
  };
}

/** Etaper, hvis starttid er passeret, men som motoren endnu ikke har skrevet færdig. */
export function waitingRaceIds(slots: readonly CentreSlot[], nowMs: number): string[] {
  return [...new Set(slots
    .filter((s) => !s.cancelled && s.scheduledMs <= nowMs && s.stagesCompleted < s.stageNumber)
    .map((s) => s.raceId))];
}

// ── Resultatet af en kørt etape ────────────────────────────────────────────

export interface ResultRow { race_id: string; stage_number: number | null; result_type: string; rank: number | null; rider_id: string | null; rider_name: string | null; team_id: string | null }
export interface StageResult { podium: Array<ResultRow & { isOwn: boolean }>; ownBest: ResultRow | null }

/** Etapens top 3 og, når holdet ikke er med i den, holdets bedste. Samme regler som det gamle kort.
 * Mangler etapen i de kendte rækker, siger `answer` hvorfor: på vej (undefined) eller fejlet (null). */
export type ResultAnswer = "ready" | "updating" | "failed";
export function stageResult(rows: readonly ResultRow[], race: Pick<CentreSlot, "raceId" | "raceType" | "stageNumber">, teamId: string | null, answer: ResultAnswer = "ready"): StageResult | null | undefined {
  const stage = raceStageResultRows(rows, race);
  if (!stage.length && answer !== "ready") return answer === "failed" ? null : undefined;
  const options: { ownTeamId: string | null; limit?: number } = { ownTeamId: teamId };
  const podium = stagePodium(stage.filter((r) => r.rank != null && r.rank <= 3), options) as StageResult["podium"];
  return { podium, ownBest: podium.some((r) => r.isOwn) ? null : (ownBestResult(stage, teamId) as ResultRow | null) };
}

// ── Valgte divisioner (kontoen, user_ui_prefs.race_centre_divisions) ────────

export function parseDivisionIds(text: string | null | undefined): number[] {
  return [...new Set(String(text ?? "").split(",").map((p) => p.trim()).filter((p) => /^\d+$/.test(p)).map(Number))];
}

/** Ét flueben lagt oven på det gemte valg. Resten af valget røres ikke. */
export function withDivision(text: string | null | undefined, id: number, on: boolean): string {
  const rest = parseDivisionIds(text).filter((x) => x !== id);
  return (on ? [...rest, id] : rest).sort((a, b) => a - b).join(",");
}

// ── Udtagelsens status (GET /api/races/:id/selection) ──────────────────────

export interface SelectionStatus { selected: number; max: number; complete: boolean; absence: Absence | null; /** Løbet er begyndt: truppen kan ikke ændres. */ locked: boolean }

// ── Grupperne på vejen ─────────────────────────────────────────────────────

export type FrontName = "breakaway" | "front" | "peloton";

export interface LiveGroups {
  /** Mærkerne på profilen. Kun grupper, hvis sted løbsloggen kender. */
  marks: Array<{ name: FrontName; km: number }>;
  /** Afstanden fra den forreste gruppe til feltet. null = feltet er forrest eller ukendt. */
  gap: { name: "breakaway" | "front"; seconds: number; km: number | null } | null;
  ahead: string[];
  behind: string[];
  inPeloton: string[];
  /** Kendes feltet på dette sted, og er alle holdets ryttere fundet i en gruppe? Løbsloggen mangler
   * i korte øjeblikke gruppen for nogle ryttere, og så siges intet om, hvem der kører hvor. */
  pelotonKnown: boolean;
}

/**
 * Løbsfilmens egne grupper (replayGroupsAt) skåret til Løbscenteret. Intet regnes
 * ud på ny: sted og hul kommer fra gruppen, og et ukendt sted giver intet mærke.
 */
export function liveGroups(groups: readonly ReplayGroup[], { isBreakaway, outIds = new Set<string>(), ownIds = [] }: {
  isBreakaway: (group: ReplayGroup) => boolean; outIds?: ReadonlySet<string>; ownIds?: readonly string[];
}): LiveGroups {
  // Mellem to målinger, hvor en ny gruppe tager føringen, har ingen gruppe hul 0. Så er den med det
  // mindste hul forrest, som i løbsfilmen (pickGroups).
  const front = groups.find((g) => g.front) ?? [...groups].sort((a, b) => a.gapS - b.gapS)[0] ?? null;
  const peloton = groups.find((g) => g.peloton) ?? null;
  const own = (gs: readonly ReplayGroup[]) => gs.flatMap((g) => g.mine).filter((id) => !outIds.has(id));
  const marks: LiveGroups["marks"] = [];
  let gap: LiveGroups["gap"] = null;
  if (front && front !== peloton) {
    const name = isBreakaway(front) ? "breakaway" : "front";
    if (front.km != null) marks.push({ name, km: front.km });
    if (peloton) {
      gap = {
        name,
        seconds: Math.max(0, peloton.gapS - front.gapS),
        km: front.km != null && peloton.km != null ? Math.max(0, front.km - peloton.km) : null,
      };
    }
  }
  if (peloton?.km != null) marks.push({ name: "peloton", km: peloton.km });
  return {
    marks,
    gap,
    ahead: peloton ? own(groups.filter((g) => g !== peloton && g.gapS < peloton.gapS)) : [],
    behind: peloton ? own(groups.filter((g) => g !== peloton && g.gapS >= peloton.gapS)) : [],
    inPeloton: peloton ? own([peloton]) : [],
    pelotonKnown: peloton != null && ownIds.every((id) => outIds.has(id) || groups.some((g) => g.mine.includes(id))),
  };
}
