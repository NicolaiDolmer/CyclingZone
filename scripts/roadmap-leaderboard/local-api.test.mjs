import assert from "node:assert/strict";
import test from "node:test";
import { localLeaderboardApi } from "./local-api.mjs";

async function request(suffix, load, method = "GET") {
  const res = {
    headers: {}, setHeader(k,v) { this.headers[k] = v; },
    end(data) { this.body = JSON.parse(data); },
  };
  await localLeaderboardApi(load)({ method, url: "/api/local-roadmap-contributions" + suffix }, res,
    () => assert.fail("unexpected fallthrough"));
  return res;
}

test("only public team IDs and aggregates cross the HTTP boundary for either period", async () => {
  for (const [query, period] of [["", "season"], ["?period=all", "all"]]) {
    const publicRow = { teamId: 7, handle: "Test-Mistral", rated: 3, shipped: 1, strong: 0, authored: 1 };
    const response = await request(query, async value => {
      assert.equal(value, period);
      return [{ ...publicRow, manager_id: "private", item_id: "private", vote_time: "private" }];
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, { rows: [publicRow] });
  }
});
test("rejects unsupported inputs and returns no private failure details", async () => {
  const fail = () => { throw Error("private"); };
  for (const query of ["?period=x", "?manager=private", "?period=season&period=all"]) {
    assert.equal((await request(query, fail)).statusCode, 400);
  }
  assert.equal((await request("", fail, "POST")).statusCode, 405);
  const result = await request("", fail);
  assert.equal(result.statusCode, 503);
  assert.deepEqual(result.body, { error: "Local leaderboard unavailable" });
});
