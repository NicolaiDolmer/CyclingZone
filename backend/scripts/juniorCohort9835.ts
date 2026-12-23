// #9835: opretter et kuld juniorer uden hold (se lib/juniorCohort9835.ts for fordelingen).
//
// Trin 1 læser kun. Det lægger hele kuldet i en privat fil og skriver filens mærke (sha256):
//   node scripts/juniorCohort9835.ts --run=<navn> --season=<nr> --ages=16:165,17:165 \
//     --params=../balance-internals/<fil>.json --out=../balance-internals/<fil>.json
// Trin 2 opretter præcis den fil, ejeren har godkendt, og intet andet:
//   node scripts/juniorCohort9835.ts --apply --owner-go --manifest=<filen> --sha=<mærket>
//
// Filen har spillernes skjulte tal og må kun ligge i balance-internals/ (hard rule 17).
// Kræver SUPABASE_URL og SUPABASE_SERVICE_KEY (infisical run --env=prod).

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { deriveNewRiderRows } from "../lib/backfillCores.js";
import { planJuniorCohort, type CohortSpec, type PotentialPParams } from "../lib/juniorCohort9835.ts";
import { foldNameNordic } from "../lib/pcmRiderMatcher.js";
import { readAllIn, type PagedQuery } from "../lib/readAll.ts";
import { bestRoleForAbilities } from "../lib/riderBestRoleCache.js";
import { fetchExistingFoldedRiderNames } from "../lib/riderNamePool.js";
import { KNOWN_RIDER_NAMES } from "../lib/riderNations/knownRiders.ts";
import { drawableNations } from "../lib/riderNations/riderNations.ts";
import { assertBalanceInternalsPath } from "./generateYouthSquadsS4.js";

const BATCH = 50;

type Row = Record<string, unknown> & { id?: string; rider_id?: string };
export interface Cohort {
  readonly runId: string;
  readonly seasonNumber: number;
  readonly riders: (Row & { id: string; firstname: string; lastname: string })[];
  readonly profiles: Row[];
  readonly abilities: Row[];
}

/** Hele kuldet i hukommelsen, regnet af samme funktion, der giver alle andre nye ryttere evner, type og værdi. */
export async function prepareCohort(
  supabase: SupabaseClient,
  spec: Omit<CohortSpec, "takenNames" | "avoidNames">,
  { now }: { now: string },
): Promise<Cohort> {
  const plan = planJuniorCohort({ ...spec, takenNames: await fetchExistingFoldedRiderNames(supabase), avoidNames: KNOWN_RIDER_NAMES });
  // Aldrig ejet, så ingen købsdato (kolonnen ville ellers få dags dato), og under 25 fra første dag.
  const born = plan.map(({ id, row }) => ({ id, ...row, acquired_at: null, is_u25: true }));
  const { profiles, abilities, riderUpdates } = await deriveNewRiderRows(supabase, born, { seasonNumber: spec.seasonNumber, now });
  const riders = born.map((rider, i) => {
    const update = riderUpdates[i]!;
    if (update.base_value == null || update.current_production_value == null) throw new Error("En ny rytter kunne ikke få en værdi. Intet er skrevet");
    const role = bestRoleForAbilities(abilities[i]!, { primaryType: update.primary_type, secondaryType: update.secondary_type });
    return { ...rider, ...update, ...role };
  });
  return { runId: spec.runId, seasonNumber: spec.seasonNumber, riders, profiles, abilities };
}

export function sealCohort(cohort: Cohort): { json: string; sha256: string } {
  const json = JSON.stringify(cohort);
  return { json, sha256: createHash("sha256").update(json).digest("hex") };
}

/**
 * Opret kuldet. Kan køres igen efter en afbrydelse på et hvilket som helst sted: rækkerne har faste id'er,
 * og det, der allerede findes, bliver aldrig skrevet over, heller ikke hvis rytteren er købt i mellemtiden.
 */
export async function writeCohort(supabase: SupabaseClient, cohort: Cohort): Promise<{ created: number; existing: number }> {
  const { data: season, error: seasonError } = await supabase.from("seasons").select("number").eq("status", "active").maybeSingle();
  if (seasonError) throw new Error(`seasons: ${seasonError.message}`);
  if (season?.number !== cohort.seasonNumber) throw new Error("Listen er lavet til en anden sæson end den aktive. Intet er skrevet");

  const ids = cohort.riders.map((rider) => rider.id);
  const storedIds = async (table: string, key: string): Promise<Set<unknown>> =>
    new Set((await readAllIn<Row>(ids, key, () => supabase.from(table).select(key) as unknown as PagedQuery, { key })).map((row) => row[key]));
  const existing = await storedIds("riders", "id");
  const missing = cohort.riders.filter((rider) => !existing.has(rider.id));
  if (missing.length > 0) {
    const taken = await fetchExistingFoldedRiderNames(supabase);
    const clashes = missing.filter((rider) => taken.has(foldNameNordic(`${rider.firstname} ${rider.lastname}`))).length;
    if (clashes > 0) throw new Error(`${clashes} navn(e) er taget, siden listen blev lavet. Lav listen igen. Intet er skrevet`);
  }

  const insert = async (table: string, rows: Row[], onConflict: string): Promise<void> => {
    const { error } = await supabase.from(table).upsert(rows, { onConflict, ignoreDuplicates: true });
    if (error) throw new Error(`${table}: ${error.message}`);
  };
  // Små portioner med evnerne lige efter rytteren, så ingen når at se en rytter uden evner.
  for (let i = 0; i < ids.length; i += BATCH) {
    await insert("riders", cohort.riders.slice(i, i + BATCH), "id");
    await insert("rider_physiology_profiles", cohort.profiles.slice(i, i + BATCH), "rider_id");
    await insert("rider_derived_abilities", cohort.abilities.slice(i, i + BATCH), "rider_id");
  }
  for (const [table, key] of [["riders", "id"], ["rider_physiology_profiles", "rider_id"], ["rider_derived_abilities", "rider_id"]] as const) {
    const found = (await storedIds(table, key)).size;
    if (found !== ids.length) throw new Error(`${table} har ${found} af ${ids.length} rækker. Kør kommandoen igen`);
  }
  return { created: missing.length, existing: existing.size };
}

export type Args =
  | { mode: "plan"; runId: string; seasonNumber: number; ages: { age: number; count: number }[]; params: string; out: string }
  | { mode: "apply"; manifest: string; sha: string };

export function parseArgs(argv: readonly string[]): Args {
  const apply = argv.includes("--apply");
  const flags = apply ? ["apply", "owner-go", "manifest", "sha"] : ["run", "season", "ages", "params", "out"];
  const values = new Map(argv.map((arg): [string, string] => {
    const [, name, value = ""] = /^--([a-z-]+)(?:=(.+))?$/.exec(arg) ?? [];
    if (!name || !flags.includes(name)) throw new Error(`Ukendt argument: ${arg}`);
    return [name, value];
  }));
  const missing = flags.filter((flag) => !values.has(flag) || (!["apply", "owner-go"].includes(flag) && !values.get(flag)));
  if (missing.length > 0) throw new Error(`Mangler: ${missing.map((flag) => `--${flag}`).join(", ")}`);
  const value = (name: string): string => values.get(name)!;
  if (apply) {
    if (!/^[0-9a-f]{64}$/.test(value("sha"))) throw new Error("--sha skal være filens fulde sha256");
    return { mode: "apply", manifest: value("manifest"), sha: value("sha") };
  }
  const ages = value("ages").split(",").map((part) => {
    const [, age, count] = /^(\d+):(\d+)$/.exec(part) ?? [];
    if (!age || !count) throw new Error("--ages skrives som alder:antal, fx 16:165,17:165");
    return { age: Number(age), count: Number(count) };
  });
  const seasonNumber = Number(value("season"));
  if (!Number.isInteger(seasonNumber)) throw new Error("--season skal være et helt tal");
  return { mode: "plan", runId: value("run"), seasonNumber, ages, params: value("params"), out: value("out") };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) throw new Error("SUPABASE_URL og SUPABASE_SERVICE_KEY mangler (infisical run --env=prod)");
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
  if (args.mode === "apply") {
    const cohort = JSON.parse(readFileSync(assertBalanceInternalsPath(args.manifest, { flag: "--manifest" }), "utf8")) as Cohort;
    if (sealCohort(cohort).sha256 !== args.sha) throw new Error("Filen er ikke den, der blev godkendt. Intet er skrevet");
    const { created, existing } = await writeCohort(supabase, cohort);
    console.log(`Oprettet: ${created}. Fandtes i forvejen: ${existing}.`);
    return;
  }
  const out = assertBalanceInternalsPath(args.out);
  const params = JSON.parse(readFileSync(assertBalanceInternalsPath(args.params, { flag: "--params" }), "utf8")) as PotentialPParams;
  const { runId, seasonNumber, ages } = args;
  const cohort = await prepareCohort(supabase, { runId, seasonNumber, ages, params, nations: drawableNations() }, { now: new Date().toISOString() });
  const { json, sha256 } = sealCohort(cohort);
  writeFileSync(out, json);
  console.log(`Tørkørsel: ${cohort.riders.length} ryttere fra ${new Set(cohort.riders.map((r) => r.nationality_code)).size} lande. Intet er skrevet i databasen.\nFil: ${out}\nMærke: ${sha256}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}
