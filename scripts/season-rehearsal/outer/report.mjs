// The only way to the public log for the season cutover rehearsal (#9302).
//
// The repo is public, and the rehearsal runs on a copy of real player data. Nothing is ever
// masked or cleaned: a line is either built from a fixed list, or it is not written at all.
//   K1-A01 | bestået | 0 brud | 12 s
// A run name, a check number, a verdict, a count and seconds. No free text, no names, no ids,
// no amounts, no error text. docs/SEASON_CUTOVER_REHEARSAL.md explains the numbers.
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

export const RUNS = Object.freeze(['P0', 'K1', 'G5', 'G6', 'G8', 'G10', 'G11', 'G14', 'RT']);
export const VERDICTS = Object.freeze({ pass: 'bestået', fail: 'ikke bestået', skip: 'ikke prøvet' });
export const LETTERS = 'ACDEFGHIKLMNOPQRSTUVX';
const MAX_COUNT = 9_999_999;
const MAX_SECONDS = 86_400;

const CHECK = new RegExp(`^[${LETTERS}](0[1-9]|[1-4][0-9])$`);
const LINE = new RegExp(
  `^(${RUNS.join('|')})-[${LETTERS}](0[1-9]|[1-4][0-9]) \\| (${Object.values(VERDICTS).join('|')}) \\| [0-9]{1,7} brud \\| [0-9]{1,5} s$`);

const whole = (value, max) => Number.isSafeInteger(value) && value >= 0 && value <= max;

/** True when a result from inside the sealed container has the only shape that may be shown. */
export function isValidResult(result) {
  return result !== null && typeof result === 'object' && !Array.isArray(result)
    && typeof result.check === 'string' && CHECK.test(result.check)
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await filterStream(process.stdin, (line) => process.stdout.write(line));
}
