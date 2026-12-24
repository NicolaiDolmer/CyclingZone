// #9835: opretter et kuld juniorer uden hold (se lib/juniorCohort9835.ts for fordelingen).
//
// Trin 1 læser kun. Det lægger hele kuldet i en privat fil og skriver filens mærke (sha256):
//   node scripts/juniorCohort9835.ts --run=<navn> --season=<nr> --ages=16:165,17:165 \
//     --params=../balance-internals/<fil>.json --out=../balance-internals/<fil>.json
// Trin 2 opretter præcis den fil, ejeren har godkendt, og intet andet:
//   node scripts/juniorCohort9835.ts --apply --owner-go --manifest=<filen> --sha=<mærket>
//
// Hver tørkørsel får sin egen tilfældige nøgle, så to lister aldrig er ens, og en liste kan ikke regnes ud af
// koden. Stopper trin 2 halvvejs, så kør samme kommando igen. Filen har spillernes skjulte tal og må kun
// ligge i balance-internals/ (hard rule 17).
// Kræver SUPABASE_URL og SUPABASE_SERVICE_KEY (infisical run --env=prod).

import { createHash, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { deriveNewRiderRows } from "../lib/backfillCores.js";
import { cohortIdPrefix, planJuniorCohort, type CohortSpec, type PotentialPParams } from "../lib/juniorCohort9835.ts";
import { foldNameNordic } from "../lib/pcmRiderMatcher.js";
import { readAll, readAllIn, type PagedQuery } from "../lib/readAll.ts";
import { bestRoleForAbilities } from "../lib/riderBestRoleCache.js";
import { fetchExistingFoldedRiderNames } from "../lib/riderNamePool.js";
import { PRIVATE_CONFIG_TABLE } from "../lib/privateConfig.ts";
import { KNOWN_NAMES } from "../lib/riderNations/knownNames.ts";
import { RIDER_NATIONS } from "../lib/riderNations/riderNations.ts";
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

/** De ryttere i databasen, der har dette kulds mærke, uanset hvilken liste de kom fra. */
async function storedCohortIds(supabase: SupabaseClient, runId: string): Promise<string[]> {
  const prefix = cohortIdPrefix(runId);
  const rows = await readAll<{ id: string }>(() => supabase.from("riders").select("id")
    .gte("id", `${prefix}-0000-0000-0000-000000000000`).lte("id", `${prefix}-ffff-ffff-ffff-ffffffffffff`) as unknown as PagedQuery);
  return rows.map((row) => row.id);
}

/** Hele kuldet i hukommelsen, regnet af samme funktion, der giver alle andre nye ryttere evner, type og værdi. */
export async function prepareCohort(
  supabase: SupabaseClient,
  spec: Omit<CohortSpec, "secret" | "takenNames" | "avoidNames">,
  { now, secret = randomUUID() }: { now: string; secret?: string },
): Promise<Cohort> {
  const begun = (await storedCohortIds(supabase, spec.runId)).length;
  if (begun > 0) throw new Error(`Kuldet ${spec.runId} er begyndt: ${begun} ryttere findes. Gør det færdigt med den godkendte fil, eller vælg et andet navn`);
  const plan = planJuniorCohort({ ...spec, secret, takenNames: await fetchExistingFoldedRiderNames(supabase), avoidNames: KNOWN_NAMES });
  // Aldrig ejet, så ingen købsdato (kolonnen ville ellers få dags dato), og under 25 fra første dag.
  const born = plan.map(({ id, row }) => ({ id, ...row, acquired_at: null, is_u25: true }));
  return completeCohort(supabase, spec, born, now);
}

/** Evner, type, værdi og bedste rolle til fødte ryttere. Læser kun. */
export async function completeCohort(
  supabase: SupabaseClient, spec: Pick<Cohort, "runId" | "seasonNumber">, born: Cohort["riders"], now: string,
): Promise<Cohort> {
  const { profiles, abilities, riderUpdates } = await deriveNewRiderRows(supabase, born, { seasonNumber: spec.seasonNumber, now });
  const riders = born.map((rider, i) => {
    const update = riderUpdates[i]!;
    if (update.base_value == null || update.current_production_value == null) throw new Error("En ny rytter kunne ikke få en værdi. Intet er skrevet");
    const role = bestRoleForAbilities(abilities[i]!, { primaryType: update.primary_type, secondaryType: update.secondary_type });
    return { ...rider, ...update, ...role };
  });
  return { runId: spec.runId, seasonNumber: spec.seasonNumber, riders, profiles, abilities };
}

const seal = (json: string): string => createHash("sha256").update(json).digest("hex");

export function sealCohort(cohort: Cohort): { json: string; sha256: string } {
  const json = JSON.stringify(cohort);
  return { json, sha256: seal(json) };
}

/** Gemmer en ny liste. En fil, der findes, kan være godkendt og bliver aldrig skrevet over. */
export function saveList(path: string, json: string): void {
  writeFileSync(path, json, { flag: "wx" });
}

/** Kuldet fra den fil, ejeren har godkendt. Er bare ét tegn ændret, bliver den afvist. */
export function approvedCohort(json: string, sha256: string): Cohort {
  if (seal(json) !== sha256) throw new Error("Filen er ikke den, der blev godkendt. Intet er skrevet");
  return JSON.parse(json) as Cohort;
}

const OTHER_LIST = (runId: string): string => `Navnet ${runId} hører til en anden liste. Intet er skrevet`;

/**
 * Giver navnet til denne liste, før den første rytter skrives. Nøglen kan kun findes én gang i databasen, så af to
 * lister på samme tid får kun den ene navnet. Den samme liste får det igen, når den køres færdig.
 */
async function claimRun(supabase: SupabaseClient, cohort: Cohort): Promise<void> {
  const key = `rider_cohort_${cohortIdPrefix(cohort.runId)}`;
  const { sha256 } = sealCohort(cohort);
  const { error } = await supabase.from(PRIVATE_CONFIG_TABLE)
    .upsert([{ key, value: { run: cohort.runId, sha256 }, updated_by: "juniorCohort9835" }], { onConflict: "key", ignoreDuplicates: true });
  if (error) throw new Error(`private_config: ${error.message}`);
  const { data, error: readError } = await supabase.from(PRIVATE_CONFIG_TABLE).select("value").eq("key", key).maybeSingle();
  if (readError) throw new Error(`private_config: ${readError.message}`);
  if ((data?.value as { sha256?: string } | undefined)?.sha256 !== sha256) throw new Error(OTHER_LIST(cohort.runId));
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
  const planned = new Set(ids);
  // Navnene læses før id'erne: kører den samme liste to gange på én gang, kendes den anden kørsels ryttere på id'et.
  const taken = await fetchExistingFoldedRiderNames(supabase);
  const stored = new Set(await storedCohortIds(supabase, cohort.runId));
  if ([...stored].some((id) => !planned.has(id))) {
    throw new Error(OTHER_LIST(cohort.runId));
  }

  const insert = async (table: string, rows: Row[], onConflict: string): Promise<void> => {
    const { error } = await supabase.from(table).upsert(rows, { onConflict, ignoreDuplicates: true });
    if (error) throw new Error(`${table}: ${error.message}`);
  };
  /** Små portioner med evnerne lige efter rytteren, så ingen når at se en rytter uden evner. */
  const write = async (places: readonly number[]): Promise<void> => {
    for (let k = 0; k < places.length; k += BATCH) {
      const part = places.slice(k, k + BATCH);
      await insert("riders", part.map((i) => cohort.riders[i]!), "id");
      await insert("rider_physiology_profiles", part.map((i) => cohort.profiles[i]!), "rider_id");
      await insert("rider_derived_abilities", part.map((i) => cohort.abilities[i]!), "rider_id");
    }
  };
  const missing = cohort.riders.flatMap((rider, i) => (stored.has(rider.id) ? [] : [i]));
  const clashes = missing.filter((i) => taken.has(foldNameNordic(`${cohort.riders[i]!.firstname} ${cohort.riders[i]!.lastname}`))).length;
  const nameTaken = `${clashes} navn(e) er taget, siden listen blev lavet. ${stored.size} af ${ids.length} ryttere er oprettet, og ingen nye blev skrevet. `;
  if (clashes > 0 && stored.size === 0) throw new Error(`${nameTaken}Lav listen igen med et nyt --run`);
  await claimRun(supabase, cohort);
  // En afbrudt kørsel gøres færdig først, så dens ryttere får deres evner, selv om resten må have nye navne.
  await write(ids.flatMap((id, i) => (stored.has(id) ? [i] : [])));
  if (clashes > 0) throw new Error(`${nameTaken}Lav en liste med et nyt navn til resten`);
  await write(missing);

  for (const [table, key] of [["riders", "id"], ["rider_physiology_profiles", "rider_id"], ["rider_derived_abilities", "rider_id"]] as const) {
    const found = (await readAllIn<Row>(ids, key, () => supabase.from(table).select(key) as unknown as PagedQuery, { key })).length;
    if (found !== ids.length) throw new Error(`${table} har ${found} af ${ids.length} rækker. Kør kommandoen igen`);
  }
  return { created: missing.length, existing: stored.size };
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
    const cohort = approvedCohort(readFileSync(assertBalanceInternalsPath(args.manifest, { flag: "--manifest" }), "utf8"), args.sha);
    const { created, existing } = await writeCohort(supabase, cohort);
    console.log(`Oprettet: ${created}. Fandtes i forvejen: ${existing}.`);
    return;
  }
  const out = assertBalanceInternalsPath(args.out);
  const params = JSON.parse(readFileSync(assertBalanceInternalsPath(args.params, { flag: "--params" }), "utf8")) as PotentialPParams;
  const { runId, seasonNumber, ages } = args;
  const cohort = await prepareCohort(supabase, { runId, seasonNumber, ages, params, nations: RIDER_NATIONS }, { now: new Date().toISOString() });
  const { json, sha256 } = sealCohort(cohort);
  saveList(out, json);
  console.log(`Tørkørsel: ${cohort.riders.length} ryttere fra ${new Set(cohort.riders.map((r) => r.nationality_code)).size} lande. Intet er skrevet i databasen.\nFil: ${out}\nMærke: ${sha256}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}
