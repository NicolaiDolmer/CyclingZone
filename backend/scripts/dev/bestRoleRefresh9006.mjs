// #9006: regner bedste rolle og dens rating om lige efter udgivelsen, så rollefiltre, startlister
// og hoverkort ikke skal vente på søndagens værdikørsel. Rører KUN riders.best_role og
// best_role_rating, aldrig værdi, løn eller potentiale. Kan køres igen: anden gang skrives intet.
//
// Fra backend/ (tørkørsel er standard og skriver intet i databasen):
//   infisical run --env=prod --silent -- node scripts/dev/bestRoleRefresh9006.mjs
// Skriv, med de gamle felter gemt først i balance-internals/ (skal være en ny fil):
//   ... node scripts/dev/bestRoleRefresh9006.mjs --apply --backup=9006-roller-foer.json
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeBestRoleCacheForRiders } from "../../lib/riderBestRoleCache.js";
import { fetchAllRows } from "../../lib/supabasePagination.js";
import { planBestRoleBackfill } from "./bestRoleBackfill5443.mjs";

// Id'erne sendes i adressen på opslaget, så de deles op.
const IDS_PER_CALL = 200;

/** @param {{ apply?: boolean, saveBackup?: ((rows: any[]) => void) | null }} [options] */
export async function refreshBestRoles(supabase, { apply = false, saveBackup = null } = {}) {
  if (apply && !saveBackup) throw new Error("--apply requires a backup");
  const plan = await planBestRoleBackfill(supabase, { compareStored: true });
  const summary = { apply, scanned: plan.scanned, planned: plan.planned, written: 0 };
  // Uden evner er der intet at regne ud. Cachen røres ikke, som ved søndagens skrivning.
  const ids = plan.updates.filter((row) => row.best_role !== null).map((row) => row.id);
  if (!apply || ids.length === 0) return summary;

  const wanted = new Set(ids);
  const stored = await fetchAllRows(() => supabase.from("riders").select("id, best_role, best_role_rating").order("id"));
  saveBackup(stored.filter((row) => wanted.has(row.id)));
  for (let i = 0; i < ids.length; i += IDS_PER_CALL) {
    summary.written += await writeBestRoleCacheForRiders(supabase, ids.slice(i, i + IDS_PER_CALL));
  }
  return summary;
}

export function parseArgs(args) {
  /** @type {{ apply: boolean, backup: string | null }} */
  const options = { apply: false, backup: null };
  for (const arg of args) {
    if (arg === "--apply") options.apply = true;
    else if (arg.startsWith("--backup=") && arg.length > 9) options.backup = arg.slice(9);
    else throw new Error(`Unsupported argument: ${arg}`);
  }
  if (options.apply && !options.backup) throw new Error("--apply requires --backup=<file.json>");
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const privateRoot = fileURLToPath(new URL("../../../balance-internals/", import.meta.url));
  const file = options.backup ? resolve(privateRoot, options.backup) : null;
  if (file) {
    const rel = relative(privateRoot, file);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new Error("Backup must be inside balance-internals");
  }
  const { createClient } = await import("@supabase/supabase-js");
  const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) throw new Error("SUPABASE_URL / SUPABASE_SERVICE_KEY missing");
  const saveBackup = file ? (rows) => {
    mkdirSync(dirname(file), { recursive: true });
    // wx: en tidligere sikkerhedskopi må aldrig overskrives.
    writeFileSync(file, JSON.stringify(rows, null, 2) + "\n", { flag: "wx" });
  } : null;
  console.log(JSON.stringify(await refreshBestRoles(createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY), { apply: options.apply, saveBackup })));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
