import { evaluateFlagStage, readFlagStage } from './featureStage.js';

export async function isAutomaticSeasonCutoverEnabled(supabase) {
  return evaluateFlagStage(await readFlagStage(supabase, 'season_cutover_enabled', { fresh: true }));
}

import { assertStoredSeasonTrainingCalendar } from './seasonActivationCalendar9302.js';

async function callPublication(supabase, { now, fromSeasonId, toSeasonId, checkOnly }) {
  const { data, error } = await supabase.rpc('publish_ready_season_cutover', {
    p_from_season_id: fromSeasonId,
    p_to_season_id: toSeasonId,
    p_now: now.toISOString(),
    p_check_only: checkOnly,
  });
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  return data;
}

// #9302: Admin and cron use the same calendar validation and publication.
export async function publishReadySeasonCutover({
  supabase, now, fromSeasonId = null, toSeasonId = null, validateCalendar = assertStoredSeasonTrainingCalendar,
}) {
  const readiness = await callPublication(supabase, { now, fromSeasonId, toSeasonId, checkOnly: true });
  if (readiness?.status === 'waiting' || readiness?.status === 'already_published') return readiness;
  if (readiness?.status !== 'ready' || !readiness.from_season_id || !readiness.to_season?.id) {
    throw new Error('Invalid season publication readiness response');
  }

  await validateCalendar({ supabase, season: readiness.to_season });
  const result = await callPublication(supabase, {
    now, fromSeasonId: readiness.from_season_id, toSeasonId: readiness.to_season.id, checkOnly: false,
  });
  if (!['waiting', 'published', 'already_published'].includes(result?.status)) {
    throw new Error('Invalid season publication response');
  }
  return result;
}
