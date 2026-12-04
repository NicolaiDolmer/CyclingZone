import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { academyEstimate } from "./academyDisclosure.ts";
const source = readFileSync(new URL("../routes/api.js", import.meta.url), "utf8");
const prognosis = { stage: "learning", daysOnTeam: 0, nextStageDays: 1, band: null };
const rider = { id: "a", team_id: "own", is_academy: true, primary_type: "climber" };
function route(method: string, path: string, extra: Record<string, unknown> = {}) {
  const marker = `router.${method}("${path}"`;
  const start = source.indexOf(marker);
  assert.ok(start >= 0);
  const block = source.slice(start, source.indexOf("\n});", start) + 4);
  let handler: any;
  const context: any = {
    Date: class extends Date { constructor() { super("2026-10-20T12:00:00Z"); } },
    router: { [method]: (...args: any[]) => { handler = args.at(-1); } },
    requireAuth() {}, presencePulseLimiter() {},
    supabase: { from(table: string) {
      const query: any = { select(columns: string) { if (table === "riders") assert.ok(columns.includes("is_academy")); return query; },
        eq() { return query; }, in() { return query; }, order() { return query; },
        maybeSingle: async () => ({ data: rider }), then: (resolve: any) => resolve({ data: [rider] }) };
      return query;
    } },
    loadScoutState: async () => ({ state: { maxLevel: 3, levels: {} } }),
    loadScout: async () => ({}), getActiveSeasonNumber: async () => 4,
    // #3854 A2: kontakten slukket → holdets stærkeste for alle ryttere.
    loadReportScout: async () => ({}),
    loadReportScoutsForRiders: async () => ({ fallback: {}, scoutFor: () => ({}) }),
    fetchAllRowsChunkedIn: async (_ids: any, query: any) => (await query([])).data,
    isAcademyKnowledgeEnabled: async () => true,
    isPotentialEstimateOn: async () => false,
    loadEstimateDevelopmentXp: async () => null, // #6110 F1: XP-modellen slukket
    loadAcademyPrognoses: async () => new Map([[rider.id, prognosis]]),
    academyEstimate,
    buildScoutEstimate() { throw new Error("full scout estimate must not be computed"); },
    ...extra,
  };
  vm.runInNewContext(block, context);
  return async () => {
    let status = 200; let body: any;
    const res: any = { status(code: number) { status = code; return res; }, json(value: unknown) { body = value; return res; } };
    await handler({ team: { id: "own" }, params: { id: "a" }, body: { riderIds: ["a"] } }, res);
    assert.equal(status, 200, JSON.stringify(body));
    return JSON.parse(JSON.stringify(body));
  };
}
test("My Team and profile hero estimates return only academy knowledge", async () => {
  const out = await route("post", "/scouting/estimates")();
  assert.deepEqual(out.estimates.a, { academyPrognosis: prognosis });
});
test("early academy scouting reports contain only the academy prognosis", async () => {
  const out = await route("get", "/riders/:id/scouting-report")();
  assert.deepEqual(out, { own: true, academyPrognosis: prognosis });
});
test("#8400: only the scouting report gets other role forecasts at the final stage", async () => {
  const types = [{ key: "climber", now: 30, progLo: 41, progHi: 49 }];
  const final = { ...prognosis, stage: "final", nextStageDays: null, band: { role: "climber", lo: 41, hi: 49 } };
  const extra = { loadAcademyPrognoses: async () => new Map([[rider.id, { ...final, types }]]) };
  const report = await route("get", "/riders/:id/scouting-report", extra)();
  assert.deepEqual(report, { own: true, academyPrognosis: final, types, primaryKey: "climber" });
  const batch = await route("post", "/scouting/estimates", extra)();
  assert.deepEqual(batch.estimates.a, { academyPrognosis: final });
});

test("legacy development projection cannot disclose hidden ability caps", async () => {
  const out = await route("get", "/riders/:id/development-projection")();
  assert.deepEqual(out, { own: true, capsMissing: true });
});
