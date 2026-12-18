// Gengivelsesmålingen (#9089) i to adskilte trin, så webServer-kommandoen er én
// dræbelig proces ligesom hovedsuitens CI-start (playwright.config.js, #1342):
//   1. e2e-build med præcis hovedsuitens miljø (playwright.e2eEnv.ts: e2e-mocks,
//      release-lager og Sentry-upload slået fra) og den aktuelle CZ_REACT_COMPILER
//   2. Playwright med playwright.render-count.config.ts, der kun starter preview
// Målingen er bevidst og målrettet, så spærren mod fuld e2e uden frontend-diff
// (playwright.noDiffGate.ts) slås fra med dens egen override.
// Specen tjekker bagefter, at dist er bygget med samme tilstand.
// Brug: CZ_REACT_COMPILER=off node scripts/render-count.ts --repeat-each 3
import { spawnSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { e2eBuildEnv } from "../playwright.e2eEnv.ts";
import { ALLOW_ENV } from "../playwright.noDiffGate.ts";
import { resolveRuntimePort } from "../playwright.ports.js";

const FRONTEND_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// e2e-miljøet lægges oven på det arvede, så en VITE_SUPABASE_URL, et
// release-lager eller Sentry-credentials fra shell eller frontend/.env aldrig
// når målebygget (kontrol 4 og 5, 18/12). Samme miljø bruges til Playwright.
export function renderCountBuildEnv(
  baseEnv: Record<string, string | undefined>,
  port: number | string,
): Record<string, string | undefined> {
  return { ...baseEnv, ...e2eBuildEnv(port), [ALLOW_ENV]: "1" };
}

function main() {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const npx = process.platform === "win32" ? "npx.cmd" : "npx";
  const env = renderCountBuildEnv(process.env, resolveRuntimePort(FRONTEND_ROOT));
  const run = (cmd: string, args: string[]) => {
    const result = spawnSync(cmd, args, {
      stdio: "inherit",
      cwd: FRONTEND_ROOT,
      env,
      shell: process.platform === "win32",
    });
    if (result.status !== 0) process.exit(result.status ?? 1);
  };
  run(npm, ["run", "build"]);
  run(npx, ["playwright", "test", "-c", "playwright.render-count.config.ts", ...process.argv.slice(2)]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
