// Gengivelsesmålingen (#9089) i to adskilte trin, så webServer-kommandoen er én
// dræbelig proces ligesom hovedsuitens CI-start (playwright.config.js, #1342):
//   1. e2e-build med VITE_E2E=1 og den aktuelle CZ_REACT_COMPILER
//   2. Playwright med playwright.render-count.config.js, der kun starter preview
// Specen tjekker bagefter, at dist er bygget med samme tilstand.
// Brug: CZ_REACT_COMPILER=off node scripts/render-count.mjs --repeat-each 3
import { spawnSync } from "node:child_process";
import process from "node:process";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const npx = process.platform === "win32" ? "npx.cmd" : "npx";
const env = { ...process.env, VITE_E2E: "1" };

function run(cmd, args) {
  const result = spawnSync(cmd, args, { stdio: "inherit", env, shell: process.platform === "win32" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run(npm, ["run", "build"]);
run(npx, ["playwright", "test", "-c", "playwright.render-count.config.js", ...process.argv.slice(2)]);
