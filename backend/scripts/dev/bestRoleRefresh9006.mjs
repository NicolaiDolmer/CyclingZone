// #9006: regner bedste rolle og dens rating om lige efter tændingen, så rollefiltre, startlister
// og hoverkort ikke skal vente på søndagens værdikørsel. Rører KUN riders.best_role og
// best_role_rating, aldrig værdi, løn eller potentiale. Kan køres igen: anden gang skrives intet.
//
// Nægter, når kontakten (lib/weights/gcRatingSwitch9006.ts) er slukket. --apply nægter desuden,
// til både den kørende server og den udgivne side bruger den tændte kontakt. Rækkefølgen for
// tænding og slukning står i docs/runbooks/9006-klassementsrating.md.
//
// Fra backend/ (tørkørsel er standard og skriver intet i databasen):
//   infisical run --env=prod --silent -- node scripts/dev/bestRoleRefresh9006.mjs
// Skriv, med de gamle felter gemt først i balance-internals/ (skal være en ny fil):
//   ... node scripts/dev/bestRoleRefresh9006.mjs --apply --backup=9006-roller-foer.json
// Kun efter en slukning (kræver sikkerhedskopien fra tændingen):
//   ... --apply --turned-off-after=9006-roller-foer.json --backup=9006-roller-slukket.json
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeBestRoleCacheForRiders } from "../../lib/riderBestRoleCache.js";
import { readAllIn } from "../../lib/readAll.ts";
import { GC_RATING_WITHOUT_DESCENDING } from "../../lib/weights/gcRatingSwitch9006.ts";
import { planBestRoleBackfill } from "./bestRoleBackfill5443.mjs";

// Id'erne sendes i adressen på opslaget, så de deles op.
const IDS_PER_CALL = 200;
const SERVER_HEALTH_URL = "https://cyclingzone-production.up.railway.app/health";
const PAGE_VERSION_URL = "https://cyclingzone.org/version.json";
const PAGE_RECIPES = "frontend/src/lib/generated/displayRecipes.js";
// Under en udgivelse kan den gamle server stadig svare, så der spørges flere gange.
const SERVER_CHECKS = 5;

/** Kontakten skal stå, som kørslen siger. Uden `turnedOffAfter` kan scriptet kun køre tændt. */
export function assertSwitch({ on, turnedOffAfter }) {
  if (turnedOffAfter && on) throw new Error("--turned-off-after is only for a switch that is off again");
  if (!turnedOffAfter && !on) throw new Error("The GC rating switch is off. Nothing to refresh.");
}

/** @returns {boolean} whether this version of the page's recipes leaves descending out of the GC rating */
export function pageLeavesOutDescending(source) {
  const list = /export const DISPLAY_RECIPES = Object\.freeze\((\[[\s\S]*?\n\])\);/.exec(source)?.[1];
  const gc = list ? JSON.parse(list).find((recipe) => recipe.key === "gc") : null;
  if (!gc) throw new Error("Could not read the page's GC recipe");
  return !("descending" in gc.weights);
}

const readFileAt = (sha) => execFileSync("git", ["show", `${sha}:${PAGE_RECIPES}`], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** Fejler, til både den kørende server og den udgivne side bruger `on`. */
export async function assertReleased({ on, fetchFn = fetch, readPageRecipes = readFileAt }) {
  const readJson = async (url) => {
    const response = await fetchFn(url, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`${url} answered ${response.status}`);
    return response.json();
  };
  for (let i = 0; i < SERVER_CHECKS; i++) {
    if ((await readJson(SERVER_HEALTH_URL)).gcRatingWithoutDescending !== on) throw new Error("The server does not run this switch yet");
  }
  const { release } = await readJson(PAGE_VERSION_URL);
  if (!/^[0-9a-f]{40}$/.test(release ?? "")) throw new Error("The page does not say which release it is");
  if (pageLeavesOutDescending(readPageRecipes(release)) !== on) throw new Error("The page does not use this switch yet");
  return { release };
}

/** @param {{ apply?: boolean, saveBackup?: ((rows: any[]) => void) | null }} [options] */
export async function refreshBestRoles(supabase, { apply = false, saveBackup = null } = {}) {
  if (apply && !saveBackup) throw new Error("--apply requires a backup");
  const plan = await planBestRoleBackfill(supabase, { compareStored: true });
  const summary = { apply, scanned: plan.scanned, planned: plan.planned, written: 0 };
  // Uden evner er der intet at regne ud. Cachen røres ikke, som ved søndagens skrivning.
  const ids = plan.updates.filter((row) => row.best_role !== null).map((row) => row.id);
  if (!apply || ids.length === 0) return summary;

  saveBackup(await readAllIn(ids, "id", () => supabase.from("riders").select("id, best_role, best_role_rating")));
  for (let i = 0; i < ids.length; i += IDS_PER_CALL) {
    summary.written += await writeBestRoleCacheForRiders(supabase, ids.slice(i, i + IDS_PER_CALL));
  }
  return summary;
}

export function parseArgs(args) {
  /** @type {{ apply: boolean, backup: string | null, turnedOffAfter: string | null }} */
  const options = { apply: false, backup: null, turnedOffAfter: null };
  const value = (arg, name) => (arg.startsWith(name) && arg.length > name.length ? arg.slice(name.length) : null);
  for (const arg of args) {
    if (arg === "--apply") options.apply = true;
    else if (value(arg, "--backup=")) options.backup = value(arg, "--backup=");
    else if (value(arg, "--turned-off-after=")) options.turnedOffAfter = value(arg, "--turned-off-after=");
    else throw new Error(`Unsupported argument: ${arg}`);
  }
  if (options.apply && !options.backup) throw new Error("--apply requires --backup=<file.json>");
  return options;
}

function privateFile(name) {
  const root = fileURLToPath(new URL("../../../balance-internals/", import.meta.url));
  const file = resolve(root, name);
  const rel = relative(root, file);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new Error("Backup must be inside balance-internals");
  return file;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  assertSwitch({ on: GC_RATING_WITHOUT_DESCENDING, turnedOffAfter: options.turnedOffAfter });
  if (options.turnedOffAfter && !existsSync(privateFile(options.turnedOffAfter))) throw new Error("The backup from turning it on was not found");
  const file = options.backup ? privateFile(options.backup) : null;
  const released = options.apply ? await assertReleased({ on: GC_RATING_WITHOUT_DESCENDING }) : null;
  const { createClient } = await import("@supabase/supabase-js");
  const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) throw new Error("SUPABASE_URL / SUPABASE_SERVICE_KEY missing");
  const saveBackup = file ? (rows) => {
    mkdirSync(dirname(file), { recursive: true });
    // wx: en tidligere sikkerhedskopi må aldrig overskrives.
    writeFileSync(file, JSON.stringify(rows, null, 2) + "\n", { flag: "wx" });
  } : null;
  const startedAt = new Date().toISOString();
  const summary = await refreshBestRoles(createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY), { apply: options.apply, saveBackup });
  console.log(JSON.stringify({ ...summary, startedAt, finishedAt: new Date().toISOString(), ...released }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
