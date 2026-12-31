// #8389 / #9392: sammenlign Trænings og udtagelsens gamle og nye svar mod en RIGTIG database, kun læsning.
//
// Sporet kører IKKE scriptet mod driften. Det gør hovedsessionen eller ejeren.
//
//   git archive <commit før ændringen> backend | tar -x -C <mappe>   (og gør node_modules tilgængelig dér)
//   infisical run --env=prod --silent -- node backend/scripts/dev/comparePagesLive8389.mjs --before <mappe>/backend [--teams 10] [--races 3] [--pause 3] [--rehearsals-done]
//
// Værn, alle håndhævet i processen:
// - Kun GET og HEAD til databasens /rest/v1/ samt POST til de tre funktioner i FUNCTIONS. Alt andet
//   (andre værter, login, skrivninger, andre funktioner, node:http) afvises og tælles.
// - Ét hold ad gangen, pause mellem hold, højst MAX_TEAMS hold og MAX_RACES løb pr. hold.
// - Stopper ved første databasefejl, ved et enkelt svar over SLOW_MS og i de lukkede tidsrum.
// - Skriver kun antal, tider og feltnavne. Aldrig hold, ryttere, løb, værdier, nøgler eller fejltekster.
import http from "node:http";
import https from "node:https";
import { resolve } from "node:path";
import { mock } from "node:test";
import { pathToFileURL } from "node:url";

/** Hver er STABLE i driften (pg_proc.provolatile = 's'), så PostgREST kører dem i en læse-transaktion. */
const FUNCTIONS = ["find_spent_race_days", "training_history_runs", "training_cutover_state"];
const MAX_TEAMS = 40;
const MAX_RACES = 5;
const SLOW_MS = 10_000;
const REHEARSAL_DAY = "2026-12-25";

const args = process.argv.slice(2);
const value = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const count = (name, fallback, max) => Math.min(max, Math.max(1, Math.trunc(Number(value(name, fallback))) || fallback));
const print = console.log.bind(console);
const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
const beforeDir = value("--before", null);
if (!beforeDir || !SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
  print("brug: infisical run --env=prod --silent -- node backend/scripts/dev/comparePagesLive8389.mjs --before <mappe>/backend [--teams 10] [--races 3] [--pause 3] [--rehearsals-done]");
  process.exit(2);
}
const teamsWanted = count("--teams", 10, MAX_TEAMS);
const racesWanted = count("--races", 3, MAX_RACES);
const pauseMs = Math.max(1, Number(value("--pause", 3)) || 3) * 1000;
const base = URL.canParse(SUPABASE_URL) ? new URL(SUPABASE_URL) : null;
if (!base) { print("databasens adresse kan ikke læses"); process.exit(2); }
const isLocal = base.hostname === "127.0.0.1";
const RealDate = Date;
// --now: fast ur til prøverne mod en lokal database. Mod en rigtig database gælder altid det rigtige ur.
const fixedNow = isLocal && value("--now", null) ? new RealDate(value("--now", null)) : null;

/** Grunden til, at der ikke må køres nu, eller null. */
function closedNow() {
  if (isLocal) return null;
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Copenhagen", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new RealDate()).map((x) => [x.type, x.value]));
  // To minutters luft før hvert vindue: et påbegyndt kald når at blive færdigt.
  const minute = Number(p.minute); const clock = Number(p.hour) * 60 + minute;
  if (minute >= 55 || minute <= 3) return "etape-vinduet HH:57-HH:03";
  if (clock >= 23 * 60 + 53 || clock <= 30) return "døgnskiftet 23.55-00.30";
  if (`${p.year}-${p.month}-${p.day}` === REHEARSAL_DAY && clock >= 7 * 60 + 13 && !args.includes("--rehearsals-done")) return "generalprøverne (--rehearsals-done, når de er færdige)";
  return null;
}

// ---- Værnet sættes FØR spillets kode indlæses. ----
const stats = { calls: 0, blocked: {}, dbErrors: 0 };
const block = (kind) => { stats.blocked[kind] = (stats.blocked[kind] ?? 0) + 1; throw new Error(`målingen afviste ${kind}: kun læsning`); };
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  const method = String(init.method ?? input?.method ?? "GET").toUpperCase();
  if (url.origin !== base.origin || !url.pathname.startsWith("/rest/v1/")) block("anden adresse");
  const isFunction = url.pathname.startsWith("/rest/v1/rpc/");
  if (isFunction ? !(method === "POST" && FUNCTIONS.includes(url.pathname.slice("/rest/v1/rpc/".length))) : method !== "GET" && method !== "HEAD") block(isFunction ? "ukendt funktion" : `${method}`);
  // Efter første databasefejl, eller når et lukket tidsrum begynder, sendes intet mere.
  if (stats.dbErrors) block("kald efter en fejl");
  if (closedNow()) block("kald i et lukket tidsrum");
  stats.calls += 1;
  let response;
  try { response = await realFetch(input, { ...init, redirect: "error" }); } catch { stats.dbErrors += 1; throw new Error("databasen svarede ikke"); }
  // 406 = .single()/.maybeSingle() uden række; det er et svar, ikke en fejl.
  if (response.status >= 400 && response.status !== 406) stats.dbErrors += 1;
  return response;
};
for (const module of [http, https]) for (const name of ["request", "get"]) module[name] = () => block("node:http");
process.on("unhandledRejection", () => { stats.blocked["løst kald"] = (stats.blocked["løst kald"] ?? 0) + 1; });
for (const m of ["log", "info", "warn", "error", "debug"]) console[m] = () => {};

// ---- Resultat: kun aggregater og feltnavne. ----
const pages = {}; const fields = {};
const page = (name) => (pages[name] ??= { ens: 0, forskellige: 0, flyttet_sig: 0, foer: [], efter: [], opslag_foer: 0, opslag_efter: 0, koder: {} });
const pick = (list, p) => { const s = [...list].sort((a, b) => a - b); return s.length ? Math.round(s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]) : null; };
let teamsDone = 0;
function finish(stopped) {
  print(JSON.stringify({
    hold: teamsDone, stoppet: stopped, databasekald: stats.calls, databasefejl: stats.dbErrors, afviste_kald: stats.blocked,
    sider: Object.fromEntries(Object.entries(pages).map(([name, p]) => [name, {
      ens: p.ens, forskellige: p.forskellige, flyttet_sig: p.flyttet_sig, koder: p.koder,
      foer_ms: { p50: pick(p.foer, 0.5), p95: pick(p.foer, 0.95) }, efter_ms: { p50: pick(p.efter, 0.5), p95: pick(p.efter, 0.95) },
      opslag_foer: Math.round(p.opslag_foer / Math.max(1, p.foer.length)), opslag_efter: Math.round(p.opslag_efter / Math.max(1, p.efter.length)),
    }])),
    felter_med_forskel: fields,
  }, null, 1));
  const different = Object.values(pages).some((p) => p.forskellige);
  process.exit(different || stopped ? 1 : 0);
}
/** Feltets navn uden id'er: en nøgle, der ikke er et almindeligt feltnavn, vises som *. */
const fieldName = (key) => (/^[a-z][a-zA-Z_]*(?:\d{1,4})?$/.test(key) ? key : "*");
function differences(a, b, path, out) {
  if (Object.is(a, b)) return;
  if (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b)) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) differences(a[key], b[key], `${path}.${Array.isArray(a) ? "[]" : fieldName(key)}`, out);
    return;
  }
  out.add(path);
}

const early = closedNow();
if (early) finish(early);

let createClient; let before; let after; let clears;
try {
  ({ createClient } = await import("@supabase/supabase-js"));
  const beforeUrl = (file) => pathToFileURL(resolve(beforeDir, file)).href;
  ({ default: before } = await import(beforeUrl("routes/api.js")));
  ({ default: after } = await import("../../routes/api.js"));
  clears = (await Promise.all([import(beforeUrl("lib/featureStage.js")), import("../../lib/featureStage.js")])).map((m) => m.clearFlagStageCache);
} catch { finish("koden kunne ikke indlæses (tjek --before)"); }
const handler = (router, path) => router.stack.find((l) => l.route?.path === path && l.route.methods.get).route.stack.at(-1).handle;
const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });

async function call(router, path, team, params) {
  const res = { code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, set() { return this; } };
  clears.forEach((clear) => clear()); // ingen kontakthukommelse: begge sider henter alt selv
  const calls = stats.calls; const started = performance.now();
  await handler(router, path)({ team: { ...team }, user: { id: team.user_id }, params, body: {}, query: {}, headers: {} }, res);
  return { text: JSON.stringify({ code: res.code, body: res.body }), code: res.code, body: res.body, ms: performance.now() - started, calls: stats.calls - calls };
}

/** Samme frosne ur for begge svar. En forskel tæller kun, hvis den gamle kode svarer ens før og efter. */
async function compare(name, path, team, params) {
  const p = page(name);
  mock.timers.enable({ apis: ["Date"], now: fixedNow ?? new RealDate() });
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const closed = closedNow();
      if (closed) return finish(closed);
      const first = await call(before, path, team, params);
      if (stats.dbErrors) return finish("databasefejl");
      const next = await call(after, path, team, params);
      p.foer.push(first.ms); p.efter.push(next.ms); p.opslag_foer += first.calls; p.opslag_efter += next.calls;
      if (stats.dbErrors) return finish("databasefejl");
      if (closedNow()) return finish(closedNow());
      if (first.code >= 500 || next.code >= 500) return finish("fejlsvar");
      if (Math.max(first.ms, next.ms) > SLOW_MS) return finish("langsomt svar");
      if (first.text === next.text) { p.ens += 1; p.koder[first.code] = (p.koder[first.code] ?? 0) + 1; return undefined; }
      const again = await call(before, path, team, params);
      if (stats.dbErrors) return finish("databasefejl");
      if (closedNow()) return finish(closedNow());
      if (again.text !== first.text) continue; // data ændrede sig undervejs: prøv igen
      p.forskellige += 1;
      const out = new Set();
      differences(first.body, next.body, name, out);
      if (first.code !== next.code) out.add(`${name}.(svarkode)`);
      for (const field of out.size ? out : [`${name}.(rækkefølge)`]) fields[field] = (fields[field] ?? 0) + 1;
      return undefined;
    }
    p.flyttet_sig += 1;
    return undefined;
  } finally { mock.timers.reset(); }
}

try {
  const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
  const read = async (query) => { const { data, error } = await query; if (error) finish("opslag fejlede"); return data ?? []; };
  const [season] = await read(db.from("seasons").select("id").eq("status", "active").limit(1));
  // pagination-safe: kun et udvalg; hvert femte hold er parkeret, hvis der findes nogen.
  const active = await read(db.from("teams").select("*").eq("is_ai", false).not("user_id", "is", null).is("parked_at", null).order("id").limit(1000));
  const parked = await read(db.from("teams").select("*").eq("is_ai", false).not("user_id", "is", null).not("parked_at", "is", null).order("id").limit(1000));
  const spread = (list, n) => (n <= 0 ? [] : list.filter((_, i) => i % Math.max(1, Math.floor(list.length / n)) === 0).slice(0, n));
  const fromParked = spread(parked, Math.floor(teamsWanted / 5));
  const teams = [...spread(active, teamsWanted - fromParked.length), ...fromParked];
  for (const team of teams) {
    const closed = closedNow();
    if (closed) finish(closed);
    await compare("traening", "/training/me", team, {});
    const races = season && team.league_division_id != null
      ? await read(db.from("races").select("id").eq("season_id", season.id).eq("league_division_id", team.league_division_id).neq("status", "completed").order("id").limit(200)) : [];
    for (const race of spread(races, racesWanted)) await compare("udtagelse", "/races/:raceId/selection", team, { raceId: race.id });
    teamsDone += 1;
    if (team !== teams.at(-1)) await wait(pauseMs);
  }
  finish(null);
} catch { finish("uventet fejl"); }
