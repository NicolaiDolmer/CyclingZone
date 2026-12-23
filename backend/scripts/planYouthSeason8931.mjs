#!/usr/bin/env node
// #8931: vis ungdomsgrupperne til en ny sæson. KUN LÆSNING; scriptet kan ikke skrive til databasen.
//
//   infisical run --env=prod --silent -- node backend/scripts/planYouthSeason8931.mjs [--season=7]
//
// Skærmen viser antal, aldrig hold. Den fulde plan med id'er lægges i balance-internals/8931/
// (gitignoreret). Exit 1, når planen bryder et af ejerens krav.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { loadYouthSeasonState, planYouthSeason } from "../lib/youthSeasonState8931.ts";

const OUT_DIR = join(resolve(dirname(fileURLToPath(import.meta.url)), "..", ".."), "balance-internals", "8931");
const range = (values) => (Math.min(...values) === Math.max(...values) ? `${values[0]}` : `${Math.min(...values)}-${Math.max(...values)}`);

// Et hold med "Train only" har ryttere nok, men stiller aldrig op. Vis dem i de nuværende grupper.
const trainOnly = (groups) => `heraf kun træning ${groups.map((g) => g.trainOnly).join(", ")}`;

export function parseSeason(argv) {
  if (!argv.length) return 7;
  const match = argv.length === 1 && /^--season=(\d+)$/.exec(argv[0]);
  if (!match) throw new Error(`Ukendt argument: ${argv.join(" ")}. Brug: planYouthSeason8931.mjs [--season=7]`);
  return Number(match[1]);
}

/** Linjerne til skærmen. Kun antal, så de kan vises og gemmes uden hold-id'er. */
export function formatYouthSeasonReport({ plans, before }) {
  const lines = [];
  for (const plan of plans) {
    const old = before[plan.squad];
    const added = plan.ridersNeeded.reduce((n, r) => n + r.count, 0);
    lines.push(
      `${plan.squad}:`,
      `  før:   ${old.groups.length} grupper · ${range(old.groups.map((g) => g.teams))} hold · ${range(old.groups.map((g) => g.starters))} har ryttere nok i den nye sæson · ${trainOnly(old.groups)} · styrkeforskel ${old.spreadPct.toFixed(1)} %`,
      `  efter: ${plan.groups.length} grupper · ${range(plan.groups.map((g) => g.teamIds.length))} hold · ${range(plan.groups.map((g) => g.starters))} kan starte · ${range(plan.groups.map((g) => g.managers))} managerhold i hver · styrkeforskel ${plan.spreadPct.toFixed(1)} %`,
      `  ${plan.updates.length} hold flyttes · ${plan.managersWithoutSeat.length} managerhold med for få ryttere og ${plan.managersTrainOnly.length} på "kun træning" giver pladsen fra sig · ${added} nye ryttere til ${plan.ridersNeeded.length} computerhold · ${plan.closedPoolIds.length} grupper lukkes`,
      ...plan.violations.map((v) => `  STOP: ${v}`),
    );
  }
  return lines;
}

/**
 * Før skiftet afhænger tallene af, hvem der forlænger inden da. Vis derfor begge yderpunkter.
 * Efter skiftet er kontrakterne afgjort, og der er intet at vise.
 */
export function extensionForecastLines(state) {
  if (state.activeSeason >= state.targetSeason) return [];
  const asIs = planYouthSeason(state).plans, extended = planYouthSeason({ ...state, allExtended: true }).plans;
  const riders = (plan) => plan.ridersNeeded.reduce((n, r) => n + r.count, 0);
  return [
    "Managerhold, der mister pladsen, hvis ingen flere forlænger / hvis alle forlænger:",
    ...asIs.map((plan, i) => `  ${plan.squad}: ${plan.managersWithoutSeat.length} / ${extended[i].managersWithoutSeat.length} hold med for få ryttere · ${plan.managersTrainOnly.length} / ${extended[i].managersTrainOnly.length} på "kun træning" · nye ryttere til computerhold ${riders(plan)} / ${riders(extended[i])}`),
    "Den endelige liste laves først efter skiftet.",
  ];
}

async function main() {
  const targetSeason = parseSeason(process.argv.slice(2));
  const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) throw new Error("SUPABASE_URL og SUPABASE_SERVICE_KEY mangler (kør gennem infisical)");
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
  const state = await loadYouthSeasonState({ supabase, targetSeason });
  const result = planYouthSeason(state);
  console.log(`Ungdomsgrupper til sæson ${targetSeason} · sæson ${state.activeSeason} er aktiv${state.activeSeason < targetSeason ? " · FORELØBIG, regnet frem over skiftet" : ""} · intet skrives`);
  for (const line of [...formatYouthSeasonReport(result), ...extensionForecastLines(state)]) console.log(line);
  mkdirSync(OUT_DIR, { recursive: true });
  const file = join(OUT_DIR, `plan-s${targetSeason}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, JSON.stringify({ targetSeason, activeSeason: state.activeSeason, today: state.today, ...result }, null, 2));
  console.log(`Fuld plan (privat): ${file}`);
  if (result.plans.some((p) => p.violations.length)) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
