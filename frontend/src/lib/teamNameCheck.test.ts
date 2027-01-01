import assert from "node:assert/strict";
import test from "node:test";
import { isTeamNameTaken } from "./teamNameCheck.ts";

const answers = (body: unknown, status = 200) => async () => Response.json(body, { status });

test("says taken only when the server says so", async () => {
  assert.equal(await isTeamNameTaken("Falk", answers({ taken: true })), true);
  assert.equal(await isTeamNameTaken("Falk", answers({ taken: false })), false);
});

test("sends the whole name, also with special characters", async () => {
  let asked = "";
  await isTeamNameTaken("100% A&B #1", async (url) => { asked = String(url); return Response.json({ taken: false }); });
  assert.equal(new URL(asked, "http://x.test").searchParams.get("name"), "100% A&B #1");
});

test("no answer never stops a new player", async () => {
  for (const status of [400, 404, 429, 500]) assert.equal(await isTeamNameTaken("Falk", answers({ taken: true }, status)), false);
  assert.equal(await isTeamNameTaken("Falk", async () => { throw new TypeError("offline"); }), false);
  assert.equal(await isTeamNameTaken("Falk", async () => new Response("<html>")), false);
});
