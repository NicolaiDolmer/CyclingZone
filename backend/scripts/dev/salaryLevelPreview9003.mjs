// Usage: node backend/scripts/dev/salaryLevelPreview9003.mjs <export.json> <new-report.json>
// Export: { riders: [{ id, team_id, primary_type, current_production_value, is_retired }],
//           abilityRows: [{ rider_id, ...derivedAbilities }] }
import { readFile, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

import { computeFrozenSalary } from "../../lib/contractSeed.js";
import { currentProductionValue } from "../../lib/riderCareerNpv.js";
import { LEVEL_SALARY_MODEL_ID, loadProductionValueModelById } from "../../lib/riderValuationModelSelect.js";

const repo = await realpath(fileURLToPath(new URL("../../../", import.meta.url)));

function assertJson(path) {
  if (extname(path).toLowerCase() !== ".json" || basename(path).toLowerCase().startsWith(".env")) {
    throw new Error("Use JSON files.");
  }
}

function tally(groups, key, before, after) {
  if (!groups.has(key)) groups.set(key, { key, riders: 0, before: 0, after: 0 });
  const group = groups.get(key);
  group.riders += 1;
  group.before += before;
  group.after += after;
}

async function main([inputPath, outputPath, ...extra]) {
  if (!inputPath || !outputPath || extra.length) throw new Error("Provide an input JSON and a new output JSON path.");
  const input = await realpath(inputPath);
  const output = join(await realpath(dirname(outputPath)), basename(outputPath));
  assertJson(input);
  assertJson(output);
  const fromRepo = relative(repo, output);
  if (!isAbsolute(fromRepo) && !fromRepo.startsWith(`..${sep}`)) {
    throw new Error("Write the report outside the repository.");
  }
  const { riders, abilityRows } = JSON.parse(await readFile(input, "utf8"));
  if (!Array.isArray(riders) || !Array.isArray(abilityRows)) throw new Error("Expected riders and abilityRows arrays.");
  const abilities = new Map(abilityRows.map((row) => [row.rider_id, row]));
  const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) throw new Error("Provide the Supabase credentials in the environment.");
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
  const model = await loadProductionValueModelById(supabase, LEVEL_SALARY_MODEL_ID, { cacheMs: 0 });
  const byType = new Map(), byTeam = new Map();
  const total = { riders: 0, withoutAbilities: 0, before: 0, after: 0 };
  for (const rider of riders) {
    if (rider.is_retired) continue;
    const basis = currentProductionValue(rider, abilities.get(rider.id), model);
    const before = computeFrozenSalary(rider);
    const after = basis == null ? before : computeFrozenSalary({ current_production_value: basis });
    total.riders += 1;
    total.withoutAbilities += Number(basis == null);
    total.before += before;
    total.after += after;
    tally(byType, rider.primary_type ?? null, before, after);
    tally(byTeam, rider.team_id ?? null, before, after);
  }
  const report = { total, byType: [...byType.values()], byTeam: [...byTeam.values()] };
  await writeFile(output, JSON.stringify(report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error instanceof SyntaxError ? "Invalid input JSON." : error.message);
  process.exitCode = 1;
});
