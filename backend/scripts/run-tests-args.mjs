import os from "node:os";

// CreateProcess accepts at most 32767 UTF-16 code units including the NUL.
// Leave headroom and include the executable, separators and libuv's quoting.
export const COMMAND_LENGTH_LIMIT = 30000;

export function windowsArgumentLength(argument) {
  if (argument.length > 0 && !/[ \t"]/u.test(argument)) return argument.length;
  return 2 + argument.replace(/(\\*)"/gu, '$1$1\\"').replace(/(\\+)$/u, "$1$1").length;
}

export function testArgumentBatches(executable, prefix, files, limit = COMMAND_LENGTH_LIMIT) {
  const baseLength =
    windowsArgumentLength(executable) +
    1 +
    prefix.reduce((length, argument) => length + 1 + windowsArgumentLength(argument), 0);
  const batches = [];
  let batch = [];
  let length = baseLength;
  for (const file of files) {
    const addedLength = 1 + windowsArgumentLength(file);
    if (baseLength + addedLength > limit) {
      throw new RangeError(
        "run-tests: executable, flags and one test file exceed the command-line budget"
      );
    }
    if (length + addedLength > limit) {
      batches.push([...prefix, ...batch]);
      batch = [];
      length = baseLength;
    }
    batch.push(file);
    length += addedLength;
  }
  if (batch.length) batches.push([...prefix, ...batch]);
  return batches;
}

// node:test starter som standard én proces pr. CPU-kerne minus én. Paa en pc med 32
// kerner gav det 31 samtidige testfiler, ca. 21 GB RAM og en maskine, der ikke kunne
// bruges imens (22/12-2026, #9303). GitHubs maskiner er smaa og styrer det selv.
// Mindre maskiner beholder Nodes egen graense, saa loftet aldrig haever antallet.
export const LOCAL_TEST_CONCURRENCY_CAP = 8;
export const localTestConcurrency = (cores = os.availableParallelism()) =>
  Math.min(LOCAL_TEST_CONCURRENCY_CAP, Math.max(1, cores - 1));

export function localConcurrencyArgs(args, env = process.env, cores = undefined) {
  if (/^(?:true|1)$/i.test(env.CI ?? "") || args.some((arg) => arg.startsWith("--test-concurrency"))) return [];
  return [`--test-concurrency=${localTestConcurrency(cores)}`];
}
