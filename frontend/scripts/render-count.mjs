// Gengivelsesmålingen (#9089) i to adskilte trin, så webServer-kommandoen er én
// dræbelig proces ligesom hovedsuitens CI-start (playwright.config.js, #1342):
//   1. e2e-build med præcis hovedsuitens VITE_-værdier (playwright.e2eEnv.js)
//      og den aktuelle CZ_REACT_COMPILER
//   2. Playwright med playwright.render-count.config.js, der kun starter preview
// Specen tjekker bagefter, at dist er bygget med samme tilstand.
// Brug: CZ_REACT_COMPILER=off node scripts/render-count.mjs --repeat-each 3
import { spawnSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { e2eBuildEnv } from "../playwright.e2eEnv.js";
import { resolveRuntimePort } from "../playwright.ports.js";

const FRONTEND_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// e2e-værdierne lægges oven på det arvede miljø, så en VITE_SUPABASE_URL fra
// shell eller frontend/.env aldrig ender i målebygget (kontrol 4, 18/12).
export function renderCountBuildEnv(baseEnv, port) {
  return { ...baseEnv, ...e2eBuildEnv(port) };
}

function main() {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const npx = process.platform === "win32" ? "npx.cmd" : "npx";
  const env = renderCountBuildEnv(process.env, resolveRuntimePort(FRONTEND_ROOT));
  const run = (cmd, args) => {
    const result = spawnSync(cmd, args, {
      stdio: "inherit",
      cwd: FRONTEND_ROOT,
      env,
      shell: process.platform === "win32",
    });
    if (result.status !== 0) process.exit(result.status ?? 1);
  };
  run(npm, ["run", "build"]);
  run(npx, ["playwright", "test", "-c", "playwright.render-count.config.js", ...process.argv.slice(2)]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
