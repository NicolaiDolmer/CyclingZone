// #10017 · Fjerner gamle bonusmål uden sæson fra den aktive sæsons bestyrelsesplaner.
//
// Bonusmål, der blev accepteret før sæsonstemplet (#8118), fulgte med ind i hver ny plan.
// Koden regner dem nu som udløbet. Scriptet rydder dem også ud af de gemte planer.
//
// Omfang: hold med et aktivt mandat for den aktive sæson. Bærer mandatet eller holdets
// 1-årsplan for samme sæson et bonusmål uden sæson, ryddes den. Mål med sæson røres aldrig, og
// et gammelt mål, hvis tilbud gælder den aktive sæson, får sit stempel i stedet for at
// forsvinde. Afsluttede mandater er historik og røres ikke. Der skrives kun mål (og mandatets
// updated_at, som er dets lås). Ingen tilfredshed, ingen penge.
//
// Kører ALDRIG mod driften uden ejerens ja til den præcise liste. Fra backend/:
//   node scripts/remove-10017-old-bonus-goals.js
//       tørkørsel (standard): viser listen og skriver intet
//   ... --approved <godkendt liste fra en tørkørsel> --backup <ny privat fil> --apply
//       ændrer kun rækker, der er præcis som i listen. Backupfilen skrives først.
//   ... --backup <fil> --restore [--apply]     ruller tilbage
// --apply kræver desuden REMOVE_10017_OWNER_ACK=true.
//
// Fejler det midtvejs, så kør det igen med en NY backupfil. Den tager resten, og fuld
// tilbagerulning kræver så begge filer. Kør aldrig under et sæsonskifte.
// Listen og backupfilen indeholder hold. De må ikke ligge i repoet eller på GitHub.

import { createClient } from "@supabase/supabase-js";
import dotenv from "dotenv";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";

import { nextMandateLockToken, stampBonusGoalsFromOffers } from "../lib/boardBonusGoal.js";
import { readAll, readAllIn } from "../lib/readAll.ts";

const isOld = (goal) => goal?.source === "bonus_offer" && goal.season_number == null;
const parse = (raw) => (typeof raw === "string" ? JSON.parse(raw) : raw ?? []);

/** Læser planerne og finder ændringerne. Skriver intet. */
export async function planRemovals(supabase) {
  const { data: seasons, error } = await supabase.from("seasons").select("id, number").eq("status", "active");
  if (error) throw error;
  if (seasons.length !== 1) throw new Error("Scriptet må kun køre, når præcis én sæson er aktiv");
  const seasonNumber = seasons[0].number;

  const activeMandates = await readAll(() => supabase
    .from("board_mandates").select("id, team_id, goals, updated_at")
    .eq("status", "active").eq("season_number", seasonNumber));
  const mandates = activeMandates.filter((row) => parse(row.goals).some(isOld));
  // Uafhængigt af mandatets mål: ellers fandt en ny kørsel ikke en plan, der blev sprunget over.
  const plans = (await readAllIn(activeMandates.map((row) => row.team_id), "team_id", () => supabase
    .from("board_profiles").select("id, team_id, current_goals")
    .eq("plan_type", "1yr").eq("plan_start_season_number", seasonNumber)))
    .filter((row) => parse(row.current_goals).some(isOld));

  const changes = [];
  for (const [table, column, rows] of [["board_mandates", "goals", mandates], ["board_profiles", "current_goals", plans]]) {
    for (const row of rows) {
      const before = row[column];
      const after = [];
      const removed = [];
      for (const goal of parse(before)) {
        if (!isOld(goal)) { after.push(goal); continue; }
        const [stamped] = await stampBonusGoalsFromOffers({ supabase, goals: [goal] });
        if (stamped.season_number === seasonNumber) after.push(stamped);
        else removed.push({ ...goal, offer_season: stamped.season_number ?? null });
      }
      changes.push({
        table, column, id: row.id, team_id: row.team_id, season_number: seasonNumber, removed, before,
        // Samme form i kolonnen som før: nogle planer er gemt som tekst.
        after: typeof before === "string" ? JSON.stringify(after) : after,
      });
    }
  }
  return { seasonNumber, changes };
}

/** Ejeren har godkendt en bestemt liste. Alt andet skal han se først. */
export function onlyApproved(changes, approvedList) {
  const seen = new Map(approvedList.map((change) => [`${change.table}:${change.id}`, change]));
  const ok = (change) => isDeepStrictEqual(seen.get(`${change.table}:${change.id}`), change);
  return { approved: changes.filter(ok), notApproved: changes.filter((change) => !ok(change)) };
}

// Rammer kun, hvis rækken stadig bærer præcis de mål, vi læste.
// og stadig hører til den sæson, listen gjaldt. Ellers ville et sæsonskifte imens
// betyde, at vi rettede i historik eller i den næste plan.
async function swapGoals(supabase, { table, column, id, season_number }, from, to) {
  const patch = { [column]: to };
  if (table === "board_mandates") {
    const { data: row, error } = await supabase.from(table).select("updated_at").eq("id", id).maybeSingle();
    if (error) throw error;
    // Mandatets lås rykkes, så en samtidig accept læser igen. En ventende plans
    // updated_at er fristens start og røres aldrig.
    patch.updated_at = nextMandateLockToken(row?.updated_at);
  }
  const update = supabase.from(table).update(patch).eq("id", id).eq(column, JSON.stringify(from));
  const { data, error } = await (table === "board_mandates"
    ? update.eq("status", "active").eq("season_number", season_number)
    : update.eq("plan_start_season_number", season_number)).select("id");
  if (error) throw error;
  return (data ?? []).length === 1;
}

const readChanges = (file) => JSON.parse(readFileSync(file, "utf8")).changes;

export async function applyRemovals({ supabase, changes, backupFile }) {
  // "wx": en backup overskrives aldrig. Den skrives, før den første række ændres.
  writeFileSync(backupFile, `${JSON.stringify({ issue: 10017, changes }, null, 2)}\n`, { flag: "wx" });
  const cleaned = [];
  const changedMeanwhile = [];
  for (const change of changes) {
    const ok = await swapGoals(supabase, change, change.before, change.after);
    (ok ? cleaned : changedMeanwhile).push(`${change.table}:${change.id}`);
  }
  return { cleaned, changedMeanwhile, leftAfter: (await planRemovals(supabase)).changes.length };
}

export async function restoreRemovals({ supabase, backupFile }) {
  const restored = [];
  const changedMeanwhile = [];
  for (const change of readChanges(backupFile)) {
    const ok = await swapGoals(supabase, change, change.after, change.before);
    (ok ? restored : changedMeanwhile).push(`${change.table}:${change.id}`);
  }
  return { restored, changedMeanwhile };
}

async function main() {
  const { values } = parseArgs({
    options: {
      approved: { type: "string" },
      backup: { type: "string" },
      apply: { type: "boolean", default: false },
      restore: { type: "boolean", default: false },
    },
  });
  if (values.apply && process.env.REMOVE_10017_OWNER_ACK !== "true") throw new Error("--apply kræver REMOVE_10017_OWNER_ACK=true");
  dotenv.config({ path: join(dirname(fileURLToPath(import.meta.url)), "../.env"), quiet: true });
  const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) throw new Error("Mangler SUPABASE_URL eller SUPABASE_SERVICE_KEY");
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

  if (values.restore) {
    if (!values.backup) throw new Error("--restore kræver --backup");
    return values.apply
      ? restoreRemovals({ supabase, backupFile: values.backup })
      : { dryRun: true, wouldRestore: readChanges(values.backup) };
  }
  if (values.apply && !(values.approved && values.backup)) throw new Error("--apply kræver --approved og --backup");
  const { seasonNumber, changes } = await planRemovals(supabase);
  const { approved, notApproved } = values.approved
    ? onlyApproved(changes, readChanges(values.approved))
    : { approved: changes, notApproved: [] };
  if (!values.apply) return { dryRun: true, seasonNumber, changes: approved, notApproved };
  return { ...(await applyRemovals({ supabase, changes: approved, backupFile: values.backup })), notApproved };
}

if (process.argv[1] && process.argv[1].endsWith("remove-10017-old-bonus-goals.js")) {
  main()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((err) => { console.error("FEJL:", err.message); process.exitCode = 1; });
}
