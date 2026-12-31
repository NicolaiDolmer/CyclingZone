// #9173 · Dagens valg paa preview: samme svar som serveren, saa I dag kan ses og trykkes igennem foer udgivelsen.
import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { seedPreviewWeekBlocks, trainingProgramsMockRoute } from "./trainingProgramsMock.js";

const scope = globalThis as { window?: unknown; localStorage?: unknown };
const saved = { window: scope.window, localStorage: scope.localStorage };
before(() => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-16T11:00:00Z") }); // proeverne laeser aldrig uret
  const store = new Map<string, string>();
  scope.window = { location: { search: "?dayOverride=1&cells=on" } };
  scope.localStorage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value) };
});
after(() => {
  mock.timers.reset();
  Object.assign(globalThis, saved);
});

const seed = { condition: { r1: { fatigue: 30 }, r2: { fatigue: 72 }, r3: { fatigue: 40 }, r4: { fatigue: 40 } }, riderWeekPlans: {}, racingToday: {} };
type Answer = { status: number; body: Record<string, unknown> };
const route = (method: string, body: unknown = null) =>
  trainingProgramsMockRoute(method, "/api/training/programs/day-overrides", body as never, seed as never) as unknown as Answer;
const forecastOf = (id: string) => {
  const { body } = trainingProgramsMockRoute("GET", "/api/training/programs/forecast", null as never, seed as never) as unknown as Answer;
  return (body.riders as Record<string, { fatigue: number; dateOverride?: unknown }>)[id];
};

test("et tryk for i dag gemmes, svaret bærer valget, og prognosen følger det", () => {
  const date = route("GET").body.today as string;
  assert.equal(date, "2026-12-16");
  const before = forecastOf("r3");
  assert.equal(before.dateOverride, undefined);
  const hard = route("PUT", { riderIds: ["r3"], date, session: "sprint" });
  assert.deepEqual([hard.status, hard.body.overrides], [200, [{ riderId: "r3", date, session: "sprint" }]]);
  assert.deepEqual(forecastOf("r3").dateOverride, { session: "sprint", outcome: "trained", some: false });
  assert.ok(forecastOf("r3").fatigue > before.fatigue, "hårdt pas giver mere træthed end programmets rolige dag");

  route("PUT", { riderIds: ["r3"], date, session: "rest" });
  const again = route("PUT", { riderIds: ["r3"], date, levelOnly: true, effort: "easy" });
  assert.deepEqual(again.body.overrides, [{ riderId: "r3", date, session: "sprint", effort: "easy" }], "træningen huskes hen over Hvile");
  const levelOnly = route("PUT", { riderIds: ["r4"], date, levelOnly: true, effort: "easy" });
  assert.deepEqual(levelOnly.body.overrides, [{ riderId: "r4", date, session: null, effort: "easy" }]);

  assert.equal(route("DELETE", { riderIds: ["r3", "r4"], date }).status, 200);
  assert.equal(forecastOf("r3").dateOverride, undefined);
  assert.equal(route("PUT", { riderIds: ["r3"], date: "2020-01-01", session: "rest" }).status, 400);
});

test("to ryttere har et valg i dag fra start: løbet tog noget af det ene, og grænsen tager det andet, til der vælges igen", () => {
  const date = route("GET").body.today as string;
  const chosen = (route("GET").body.overrides as { riderId: string; date: string }[]).filter((row) => row.date === date).map((row) => row.riderId);
  assert.deepEqual(chosen, ["r1", "r2"]);
  assert.deepEqual(forecastOf("r1").dateOverride, { session: "rest", outcome: "race", some: true });
  const { limitSlots, ...taken } = forecastOf("r2").dateOverride as { limitSlots: Record<string, unknown> };
  assert.deepEqual(taken, { session: "threshold", outcome: "fatigue_rule", some: false });
  assert.deepEqual(Object.values(limitSlots), Array.from({ length: 5 }, () => ({ session: "rest", intensity: "rest" })));
  route("PUT", { riderIds: ["r2"], date, session: "threshold" });
  assert.deepEqual(forecastOf("r2").dateOverride, { session: "threshold", beatsRule: true, outcome: "trained", some: false });
});

test("ugeblok-rytteren har sit program allerede i sidens første svar, så hans tryk gælder kun i dag", () => {
  const fresh = { condition: { b1: { fatigue: 30 }, b2: { fatigue: 30 } }, riderWeekPlans: {} as Record<string, unknown> };
  seedPreviewWeekBlocks(fresh as never);
  assert.deepEqual(Object.keys(fresh.riderWeekPlans), ["b1"]);
});
