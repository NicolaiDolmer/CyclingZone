// #8931 · /api/youth-seat: slukket kontakt, validering, tilmelding, fortrydelse og fejl.
// Rigtig express-app; motoren er en fake, for den har sine egne prøver på databasen.
import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { createYouthSeatsRouter } from "./youthSeats.js";

async function fixture(t, { open = true, team = { id: "t1" }, seats = {}, beta = false, stage = null, waiting = false } = {}) {
  const calls = [], errors = [];
  const app = express();
  app.use(express.json());
  app.use("/youth-seat", createYouthSeatsRouter({
    supabase: {}, requireAuth: (req, _res, next) => { req.team = team; next(); },
    isViewerBetaTester: async () => beta, captureExceptionFn: (e) => errors.push(e.message), clock: () => new Date("2026-12-29T12:00:00Z"),
    isOpen: async (_s, opts) => { calls.push(["open", opts]); return stage === "beta" ? opts.isBetaTester === true || opts.engineWrite === true : open; },
    seats: {
      isWaiting: async (_s, args) => { calls.push(["isWaiting", args]); return typeof waiting === "function" ? waiting() : waiting; },
      load: async (_s, args) => { calls.push(["load", args]); return { status: "ready", squad: args.squad }; },
      request: async (_s, args) => { calls.push(["request", args]); return { status: "waiting", groupId: 7 }; },
      withdraw: async (_s, args) => { calls.push(["withdraw", args]); return { status: "withdrawn" }; },
      ...seats,
    },
  }));
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((r) => { server.once("listening", r); });
  const go = async (method, path) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/youth-seat${path}`, { method });
    return [res.status, await res.json()];
  };
  return { go, calls, errors };
}

test("slukket kontakt: siden får at vide, at den ikke findes, og intet kan ændres", async (t) => {
  const { go, calls } = await fixture(t, { open: false, beta: true });
  assert.deepEqual(await go("GET", "?squad=junior"), [200, { available: false }]);
  assert.deepEqual(await go("POST", "/junior"), [409, { error: "youth_join_closed" }]);
  assert.deepEqual(await go("DELETE", "/junior"), [409, { error: "youth_join_closed" }]);
  assert.deepEqual(calls.filter(([name]) => name !== "open"), [], "intet læses eller ændres");
  assert.deepEqual(calls[0][1], { isBetaTester: true });
});

test("kun for testere: et nyt hold i køen kan se og fortryde sin tilmelding, og derefter er siden som før", async (t) => {
  let waiting = true;
  const { go } = await fixture(t, { stage: "beta", waiting: () => waiting, seats: { withdraw: async () => { waiting = false; return { status: "withdrawn" }; } } });
  assert.deepEqual(await go("GET", "?squad=junior"), [200, { available: true, status: "ready", squad: "junior" }]);
  assert.deepEqual(await go("DELETE", "/junior"), [200, { outcome: { status: "withdrawn" }, seat: null }]);
  assert.deepEqual(await go("GET", "?squad=junior"), [200, { available: false }]);
  assert.deepEqual(await go("POST", "/junior"), [409, { error: "youth_join_closed" }]);
});

test("GET giver holdets eget svar", async (t) => {
  const { go, calls } = await fixture(t);
  assert.deepEqual(await go("GET", "?squad=u23"), [200, { available: true, status: "ready", squad: "u23" }]);
  assert.deepEqual(calls.at(-1), ["load", { teamId: "t1", squad: "u23", now: new Date("2026-12-29T12:00:00Z") }]);
});

test("tilmelding og fortrydelse svarer med udfaldet og den nye tilstand", async (t) => {
  const { go, calls } = await fixture(t);
  assert.deepEqual(await go("POST", "/junior"), [200, { outcome: { status: "waiting", groupId: 7 }, seat: { status: "ready", squad: "junior" } }]);
  assert.deepEqual(await go("DELETE", "/junior"), [200, { outcome: { status: "withdrawn" }, seat: { status: "ready", squad: "junior" } }]);
  assert.deepEqual(calls.filter(([n]) => n !== "open").map(([n, a]) => [n, a.teamId]), [["request", "t1"], ["load", "t1"], ["withdraw", "t1"], ["load", "t1"]]);
});

test("ukendt trup og manglende hold afvises, før noget læses", async (t) => {
  const { go, calls } = await fixture(t);
  for (const [method, path] of [["GET", "?squad=senior"], ["GET", ""], ["POST", "/senior"], ["DELETE", "/x"]]) {
    assert.deepEqual(await go(method, path), [400, { error: "invalid_squad" }]);
  }
  assert.deepEqual(calls, []);
  const none = await fixture(t, { team: null });
  assert.deepEqual(await none.go("POST", "/junior"), [400, { error: "No team found" }]);
});

test("en travl database er en fejl, man kan prøve igen, og den meldes", async (t) => {
  const { go, errors } = await fixture(t, { seats: { request: async () => { throw new Error("request_youth_seat: lock timeout"); }, load: async () => { throw new Error("teams: down"); } } });
  assert.deepEqual(await go("POST", "/junior"), [500, { error: "youth_seat_save_failed" }]);
  assert.deepEqual(await go("GET", "?squad=junior"), [500, { error: "youth_seat_load_failed" }]);
  assert.deepEqual(errors, ["request_youth_seat: lock timeout", "teams: down"]);
});

test("er tilmeldingen gemt, men den nye tilstand kan ikke læses, er svaret stadig ja", async (t) => {
  const { go, errors } = await fixture(t, { seats: { load: async () => { throw new Error("teams: down"); } } });
  assert.deepEqual(await go("POST", "/junior"), [200, { outcome: { status: "waiting", groupId: 7 }, seat: null }]);
  assert.deepEqual(errors, ["teams: down"]);
});
