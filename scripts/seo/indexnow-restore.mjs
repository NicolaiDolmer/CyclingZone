import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

function gh(...args) {
  return execFileSync("gh", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
}

// A missing artifact is recoverable. An API error or corrupt download is not
// evidence of absence and must never establish a new baseline.
export function restore({
  run = gh,
  directory,
  notice = console.log,
  allowBaseline = false,
}) {
  const prior = JSON.parse(
    run(
      "run",
      "list",
      "--workflow",
      "indexnow.yml",
      "--branch",
      "main",
      "--status",
      "success",
      "--limit",
      "20",
      "--json",
      "databaseId",
    ),
  );
  if (!Array.isArray(prior)) throw new Error("Invalid workflow history");
  for (const { databaseId } of prior) {
    if (!Number.isSafeInteger(databaseId)) throw new Error("Invalid run ID");
    const result = JSON.parse(
      run(
        "api",
        "repos/{owner}/{repo}/actions/runs/" +
          databaseId +
          "/artifacts?name=indexnow-state",
      ),
    );
    if (!Array.isArray(result.artifacts))
      throw new Error("Invalid artifact list");
    if (
      result.artifacts.some(
        (a) => a.name === "indexnow-state" && a.expired === false,
      )
    ) {
      run(
        "run",
        "download",
        String(databaseId),
        "--name",
        "indexnow-state",
        "--dir",
        directory,
      );
      return join(directory, "indexnow-state.json");
    }
    notice(
      "::warning::IndexNow checkpoint missing or expired in run " + databaseId,
    );
  }
  if (prior.length && !allowBaseline) {
    throw new Error(
      "No retained checkpoint in 20 recent successes. Recover via manual dispatch with rebuild_baseline enabled.",
    );
  }
  notice("::notice::Establishing IndexNow baseline without posting");
  return null;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const previous = restore({
    directory: join(process.env.RUNNER_TEMP, "previous"),
    allowBaseline: process.env.REBUILD_BASELINE === "true",
  });
  if (previous)
    appendFileSync(
      process.env.GITHUB_ENV,
      "INDEXNOW_PREVIOUS=" + previous + "\n",
    );
}
