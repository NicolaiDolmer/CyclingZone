import assert from "node:assert/strict";
import test, { after, mock } from "node:test";

const db = "https://db.cz.test";
const team = { id: "00000000-0000-0000-0000-000000000001" };
const reads = [];
process.env.SUPABASE_URL = db;
process.env.SUPABASE_SERVICE_KEY = "test-service-key";

// Run the registered route handlers with an authenticated team fixture.
mock.method(globalThis, "fetch", async (input, options) => {
  const url = new URL(input);
  assert.equal(url.origin, db);
  assert.equal(options?.method ?? "GET", "GET");
  reads.push(url.pathname);
  if (url.pathname === "/rest/v1/teams") return Response.json(team);
  if (new Headers(options?.headers).get("accept") === "application/vnd.pgrst.object+json") {
    return Response.json({ code: "PGRST116", message: "No rows" }, { status: 406 });
  }
  return Response.json([]);
});
after(() => mock.restoreAll());

const { default: router } = await import("../routes/api.js");

async function getBoard(path, flags = {}) {
  const layer = router.stack.find((entry) => entry.route?.path === path && entry.route.methods.get);
  assert.ok(layer, `GET ${path} is registered`);
  const response = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
  await layer.route.stack.at(-1).handle({ team: { ...team, ...flags } }, response);
  return { status: response.statusCode, body: response.body };
}

const error = "Bestyrelsen er kun for manager-hold";
for (const path of ["/board/status", "/board/room", "/board/meeting"]) {
  test(`GET ${path}: a paused manager team gets a coded 403 before any reads`, async () => {
    reads.length = 0;
    assert.deepEqual(await getBoard(path, { is_frozen: true, transfer_frozen: true }), {
      status: 403,
      body: { error, errorCode: "team_paused" },
    });
    assert.deepEqual(reads, []);
  });

  test(`GET ${path}: a team frozen for another reason keeps the original 403`, async () => {
    assert.deepEqual(await getBoard(path, { is_frozen: true, transfer_frozen: false }), { status: 403, body: { error } });
  });

  test(`GET ${path}: AI and bank teams keep the original 403`, async () => {
    reads.length = 0;
    for (const flag of ["is_ai", "is_bank"]) {
      for (const is_frozen of [false, true]) {
        assert.deepEqual(await getBoard(path, { [flag]: true, is_frozen, transfer_frozen: is_frozen }), {
          status: 403,
          body: { error },
        });
      }
    }
    assert.deepEqual(reads, []);
  });
}

test("GET /board/status: a manager team still gets plans", async () => {
  const response = await getBoard("/board/status");
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.plans, { "1yr": null, "3yr": null, "5yr": null });
  assert.equal(response.body.errorCode, undefined);
});

test("GET /board/room and /board/meeting: a manager team still gets the flag-off response", async () => {
  assert.deepEqual(await getBoard("/board/room"), { status: 200, body: { enabled: false } });
  assert.deepEqual(await getBoard("/board/meeting"), { status: 200, body: { available: false } });
});
