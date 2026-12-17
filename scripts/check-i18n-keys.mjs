#!/usr/bin/env node
// #9088 (del af #9073): en forkert tekstnoegle skal fejle i CI, ikke i spillet.
//
// HVORFOR et script og ikke i18nexts CustomTypeOptions: maalt 17/12 paa
// kladde-PR #9486. Typede ressourcer for de 59 engelske namespaces (~12.000
// noegler) gjorde `npm run typecheck` ~4x langsommere (4 s -> 17 s) og
// checkJs ~12x (8,5 s -> 105 s), og de daekker kun .ts/.tsx, mens to tredjedele
// af t()-kaldene ligger i .js/.jsx. Dette tjek laeser kildeteksten direkte,
// daekker begge og koerer paa under et sekund uden npm ci.
//
// HVAD tjekket goer:
//   1. Finder hver `const { t } = useTranslation(...)` (ogsaa `t: tAlias`) og
//      noterer namespace(s) + keyPrefix for det navn i filen.
//   2. Finder kald af de navne plus `i18n.t(...)`/`i18next.t(...)` og
//      `<Trans i18nKey="ns:...">`. Et kald med et t-agtigt navn (`t`, `tRider`,
//      ...) og en eksplicit "ns:noegle" tjekkes ogsaa, selvom t kom ind som prop.
//   3. Slaar statiske noegler op i frontend/public/locales/en/<ns>.json.
//      Plural- og context-varianter (`noegle_one`, `noegle_male`) taeller som fundet.
//      Et objekt uden `returnObjects` er en fejl (spilleren ser en rå streng).
//   4. Dynamiske noegler (`t(\`a.${x}\`)`, `t(variabel)`) og kald, hvis
//      namespace ikke kan afgoeres statisk, kan ikke tjekkes. De TAELLES og vises
//      i outputtet, saa de ikke forsvinder stille.
//
// Andre sprog end en daekkes allerede af i18n-check-key-parity/-delta-pending.
//
// SKRALDE-MOENSTER (som i18n-check-leaks): kendte fund staar i
// scripts/check-i18n-keys-baseline.json og maa kun skrumpe. Et NYT fund fejler.
// Et rettet fund er info, og `--update-baseline` fjerner det. `--update-baseline`
// naegter at tilfoeje noget: en regression kan ikke "loeses" ved at koere den.
//
// Brug:
//   node scripts/check-i18n-keys.mjs                    # gate (CI)
//   node scripts/check-i18n-keys.mjs --update-baseline  # saenk baseline
//   node scripts/check-i18n-keys.mjs --list             # vis alle fund + dynamiske kald
//   node scripts/check-i18n-keys.mjs --json             # maskinlaesbart

import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const SRC_DIR = join(ROOT, "frontend", "src");
const EN_DIR = join(ROOT, "frontend", "public", "locales", "en");
const BASELINE_PATH = join(ROOT, "scripts", "check-i18n-keys-baseline.json");
const DEFAULT_NS = "common"; // frontend/src/i18n/index.js: defaultNS

// ---------------------------------------------------------------------------
// Rene funktioner (unit-testede i check-i18n-keys.test.mjs)
// ---------------------------------------------------------------------------

/**
 * Blanker kommentarer, men bevarer strenge, template-literals og linjeskift,
 * saa positioner og linjenumre stadig passer. Regex-literaler genkendes ikke;
 * et `//` inde i en regex kan derfor afkorte en linje (sjaeldent, og giver i
 * vaerste fald et manglende fund, aldrig et falsk).
 * Med { literals: true } blankes ogsaa template-tekst (`${...}` bevares), saa
 * `t("x")` i en template-tekst ikke laeses som et kald (#9486 Codex-review).
 * Almindelige "..."-strenge blankes IKKE: i JSX kan en attribut-streng gaa
 * over flere linjer og en apostrof i tekst ligne en streng, og saa ville rigtige
 * kald blive skjult. En falsk alarm fra en streng er synlig; et skjult kald er ikke.
 */
export function stripComments(src, { literals = false } = {}) {
  const out = src.split("");
  const blank = (j) => { if (literals && src[j] !== "\n") out[j] = " "; };
  let i = 0;
  const n = src.length;
  const templateDepth = []; // brace-dybde ved hver aaben ${ i en template
  let braceDepth = 0;
  const skipString = (quote) => {
    i += 1;
    while (i < n && src[i] !== quote) {
      if (src[i] === "\\") i += 1;
      else if (src[i] === "\n") return; // uafsluttet streng: stop ved linjeskift
      i += 1;
    }
    i += 1;
  };
  const skipTemplate = () => {
    // i staar efter ` eller efter } der lukker ${
    while (i < n) {
      if (src[i] === "\\") { blank(i); blank(i + 1); i += 2; continue; }
      if (src[i] === "`") { i += 1; return; }
      if (src[i] === "$" && src[i + 1] === "{") {
        i += 2;
        templateDepth.push(braceDepth);
        braceDepth += 1;
        return;
      }
      blank(i);
      i += 1;
    }
  };
  while (i < n) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") {
      while (i < n && src[i] !== "\n") { out[i] = " "; i += 1; }
    } else if (c === "/" && src[i + 1] === "*") {
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) {
        if (src[i] !== "\n") out[i] = " ";
        i += 1;
      }
      if (i < n) { out[i] = " "; out[i + 1] = " "; i += 2; }
    } else if (c === '"' || c === "'") {
      skipString(c);
    } else if (c === "`") {
      i += 1;
      skipTemplate();
    } else if (c === "{") {
      braceDepth += 1; i += 1;
    } else if (c === "}") {
      braceDepth -= 1; i += 1;
      if (templateDepth.length && braceDepth === templateDepth[templateDepth.length - 1]) {
        templateDepth.pop();
        skipTemplate();
      }
    } else {
      i += 1;
    }
  }
  return out.join("");
}

/** Index lige efter den `)` der lukker den `(` som staar paa `openIdx`. */
export function findCallEnd(src, openIdx) {
  let depth = 0;
  let i = openIdx;
  while (i < src.length) {
    const c = src[i];
    if (c === '"' || c === "'" || c === "`") {
      const q = c;
      i += 1;
      while (i < src.length && src[i] !== q) {
        if (src[i] === "\\") i += 1;
        i += 1;
      }
    } else if (c === "(" || c === "[" || c === "{") depth += 1;
    else if (c === ")" || c === "]" || c === "}") {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
    i += 1;
  }
  return src.length;
}

/**
 * Laeser foerste argument i et kald. `rest` er teksten lige efter `(`.
 * Returnerer { kind: "static", key } | { kind: "dynamic", text }.
 */
export function readFirstArg(rest) {
  const m = /^\s*(["'])((?:\\.|(?!\1)[^\\\n])*)\1\s*([,)])/.exec(rest);
  if (m) return { kind: "static", key: m[2] };
  const tpl = /^\s*`([^`]*)`\s*([,)])/.exec(rest);
  if (tpl && !tpl[1].includes("${")) return { kind: "static", key: tpl[1] };
  const text = rest.trimStart().slice(0, 60).split(/[\n]/)[0];
  return { kind: "dynamic", text };
}

/**
 * Laeser argumenterne til useTranslation(...). `args` er teksten mellem
 * parenteserne. Returnerer { namespaces: string[] | null, keyPrefix, prefixUnknown }.
 * namespaces === null betyder: kan ikke afgoeres statisk.
 */
export function parseUseTranslationArgs(args) {
  const trimmed = args.trim();
  let namespaces = null;
  if (trimmed === "") namespaces = [DEFAULT_NS];
  else {
    const single = /^(["'])([\w-]+)\1/.exec(trimmed);
    const arr = /^\[([^\]]*)\]/.exec(trimmed);
    if (single) namespaces = [single[2]];
    else if (arr) {
      const items = arr[1].split(",").map((s) => s.trim()).filter(Boolean);
      const lits = items.map((s) => /^(["'])([\w-]+)\1$/.exec(s)?.[2]);
      if (lits.length && lits.every(Boolean)) namespaces = lits;
    }
  }
  let keyPrefix = null;
  let prefixUnknown = false;
  if (/\bkeyPrefix\b/.test(trimmed)) {
    const kp = /\bkeyPrefix\s*:\s*(["'])([^"'\n]+)\1/.exec(trimmed);
    if (kp) keyPrefix = kp[2];
    else prefixUnknown = true;
  }
  return { namespaces, keyPrefix, prefixUnknown };
}

/**
 * Slaar en noegle op i et namespace-objekt.
 * Returnerer "string" | "object" | "missing".
 */
export function lookupKey(nsObj, key) {
  if (!nsObj || typeof nsObj !== "object") return "missing";
  const parts = key.split(".");
  let node = nsObj;
  for (let p = 0; p < parts.length; p += 1) {
    const seg = parts[p];
    const last = p === parts.length - 1;
    if (node && typeof node === "object" && Object.hasOwn(node, seg)) {
      node = node[seg];
      continue;
    }
    // plural/context: noegle_one, noegle_other, noegle_male ...
    if (last && node && typeof node === "object") {
      const pref = `${seg}_`;
      if (Object.keys(node).some((k) => k.startsWith(pref) && typeof node[k] === "string")) return "string";
    }
    return "missing";
  }
  if (typeof node === "string") return "string";
  if (node && typeof node === "object") return "object";
  return "missing";
}

const T_LIKE = /^t(?:[A-Z0-9_]\w*)?$/; // t, tRider, tR5 ... ikke `trim`, `toFixed`

/**
 * Analyserer een kildefil. `resources` er Map<ns, objekt> for en.
 * Returnerer { findings: [...], dynamic: [...], unresolved: [...], checked }.
 */
export function analyzeSource(rawSrc, resources) {
  const src = stripComments(rawSrc);
  // Samme positioner som src, men template-tekst er blanket: et `t("x")` i en
  // template-tekst er et eksempel, ikke et kald.
  const code = stripComments(rawSrc, { literals: true });
  const lineOf = (idx) => src.slice(0, idx).split("\n").length;
  const bindings = new Map(); // navn -> [{ namespaces, keyPrefix, prefixUnknown }]
  const bindRe = /\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*useTranslation\s*\(/g;
  // Hver binding husker sin position (at), saa to komponenter i samme fil med
  // hvert sit namespace ikke blandes sammen (#9486-kontrol).
  const bind = (name, parsed, at) => {
    if (!bindings.has(name)) bindings.set(name, []);
    bindings.get(name).push({ ...parsed, at });
  };
  for (const m of code.matchAll(bindRe)) {
    const open = m.index + m[0].length - 1;
    const args = src.slice(open + 1, findCallEnd(src, open) - 1);
    const parsed = parseUseTranslationArgs(args);
    for (const part of m[1].split(",")) {
      const pm = /^\s*t\s*(?::\s*([A-Za-z_$][\w$]*))?\s*$/.exec(part);
      if (!pm) continue;
      bind(pm[1] ?? "t", parsed, m.index);
    }
  }
  const argsAt = (m) => {
    const open = m.index + m[0].length - 1;
    return parseUseTranslationArgs(src.slice(open + 1, findCallEnd(src, open) - 1));
  };
  // `const [t] = useTranslation(...)` / `const [t, i18n] = ...`
  for (const m of code.matchAll(/\b(?:const|let|var)\s*\[\s*([A-Za-z_$][\w$]*)[^\]]*\]\s*=\s*useTranslation\s*\(/g)) {
    bind(m[1], argsAt(m), m.index);
  }
  // `const tX = useTranslation("ns").t` og `const tr = useTranslation("ns")` (kaldt som tr.t(...))
  for (const m of code.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*useTranslation\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const end = findCallEnd(src, open);
    const parsed = argsAt(m);
    if (/^\s*\.\s*t\b/.test(src.slice(end))) bind(m[1], parsed, m.index);
    else bind(`${m[1]}.t`, parsed, m.index);
  }
  // Alias: `const t = translate as unknown as Translate;` arver translates binding.
  for (const m of code.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*(?:as\b[^;\n]*)?[;\n]/g)) {
    if (m[1] !== m[2] && bindings.has(m[2])) for (const b of [...bindings.get(m[2])]) bind(m[1], b, m.index);
  }
  // Samme navn bundet ANDRE steder i filen (en egen t-wrapper som
  // `const { t } = useIdeaText()`) betyder, at
  // et kald ikke kan knyttes sikkert til useTranslation-namespacet. Saa er
  // navnet uafklaret: hellere et kald, der taelles som utjekket, end et falsk fund.
  const markAmbiguous = (name) => {
    if (bindings.has(name)) bindings.get(name).push({ namespaces: null, keyPrefix: null, prefixUnknown: true, at: -1 });
  };
  for (const m of code.matchAll(/\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*(?!useTranslation\b)([A-Za-z_$][\w$.]*)/g)) {
    for (const part of m[1].split(",")) {
      const pm = /^\s*t\s*(?::\s*([A-Za-z_$][\w$]*))?\s*$/.exec(part);
      if (pm) markAmbiguous(pm[1] ?? "t");
    }
  }
  // NB: t som funktionsparameter (`function Row({ t })`) markeres IKKE: i
  // praksis faar underkomponenter filens egen t videre, og at regne dem for
  // uafklarede kostede ~2.900 tjekkede kald for nul fund (maalt 17/12).

  const findings = [];
  const dynamic = [];
  const unresolved = [];
  let checked = 0;

  const check = (key, namespaces, callText, idx, prefix) => {
    const line = lineOf(idx);
    const colon = key.indexOf(":");
    let nsList = namespaces;
    let bare = key;
    if (colon >= 0) {
      const ns = key.slice(0, colon);
      bare = key.slice(colon + 1);
      if (!resources.has(ns)) {
        findings.push({ ns, key: bare, line, reason: "unknown-namespace" });
        checked += 1;
        return;
      }
      nsList = [ns];
    } else if (prefix) {
      bare = `${prefix}.${key}`;
    }
    if (!nsList) {
      unresolved.push({ key, line });
      return;
    }
    checked += 1;
    const unknownNs = nsList.find((ns) => !resources.has(ns));
    if (unknownNs) {
      findings.push({ ns: unknownNs, key: bare, line, reason: "unknown-namespace" });
      return;
    }
    const wantsObjects = /\breturnObjects\b/.test(callText);
    let sawObject = false;
    for (const ns of nsList) {
      const r = lookupKey(resources.get(ns), bare);
      if (r === "string") return;
      if (r === "object") {
        if (wantsObjects) return;
        sawObject = true;
      }
    }
    // returnObjects:true paa en streng er ok (i18next returnerer strengen).
    const afterFirst = /^[^,]*,([\s\S]*)$/.exec(callText)?.[1] ?? "";
    const hasDefault = /^\s*(["'`])/.test(afterFirst) || /\bdefaultValue\b/.test(callText);
    findings.push({
      ns: nsList.join("|"),
      key: bare,
      line,
      reason: sawObject ? "object-without-returnObjects" : hasDefault ? "missing-with-default" : "missing",
    });
  };

  // Kald: et identifier efterfulgt af "(", ikke en metode (foregaaende "."),
  // undtagen i18n.t / i18next.t.
  const callRe = /(?<![\w$.])([A-Za-z_$][\w$]*\.t|[A-Za-z_$][\w$]*)\s*\(/g;
  // `{ ns: "races" }` i selve kaldet vinder over hookens namespace (i18next).
  // Returnerer ns-navnet, null hvis ns er dynamisk, undefined hvis intet ns.
  const nsOption = (open, end) => {
    const callCode = code.slice(open + 1, end - 1);
    const comma = callCode.indexOf(",");
    if (comma < 0) return undefined;
    const opts = callCode.slice(comma);
    const hit = /[{,]\s*ns\s*(:|[,}])/.exec(opts);
    if (!hit) return undefined;
    if (hit[1] !== ":") return null; // `{ ns }` shorthand
    const valStart = open + 1 + comma + hit.index + hit[0].length;
    const lit = /^\s*(["'])([\w-]+)\1/.exec(src.slice(valStart, end));
    return lit ? lit[2] : null;
  };
  for (const m of code.matchAll(callRe)) {
    const name = m[1];
    const before = code[m.index - 1];
    if (before === "." ) continue;
    const isI18nT = name === "i18n.t" || name === "i18next.t";
    const bound = bindings.get(name);
    const isMemberT = name.endsWith(".t");
    if (!isI18nT && !bound && !isMemberT && !T_LIKE.test(name)) continue;
    // `function t(`, `const t = (` osv. er definitioner, ikke kald
    const head = code.slice(Math.max(0, m.index - 12), m.index);
    if (/\bfunction\s*$/.test(head)) continue;
    const open = m.index + m[0].length - 1;
    const end = findCallEnd(src, open);
    const callText = src.slice(open + 1, end - 1);
    const arg = readFirstArg(src.slice(open + 1));
    if (arg.kind === "dynamic") {
      // Kun kald af kendte t-funktioner taeller som dynamiske noegler.
      if (isI18nT || bound || isMemberT) dynamic.push({ name, line: lineOf(m.index), text: arg.text });
      continue;
    }
    if (!arg.key) continue;
    const ov = arg.key.includes(":") ? undefined : nsOption(open, end);
    if (ov === null && (isI18nT || bound)) {
      unresolved.push({ key: arg.key, line: lineOf(m.index) });
      continue;
    }
    const nsFor = (list) => (ov === undefined ? list : [ov]);
    if (isI18nT) {
      check(arg.key, nsFor([DEFAULT_NS]), callText, m.index, null);
    } else if (bound) {
      if (bound.some((b) => b.namespaces === null || b.prefixUnknown)) {
        if (arg.key.includes(":")) check(arg.key, null, callText, m.index, null);
        else unresolved.push({ key: arg.key, line: lineOf(m.index) });
        continue;
      }
      // Flere forskellige bindinger af samme navn (to komponenter i een fil):
      // brug den naermeste binding foer kaldet. Kald foer enhver binding (en
      // hjaelper, der faar t som prop) bruger filens foerste binding, som
      // en t-parameter ogsaa goer, naar der kun er een binding.
      let use = bound;
      if (new Set(bound.map((b) => JSON.stringify([b.namespaces, b.keyPrefix]))).size > 1) {
        const prior = bound.filter((b) => b.at < m.index);
        const pool = prior.length ? prior : bound;
        use = [pool.reduce((a, b) => (prior.length ? b.at > a.at : b.at < a.at) ? b : a)];
      }
      // react-i18next (nsMode "default") slaar kun op i det FOERSTE namespace
      // fra useTranslation([...]); resten loades bare. Ingen fallbackNS i appen.
      check(arg.key, nsFor([use[0].namespaces[0]]), callText, m.index, use[0].keyPrefix);
    } else if (/^[A-Za-z][\w-]*:[\w.$-]+$/.test(arg.key)) {
      // t-agtigt navn uden binding i filen (fx t som prop): kun eksplicit "ns:noegle".
      check(arg.key, null, callText, m.index, null);
    } else if (/^[\w-]+(?:\.[\w-]+)+$|^[a-z][\w]*$/.test(arg.key)) {
      // Ligner en noegle, men t'ens namespace kan ikke ses (t som prop, obj.t):
      // taelles som uafklaret i stedet for at forsvinde stille (#9486-kontrol).
      unresolved.push({ key: arg.key, line: lineOf(m.index) });
    }
  }

  // <Trans i18nKey="ns:noegle" />: kun eksplicit namespace kan tjekkes.
  for (const m of src.matchAll(/\bi18nKey\s*=\s*(?:\{\s*)?(["'])([^"'\n]+)\1/g)) {
    if (m[2].includes(":")) check(m[2], null, "", m.index, null);
    else unresolved.push({ key: m[2], line: lineOf(m.index) });
  }
  for (const m of src.matchAll(/\bi18nKey\s*=\s*\{\s*(?!["'])/g)) {
    dynamic.push({ name: "Trans", line: lineOf(m.index), text: src.slice(m.index, m.index + 60).split("\n")[0] });
  }

  return { findings, dynamic, unresolved, checked };
}

/** Fund -> baseline-noegle uden linjenummer (linjer flytter sig; noeglen ikke). */
export function findingId(file, f) {
  return `${file}::${f.ns}:${f.key}::${f.reason}`;
}

/** Taeller fund pr. id. */
export function countFindings(entries) {
  const out = {};
  for (const { file, finding } of entries) {
    const id = findingId(file, finding);
    out[id] = (out[id] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * Sammenligner nuvaerende fund med baseline.
 * Returnerer { added: [id...], stale: [id...] }.
 */
export function compareBaseline(current, baseline) {
  const added = [];
  const stale = [];
  for (const [id, count] of Object.entries(current)) {
    if (count > (baseline[id] ?? 0)) added.push(id);
  }
  for (const [id, count] of Object.entries(baseline)) {
    if ((current[id] ?? 0) < count) stale.push(id);
  }
  return { added, stale };
}

// ---------------------------------------------------------------------------
// I/O
// ---------------------------------------------------------------------------

function loadResources(dir = EN_DIR) {
  const map = new Map();
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    map.set(f.slice(0, -5), JSON.parse(readFileSync(join(dir, f), "utf8")));
  }
  return map;
}

function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith(".") || entry.name === "node_modules") return [];
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    if (!/\.(?:[jt]sx?|mjs)$/.test(entry.name)) return [];
    if (/\.d\.ts$/.test(entry.name)) return [];
    if (/\.(?:test|spec|stories)\./.test(entry.name)) return [];
    return [full];
  });
}

const toPosix = (p) => p.split(sep).join("/");

export function scan({ srcDir = SRC_DIR, enDir = EN_DIR } = {}) {
  const resources = loadResources(enDir);
  const entries = [];
  const dynamic = [];
  const unresolved = [];
  let checked = 0;
  const files = sourceFiles(srcDir);
  for (const full of files) {
    const file = toPosix(relative(ROOT, full));
    const res = analyzeSource(readFileSync(full, "utf8"), resources);
    checked += res.checked;
    for (const finding of res.findings) entries.push({ file, finding });
    for (const d of res.dynamic) dynamic.push({ file, ...d });
    for (const u of res.unresolved) unresolved.push({ file, ...u });
  }
  return { files: files.length, checked, entries, dynamic, unresolved };
}

function readBaseline() {
  if (!existsSync(BASELINE_PATH)) return null;
  const data = JSON.parse(readFileSync(BASELINE_PATH, "utf8"));
  if (!data || typeof data.findings !== "object") throw new Error("Ugyldig baseline: mangler findings");
  return data;
}

function writeBaseline(findings, stats) {
  const data = {
    _comment: "#9088: kendte forkerte t()-noegler. Maa kun skrumpe. Saenk med: node scripts/check-i18n-keys.mjs --update-baseline",
    stats,
    findings,
  };
  writeFileSync(BASELINE_PATH, `${JSON.stringify(data, null, 2)}\n`);
}

function topFiles(list, n = 10) {
  const counts = new Map();
  for (const x of list) counts.set(x.file, (counts.get(x.file) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
}

export function main(argv = process.argv.slice(2), log = console.log) {
  const allowed = new Set(["--update-baseline", "--list", "--json"]);
  const bad = argv.filter((a) => !allowed.has(a));
  if (bad.length) {
    log(`Ukendt argument: ${bad.join(" ")}\nBrug: node scripts/check-i18n-keys.mjs [--update-baseline] [--list] [--json]`);
    return 2;
  }
  const update = argv.includes("--update-baseline");
  const t0 = performance.now();
  const result = scan();
  const current = countFindings(result.entries);
  const stats = {
    files: result.files,
    staticChecked: result.checked,
    dynamic: result.dynamic.length,
    unresolved: result.unresolved.length,
  };
  const ms = Math.round(performance.now() - t0);

  if (argv.includes("--json")) {
    log(JSON.stringify({ stats, findings: result.entries, dynamic: result.dynamic, unresolved: result.unresolved }, null, 2));
    return 0;
  }

  const baseline = readBaseline();
  if (!baseline) {
    if (!update) {
      log("Ingen baseline. Opret den med: node scripts/check-i18n-keys.mjs --update-baseline");
      return 1;
    }
    writeBaseline(current, stats);
    log(`Baseline oprettet: ${result.entries.length} fund.`);
    return 0;
  }

  const { added, stale } = compareBaseline(current, baseline.findings);
  log(`[i18n-keys] ${stats.files} filer, ${stats.staticChecked} statiske noegler tjekket mod en (${ms} ms).`);
  log(`[i18n-keys] Kan ikke tjekkes statisk: ${stats.dynamic} dynamiske noegler + ${stats.unresolved} kald uden kendt namespace (baseline: ${baseline.stats?.dynamic ?? "?"} + ${baseline.stats?.unresolved ?? "?"}).`);
  for (const [file, c] of topFiles(result.dynamic, 5)) log(`    dynamisk ${String(c).padStart(4)}  ${file}`);
  log(`[i18n-keys] Kendte fund i baseline: ${Object.values(baseline.findings).reduce((a, b) => a + b, 0)}; nu: ${result.entries.length}.`);

  if (argv.includes("--list")) {
    for (const { file, finding } of result.entries) log(`  FUND ${file}:${finding.line} ${finding.ns}:${finding.key} (${finding.reason})`);
    for (const d of result.dynamic) log(`  DYNAMISK ${d.file}:${d.line} ${d.name}(${d.text}`);
    for (const u of result.unresolved) log(`  UAFKLARET ${u.file}:${u.line} "${u.key}"`);
  }

  if (added.length) {
    log(`\n✗ ${added.length} NYE forkerte i18n-noegler (findes ikke i frontend/public/locales/en):`);
    for (const id of added) {
      const [file, nsKey, reason] = id.split("::");
      const hit = result.entries.find((e) => e.file === file && `${e.finding.ns}:${e.finding.key}` === nsKey);
      log(`  ${file}:${hit?.finding.line ?? "?"}  ${nsKey}  (${reason})`);
    }
    log("\nRet noeglen, eller tilfoej teksten i en/<ns>.json (og oversaet). Baseline kan IKKE udvides med --update-baseline.");
    if (update) log("--update-baseline naegter at skrive, saa laenge der er nye fund.");
    return 1;
  }

  if (stale.length) {
    if (update) {
      writeBaseline(current, stats);
      log(`✓ Baseline saenket: ${stale.length} rettede fund fjernet.`);
      return 0;
    }
    log(`ℹ ${stale.length} fund i baseline er rettet. Saenk baseline med: node scripts/check-i18n-keys.mjs --update-baseline`);
  } else if (update) {
    writeBaseline(current, stats);
  }
  log("✓ i18n-keys OK: ingen nye forkerte noegler.");
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
