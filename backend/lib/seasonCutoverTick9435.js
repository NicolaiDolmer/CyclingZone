// #9435: the season cutover's own minute job. It used to run at the end of the training
// sweep, so an error in training kept the cutover from ever being called.
import { copenhagenDateString } from './copenhagenTime.js';
import { CUTOVER_NOT_DUE } from './seasonCutoverStart9435.js';

const MINUTE_MS = 60_000;
/** Minutes before the start when the list of open items is sent. */
export const CUTOVER_CHECK_MINUTES = Object.freeze([15, 5]);
/** The database claim (claim_season_cutover) expires after the same 30 minutes. */
const STUCK_RUN_MS = 30 * MINUTE_MS;
/** A plain "waiting" has no code. It is only an alarm while the cutover should be running. */
const OVERDUE_WINDOW_MS = 12 * 60 * MINUTE_MS;

/**
 * @param {object} deps
 * @param {() => Promise<boolean>} deps.isEnabled
 * @param {() => Promise<Date|null>} deps.readPlannedAt
 * @param {(now: Date) => Promise<any>} deps.advance
 * @param {() => Promise<Array<{reason: string, detail: string}>>} deps.listBlockers
 * @param {(alarm: {key: string, title: string, detail: string, ok?: boolean, error?: any, now: Date}) => Promise<void>} deps.report
 *   Called every minute while a problem stands; the caller limits repeats by `key`.
 * @param {() => Date} [deps.clock]
 */
export function createSeasonCutoverTick({ isEnabled, readPlannedAt, advance, listBlockers, report, clock = () => new Date() }) {
  let run = null;
  const sentChecks = new Set();

  async function sendCheck(planned, now) {
    const minutesLeft = (planned.getTime() - now.getTime()) / MINUTE_MS;
    const due = CUTOVER_CHECK_MINUTES.filter(minutes => minutesLeft <= minutes).pop();
    if (due == null) return;
    const key = `check:${planned.toISOString()}:${due}`;
    if (sentChecks.has(key)) return;
    const blockers = await listBlockers();
    await report({
      key, now, ok: blockers.length === 0,
      title: blockers.length ? 'Sæsonskiftet: dette mangler før start' : 'Sæsonskiftet: alt er klar til start',
      detail: blockers.map(({ detail }) => `• ${detail}`).join('\n') || 'Løb, marked og tidligere træningsdatoer er afsluttet.',
    });
    sentChecks.add(key);
  }

  async function tick(now) {
    if (!(await isEnabled())) return { skipped: 'flag_off' };
    const planned = await readPlannedAt();
    // Only skips today: a cutover that began on an earlier date must still be resumed.
    if (planned && now < planned && copenhagenDateString(planned) === copenhagenDateString(now)) {
      await sendCheck(planned, now);
      return { skipped: 'not_due' };
    }
    let result;
    try {
      result = await advance(now);
    } catch (error) {
      // best-effort: report sends the error to Sentry and the ops channel; the next minute retries.
      await report({ key: `error:${error.code ?? error.message}`, now, error,
        title: 'Sæsonskiftet fejlede', detail: `${error.message}\nDet prøver igen hvert minut.` });
      return { failed: true };
    }
    const overdue = planned && now >= planned && now.getTime() - planned.getTime() < OVERDUE_WINDOW_MS;
    if (result?.status === 'waiting' && result.code !== CUTOVER_NOT_DUE && (result.code || overdue)) {
      await report({
        key: `waiting:${result.code ?? 'publication'}:${(result.blockers ?? []).join(',')}`, now,
        title: 'Sæsonskiftet venter',
        detail: result.detail ?? 'Den nye sæson er ikke klar til at åbne endnu.',
      });
    }
    return result;
  }

  return async function runSeasonCutoverTick() {
    const now = clock();
    if (run && now.getTime() - run.startedAt < STUCK_RUN_MS) return { skipped: 'running' };
    const current = { startedAt: now.getTime() };
    run = current;
    try {
      return await tick(now);
    } finally {
      if (run === current) run = null;
    }
  };
}
