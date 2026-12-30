// PowerShell gemmer en opstartsfil (StartupProfileData) i sin cachemappe. Er den foerst oedelagt,
// kan ingen pwsh starte i resten af jobbet:
//   System.IO.FileLoadException: The given assembly name was invalid.
// Det laaste merge-toget to gange 22-23/12 (#9764). ci.yml slaar derfor filen fra i alle jobs med
// DOTNET_MultiCoreJitMinNumCpus. Proeven oedelaegger en fil og viser, at pwsh starter alligevel.
//
// Run: node --test scripts/pwsh-startup-cache.test.mjs
// Kun Linux: paa Windows ligger filen i brugerens egen mappe og maa ikke roeres.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SETTING = "DOTNET_MultiCoreJitMinNumCpus";
const ci = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8").replaceAll("\r\n", "\n");
const value = ci.match(new RegExp(`^env:\\n(?: {2}.*\\n)*? {2}${SETTING}: '([0-9a-f]+)'$`, "m"))?.[1];

test("ci.yml slaar PowerShells opstartsfil fra i alle jobs", () => {
  assert.ok(value, `${SETTING} mangler i ci.yml's faelles env`);
  // .NET laeser tallet som hex: kraev flere processorer, end nogen maskine har.
  assert.ok(Number.parseInt(value, 16) > 4096);
});

const hasPwsh = spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]).status === 0;
const skip = process.platform !== "linux" ? "kun Linux" : !hasPwsh && !process.env.CI ? "pwsh mangler" : false;

test("pwsh starter med en oedelagt opstartsfil, naar indstillingen er sat", { skip }, (t) => {
  const cache = mkdtempSync(join(tmpdir(), "pwsh-cache-"));
  const start = (setting, extra = {}) => {
    const env = { ...process.env, XDG_CACHE_HOME: cache, ...extra };
    delete env[SETTING];
    if (setting) env[SETTING] = setting;
    // Filen laeses paa en baggrundstraad: ventetiden giver den tid til at vaelte processen.
    return spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", "Start-Sleep -Seconds 1"], { env, encoding: "utf8", timeout: 60_000 });
  };
  const files = () => readdirSync(cache, { recursive: true }).map(String).filter((f) => f.includes("StartupProfileData"));

  assert.equal(start(value).status, 0);
  assert.deepEqual(files(), [], "med indstillingen skrives ingen opstartsfil");

  assert.equal(start(null).status, 0);
  // En ny PowerShell kan holde op med at skrive filen eller taale en oedelagt. Saa er der intet at
  // proeve, og det maa ikke goere main roed.
  if (files().length !== 1) { t.skip("PowerShell skriver ikke filen laengere"); return; }
  const file = join(cache, files()[0]);
  // Samme fejl som i jobbet: det sidste tegn i hvert navn er vaek.
  const broken = Buffer.from(readFileSync(file, "latin1").replace(/(PublicKeyToken=[0-9a-f]{15})[0-9a-f]/g, "$1\0"), "latin1");
  writeFileSync(file, broken);

  // Kun laesning (NoProfileGather): faldt 25 af 25 gange paa GitHub (#9764).
  const readOnly = { DOTNET_MultiCoreJitNoProfileGather: "1" };
  const without = start(null, readOnly);
  if (without.status === 0) t.diagnostic("PowerShell taaler nu en oedelagt fil: indstillingen kan maaske fjernes");
  else assert.match(without.stderr, /The given assembly name was invalid/);

  for (const extra of [readOnly, {}]) {
    writeFileSync(file, broken);
    const fixed = start(value, extra);
    assert.equal(fixed.status, 0, fixed.stderr);
  }
});
