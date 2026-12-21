// Run from an independent scheduler every five minutes. Dry-run unless explicitly armed.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const repo = "NicolaiDolmer/CyclingZone";
const workflow = "db-watchdog.yml";
const quarter = 15 * 60_000;

export function ensureWatchdog(now, dispatch, gh) {
  const runs = JSON.parse(gh(["run", "list", "--repo", repo, "--workflow", workflow,
    "--branch", "main", "--limit", "20", "--json", "createdAt,status,conclusion,event"]));
  if (!Array.isArray(runs) || !Number.isFinite(now)) throw new Error("Invalid watchdog history or clock");
  for (const run of runs) {
    if (!["schedule", "workflow_dispatch"].includes(run.event)) continue;
    const age = now - Date.parse(run.createdAt);
    if (!Number.isFinite(age)) throw new Error("Invalid watchdog timestamp");
    if (age < quarter && (run.conclusion === "success" || run.status !== "completed")) return "covered";
  }
  if (!dispatch) return "would dispatch";
  gh(["workflow", "run", workflow, "--repo", repo, "--ref", "main"]);
  return "dispatched";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const outcome = ensureWatchdog(Date.now(), process.argv[2] === "--dispatch",
    args => execFileSync("gh", args, { encoding: "utf8", timeout: 30_000 }));
  console.log("DB watchdog reserve:", outcome);
}
