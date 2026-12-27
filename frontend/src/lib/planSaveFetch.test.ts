import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { mock } from "node:test";
import { PLAN_SAVE_TIMEOUT_MS, planSaveFetch } from "./planSaveFetch.ts";
import { TrainingPlanWrites } from "./instantFeedback.ts";

const hangs = (_url: string, options?: RequestInit) => new Promise<never>((_resolve, reject) => {
  options?.signal?.addEventListener("abort", () => reject(new DOMException("cut", "AbortError")));
});

test("a save without an answer ends as a network error, and the next save goes through", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const writes = new TrainingPlanWrites();
    const first = writes.enqueue(["a"], () => planSaveFetch("https://x.test/a", { method: "POST" }, { fetchImpl: hangs }));
    const second = writes.enqueue(["b"], async () => "saved");
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual([...writes.savingIds], ["a", "b"]);
    mock.timers.tick(PLAN_SAVE_TIMEOUT_MS);
    assert.deepEqual(await first, { ok: false, status: 0, networkError: true, data: null });
    assert.equal(await second, "saved");
    assert.equal(writes.savingIds.size, 0);
  } finally { mock.timers.reset(); }
});

test("every save in the shared queue has the time limit", () => {
  const training = readFileSync(new URL("./useTraining.js", import.meta.url), "utf8");
  assert.equal(training.match(/planSaveFetch\(`\$\{API\}\/api\/training\/(\$\{riderId\}|bulk)`/g)?.length, 3);
  // Today's choices are also read again inside a save, so that read has the limit too.
  const choices = readFileSync(new URL("../data/useTodayChoices.ts", import.meta.url), "utf8");
  assert.equal(choices.match(/planSaveFetch\(API, /g)?.length, 2);
  assert.doesNotMatch(choices, /apiFetch\(/);
});
