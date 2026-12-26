// #8389: måle-scriptet til driften prøvet mod en lokal Postgres med et opdigtet hold. Beviser, at det
// kun læser, kun skriver aggregater, og at en forskel bliver fundet uden at vise en værdi.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { startFakePostgrest } from "./__fixtures__/pageReads8389Server.js";
import { buildWorld } from "./__fixtures__/pageReads8389World.js";
import { startPagePostgres } from "./__fixtures__/pageReads8389Pg.js";

const backend = fileURLToPath(new URL("..", import.meta.url));
const script = fileURLToPath(new URL("../scripts/dev/comparePagesLive8389.mjs", import.meta.url));
/** Samme faste ur til den opdigtede verden og til scriptet, så prøven er ens på alle tider af døgnet. */
const NOW = "2026-12-15T13:10:00+01:00";
const run = (env, before = backend) => new Promise((done) => {
  execFile(process.execPath, [script, "--before", before, "--teams", "2", "--races", "2", "--pause", "1", "--now", NOW], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env } },
    (error, stdout, stderr) => done({ code: error?.code ?? 0, stdout, stderr }));
});

test("måle-scriptet læser kun, svarer kun med aggregater og stopper ved en databasefejl", async (t) => {
  const server = await startFakePostgrest({ tables: {} });
  const engine = await startPagePostgres();
  t.after(async () => { await server.close(); await engine.close(); });
  const world = buildWorld({ seed: 4, now: new Date(NOW), kind: "normal", riders: 8, switches: "on" });
  await engine.load(world);
  server.setWorld({ ...world, engine, delayMs: 0 });
  server.reset();

  const ok = await run({ SUPABASE_URL: server.url, SUPABASE_SERVICE_KEY: "hemmelig-proevenoegle" });
  const result = JSON.parse(ok.stdout);
  assert.equal(ok.code, 0, ok.stdout);
  assert.equal(result.stoppet, null);
  assert.equal(result.hold, 1);
  assert.deepEqual(result.afviste_kald, {});
  assert.equal(result.sider.traening.ens, 1);
  assert.ok(result.sider.udtagelse.ens > 0);
  assert.doesNotMatch(ok.stdout + ok.stderr, /[0-9a-f]{8}-[0-9a-f]{4}|hemmelig/i, "ingen id'er og ingen nøgle");
  for (const e of server.log) assert.ok(["GET", "HEAD"].includes(e.method) || e.name.startsWith("rpc/"), `${e.method} ${e.name}`);

  server.failWhen((e) => e.name === "rider_condition");
  const down = await run({ SUPABASE_URL: server.url, SUPABASE_SERVICE_KEY: "x" });
  assert.equal(JSON.parse(down.stdout).stoppet, "databasefejl");
  assert.equal(down.code, 1);
});

test("måle-scriptet finder en forskel uden at vise værdien og afviser alt, der skriver eller går andre steder hen", async (t) => {
  const server = await startFakePostgrest({ tables: {} });
  t.after(() => server.close());
  server.setWorld({ ...buildWorld({ seed: 4, now: new Date(NOW), kind: "normal", riders: 8, switches: "on" }), delayMs: 0 });
  server.reset();
  const { code, stdout } = await run({ SUPABASE_URL: server.url, SUPABASE_SERVICE_KEY: "x" }, fileURLToPath(new URL("./__fixtures__/live8389Before", import.meta.url)));
  const result = JSON.parse(stdout);
  assert.equal(code, 1);
  assert.equal(result.sider.traening.forskellige, 1);
  assert.ok(result.felter_med_forskel["traening.hemmeligtNavn"], "feltet nævnes");
  assert.doesNotMatch(stdout, /Testrytter|[0-9a-f]{8}-[0-9a-f]{4}/);
  assert.deepEqual(Object.keys(result.afviste_kald).sort(), ["DELETE", "PATCH", "anden adresse", "node:http", "ukendt funktion"].sort());
  assert.ok(server.log.length > 0 && server.log.every((e) => ["GET", "HEAD"].includes(e.method) || ["rpc/find_spent_race_days", "rpc/training_history_runs", "rpc/training_cutover_state"].includes(e.name)), "intet andet nåede frem");
});

test("måle-scriptet kender kun sidernes egne tre funktioner", () => {
  const source = readFileSync(script, "utf8");
  assert.match(source, /const FUNCTIONS = \["find_spent_race_days", "training_history_runs", "training_cutover_state"\];/);
});

test("måle-scriptet stopper, når databasen ikke svarer, og viser aldrig adressen", async () => {
  const down = await run({ SUPABASE_URL: "http://127.0.0.1:9", SUPABASE_SERVICE_KEY: "x" });
  assert.equal(down.code, 1);
  assert.equal(JSON.parse(down.stdout).databasefejl, 1, "ét fejlet kald, så intet mere");
  const wrong = await run({ SUPABASE_URL: "hemmelig-vaert", SUPABASE_SERVICE_KEY: "x" });
  assert.equal(wrong.code, 2);
  assert.doesNotMatch(wrong.stdout + wrong.stderr, /hemmelig/);
});

test("det faste ur gælder kun mod en lokal database", () => {
  const source = readFileSync(script, "utf8");
  assert.match(source, /const fixedNow = isLocal && value\("--now", null\)/);
});

test("måle-scriptet tjekker de lukkede tidsrum før hvert kald, ikke kun før hvert hold", () => {
  const source = readFileSync(script, "utf8");
  assert.match(source, /if \(closedNow\(\)\) block\("kald i et lukket tidsrum"\);\s*stats\.calls \+= 1;/);
  assert.match(source, /minute >= 55 \|\| minute <= 3/);
});
