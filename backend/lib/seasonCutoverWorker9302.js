import { randomUUID } from 'node:crypto';
import { resolveFixedCalendarAnchor } from './calendarStartDate.js';
import { loadFinalTrainingDate } from './seasonTransitionReadiness.js';
import { assertSeasonCutoverDue, cutoverBlocked as blocked, listSeasonCutoverBlockers } from './seasonCutoverStart9435.js';
import { saleEscrowTransitionGuard } from './saleEscrowView6181.js';
import { ensureSeasonStandings } from './seasonStandingsBootstrap.js';
import { processSeasonEnd, updateStandings } from './economyEngine.js';

const AUCTION_WAIT = 'Season cutover is waiting for auction settlement';

async function rpc(supabase, name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) {
    const code = error.code === '55000' && error.message.startsWith('Season cutover worker no longer owns')
      ? 'season_cutover_claim_lost'
      : error.code;
    throw Object.assign(new Error(error.message), { code });
  }
  return data;
}

/**
 * #8875: a bid or a settlement in progress is done within moments, but on a busy evening there may
 * be a new one at every minute's check. So the claim is tried again for a few seconds.
 */
async function claimWhenAuctionsAreStill(claim, wait) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await claim();
    } catch (error) {
      if (!String(error.message).startsWith(AUCTION_WAIT)) throw error;
      if (attempt === 20) throw blocked('Auktioner er ved at blive gjort op', 'season_end_incomplete', ['auctions']);
      await wait(500);
    }
  }
}

/** Run preparation with the same source, destination and persistent claim on retry. */
export async function withSeasonCutoverWorker({ supabase, fromSeason, toSeason, now, clock, beforeTransitionWrites, work,
  wait = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  const pair = { p_from_season_id: fromSeason.id, p_to_season_id: toSeason.id };
  const existing = await rpc(supabase, 'read_season_cutover_preparation', pair);
  if (existing?.finalization_completed_at) return { status: 'already_published', from_season_id: fromSeason.id, to_season_id: toSeason.id };

  // #9435: every caller (cron and the admin buttons) passes this gate. A cutover that
  // already holds a receipt has started and must be able to resume.
  if (!existing?.from_season_id) await assertSeasonCutoverDue({ supabase, fromSeason, now });

  if (existing?.from_season_id && !existing.opened_at) {
    const escrow = await saleEscrowTransitionGuard(supabase, { execute: true });
    if (escrow.blocked) throw blocked('Season cutover is waiting for held sales', 'held_sale_escrows');
  }

  // After preparation begins, standings stay frozen and the preparation may
  // have moved teams. Rechecking the original training population would then
  // read the wrong roster.
  if (!existing?.from_season_id) {
    const blockers = await listSeasonCutoverBlockers({ supabase, fromSeason, now });
    if (blockers.length) {
      throw blocked(blockers.map(({ detail }) => detail).join('; '), blockers[0].code, blockers.map(({ reason }) => reason));
    }
    // #9704: only the date is needed here. Whether training is settled never decides the start.
    const finalDate = await loadFinalTrainingDate({ supabase, seasonId: fromSeason.id });
    if (!finalDate) throw blocked('The season has no final training date');
    const end = new Date(`${finalDate}T12:00:00Z`);
    end.setUTCDate(end.getUTCDate() + 1);
    const startDate = end.toISOString().slice(0, 10);
    if (toSeason.start_date && toSeason.start_date !== startDate) {
      throw blocked('Incoming season must begin the day after the outgoing final training date');
    }
    resolveFixedCalendarAnchor({ seasonNumber: toSeason.number, seasonStartDate: startDate });
    await beforeTransitionWrites?.();
    if (!toSeason.status) {
      const { error } = await supabase.from('seasons').upsert({
        id: toSeason.id, number: toSeason.number, status: 'upcoming', start_date: startDate,
      }, { onConflict: 'id', ignoreDuplicates: true });
      if (error) throw new Error(error.message);
      toSeason.start_date = startDate;
      toSeason.status = 'upcoming';
    }
  }

  if (existing?.from_season_id) await beforeTransitionWrites?.();

  const token = randomUUID();
  const identity = { p_from: fromSeason.id, p_to: toSeason.id, p_token: token };
  const claim = () => rpc(supabase, 'claim_season_cutover', { ...identity, p_now: clock().toISOString() });
  const mark = phase => rpc(supabase, 'record_season_cutover_progress', {
    ...identity, p_phase: phase, p_now: clock().toISOString(),
  });
  const progress = await claimWhenAuctionsAreStill(claim, wait);
  if (progress?.status === 'busy' || progress?.status === 'already_published') return progress;
  if (progress?.status !== 'claimed') throw new Error('Invalid season cutover claim response');

  const renew = async () => {
    const renewed = await claim();
    if (renewed?.status !== 'claimed') throw blocked('Season cutover worker no longer owns the claim', 'season_cutover_claim_lost');
  };

  try {
    if (!progress.standings_completed_at) {
      await ensureSeasonStandings(supabase, fromSeason.id);
      await updateStandings(fromSeason.id, null, { supabase });
      await mark('standings');
    }
    if (!progress.season_end_completed_at) {
      await renew();
      await processSeasonEnd(fromSeason.id, {
        supabase, now, atomicCutover: true,
        movementCompleted: Boolean(progress.movement_completed_at),
        renewCutover: renew,
        moveCutoverTeam: (teamId, division, poolId) => rpc(supabase, 'move_cutover_team', {
          p_from: fromSeason.id, p_token: token, p_now: clock().toISOString(),
          p_team_id: teamId, p_division: division, p_pool_id: poolId,
        }),
        recordMovementComplete: () => mark('movement'),
      });
      await mark('season_end');
    }
    await renew();
    if (!progress.start_completed_at) await ensureSeasonStandings(supabase, toSeason.id);
    const result = await work({ progress, mark, renew });
    if (['published', 'already_published'].includes(result?.status)) await mark('finalization');
    else await mark('release');
    return result;
  } catch (error) {
    try {
      await mark('release');
    } catch (releaseError) {
      if (error.code === "season_cutover_claim_lost") throw error;
      throw new AggregateError([error, releaseError], error.message, { cause: releaseError });
    }
    throw error;
  }
}
