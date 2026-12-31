import test from "node:test";
import assert from "node:assert/strict";
import { createAuctionCatchUp } from "./auctionCatchUp.ts";

const flush = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };
function setup(t: test.TestContext) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.parse("2026-11-12T12:00:00Z") });
  t.mock.method(Math, "random", () => 0);
  let reads = 0;
  const catchUp = createAuctionCatchUp({
    current: () => true, busy: () => false,
    read: async () => { const join = catchUp.beginRead(); reads += 1; catchUp.completeRead(join); },
  });
  return { catchUp, reads: () => reads };
}

test("every failed read on an open channel is tried again, not only the first", async t => {
  const s = setup(t);
  s.catchUp.channelReady();
  t.mock.timers.tick(500);
  await flush();
  assert.equal(s.reads(), 1);
  for (const expected of [2, 3]) {
    t.mock.timers.tick(60_000);
    s.catchUp.readFailed();
    t.mock.timers.tick(4999);
    await flush();
    assert.equal(s.reads(), expected - 1);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(s.reads(), expected);
    assert.equal(s.catchUp.isPending(), false);
  }
});

test("a failed read does not make an open channel look lost", async t => {
  const s = setup(t);
  s.catchUp.channelReady();
  t.mock.timers.tick(500);
  await flush();
  s.catchUp.readFailed();
  // The answer to a real interruption: the owner holds the balance only for that.
  assert.equal(s.catchUp.channelReady(), false);
  t.mock.timers.tick(10_000);
  await flush();
  assert.equal(s.catchUp.channelLost(), true);
  assert.equal(s.catchUp.channelReady(), true);
});

test("a failed read while the channel is still lost is tried again", async t => {
  const s = setup(t);
  s.catchUp.channelLost();
  t.mock.timers.tick(5000);
  await flush();
  assert.equal(s.reads(), 1);
  t.mock.timers.tick(60_000);
  s.catchUp.readFailed();
  t.mock.timers.tick(5000);
  await flush();
  assert.equal(s.reads(), 2);
});
