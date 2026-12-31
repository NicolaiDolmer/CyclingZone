// Writes inner/scenarios.json. Run it after a change here: node scripts/season-rehearsal/make-scenarios.mjs
// Letters for the steps: O = the tool's own step, L = stopped on purpose, U = tried again at once,
// P = the cutover, V = the controls, R = compared with the whole run. The number is the scenario.
import { writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HOUR = 3600;
const check = (letter, number) => `${letter}${String(number).padStart(2, '0')}`;
const node = (id, script, args, timeoutS, more = {}) => ({ op: 'node', check: id, script: `${script}.mjs`, args, timeoutS, ...more });
const clock = (n, at) => ({ op: 'clock', check: check('O', n), at });
const wait = (n, plusMinutes, more = {}) => ({ op: 'clock', check: check('O', n), plusMinutes, ...more });
const fresh = (n, name = 'base', more = {}) => ({ op: 'fresh', check: check('O', n), name, ...more });
// The clock first: a database that starts with a later clock than it gets plans its cleaning by the later one.
const freshAt = (n, at, name = 'base', more = {}) => [{ ...clock(n, at), ...more }, fresh(n, name, more)];
const snapshot = (n, name) => ({ op: 'snapshot', check: check('O', n), name });
const cutover = (n, expect = 'published', args = [], more = {}) => node(check('P', n), 'cutover', [`--expect=${expect}`, ...args], 2 * HOUR, more);
const controls = (n, args = [], more = {}) => node(check('V', n), 'checks', args, HOUR / 2, more);
const digest = (n, part, name, area = 'season', more = {}) => node(check('R', n), 'digest', [`--part=${part}`, `--name=${name}`, `--area=${area}`], HOUR / 2, more);
const flip = (n, key, value) => node(check('O', n), 'switch', [`--key=${key}`, `--value=${value}`], 120);
const races = (n, track, more = {}) => node(check('J', n), 'races', [`--track=${track}`], HOUR / 2, more);
const resume = (id, part, args = [], more = {}) => node(id, 'resume', [`--part=${part}`, ...args], HOUR / 2, more);
const auctions = (letter, n, part, more = {}) => node(check(letter, n), 'auctions', [`--part=${part}`], HOUR / 2, more);
const calendar = (n) => ['senior', 'u23', 'junior'].map((squad) => node(check('O', n), 'calendar', [`--squad=${squad}`], HOUR));

const AFTERNOON = '2026-12-26T15:30:00Z';
const OPENING = '2026-12-26T16:00:05Z';
const NIGHT = '2026-12-26T23:05:05Z';
const RACE_DAY = '2026-12-28T10:00:05Z';
// Both switches are on, as on Saturday: gradual aging (#8531) has planned the fall, and nothing has fallen yet.
const aged = (n) => node(check('V', n), 'aging', ['--part=plan'], HOUR / 2, goOn);
// The count after the cutover (countAfterSeasonSwitch.mjs): a copy just before, and the count when the season is open.
const countBefore = (n) => node(check('O', n), 'count', ['--part=before'], HOUR / 2, goOn);
const countAfter = (n) => node(check('V', n), 'count', ['--part=after'], HOUR / 2, goOn);
const BEFORE_CHANGE = '2026-12-26T15:40:00Z';
const goOn = { goOn: true };
const withAuctions = (n) => [...freshAt(n, BEFORE_CHANGE), flip(n, 'auctions_cross_season_8875', 'on'), flip(n, 'gradual_aging_8531', 'on'), auctions('O', n, 'seed'), clock(n, OPENING)];

// The training from the day's races, run before the cutover (#9935).
const raceDay = (n) => [node(check('O', n), 'raceday', ['--part=settle'], HOUR)];
const raceProof = (letter, n, part) => node(check(letter, n), 'raceday', [`--part=${part}`], HOUR / 2, goOn);

const prepare = [
  { op: 'migrate', check: 'O01' }, clock(2, AFTERNOON), { op: 'clock-proof', check: 'U01' }, snapshot(3, 'raw'),
  ...calendar(4), node('O05', 'settle', [], HOUR), ...raceDay(7), snapshot(6, 'base'),
];

// RS (#9615): a stage stopped right after its result is saved. It needs races and no cutover, so it has a preparation of its own,
// and runs on a copy of any day in the season. The clock only goes forward: a dead worker's claim on a stage runs out after 15 minutes.
const RESUME = 'race_stage_atomic_resume_9615';
const withoutCutover = [{ op: 'migrate', check: 'O01' }, wait(2, 1), { op: 'clock-proof', check: 'U01' }, resume('O03', 'ready', ['--at=middle']), snapshot(4, 'base')];
const whole = (n, id, name) => [flip(n, RESUME, 'on'), resume(id, 'stage', ['--switch=on']), digest(n, 'save', name, 'races')];
const stoppedStage = (n, from, value, name = null) => [
  fresh(n, from, goOn), { ...flip(n, RESUME, value), ...goOn },
  resume(check('L', n), 'stage', [`--switch=${value}`, `--kill=rpc:apply_stage_result${value === 'on' ? '_with_finalize_9615' : ''}`], { exit: 137, ...goOn }),
  resume(check('V', n), 'stopped', [`--switch=${value}`], goOn), wait(n, 16, goOn), resume(check('U', n), 'resume', [`--switch=${value}`], goOn),
  ...(name ? [digest(n, 'compare', name, 'races', goOn)] : []),
];

// S3 alone. On, and the preparation ends here if the game does not see both as on. The proof ends each case, on what its last cutover left.
const switchesOn = [node('W01', 'switch', ['--key=auctions_cross_season_8875', '--value=on'], 120), node('W02', 'switch', ['--key=gradual_aging_8531', '--value=on'], 120),
  node('W03', 'switch', ['--part=on'], 120)];
const switchesProof = [node('W04', 'switch', ['--part=used'], 120, goOn)];

// The riders are aged one by one before the fatigue reset is recorded. The step season_start comes after the aging.
const AGING = 'middle:fatigue';
const middleOfAging = (n, part) => node(check('V', n), 'aging', [`--part=${part}`], HOUR / 2, goOn);

const digestAfterStop = (n, name) => { const step = digest(n, 'compare', name, 'season', goOn); return { ...step, args: [...step.args, '--stopped=aging'] }; };

/** Stopped the hard way, tried again at once, and once more when the dead worker's claim has run out. */
const stopped = (n, stop) => [
  ...freshAt(n, OPENING, 'base', goOn),
  node(check('L', n), 'cutover', ['--expect=stopped', `--kill=${stop}`], 2 * HOUR, { exit: 137, ...goOn }),
  ...(stop === AGING ? [middleOfAging(n, 'middle')] : []),
  ...(/:(opened|finalization)$/.test(stop) ? [] : [node(check('U', n), 'cutover', ['--expect=busy'], HOUR / 2, goOn)]),
  wait(n, 31, goOn), cutover(n, 'resumed', [], goOn), ...(stop === AGING ? [middleOfAging(n, 'more')] : []),
  controls(n, [], goOn), stop === AGING ? digestAfterStop(n, 'whole') : digest(n, 'compare', 'whole', 'season', goOn),
];
const STOPS = ['phase:standings', 'phase:movement', 'phase:season_end', 'phase:season_start', 'phase:opened', 'phase:fatigue', 'phase:injury', 'phase:form',
  'phase:sponsor_objectives', 'middle:season_end', AGING, 'middle:movement'];

export const scenarios = {
  prepare, prepares: { RS: withoutCutover }, switchesOn, switchesProof,
  cases: {
    P0: [
      clock(1, '2026-12-26T15:59:00Z'), { op: 'clock-proof', check: 'U01' },
      node('O02', 'p0', ['--part=seed'], 120), snapshot(3, 'base'), node('O04', 'p0', ['--part=limits'], 300),
      node('O05', 'p0', ['--part=leak'], 120, { exit: 1, rejected: 6 }),
      node('O06', 'p0', ['--part=stop', '--kill=write:3'], 120, { exit: 137 }), node('O07', 'p0', ['--part=stopped'], 120),
      fresh(8), node('O09', 'p0', ['--part=clean'], 120),
      // The mess, also in the snapshot and the clock. outer/run.mjs plays everything after the first snapshot twice.
      node('O10', 'p0', ['--part=mess'], 120), snapshot(11, 'base'), wait(12, 600),
    ],
    // The whole cutover, uninterrupted, twice: the second run shows whether two runs can be compared at all.
    K1: [
      clock(10, '2026-12-26T15:57:00Z'), cutover(10, 'not-due', [], goOn), clock(11, OPENING), cutover(11), controls(11, ['--planted=yes'], goOn),
      digest(11, 'save', 'whole'), cutover(12, 'again', [], goOn), controls(12, [], goOn), digest(12, 'compare', 'whole', 'season', goOn),
      ...freshAt(13, OPENING), cutover(13), digest(13, 'compare', 'whole'),
    ],
    G5: [
      fresh(10, 'raw'), node('O11', 'settle', ['--calendar=none'], HOUR), ...raceDay(11), clock(12, OPENING), cutover(12, 'not-open'), ...calendar(13), wait(14, 1), cutover(14), controls(14),
    ],
    G6: [clock(10, OPENING), cutover(10), digest(10, 'save', 'whole'), ...[...STOPS.slice(0, 6), 'middle:season_start'].flatMap((stop, index) => stopped(11 + index, stop))],
    // The other half, so that both fit in a job. The two can run at the same time.
    G6B: [clock(10, OPENING), cutover(10), digest(10, 'save', 'whole'), ...STOPS.slice(6).flatMap((stop, index) => stopped(17 + index, stop))],
    // A normal night first, without a press. Then the same opened season with a division that has no start list:
    // it waits until 02:00. Last the presses, and a normal night to compare with the first.
    G8: [
      node('O10', 'train', ['--part=supported'], 120), snapshot(10, 'base'),
      flip(11, 'training_train_now_bonus', 'off'), clock(11, OPENING), cutover(11), snapshot(11, 'opened'),
      wait(12, 7 * 60 + 5), node('V11', 'train', ['--part=night'], HOUR, goOn), node('V12', 'train', ['--part=empty'], HOUR / 2, goOn), node('R12', 'train', ['--part=save'], HOUR / 2), raceProof('V', 13, 'proof'),
      ...freshAt(17, NIGHT, 'opened'), node('V17', 'train', ['--part=waiting'], HOUR, goOn), wait(18, 120), node('V18', 'train', ['--part=late'], HOUR, goOn), node('V19', 'train', ['--part=review'], HOUR / 2, goOn),
      ...freshAt(13, '2026-12-26T15:40:00Z'), flip(13, 'training_train_now_bonus', 'off'), node('V13', 'train', ['--part=before'], HOUR / 2, goOn),
      clock(14, OPENING), cutover(14, 'published', ['--press=yes']), controls(14, [], goOn), node('V15', 'train', ['--part=after'], HOUR / 2, goOn),
      wait(16, 7 * 60 + 5), node('V16', 'train', ['--part=night'], HOUR, goOn), node('V20', 'train', ['--part=empty'], HOUR / 2, goOn), node('R16', 'train', ['--part=compare'], HOUR / 2, goOn), raceProof('V', 16, 'proof'),
      // A rider sold and a free rider signed after the step. The night trains both.
      ...freshAt(18, NIGHT, 'opened'), raceProof('V', 21, 'late'),
    ],
    // Form, fatigue and injuries: stopped after each of the three, in one and the same cutover.
    G10: [
      clock(10, OPENING),
      ...['fatigue', 'injury', 'form'].flatMap((phase, index) => [
        node(check('L', 11 + index), 'cutover', ['--expect=stopped', `--kill=phase:${phase}`], 2 * HOUR, { exit: 137 }), wait(11 + index, 31)]),
      cutover(14, 'resumed'), controls(14, [], goOn), cutover(15, 'again', [], goOn), controls(15, [], goOn),
      // The night after a cutover that was stopped three times: nothing from the races is lost or used twice.
      wait(16, 332), node('V16', 'train', ['--part=night'], HOUR, goOn), raceProof('V', 17, 'proof'),
    ],
    G11: [
      flip(10, 'gradual_aging_8531', 'off'), clock(10, OPENING), cutover(10), controls(10, [], goOn), node('V11', 'aging', ['--part=off'], HOUR / 2),
      ...freshAt(12, OPENING), flip(12, 'gradual_aging_8531', 'on'), cutover(12), controls(12, [], goOn), node('V13', 'aging', ['--part=on'], HOUR / 2, goOn), digest(13, 'save', 'aged'),
      // Stopped while the riders are being aged, with the switch on: the rest must be aged once, and end as in the whole run.
      ...freshAt(14, OPENING), flip(14, 'gradual_aging_8531', 'on'), countBefore(14), node('L14', 'cutover', ['--expect=stopped', `--kill=${AGING}`], 2 * HOUR, { exit: 137 }),
      middleOfAging(15, 'middle'), wait(16, 31), cutover(16, 'resumed'), middleOfAging(16, 'more'), controls(16, [], goOn), countAfter(18),
      aged(17), digestAfterStop(17, 'aged'),
    ],
    // Auctions open across the cutover: switched off it waits for them; switched on it runs once whole, and once
    // stopped half-way with a try at bidding and settling before it goes on. Both must end the same.
    G12: [
      auctions('O', 10, 'supported'),
      flip(11, 'auctions_cross_season_8875', 'off'), clock(11, BEFORE_CHANGE), auctions('O', 11, 'seed'), clock(11, OPENING), auctions('V', 11, 'blocked', goOn),
      ...withAuctions(12), countBefore(12), cutover(12), countAfter(12), controls(13, ['--auctions=yes'], goOn), aged(14), auctions('V', 15, 'opened', goOn), auctions('V', 16, 'settle', goOn), digest(16, 'save', 'whole'),
      ...withAuctions(17), node('L17', 'cutover', ['--expect=stopped', '--kill=phase:season_start'], 2 * HOUR, { exit: 137 }), auctions('V', 18, 'pause', goOn),
      wait(19, 31), cutover(19, 'resumed'), controls(19, ['--auctions=yes'], goOn), aged(20), auctions('V', 21, 'opened', goOn), auctions('V', 22, 'settle', goOn), digest(22, 'compare', 'whole'),
    ],
    // One cutover, then the same races twice from there, with the switch off and on: the switch is the only
    // difference. After two cutovers it would not be: new computer riders get random ids, and the day's form is
    // drawn from the id. Then a second cutover with the switch on, compared with the first.
    RT: [
      flip(10, 'rider_track_8737', 'off'), clock(10, OPENING), cutover(10), digest(10, 'save', 'off'), snapshot(10, 'opened'),
      ...freshAt(10, RACE_DAY, 'opened'), races(10, 'off'), digest(10, 'save', 'races', 'races'),
      ...freshAt(11, RACE_DAY, 'opened'), flip(11, 'rider_track_8737', 'on'), races(11, 'on', goOn), digest(11, 'compare', 'races', 'races', goOn),
      ...freshAt(12, OPENING), flip(12, 'rider_track_8737', 'on'), cutover(12), controls(12, [], goOn), digest(12, 'compare', 'off'),
    ],
    // A stage in the middle of the race: whole, stopped with the switch on, and stopped with it off, where the timeline must be missing.
    // Then the last stage, where the race is finished too: whole, and stopped with the switch on.
    RS: [
      ...whole(10, 'J10', 'middle'), ...stoppedStage(11, 'base', 'on', 'middle'), ...stoppedStage(12, 'base', 'off'),
      fresh(13, 'base', goOn), resume('O13', 'ready', ['--at=last']), snapshot(13, 'last'), ...whole(13, 'J11', 'last'), ...stoppedStage(14, 'last', 'on', 'last'),
    ],
  },
};

export const text = () => {
  const steps = (list) => `[\n${list.map((step) => `      ${JSON.stringify(step)}`).join(',\n')}\n    ]`;
  const own = Object.entries(scenarios.prepares).map(([name, list]) => `    "${name}": ${steps(list)}`).join(',\n');
  return `{\n${['prepare', 'switchesOn', 'switchesProof'].map((name) => `  "${name}": ${steps(scenarios[name])},\n`).join('')}  "prepares": {\n${own}\n  },\n  "cases": {\n${Object.entries(scenarios.cases).map(([name, list]) => `    "${name}": ${steps(list)}`).join(',\n')}\n  }\n}\n`;
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  writeFileSync(fileURLToPath(new URL('./inner/scenarios.json', import.meta.url)), text());
}
