// #5115: the shared answer behind every team mark.
import test from "node:test";
import assert from "node:assert/strict";
import { createTeamIdentityStore, parseTeamIdentities, type TeamIdentities } from "./teamIdentityStore.ts";

const answer = (country: string) => parseTeamIdentities({ enabled: true, teams: [{ team_id: "t1", livery: null, country }] });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const noop = () => {};

test("marks stay hidden unless the server says they are on", () => {
  for (const body of [null, {}, "x", { enabled: false, teams: [] }, { enabled: "true", teams: [] }, { enabled: true }]) {
    assert.deepEqual([parseTeamIdentities(body).enabled, parseTeamIdentities(body).loading], [false, false]);
  }
  assert.deepEqual(answer("DK").byTeam.get("t1"), { livery: null, country: "DK" });
});

test("many lists share one request", async () => {
  let reads = 0;
  const store = createTeamIdentityStore(async () => { reads++; return answer("DK"); });
  assert.equal(store.get().loading, true);
  store.subscribe(noop);
  store.subscribe(noop);
  await settle();
  store.subscribe(noop);
  assert.deepEqual([reads, store.get().byTeam.get("t1")?.country], [1, "DK"]);
});

test("a save shows at once, and a slower older answer does not undo it", async () => {
  const waiting: ((value: TeamIdentities) => void)[] = [];
  const store = createTeamIdentityStore(() => new Promise((resolve) => { waiting.push(resolve); }));
  let changes = 0;
  store.subscribe(() => { changes++; });
  void store.refresh();
  waiting[1](answer("NO"));
  await settle();
  waiting[0](answer("DK"));
  await settle();
  assert.deepEqual([store.get().byTeam.get("t1")?.country, changes], ["NO", 1]);
});

test("another player signing in does not keep the last player's answer, not even one on its way", async () => {
  let country = "DK";
  const waiting: (() => void)[] = [];
  const store = createTeamIdentityStore(() => { const mine = country; return new Promise((resolve) => { waiting.push(() => resolve(answer(mine))); }); });
  store.subscribe(noop);
  country = "NO";
  store.reset();
  assert.equal(store.get().loading, true);
  waiting[0]();
  await settle();
  assert.equal(store.get().loading, true);
  waiting[1]();
  await settle();
  assert.equal(store.get().byTeam.get("t1")?.country, "NO");
});

test("a failed request hides nothing already shown, and the next list tries again", async () => {
  let fail = true;
  const store = createTeamIdentityStore(async () => { if (fail) throw new Error("offline"); return answer("DK"); });
  store.subscribe(noop);
  await settle();
  assert.deepEqual([store.get().enabled, store.get().loading], [false, false]);
  fail = false;
  store.subscribe(noop);
  await settle();
  assert.equal(store.get().enabled, true);
  fail = true;
  await store.refresh();
  assert.equal(store.get().enabled, true);
});
