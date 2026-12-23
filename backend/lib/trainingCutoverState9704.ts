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
import { trainingDateBounds } from './trainingDateReadiness.js';

/** require_published_season_for_training refuses a write with this text. */
export const TRAINING_LOCKED_BY_CUTOVER = 'Training is waiting for season publication';

export type TrainingCutoverState = {
  supported: true;
  from_season_id?: string; from_number?: number;
  to_season_id?: string; to_number?: number;
  opened_at?: string | null; locked?: boolean;
};
export type TrainNowSeason = { id: string; number: number };
type TeamPool = {
  id: string; league_division_id?: string | number | null;
  created_at?: string | null; comeback_at?: string | null;
};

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
 * When the outgoing season stopped being the game's season on its final date: the earliest of the
 * season-end claim and the transition's own instant within the date, else the date's end (#6924).
 * Teams started or back after it, and riders created after it, belong to the next season.
 */
export function finalDateCutoff({ tickDate, claimedAt, transitionMetas }: {
  tickDate: string; claimedAt: string | null | undefined; transitionMetas: Array<{ transition_at?: unknown } | null | undefined>;
}): Date {
  const { start, end } = trainingDateBounds(tickDate);
  const marks = [claimedAt, ...transitionMetas.map(meta => meta?.transition_at)]
    // A bare date is not an instant.
    .filter(value => value != null && String(value).length > 10)
    .map(value => new Date(String(value)))
    .filter(at => Number.isFinite(at.getTime()) && at >= start && at < end);
  return marks.length ? new Date(Math.min(...marks.map(Number))) : end;
}

async function loadFinalDateCutoff(supabase: SupabaseClient, seasonId: string, tickDate: string): Promise<Date> {
  const [claim, log] = await Promise.all([
    supabase.from('season_end_claims').select('claimed_at').eq('season_id', seasonId).maybeSingle(),
    // Earliest first, as the settlement reads it (loadJustCompletedFinalTrainingDate).
    supabase.from('admin_log').select('meta').contains('meta', { from_season_id: seasonId })
      .order('created_at', { ascending: true }).range(0, 49),
  ]);
  const error = claim.error ?? log.error;
  if (error) throw new Error(`final training date cutoff: ${error.message}`);
  return finalDateCutoff({ tickDate, claimedAt: claim.data?.claimed_at, transitionMetas: (log.data ?? []).map(row => row.meta) });
}

/**
 * The season "Train now" trains today, for the panel and the press alike. Normally the active
 * season. On the outgoing season's final date, after the new season has opened, it is still the
 * outgoing season, seen from the division the team raced in: promotion has already moved the
 * team, but today's race days belong to its old division. Plans come from the new season, where
 * they were copied at the opening and where the player edits them now (`planSeasonId`). Only
 * riders from before `rosterCutoff` are part of the date, and a team that started or came back
 * after it has nothing to train until the new season's first date: the same rule as the night's.
 */
export async function resolveTrainNowSeason<Team extends TeamPool>({ supabase, activeSeason, team, now }: {
  supabase: SupabaseClient; activeSeason: TrainNowSeason | null; team: Team; now: Date;
}): Promise<{ season: TrainNowSeason | null; team: Team; planSeasonId?: string; rosterCutoff?: Date; openingSeasonNumber?: number; afterCutover?: boolean }> {
  const state = await loadTrainingCutoverState(supabase);
  if (!state?.from_season_id || !activeSeason) return { season: activeSeason, team };
  if (isSeasonLocked(state, activeSeason.id)) return { season: activeSeason, team, openingSeasonNumber: state.to_number };
  if (!state.opened_at || state.to_season_id !== activeSeason.id) return { season: activeSeason, team };
  const today = copenhagenDateString(now);
  // The final date can only be today when the season opened today; no calendar read otherwise.
  if (today === copenhagenDateString(new Date(state.opened_at))
    && today === await loadFinalTrainingDate({ supabase, seasonId: state.from_season_id })) {
    const [{ data, error }, work, rosterCutoff] = await Promise.all([
      supabase.from('season_standings').select('league_division_id')
        .eq('season_id', state.from_season_id).eq('team_id', team.id).maybeSingle(),
      supabase.from('training_date_work').select('status')
        .eq('season_id', state.from_season_id).eq('team_id', team.id).eq('tick_date', today).maybeSingle(),
      loadFinalDateCutoff(supabase, state.from_season_id, today),
    ]);
    if (error) throw new Error(`outgoing season division: ${error.message}`);
    if (work.error) throw new Error(`outgoing season training date: ${work.error.message}`);
    const joinedAfter = [team.created_at, team.comeback_at].some(at => at != null && new Date(at) >= rosterCutoff);
    if (joinedAfter && !work.data) return { season: activeSeason, team, afterCutover: true };
    return {
      rosterCutoff,
      season: { id: state.from_season_id, number: Number(state.from_number) },
      team: { ...team, league_division_id: data?.league_division_id ?? team.league_division_id },
      planSeasonId: state.to_season_id,
    };
  }
  return { season: activeSeason, team, afterCutover: true };
}

/**
 * The seasons whose training runs belong to today: the active one, and on the day a cutover
 * opened it also the season it left (that is where today's receipts are).
 */
export async function loadTodaysTrainingSeasonIds({ supabase, activeSeasonId, now }: {
  supabase: SupabaseClient; activeSeasonId: string; now: Date;
}): Promise<string[]> {
  const state = await loadTrainingCutoverState(supabase);
  const openedToday = state?.from_season_id && state.to_season_id === activeSeasonId && state.opened_at
    && copenhagenDateString(new Date(state.opened_at)) === copenhagenDateString(now);
  return openedToday ? [activeSeasonId, state.from_season_id as string] : [activeSeasonId];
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
