// #9723 · Rene oversættelser fra databasens rækker til Løbscenterets model. Ingen React
// og ingen netværk; hentningen ligger i raceCentreData.ts.
import { isSquadSelectionMissing } from "../lib/raceSquadSelectionStatus.js";
import { squadOf, type Absence, type CentreSlot, type SelectionStatus } from "../components/race/centre/raceCentreModel.ts";

export interface TeamRow { id: string; league_division_id?: number | null; u23_league_division_id?: number | null; junior_league_division_id?: number | null }
export interface SlotRow { race_id: string; stage_number: number; scheduled_at: string }
export interface RaceRow { id: string; name: string; stages: number | null; stages_completed: number | null; status: string | null; league_division_id: number | null; squad: string | null }
/** En rytter, der er ude af løbet. injury/illness = stillede ikke til start på etapen. */
export interface AbandonRow { race_id: string; rider_id: string; stage_number: number; kind: string | null }
export interface OwnRows { riders: Array<{ race_id: string; rider_id: string }>; abandons: AbandonRow[]; withdrawals: Array<{ race_id: string; withdrawn_reason: string | null }> }

/** Ude, før etapen begyndte. Den, der udgår UNDER etapen, tæller ikke med her: det må først
 * vises, når afspilningen når dertil (riderOutBy i LeadRace). */
const outBeforeStage = (a: AbandonRow, stage: number) =>
  a.stage_number < stage || (a.stage_number === stage && (a.kind === "injury" || a.kind === "illness"));

export function toSlot(row: SlotRow, race: RaceRow, own: OwnRows): CentreSlot {
  const withdrawal = own.withdrawals.find((w) => w.race_id === race.id);
  const absence: Absence | null = withdrawal ? (withdrawal.withdrawn_reason === "did_not_start" ? "didNotStart" : "withdrawn") : null;
  const stagesCompleted = race.stages_completed ?? 0;
  const out = new Set(own.abandons.filter((a) => a.race_id === race.id && outBeforeStage(a, row.stage_number)).map((a) => a.rider_id));
  return {
    raceId: race.id,
    raceName: race.name,
    stageNumber: row.stage_number,
    totalStages: race.stages ?? 1,
    stagesCompleted,
    scheduledMs: Date.parse(row.scheduled_at),
    squad: squadOf(race.squad),
    divisionId: race.league_division_id,
    cancelled: race.status === "completed" && stagesCompleted < row.stage_number,
    riderIds: own.riders.filter((e) => e.race_id === race.id && !out.has(e.rider_id)).map((e) => e.rider_id),
    absence,
  };
}

export const NO_ROWS: OwnRows = { riders: [], abandons: [], withdrawals: [] };

export function joinSlots(schedule: readonly SlotRow[] | undefined, races: readonly RaceRow[] | undefined, own: OwnRows): CentreSlot[] {
  const byId = new Map((races ?? []).map((r) => [r.id, r]));
  return (schedule ?? []).flatMap((row) => {
    const race = byId.get(row.race_id);
    return race ? [toSlot(row, race, own)] : [];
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
  enabled?: boolean; withdrawn?: boolean; did_not_start?: boolean;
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
    complete: !isSquadSelectionMissing(body),
    absence: body.did_not_start === true ? "didNotStart" : body.withdrawn === true ? "withdrawn" : null,
  };
}
