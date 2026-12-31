#!/usr/bin/env node
// scripts/check-node-security-release.mjs
// ============================================================
// Holder øje med serverens låste Node-version (#9040).
//
// HVORFOR: Node er låst på patch-niveau, så samme commit altid giver samme
// server. Men npm audit ser kun på pakker, og Dependabot holder ikke øje med
// Dockerfile.ghcr. 24.22.1 stod derfor stadig, efter at to sikkerhedsudgivelser
// (24.22.3 og 24.24.0) var kommet, uden at noget meldte det.
//
// REGEL: findes der en nyere SIKKERHEDSudgivelse på samme hovedversion i
// https://nodejs.org/dist/index.json, er tjekket rødt og melder det. Almindelige
// udgivelser og nye hovedversioner melder det ikke. De tre låste steder
// (PIN_FILES) skal desuden have samme version og samme digest.
//
// UDFALD:
//   current    grøn. Vi har den nyeste sikkerhedsudgivelse.
//   outdated   rød.  Der er en nyere.
//   unmeasured grøn med advarsel. Netværksfejl, 5xx, 408 eller 429: prøv igen i morgen.
//   broken     rød.  De låste steder er uenige, eller svaret er ikke listen.
//              Ellers ville tjekket være grønt for altid uden at måle (#4463).
//
// Brug: node scripts/check-node-security-release.mjs [mappe til opgavetekst]

import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const INDEX_URL = "https://nodejs.org/dist/index.json";
const TIMEOUT_MS = 20_000;

export const PIN_FILES = {
  packageJson: "backend/package.json",
  dockerfile: "backend/Dockerfile.ghcr",
  rehearsal: ".github/workflows/season-cutover-rehearsal.yml",
};

const IMAGE = String.raw`node:(\d+\.\d+\.\d+)-[\w.-]+@(sha256:[0-9a-f]{64})`;

/** Læser de tre låste steder. `problems` er tom, når de er enige. */
export function readPins({ packageJson, dockerfile, rehearsal }) {
  const engines = JSON.parse(packageJson).engines?.node ?? "";
  const docker = new RegExp(`^FROM ${IMAGE}`, "m").exec(dockerfile);
  const image = new RegExp(`^\\s*NODE_IMAGE: ${IMAGE}`, "m").exec(rehearsal);

  const problems = [];
  if (!/^\d+\.\d+\.\d+$/.test(engines)) problems.push(`${PIN_FILES.packageJson}: engines.node er ikke én fuld version`);
  if (!docker) problems.push(`${PIN_FILES.dockerfile}: ingen Node-version med digest i FROM`);
  if (!image) problems.push(`${PIN_FILES.rehearsal}: ingen Node-version med digest i NODE_IMAGE`);
  if (problems.length) return { version: "", problems };

  if (docker[1] !== engines) problems.push(`${PIN_FILES.dockerfile} har ${docker[1]}, men ${PIN_FILES.packageJson} har ${engines}`);
  if (image[1] !== engines) problems.push(`${PIN_FILES.rehearsal} har ${image[1]}, men ${PIN_FILES.packageJson} har ${engines}`);
  if (docker[1] === image[1] && docker[2] !== image[2]) {
    problems.push(`${PIN_FILES.dockerfile} og ${PIN_FILES.rehearsal} har samme version, men hver sin digest`);
  }
  return { version: engines, problems };
}

const parts = (version) => version.split(".").map(Number);

function compare(a, b) {
  const [x, y] = [parts(a), parts(b)];
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

// Listen har også forhåndsudgaver ("v27.0.0-alpha.0.5.0"). Dem kører serveren aldrig.
const isStable = (release) => /^v\d+\.\d+\.\d+$/.test(release?.version);

/** Nyere sikkerhedsudgivelser på samme hovedversion, nyeste først. */
export function findNewerSecurityReleases(index, pinned) {
  return index
    .filter(isStable)
    .map((release) => ({ version: release.version.slice(1), date: release.date, security: release.security }))
    .filter((r) => r.security && parts(r.version)[0] === parts(pinned)[0] && compare(r.version, pinned) > 0)
    .sort((a, b) => compare(b.version, a.version));
}

/** Kender listen ikke den låste version, er den forældet eller afkortet og kan ikke bruges. */
function isReleaseList(index, pinned) {
  if (!Array.isArray(index)) return false;
  const stable = index.filter(isStable);
  return stable.every((r) => typeof r.security === "boolean")
    && stable.some((r) => r.version === `v${pinned}`);
}

const broken = (message) => ({ status: "broken", exitCode: 1, message });
const unmeasured = (message) => ({ status: "unmeasured", exitCode: 0, message });

export async function checkNodeRelease({ files, fetchImpl = fetch }) {
  const { version, problems } = readPins(files);
  if (problems.length) return broken(problems.join("; "));

  let index;
  try {
    const response = await fetchImpl(INDEX_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) {
      const message = `nodejs.org svarede ${response.status}`;
      const temporary = response.status >= 500 || response.status === 408 || response.status === 429;
      return temporary ? unmeasured(message) : broken(`${message}. Er listen flyttet?`);
    }
    index = await response.json();
  } catch (error) {
    if (error instanceof SyntaxError) return broken("svaret fra nodejs.org er ikke JSON");
    return unmeasured(`nodejs.org kunne ikke nås (${error?.name ?? "fejl"})`);
  }
  if (!isReleaseList(index, version)) return broken(`svaret fra nodejs.org ligner ikke hele listen over udgivelser (${version} mangler)`);

  const newer = findNewerSecurityReleases(index, version);
  return newer.length
    ? { status: "outdated", exitCode: 1, pinned: version, newer, message: `Node ${version} mangler ${newer.length} sikkerhedsudgivelse(r). Nyeste er ${newer[0].version}` }
    : { status: "current", exitCode: 0, message: `Node ${version} er den nyeste sikkerhedsudgivelse på sin hovedversion` };
}

export function renderIssue({ pinned, newer }, runUrl) {
  const major = parts(pinned)[0];
  return {
    title: `[bot] Node.js på serveren: ${pinned} mangler sikkerhedsudgivelsen ${newer[0].version}`,
    body: [
      `Serveren er låst til Node.js ${pinned}. Der er kommet nyere sikkerhedsudgivelser på version ${major}:`,
      "",
      "| Version | Dato |",
      "|---|---|",
      ...newer.map((r) => `| [${r.version}](https://nodejs.org/en/blog/release/v${r.version}) | ${r.date} |`),
      "",
      "Læs først, om fejlene rammer vores kode. Ret så versionen samtidig i de tre filer (og i `backend/package-lock.json`), med samme digest begge steder:",
      "",
      ...Object.values(PIN_FILES).map((file) => `- \`${file}\``),
      "",
      `Kørsel: ${runUrl}`,
      "",
      "Refs #9040",
      "",
    ].join("\n"),
  };
}

async function main() {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const files = Object.fromEntries(
    Object.entries(PIN_FILES).map(([key, file]) => [key, readFileSync(join(root, file), "utf8")]),
  );
  const result = await checkNodeRelease({ files });

  const level = { broken: "error", outdated: "error", unmeasured: "warning" }[result.status];
  console.log(level ? `::${level}::${result.message}` : result.message);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `status=${result.status}\n`);

  const outDir = process.argv[2];
  if (result.status === "outdated" && outDir) {
    const issue = renderIssue(result, process.env.RUN_URL ?? "(lokal)");
    writeFileSync(join(outDir, "node-release-title.txt"), issue.title);
    writeFileSync(join(outDir, "node-release-body.md"), issue.body);
  }
  process.exitCode = result.exitCode;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
