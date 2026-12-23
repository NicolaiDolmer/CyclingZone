// PowerShell gemmer en opstartsfil (StartupProfileData) i sin cachemappe. Mange samtidige
// opstarter deler filen, og er den foerst oedelagt, kan ingen pwsh starte i resten af jobbet:
//   System.IO.FileLoadException: The given assembly name was invalid.
// Det laaste merge-toget to gange 22-23/12 (#9764). ops-script-tests slaar derfor filen fra med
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
const job = ci.split(/^ {2}(?=[\w-]+:\s*$)/m).find((part) => part.startsWith("ops-script-tests:"));
const value = job?.match(new RegExp(`^ {4}env:\\n(?: {6}.*\\n)*? {6}${SETTING}: '([0-9a-f]+)'$`, "m"))?.[1];

test("ops-script-tests slaar PowerShells opstartsfil fra for hele jobbet", () => {
  assert.ok(value, `${SETTING} mangler i jobbets env`);
  // .NET laeser tallet som hex: kraev flere processorer, end nogen maskine har.
  assert.ok(Number.parseInt(value, 16) > 4096);
});

const hasPwsh = spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]).status === 0;
const skip = process.platform !== "linux" ? "kun Linux" : !hasPwsh && !process.env.CI ? "pwsh mangler" : false;

test("pwsh starter med en oedelagt opstartsfil, naar jobbets indstilling er sat", { skip }, () => {
  const cache = mkdtempSync(join(tmpdir(), "pwsh-cache-"));
  const start = (setting, extra = {}) => {
    const env = { ...process.env, XDG_CACHE_HOME: cache, ...extra };
    delete env[SETTING];
    if (setting) env[SETTING] = setting;
    // Filen laeses paa en baggrundstraad: ventetiden giver den tid til at vaelte processen.
    return spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", "Start-Sleep -Seconds 1"], { env, encoding: "utf8" });
  };
  const files = () => readdirSync(cache, { recursive: true }).map(String).filter((f) => f.includes("StartupProfileData"));

  assert.equal(start(value).status, 0);
  assert.deepEqual(files(), [], "med indstillingen skrives ingen opstartsfil");

  assert.equal(start(null).status, 0);
  assert.equal(files().length, 1, "uden indstillingen skrives filen");
  const file = join(cache, files()[0]);
  // Samme fejl som i jobbet: det sidste tegn i hvert navn er vaek.
  const broken = Buffer.from(readFileSync(file, "latin1").replace(/(PublicKeyToken=[0-9a-f]{15})[0-9a-f]/g, "$1\0"), "latin1");
  writeFileSync(file, broken);

  // Kun laesning (NoProfileGather): maalt til at falde hver gang, 50 af 50 (#9764).
  const readOnly = { DOTNET_MultiCoreJitNoProfileGather: "1" };
  const without = start(null, readOnly);
  assert.notEqual(without.status, 0, "filen skal vaere oedelagt nok til at vaelte pwsh");
  assert.match(without.stderr, /The given assembly name was invalid/);

  for (const extra of [readOnly, {}]) {
    writeFileSync(file, broken);
    const fixed = start(value, extra);
    assert.equal(fixed.status, 0, fixed.stderr);
  }
});
