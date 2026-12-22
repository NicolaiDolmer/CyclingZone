// #9704: what the season cutover means for training right now.
//
// The database owns the answer (database/2026-12-22-9704-cutover-training-apart.sql). The
// cutover never waits for training; training is closed from the cutover's claim until the
// new season is open, and unsettled dates in the outgoing season settle afterwards from the
// state the new season begins with.
//
// `null` means the migration has not been applied yet. Every caller then behaves exactly as
// before #9704, and the cutover keeps waiting for training (seasonCutoverStart9435.js):
// without the database's new opening conditions the settlement would refuse the riders.
import type { SupabaseClient } from '@supabase/supabase-js';
import { copenhagenDateString } from './copenhagenTime.js';
import { loadFinalTrainingDate } from './seasonTransitionReadiness.js';

/** require_published_season_for_training refuses a write with this text. */
export const TRAINING_LOCKED_BY_CUTOVER = 'Training is waiting for season publication';

export type TrainingCutoverState = {
  supported: true;
  from_season_id?: string; from_number?: number;
  to_season_id?: string; to_number?: number;
  opened_at?: string | null; locked?: boolean;
};
export type TrainNowSeason = { id: string; number: number };
type TeamPool = { id: string; league_division_id?: string | number | null };

export function isTrainingLockedByCutover(error: unknown): boolean {
  return String((error as { message?: unknown } | null)?.message ?? '').includes(TRAINING_LOCKED_BY_CUTOVER);
}

const missingFunction = (code: string | undefined) => code === 'PGRST202' || code === '42883';

export async function loadTrainingCutoverState(supabase: SupabaseClient): Promise<TrainingCutoverState | null> {
  const { data, error } = await supabase.rpc('training_cutover_state');
  if (missingFunction(error?.code)) return null;
  if (error) throw new Error(`training cutover state: ${error.message}`);
  if (data?.supported !== true) throw new Error('training cutover state: invalid answer');
  return data as TrainingCutoverState;
}

/** Is the outgoing season closed for training because its cutover is running? */
export function isSeasonLocked(state: TrainingCutoverState | null, seasonId: string): boolean {
  return state?.locked === true && state.from_season_id === seasonId;
}

/** The instant the next season opened, when `seasonId` is the season that cutover left. */
export function seasonOpenedAfter(state: TrainingCutoverState | null, seasonId: string): Date | null {
  return state?.opened_at && state.from_season_id === seasonId ? new Date(state.opened_at) : null;
}

/**
 * The season "Train now" trains today, for the panel and the press alike. Normally the active
 * season. On the outgoing season's final date, after the new season has opened, it is still the
 * outgoing season, seen from the division the team raced in: promotion has already moved the
 * team, but today's race days belong to its old division. Plans come from the new season, where
 * they were copied at the opening and where the player edits them now (`planSeasonId`).
 */
export async function resolveTrainNowSeason<Team extends TeamPool>({ supabase, activeSeason, team, now }: {
  supabase: SupabaseClient; activeSeason: TrainNowSeason | null; team: Team; now: Date;
}): Promise<{ season: TrainNowSeason | null; team: Team; planSeasonId?: string; openingSeasonNumber?: number; afterCutover?: boolean }> {
  const state = await loadTrainingCutoverState(supabase);
  if (!state?.from_season_id || !activeSeason) return { season: activeSeason, team };
  if (isSeasonLocked(state, activeSeason.id)) return { season: activeSeason, team, openingSeasonNumber: state.to_number };
  if (!state.opened_at || state.to_season_id !== activeSeason.id) return { season: activeSeason, team };
  const today = copenhagenDateString(now);
  // The final date can only be today when the season opened today; no calendar read otherwise.
  if (today === copenhagenDateString(new Date(state.opened_at))
    && today === await loadFinalTrainingDate({ supabase, seasonId: state.from_season_id })) {
    const { data, error } = await supabase.from('season_standings').select('league_division_id')
      .eq('season_id', state.from_season_id).eq('team_id', team.id).maybeSingle();
    if (error) throw new Error(`outgoing season division: ${error.message}`);
    return {
      season: { id: state.from_season_id, number: Number(state.from_number) },
      team: { ...team, league_division_id: data?.league_division_id ?? team.league_division_id },
      planSeasonId: state.to_season_id,
    };
  }
  return { season: activeSeason, team, afterCutover: true };
}

/**
 * Must the incoming season's date wait for the outgoing season's training? Same rule as the
 * database's refusal (training_previous_date_open). No migration = no such wait.
 */
export async function isOutgoingSeasonOpen({ supabase, teamId, seasonId, tickDate }: {
  supabase: SupabaseClient; teamId: string; seasonId: string; tickDate: string;
}): Promise<boolean> {
  const { data, error } = await supabase.rpc('training_outgoing_season_open', {
    p_team_id: teamId, p_season_id: seasonId, p_tick_date: tickDate,
  });
  if (missingFunction(error?.code)) return false;
  if (error) throw new Error(`outgoing season training: ${error.message}`);
  return data === true;
}

type PlanRow = { rider_id: string; focus: string | null; intensity: string | null };

/**
 * The plans for an outgoing date settled after the opening: the new season's, so a change made
 * after the opening counts. Only a rider who has left the team keeps the plan he had in the old
 * season (plans are copied for the team's own riders); a plan the player removed stays removed.
 */
export async function loadPlansAfterOpening({ supabase, teamId, seasonId, planSeasonId, riders }: {
  supabase: SupabaseClient; teamId: string; seasonId: string; planSeasonId: string;
  riders: Array<{ id: string; team_id?: string | null }>;
}): Promise<{ data: PlanRow[] | null; error: { message: string } | null }> {
  // pagination-safe: one team's plans in two seasons, far below the 1000-row cap.
  const { data, error } = await supabase.from('training_plans').select('rider_id, focus, intensity, season_id')
    .eq('team_id', teamId).in('season_id', [planSeasonId, seasonId]);
  if (error) return { data: null, error };
  const rows = data ?? [];
  const current = rows.filter(row => row.season_id === planSeasonId);
  const planned = new Set(current.map(row => row.rider_id));
  const left = new Set(riders.filter(rider => rider.team_id !== teamId).map(rider => rider.id));
  const kept = rows.filter(row => row.season_id === seasonId && left.has(row.rider_id) && !planned.has(row.rider_id));
  return { data: [...current, ...kept].map(({ rider_id, focus, intensity }) => ({ rider_id, focus, intensity })), error: null };
}
