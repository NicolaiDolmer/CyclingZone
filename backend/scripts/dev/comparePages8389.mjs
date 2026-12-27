// #8389 / #9392: bevis for, at Træning og udtagelsen svarer præcis det samme som før.
// Kører den gamle rute (en kopi af backend/ fra et andet commit) og den nye mod de samme opdigtede
// verdener med samme ur og sammenligner svarene felt for felt. Ingen rigtig database.
//
//   git archive <commit> backend | tar -x -C <mappe>      (og gør node_modules tilgængelig dér)
//   node backend/scripts/dev/comparePages8389.mjs --before <mappe>/backend [--worlds 40] [--from 1] [--fail] [--postgres]
// --postgres: verdenerne ligger i en ægte Postgres (PGlite) med spillets kolonner, typer og funktioner.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { mock } from "node:test";
import { pathToFileURL } from "node:url";
import { buildWorld, USER } from "../../lib/__fixtures__/pageReads8389World.js";
import { startFakePostgrest } from "../../lib/__fixtures__/pageReads8389Server.js";

const args = process.argv.slice(2);
const engine = args.includes("--postgres") ? await (await import("../../lib/__fixtures__/pageReads8389Pg.js")).startPagePostgres() : null;
const opt = (name, fallback) => (args.includes(name) ? Number(args[args.indexOf(name) + 1]) : fallback);
const worlds = opt("--worlds", 40);
const beforeDir = args[args.indexOf("--before") + 1];
if (!args.includes("--before") || !beforeDir) throw new Error("--before <mappe>/backend mangler");
const beforeUrl = (file) => pathToFileURL(resolve(beforeDir, file)).href;
const KINDS = ["normal", "race_day", "beta", "parked", "empty", "cutover", "no_season", "no_division", "no_races", "rest_day", "new_team", "untrained", "awaiting", "late_night", "train_now"];
const FAILING = [
  "app_config", "race_stage_schedule", "rider_condition", "rider_derived_abilities", "riders", "races", "race_entries", "race_withdrawals", "race_entry_days",
  "training_train_now_locks", "training_race_loads", "training_rider_ticks", "rpc/training_history_runs", "rpc/find_spent_race_days", "race_entry_clears",
  "race_stage_profiles", "team_staff", "seasons", "users", "training_week_plans", "rider_training_scores", "training_condition_settlements", "rpc/training_cutover_state",
];
const HOURS = ["09:30", "13:10", "21:15", "00:20"];

const server = await startFakePostgrest({ tables: {} });
process.env.SUPABASE_URL = server.url;
process.env.SUPABASE_SERVICE_KEY = "test-service-key";
const log = console.log;
for (const m of ["log", "warn", "error"]) console[m] = () => {};
const { default: before } = await import(beforeUrl("routes/api.js"));
const { default: after } = await import("../../routes/api.js");
const clears = (await Promise.all([import(beforeUrl("lib/featureStage.js")), import("../../lib/featureStage.js")])).map((m) => m.clearFlagStageCache);

const handler = (router, path) => router.stack.find((l) => l.route?.path === path && l.route.methods.get).route.stack.at(-1).handle;
async function call(router, path, team, params = {}) {
  const res = { code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, set() { return this; } };
  server.reset();
  const started = performance.now();
  await handler(router, path)({ team: { ...team }, user: { id: USER }, params, body: {}, query: {}, headers: {} }, res);
  return { answer: JSON.stringify({ code: res.code, body: res.body }), calls: server.log.length, rounds: server.rounds(), errors: server.log.filter((e) => e.error || e.status >= 400), ms: performance.now() - started, log: [...server.log], code: res.code, body: res.body };
}

let primed = !args.includes("--rounds");
const totals = {};
const note = (page, side, r) => { const t = ((totals[page] ??= {})[side] ??= { n: 0, calls: 0, rounds: 0, maxRounds: 0, bytes: 0 }); t.n += 1; t.calls += r.calls; t.rounds += r.rounds; t.maxRounds = Math.max(t.maxRounds, r.rounds); t.bytes = Math.max(t.bytes, r.answer.length); };
let compared = 0; let differing = 0; const codes = {};
for (let seed = opt("--from", 1); seed <= worlds; seed += 1) {
  const kind = KINDS[seed % KINDS.length];
  const now = new Date(`2026-12-${String(10 + (seed % 9)).padStart(2, "0")}T${HOURS[seed % HOURS.length]}:00+01:00`);
  mock.timers.enable({ apis: ["Date"], now });
  const world = buildWorld({ seed, now, kind, riders: [8, 24, 38][seed % 3], switches: seed % 5 === 0 ? "mixed" : seed % 11 === 0 ? "off" : "on" });
  if (engine) await engine.load(world);
  server.setWorld({ ...world, engine, delayMs: args.includes("--rounds") ? 12 : 0 });
  const cases = [["/training/me", {}], ...world.raceIds.map((raceId) => ["/races/:raceId/selection", { raceId }]), ["/races/:raceId/selection", { raceId: "00000000-0000-4000-8000-00000000dead" }]];
  // --fail: ét opslag er nede i hver verden, så også fejlsvarene sammenlignes.
  const down = args.includes("--fail") ? FAILING[seed % FAILING.length] : null;
  server.failWhen(down ? (e) => e.name === down : null);
  for (const [path, params] of args.includes("--rounds") ? cases.slice(0, 5) : cases) {
    // Kontakthukommelsen pr. klient må ikke skjule et opslag: uret flyttes forbi den mellem kaldene.
    if (!primed) { primed = true; for (const [p, q] of cases.slice(0, 3)) await call(after, p, world.team, q); }
    clears.forEach((clear) => clear());
    const a = await call(before, path, world.team, params);
    clears.forEach((clear) => clear());
    const b = await call(after, path, world.team, params);
    note(path, "før", a); note(path, "efter", b);
    codes[`${path} ${a.code}`] = (codes[`${path} ${a.code}`] ?? 0) + 1;
    compared += 1;
    if (a.answer !== b.answer) {
      differing += 1;
      if (differing <= 5) { log(`FORSKEL frø ${seed} (${kind}${down ? `, ${down} nede` : ""}) ${path} ${params.raceId ?? ""}`); try { assert.deepEqual({ code: b.code, body: b.body }, { code: a.code, body: a.body }); log("  samme indhold, anden rækkefølge"); } catch (e) { log(String(e.message).slice(0, 1500)); } }
    }
    if (args.includes("--trace") && seed === opt("--seed", 1) && path === (args.includes("--selection") ? cases[4][0] : cases[0][0])) { log(`før ${a.rounds} efter ${b.rounds}`); for (const e of b.log) log(`${e.level} ${e.name} ${e.status} rows=${e.rows} ${e.query.slice(0, 170)}`); process.exit(0); }
    if (args.includes("--errors")) for (const e of a.errors) log(`${e.name} ${e.status} ${e.error ?? ""} ${e.query.slice(0, 120)}`);
  }
  mock.timers.reset();
}
log(JSON.stringify({ database: engine ? "Postgres" : "hukommelse", compared, differing, codes, sider: Object.fromEntries(Object.entries(totals).map(([p, s]) => [p, Object.fromEntries(Object.entries(s).map(([k, t]) => [k, { opslag: +(t.calls / t.n).toFixed(1), kaede: +(t.rounds / t.n).toFixed(1), laengste_kaede: t.maxRounds, stoerste_svar: t.bytes }]))])) }, null, 1));
await server.close();
process.exit(differing ? 1 : 0);
