// #9723 · Rene oversættelser fra databasens rækker til Løbscenterets model. Ingen React
// og ingen netværk; hentningen ligger i raceCentreData.ts.
import { isClosedGroupRace } from "../lib/closedGroupRaces.ts";
import { isSquadSelectionMissing } from "../lib/raceSquadSelectionStatus.js";
import { squadOf, type Absence, type CentreSlot, type SelectionStatus } from "../components/race/centre/raceCentreModel.ts";

export interface TeamRow { id: string; league_division_id?: number | null; u23_league_division_id?: number | null; junior_league_division_id?: number | null }
export interface SlotRow { race_id: string; stage_number: number; scheduled_at: string }
export interface RaceRow { id: string; name: string; stages: number | null; stages_completed: number | null; status: string | null; race_type: string | null; league_division_id: number | null; squad: string | null; cancel_reason?: string | null; division?: { retired_at: string | null } | null }
/** En rytter, der er ude af løbet. injury/illness = stillede ikke til start på etapen. */
export interface AbandonRow { race_id: string; rider_id: string; stage_number: number; kind: string | null }
export interface OwnRows { riders: Array<{ race_id: string; rider_id: string }>; abandons: AbandonRow[]; withdrawals: Array<{ race_id: string; withdrawn_reason: string | null }> }

type Embedded<T> = T | T[] | null | undefined;
export interface EntryRow { race_id: string; rider_id: string; rider?: Embedded<{ rider_condition?: Embedded<{ injured_until: string | null }> }> }
export interface IncidentRow extends AbandonRow { outcome: string | null }
const one = <T>(value: Embedded<T>): T | null => (Array.isArray(value) ? value[0] : value) ?? null;

/**
 * Ryttere, der stod i udtagelsen, men ikke stillede til start på 1. etape. Motoren tager
 * skadede og syge ud ved starten, men skriver kun en udgåelse fra 2. etape og frem. Et resultat
 * fra 1. etape eller en hændelse i løbet betyder, at rytteren startede: en skade kan stamme fra
 * løbet eller fra træningen bagefter, og ingen af delene må fjerne ham. Uden spor af start:
 * - 1. etape er begyndt i dag, og rytteren er skadet i dag (samme regel som motoren): ude fra
 *   1. etape. Er han ikke skadet, bliver han stående på 1. etape, så en udgået ikke røbes.
 * - 1. etape er skrevet: ude fra 2. etape. Det ses på, at en af holdets ryttere har et resultat
 *   eller udgik på 1. etape. Ellers ved vi det ikke, og ingen tages ud.
 */
export function nonStarters(entries: readonly EntryRow[], incidents: readonly IncidentRow[], firstStage: ReadonlyArray<{ race_id: string; rider_id: string | null }>, startedToday: ReadonlySet<string>, todayKey: string): AbandonRow[] {
  const key = (r: { race_id: string; rider_id: string | null }) => `${r.race_id}:${r.rider_id}`;
  const raced = new Set([...incidents, ...firstStage].map(key));
  const written = new Set([...firstStage, ...incidents.filter((i) => i.stage_number === 1 && i.outcome === "abandon")].map((r) => r.race_id));
  return entries.flatMap((e): AbandonRow[] => {
    if (raced.has(key(e))) return [];
    const injured = startedToday.has(e.race_id) && (one(one(e.rider)?.rider_condition)?.injured_until ?? "") >= todayKey;
    // Uden art tæller rækken først fra etapen efter (outBeforeStage).
    return injured || written.has(e.race_id) ? [{ race_id: e.race_id, rider_id: e.rider_id, stage_number: 1, kind: injured ? "injury" : null }] : [];
  });
}

/** Ude, før etapen begyndte. Den, der udgår UNDER etapen, tæller ikke med her: det må først
 * vises, når afspilningen når dertil (riderOutBy i LeadRace). */
const outBeforeStage = (a: AbandonRow, stage: number) =>
  a.stage_number < stage || (a.stage_number === stage && (a.kind === "injury" || a.kind === "illness"));

export function toSlot(row: SlotRow, race: RaceRow, own: OwnRows): CentreSlot {
  const withdrawal = own.withdrawals.find((w) => w.race_id === race.id);
  const absence: Absence | null = withdrawal ? (withdrawal.withdrawn_reason === "did_not_start" ? "didNotStart" : "withdrawn") : null;
  const stagesCompleted = race.stages_completed ?? 0;
  const abandons = own.abandons.filter((a) => a.race_id === race.id && outBeforeStage(a, row.stage_number));
  const out = new Set(abandons.map((a) => a.rider_id));
  const entered = new Set(own.riders.filter((e) => e.race_id === race.id).map((e) => e.rider_id));
  // Den, der ikke stillede til start, er ude, uanset hvad der afspilles.
  const outEarlier = abandons.filter((a) => entered.has(a.rider_id) && a.stage_number < row.stage_number && a.kind !== "injury" && a.kind !== "illness")
    .map((a) => ({ riderId: a.rider_id, stage: a.stage_number }));
  return {
    raceId: race.id,
    raceName: race.name,
    raceType: race.race_type,
    stageNumber: row.stage_number,
    totalStages: race.stages ?? 1,
    stagesCompleted,
    scheduledMs: Date.parse(row.scheduled_at),
    squad: squadOf(race.squad),
    divisionId: race.league_division_id,
    cancelled: race.status === "completed" && stagesCompleted < row.stage_number,
    riderIds: own.riders.filter((e) => e.race_id === race.id && !out.has(e.rider_id)).map((e) => e.rider_id),
    entered: entered.size > 0,
    outEarlier,
    absence,
  };
}

export const NO_ROWS: OwnRows = { riders: [], abandons: [], withdrawals: [] };

/** #10002: løb i en lukket gruppe køres ikke, så de vises ikke, og siden venter ikke på et resultat.
 * Lukketiden læses med løbet, så det kommer frem igen, når gruppen åbnes. */
export function joinSlots(schedule: readonly SlotRow[] | undefined, races: readonly RaceRow[] | undefined, own: OwnRows): CentreSlot[] {
  const byId = new Map((races ?? []).map((r) => [r.id, r]));
  return (schedule ?? []).flatMap((row) => {
    const race = byId.get(row.race_id);
    return race && !isClosedGroupRace(race) ? [toSlot(row, race, own)] : [];
  });
}

/** Holdets divisioner uden de ungdomstrupper, der er sat til kun at træne (#5944). */
export function ridingDivisions(team: TeamRow | null, trainOnly: readonly string[]): number[] {
  if (!team) return [];
  return [
    team.league_division_id,
    trainOnly.includes("u23") ? null : team.u23_league_division_id,
    trainOnly.includes("junior") ? null : team.junior_league_division_id,
  ].filter((id): id is number => id != null);
}

interface SelectionBody {
  enabled?: boolean; lineup_locked?: boolean; withdrawn?: boolean; did_not_start?: boolean;
  size?: { max?: number }; selection?: { rider_ids?: string[] } | null;
}

/** null = udtagelsen kan ikke aflæses; siden siger så, at status ikke er tilgængelig. */
export function parseSelection(value: unknown): SelectionStatus | null {
  const body = value as SelectionBody | null;
  const max = body?.size?.max;
  if (!body || body.enabled === false || typeof max !== "number" || !Number.isFinite(max)) return null;
  return {
    selected: body.selection?.rider_ids?.length ?? 0,
    max,
    locked: body.lineup_locked === true,
    complete: !isSquadSelectionMissing(body),
    absence: body.did_not_start === true ? "didNotStart" : body.withdrawn === true ? "withdrawn" : null,
  };
}
