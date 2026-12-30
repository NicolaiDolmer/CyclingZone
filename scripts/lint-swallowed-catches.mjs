#!/usr/bin/env node
// scripts/lint-swallowed-catches.mjs
// ============================================================
// Forward-guard mod NYE svaltede catch-blokke i backend-runtime (#2395 del 2).
//
// WHY (owner-beslutning, #2395 / #2389-hærdningen):
//   En `catch`-blok der HVERKEN captureException'er, rethrow'er, eller er
//   eksplicit markeret som bevidst best-effort, skjuler fejl for Sentry. Under
//   Sentry-hærdningen 12/7 fandt catch-audittet ~20 sådanne sites — flere skjulte
//   ægte fejl (tavst deaktiveret betalt feature, fail-forkert-retning). Dette er
//   den strukturelle forebyggelse: hver svaltet catch skal træffe et BEVIDST valg.
//
// SCOPE (#2897): backend/lib/**/*.js + backend/routes/**/*.js + backend/cron.js.
//   `backend/routes/api.js` — hele HTTP-fladen, ~12.500 linjer — lå UDEN FOR scope
//   indtil 26/7: 198 catch-blokke mod kun 44 captureException-kald. Guarden virkede,
//   den kiggede bare det forkerte sted.
//
// REGEL:
//   Enhver `catch`-blok i scopet skal enten
//     (a) captureException'e / sentryCapture'e fejlen, ELLER
//     (b) rethrow'e (throw), ELLER
//     (c) bære en eksplicit markør-kommentar: `// best-effort` (eller `swallow-ok`)
//         der forklarer HVORFOR fejlen bevidst sluges (fx "notificationService
//         capturer internt", "aggregeret i cron.js", "fire-and-forget UI-notif").
//   Alt andet flages.
//
// HEURISTIK (ikke en fuld JS-parser — samme trade-off som de andre lint-*.mjs):
//   Strenge + kommentarer blankes til whitespace før brace-matching, så et
//   `catch`/`throw` inde i en streng eller kommentar ikke tæller. Markør-kommentaren
//   søges i den RÅ kildetekst inden for catch-blokkens span. Regex-literaler med
//   ubalancerede tuborg-parenteser i en catch-krop er teoretisk en fejlkilde, men
//   findes ikke i praksis i denne kodebase; markøren er escape-hatch hvis det sker.
//
// #10056: route-svar med mulig status 500 har desuden en separat regel uden
// baseline, også i .ts. En begrundet undtagelse skrives som route-500-ok lige
// før svaret. Dynamiske statusser og overdragelse af res til en svarhjælper
// regnes som mulig 500, medmindre koden matcher en kendt rapporteringskontrakt.
//
// Usage:
//   node scripts/lint-swallowed-catches.mjs            # scanner backend/lib + routes + cron.js
//   node scripts/lint-swallowed-catches.mjs --warn     # rapport-only (exit 0)
//   npm run lint:catches                               # samme som default (fail-hard)
//
// Exit codes:
//   0 — ingen usvaltede catch-blokke (eller --warn)
//   1 — mindst én svaltet catch uden capture/rethrow/markør
//
// Refs #2395 #2389.

import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { blankStringsAndComments, lineAt } from "./lib/js-source-scan.mjs";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

// ── Fil-udvælgelse ───────────────────────────────────────────────────────────
export function collectFiles(root = ROOT) {
  const files = [];
  const walk = (dir, routes = false) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) { walk(full, routes); continue; }
      if (!/\.(?:js|ts)$/.test(entry) || /\.test\.(?:js|ts)$/.test(entry)) continue;
      if (entry.endsWith(".ts") && !routes) continue; // TS er kun omfattet af route-500-reglen.
      files.push(full);
    }
  };
  walk(join(root, "backend", "lib"));
  walk(join(root, "backend", "routes"), true); // #2897 — hele HTTP-fladen
  const cron = join(root, "backend", "cron.js");
  if (existsSync(cron)) files.push(cron);
  return files;
}

// blankStringsAndComments + lineAt bor i scripts/lib/js-source-scan.mjs (delt med
// lint-silent-mutations.mjs og lint-dropped-supabase-error.mjs, #2897).

const MARKER_RE = /best[-\s]?effort|swallow-ok|catch-ok/i;
const REPORTER = "(?:captureApiRouteError|captureException|sentryCapture|captureExceptionFn|reportError)";
const HANDLED_RE = /\b(?:captureApiRouteError|captureException|sentryCapture|captureExceptionFn|throw)\b/;

// ── Find catch-blokke via brace-matching på den blankede kilde ────────────────
function closingDelimiter(src, start, opening, closing) {
  let depth = 1;
  for (let i = start + 1; i < src.length; i++) {
    if (src[i] === opening) depth++;
    if (src[i] === closing && --depth === 0) return i;
  }
  return -1;
}

function* catchBlocks(src) {
  const catchRe = /\bcatch\b\s*/g;
  let m;
  while ((m = catchRe.exec(src)) !== null) {
    const start = m.index;
    const promise = /\.\s*$/.test(src.slice(Math.max(start - 12, 0), start));

    let body = catchRe.lastIndex;
    let binding = "";
    if (src[body] === "(") {
      const end = closingDelimiter(src, body, "(", ")");
      if (end === -1) continue;
      if (promise) {
        const callback = /^\s*(?:async\s+)?(?:\(\s*(?:(\w+)(?:\s*:[^)]*)?)?\s*\)|(\w+))\s*=>\s*/.exec(src.slice(body + 1, end));
        if (!callback) continue;
        binding = callback[1] ?? callback[2] ?? "";
        body += callback[0].length + 1;
        if (src[body] !== "{") {
          yield { start, body, end, binding };
          continue;
        }
      } else {
        binding = /^\s*([\w$]+)/.exec(src.slice(body + 1, end))?.[1] ?? "";
        body = end + 1;
        while (/\s/.test(src[body] ?? "")) body++;
      }
    }
    if (src[body] !== "{") continue;
    const end = closingDelimiter(src, body, "{", "}");
    if (end !== -1) yield { start, body: body + 1, end, binding };
  }
}

export function findSwallowedCatches(rawSrc) {
  const src = blankStringsAndComments(rawSrc);
  const findings = [];
  for (const match of src.matchAll(/\bcatch\b[^\n;{]*(?:\s*\n\s*)?\{/g)) {
    const body = match.index + match[0].length - 1;
    const end = closingDelimiter(src, body, "{", "}");
    const bodyBlanked = src.slice(body, end === -1 ? undefined : end);
    const bodyRaw = rawSrc.slice(match.index, end === -1 ? undefined : end);

    const handled = HANDLED_RE.test(bodyBlanked); // capture/throw i ægte kode
    const marked = MARKER_RE.test(bodyRaw);       // eksplicit markør-kommentar
    if (!handled && !marked) {
      findings.push({ line: lineAt(rawSrc, match.index) });
    }
  }
  return findings;
}

// Presence is insufficient: a reporter in a sibling branch, nested callback
// or inner catch cannot cover a later response in the outer catch.
function bracesBetween(source) {
  let depth = 0;
  for (const brace of source.matchAll(/[{}]/g)) {
    depth += brace[0] === "{" ? 1 : -1;
    if (depth < 0) return false;
  }
  return true;
}

const REPLY = /\b(?:res|response|reply)\s*\.\s*(?:(?:status|sendStatus|writeHead|code)\s*\(|statusCode\s*=(?!=))|\b([\w$]+)\s*\((?:[^;{}()\n]*?,\s*|\s*\{\s*)?\s*(?:res|response|reply)\s*(?=[,)}])/g;
const RESPONSE_EXEMPTION = /^\s*\/\/\s*route-500-ok:\s*\S/;

export function findUnreportedRoute500s(rawSrc) {
  const src = blankStringsAndComments(rawSrc);
  const findings = [];
  const catches = [...catchBlocks(src)];
  for (const [index, { body, end, binding }] of catches.entries()) {
    const nested = catches.slice(index + 1).filter((entry) => entry.start < end);
    let code = src.slice(body, end);
    for (const inner of nested.reverse()) {
      const from = inner.start - body;
      const to = inner.end - body + 1;
      code = code.slice(0, from) + code.slice(from, to).replace(/[^\r\n]/g, " ") + code.slice(to);
    }

    for (const response of code.matchAll(REPLY)) {
      const offset = response.index;
      const preceding = code.slice(0, offset);
      const arg = offset + response[0].length;
      const status = response[0].endsWith("(")
        ? code.slice(arg, closingDelimiter(code, arg - 1, "(", ")")).split(",")[0].trim()
        : code.slice(arg).match(/^\s*([^,);\r\n]+)/)?.[1]?.trim() ?? "";
      if (!response[1] && /^\d{3}(?:\s+as\s+const)?$/.test(status) && !status.startsWith("500")) continue;
      // A choice between two literal client statuses, `x ? 400 : 409`, can never be a 500.
      const choice = status.match(/^[^?:]+\?\s*(\d{3})\s*:\s*(\d{3})$/);
      if (!response[1] && choice && Number(choice[1]) < 500 && Number(choice[2]) < 500) continue;

      const lineStart = rawSrc.lastIndexOf("\n", body + offset - 1);
      const previousLine = rawSrc.slice(rawSrc.lastIndexOf("\n", lineStart - 1) + 1, lineStart);
      if (RESPONSE_EXEMPTION.test(previousLine)) continue;

      if (binding) {
        const parameter = binding.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
        const reporter = new RegExp(`\\b${REPORTER}\\s*(?:\\?\\.)?\\s*\\(\\s*${parameter}\\s*(?=[,)])`, "g");
        const handled = [...preceding.matchAll(reporter)].some((call) => {
          if (!bracesBetween(preceding.slice(call.index))) return false;
          const prefix = preceding.slice(0, call.index).match(/[^;{}]*$/)[0].trim();
          if (prefix === "" || prefix === "await") return true;
          // A status-gated report covers that exact status expression. The
          // team profile predicate covers the mutually exclusive upstream report.
          const guard = prefix.replace(/\s/g, "");
          return /^\w+$/.test(status) && (
            guard === `if(${status}===500)` ||
            guard === `if(${status}===500&&!wasTeamProfileErrorReported(${binding}))`
          );
        });
        if (handled) continue;

        const tactics = new RegExp(`\\bconst\\s+(\\w+)\\s*=\\s*tacticsSaveFailure7864\\(\\s*${parameter}\\s*,\\s*captureException\\s*\\)`, "g");
        if ([...preceding.matchAll(tactics)].some((call) =>
          status === `${call[1]}.status` && bracesBetween(preceding.slice(call.index))
        )) continue;
      }
      findings.push({ line: lineAt(rawSrc, body + offset) });
    }
  }
  return findings;
}

// ── Baseline (ratchet) ─────────────────────────────────────────────────────────
// Antal ACCEPTEREDE svaltede catch-blokke pr. fil på det tidspunkt guarden blev
// indført (#2395, målt 12/7 EFTER audit-oprydningen). Guarden er en RATCHET: en fil
// må aldrig OVERSTIGE sit baseline-tal → net-nye svaltede catches fejler CI. Tallet
// kan kun gå NED: fjerner/markerer/capturer du en catch, så sænk baseline tilsvarende
// (guarden minder om det). Nye filer har implicit baseline 0 → enhver svaltet catch
// i en ny fil fejler, medmindre den capt+er/rethrow'er/markeres '// best-effort'.
//
// Formålet er IKKE at legitimere de 47 eksisterende (mange er ægte best-effort med
// forklarende kommentar der bare mangler markør-token) — det er at forhindre at
// bunken VOKSER. Whittle den ned over tid ved at markere/capture pr. site.
const BASELINE = {
  "backend/routes/api.js": 37,
  "backend/lib/seasonTransition.js": 3,
  "backend/lib/responseCache.js": 4,
  "backend/cron.js": 3,
  "backend/lib/raceRunner.js": 3,
  "backend/lib/discordDmDelivery.js": 3,
  "backend/lib/auctionFinalization.js": 3,
  "backend/lib/stageScheduler.js": 2,
  "backend/lib/riderProgressionEngine.js": 2,
  "backend/lib/dailyTrainingEngine.js": 2,
  "backend/lib/transferExecution.js": 1,
  "backend/lib/trainingSweep.js": 1,
  "backend/lib/starterSquadHealSweep.js": 1,
  "backend/lib/starterSquadAllocator.js": 1,
  "backend/lib/sentry.js": 1,
  "backend/lib/raceEntryGenerator.js": 0,
  "backend/lib/raceEntryCleanup.js": 1,
  "backend/lib/featureStage.js": 1,
  "backend/lib/discordRoleSync.js": 1,
  "backend/lib/discordNotifier.js": 1,
  "backend/lib/discordBotTokenCheck.js": 1,
  "backend/lib/boardUtils.js": 1,
  "backend/lib/attributionDashboard.js": 1,
  "backend/lib/aluntaWebhook.js": 1,
  "backend/lib/aiTeamTrimHealSweep.js": 0,
  "backend/lib/academyHealSweep.ts": 1,
  // #7982 (14/11): den uafhaengige dommers proeve-harness (kun proever, aldrig
  // prod-kode). Udgave 2 koerer et tryk uden afbrydelsen og sluger med vilje dets
  // fejl for at notere spoergsmaalene. Filen er dommerens og maa ikke rettes
  // (git-blob kontrolleres), derfor baseline her i stedet for en markoer.
  "backend/lib/trainNowSameResult7982.harness.js": 1,
};

// ── Main ──────────────────────────────────────────────────────────────────────
function isMain() {
  if (!import.meta || !import.meta.url) return false;
  try {
    return resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1] ?? "");
  } catch {
    return false;
  }
}

function main() {
const warnOnly = process.argv.includes("--warn");
const files = collectFiles();
const overBaseline = [];   // filer der OVERSTIGER baseline → fejl
const underBaseline = [];  // filer under baseline → info (sænk baseline)
let liveTotal = 0;
const allReport = [];
const route500Report = [];
for (const file of files) {
  const rawSrc = readFileSync(file, "utf8");
  const rel = file.slice(ROOT.length + 1).replace(/\\/g, "/");
  if (rel.startsWith("backend/routes/")) {
    for (const { line } of findUnreportedRoute500s(rawSrc)) route500Report.push(`  ${rel}:${line}`);
  }
  if (rel.endsWith(".ts")) continue;
  const findings = findSwallowedCatches(rawSrc);
  const base = BASELINE[rel] ?? 0;
  liveTotal += findings.length;
  for (const f of findings) allReport.push(`  ${rel}:${f.line}`);
  if (findings.length > base) overBaseline.push({ rel, count: findings.length, base, lines: findings.map((f) => f.line) });
  else if (findings.length < base) underBaseline.push({ rel, count: findings.length, base });
}

if (warnOnly) {
  console.log(`lint:catches (--warn) — ${liveTotal} svaltet catch-blok(ke) i alt:`);
  console.log(allReport.join("\n"));
}

if (route500Report.length) {
  console.error(`✗ lint:catches — ${route500Report.length} mulige 500-svar uden fejlrapportering:`);
  console.error(route500Report.join("\n"));
}
if (warnOnly) process.exit(0);

// Info: filer der er kommet UNDER baseline → mind om at stramme (ikke en fejl).
if (underBaseline.length) {
  console.log("ℹ lint:catches — disse filer er UNDER baseline (sænk tallet i BASELINE):");
  for (const u of underBaseline) console.log(`  ${u.rel}: ${u.count} (baseline ${u.base})`);
}

if (overBaseline.length === 0 && route500Report.length === 0) {
  console.log(`✓ lint:catches — ingen net-nye svaltede catch-blokke (baseline-total ${liveTotal})`);
  process.exit(0);
}
if (overBaseline.length === 0) process.exit(1);

console.error("✗ lint:catches — NET-NYE svaltede catch-blokke over baseline:");
for (const o of overBaseline) {
  console.error(`  ${o.rel}: ${o.count} svaltede (baseline ${o.base}) — linjer: ${o.lines.join(", ")}`);
}
console.error(
  "\nEn ny svaltet catch skal enten: (a) captureException(err, …), (b) throw, eller\n" +
  "(c) bære en '// best-effort'-kommentar der forklarer hvorfor fejlen bevidst sluges.\n" +
  "Reducerede du med vilje en fil? Sænk dens tal i BASELINE i denne fil (#2395)."
);
process.exit(1);
}

if (isMain()) main();
