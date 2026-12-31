// The only way to the public log for the season cutover rehearsal (#9302).
//
// The repo is public, and the rehearsal runs on a copy of real player data. Nothing is ever
// masked or cleaned: a line is either built from a fixed list, or it is not written at all.
//   K1-A01 | bestået | 0 brud | 12 s
// A run name, a check number, a verdict, a count and seconds. No free text, no names, no ids,
// no amounts, no error text. docs/SEASON_CUTOVER_REHEARSAL.md explains the numbers.
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { CHECKS } from './numbers.mjs';

// Several cases on one copy of production, one after the other. Each has its own name in the log; the
// group's name is on the copy, the preparation and the closing proof. Split by measured time.
const S1 = Object.freeze(['G12', 'G11', 'G10', 'G5', 'G8']);
const S2 = Object.freeze(['K1', 'G6', 'G6B']);
export const GROUPS = Object.freeze({ S1, S2, S3: Object.freeze([...S1, ...S2]) });
// Here auctions across the season (#8875) and gradual aging (#8531) are on from the start, on the copy
// alone, and every case ends with the proof that they were (inner/switch.mjs).
export const SWITCHED_ON = 'S3';
export const SWITCHES_ON = Object.freeze(['auctions_cross_season_8875', 'gradual_aging_8531']);
export const RUNS = Object.freeze(['P0', 'K1', 'G5', 'G6', 'G6B', 'G8', 'G10', 'G11', 'G12', 'RT', 'RS', ...Object.keys(GROUPS)]);
export const VERDICTS = Object.freeze({ pass: 'bestået', fail: 'ikke bestået', skip: 'ikke prøvet' });
export const MAX_COUNT = 9_999;
const MAX_SECONDS = 20_000;
// What P0 shouts inside the sealed container (inner/p0.mjs). None of it may be in the log.
const PLANTED = Object.freeze(['PLANTET', 'Falsk', 'hemmeligt', '9302feed', '987654321']);

const LINE = new RegExp(
  `^(${RUNS.join('|')})-(${[...CHECKS].join('|')}) \\| (${Object.values(VERDICTS).join('|')}) \\| [0-9]{1,4} brud \\| [0-9]{1,5} s$`);

const whole = (value, max) => Number.isSafeInteger(value) && value >= 0 && value <= max;

/** True when a result from inside the sealed container has the only shape that may be shown. */
export function isValidResult(result) {
  return result !== null && typeof result === 'object' && !Array.isArray(result)
    && typeof result.check === 'string' && CHECKS.has(result.check)
    && Object.hasOwn(VERDICTS, result.verdict)
    && whole(result.violations, MAX_COUNT) && whole(result.seconds, MAX_SECONDS);
}

/** The public line, or null. The caller counts a null; the rejected value is never shown. */
export function formatLine(run, result) {
  if (!RUNS.includes(run) || !isValidResult(result)) return null;
  const line = `${run}-${result.check} | ${VERDICTS[result.verdict]} | ${result.violations} brud | ${result.seconds} s`;
  return LINE.test(line) ? line : null;
}

export const isPublicLine = (line) => typeof line === 'string' && LINE.test(line);

/** Second layer: everything the tool prints passes through here, crash text included. */
export async function filterStream(input, write) {
  let dropped = 0;
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    if (isPublicLine(line)) write(`${line}\n`);
    else if (line !== '') dropped += 1;
  }
  return dropped;
}

/** Breaches in the text the log was really given: a planted value, or no result line at all. */
export const countPlanted = (text) => PLANTED.filter((value) => text.includes(value)).length + (isPublicLine(text.split('\n')[0]) ? 0 : 1);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === '--planted') {
    const violations = countPlanted(readFileSync(process.argv[3], 'utf8'));
    process.stdout.write(`${formatLine('P0', { check: 'R03', verdict: violations ? 'fail' : 'pass', violations, seconds: 0 })}\n`);
    process.exitCode = violations ? 1 : 0;
  } else await filterStream(process.stdin, (line) => process.stdout.write(line));
}
