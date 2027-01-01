import assert from "node:assert/strict";
import test from "node:test";
import { readOwnTeam } from "./ownTeamRead.ts";

const never = () => false;

test("a failed read is tried again, and only an answer counts", async () => {
  const answers = [{ data: null, error: { code: "42501" } }, null, { data: { id: "t" }, error: null }];
  const pauses: number[] = [];
  const errors: number[] = [];
  const team = await readOwnTeam(async () => {
    const next = answers.shift();
    if (!next) throw new TypeError("offline");
    return next;
  }, never, (count) => { errors.push(count); }, async (ms) => { pauses.push(ms); });
  assert.deepEqual(team, { id: "t" });
  assert.deepEqual(pauses, [800, 1600]);
  assert.deepEqual(errors, [1, 2]);
});

test("no team is an answer", async () => {
  assert.equal(await readOwnTeam(async () => ({ data: null, error: null }), never, () => assert.fail("no error"), async () => assert.fail("no retry")), null);
});

test("stops when the page is gone, and never waits longer than 15 seconds", async () => {
  let gone = false;
  const pauses: number[] = [];
  const team = await readOwnTeam(async () => ({ data: null, error: "down" }), () => gone, () => {}, async (ms) => { pauses.push(ms); gone = pauses.length === 7; });
  assert.equal(team, undefined);
  assert.equal(Math.max(...pauses), 15_000);
});
