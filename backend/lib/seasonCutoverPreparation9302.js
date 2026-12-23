import { copenhagenDateString } from './copenhagenTime.js';
import { evaluateFlagStage, readFlagStageStrict } from './featureStage.js';
import { SEASON_FATIGUE_RESET_FLAG_KEY, seasonResetFatigue } from './seasonFatigueReset.js';
import { readSeasonFormResetConfig, seasonResetForm } from './seasonFormReset.js';
import { isInjuryLeftover, readSeasonInjuryResetConfig, seasonResetInjury } from './seasonInjuryReset.js';
import { fetchAllRows } from './supabasePagination.js';

const injuryFields = 'injured_until,injury_cause,injury_end_game_day,injury_season_id,injury_race_days_left';

async function readCondition(supabase, fields) {
  return fetchAllRows(() => supabase.from('rider_condition')
    .select(`rider_id,updated_at,${fields}`).order('rider_id'));
}

async function commitReset(supabase, cutover, phase, now, rows, calculate, skip) {
  const updates = rows.map(row => {
    const { rider_id, updated_at, ...expected } = row;
    const changes = calculate(row);
    return { rider_id, expected_updated_at: updated_at, expected, changed: changes !== null, ...changes };
  });
  const { data, error } = await supabase.rpc('commit_season_cutover_reset', {
    ...cutover, p_phase: phase, p_now: now.toISOString(), p_updates: updates, p_skip: skip,
  });
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  if (data !== 'applied' && data !== 'already_applied') throw new Error('Invalid season reset response');
}

// Each receipt is committed with the rider changes. After an interruption
// the following sweep starts at the first reset without a receipt.
export async function prepareSeasonStartResets({ supabase, fromSeasonId, season, now }) {
  const cutover = { p_from_season_id: fromSeasonId, p_to_season_id: season.id };
  const { data: readiness, error } = await supabase.rpc('read_season_cutover_preparation', cutover);
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  if (!readiness?.season_end_completed_at) return false;

  if (!readiness.fatigue_reset_at) {
    const stage = await readFlagStageStrict(supabase, SEASON_FATIGUE_RESET_FLAG_KEY);
    const skip = !evaluateFlagStage(stage);
    const rows = skip ? [] : await readCondition(supabase, 'fatigue');
    await commitReset(supabase, cutover, 'fatigue', now, rows, row => {
      const fatigue = seasonResetFatigue({ fatigue: row.fatigue });
      return fatigue === row.fatigue ? null : { fatigue };
    }, skip);
  }

  if (!readiness.injury_reset_at) {
    const config = await readSeasonInjuryResetConfig(supabase, { strict: true });
    const skip = config.mode === 'off';
    const rows = skip ? [] : await readCondition(supabase, injuryFields);
    const today = copenhagenDateString(new Date(readiness.season_end_completed_at));
    await commitReset(supabase, cutover, 'injury', now, rows, condition =>
      seasonResetInjury({ ...config, condition, seasonStartDate: season.start_date, today }), skip);
    if (config.mode === 'clear') {
      const leftovers = rows.filter(condition => isInjuryLeftover({ condition, today })).length;
      if (leftovers) console.log(`Season cutover: injury reset also cleared ${leftovers} leftovers of expired injuries`);
    }
  }

  if (!readiness.form_reset_at) {
    const config = await readSeasonFormResetConfig(supabase, { strict: true });
    const skip = config.mode === 'off';
    const rows = skip ? [] : await readCondition(supabase, 'form');
    await commitReset(supabase, cutover, 'form', now, rows, row => {
      const form = seasonResetForm({ ...config, form: row.form, riderId: row.rider_id, season: season.number });
      return form === row.form ? null : { form };
    }, skip);
  }
  return true;
}
