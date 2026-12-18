#!/usr/bin/env node
// #9088 (del af #9073): en forkert tekstnoegle skal fejle i CI, ikke i spillet.
//
// HVORFOR et script og ikke i18nexts CustomTypeOptions: maalt 17/12 paa
// kladde-PR #9486. Typede ressourcer for de 59 engelske namespaces (~12.000
// noegler) gjorde `npm run typecheck` ~4x langsommere (4 s -> 17 s) og
// checkJs ~12x (8,5 s -> 105 s), og de daekker kun .ts/.tsx, mens to tredjedele
// af t()-kaldene ligger i .js/.jsx. Dette tjek laeser kildeteksten direkte,
// daekker begge og koerer paa 1-2 sekunder uden npm ci.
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
// KENDTE BEGRAENSNINGER (kan give et falsk fund; udvej: skriv "ns:noegle"):
//   - en hjaelper med t som prop i en fil med eet namespace antages at faa filens egen
//     t. Kommer t fra en eksporteret foraelder eller under et andet parameternavn
//     (`Outer({ tt })` -> `<Row t={tt}>`), kan det ikke ses.
//   - `ns` fra en variabel (`t("x", opts)`) eller spread ses ikke.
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

// Efter disse ord kommer en vaerdi, saa "/" starter en regex og "<" et JSX-tag.
const VALUE_AFTER = new Set(["return", "typeof", "case", "do", "else", "in", "of", "instanceof", "new", "void", "delete", "throw", "await", "yield", "default", "extends"]);

/**
 * Laeser kilden een gang med en lille lexer, der kender strenge, templates,
 * regex og JSX (tag, tekst, {udtryk}), og returnerer to masker med uaendret
 * laengde og linjeskift, saa positioner stadig passer:
 *   src:  kommentarer blanket.
 *   code: ogsaa indholdet af strenge, templates (dog ikke ${...}), regex og
 *         JSX-tekst blanket. Det, der er tilbage, er kode med balancerede klammer.
 * balanced=false betyder, at lexeren ikke endte, hvor den begyndte; saa kan kald i
 * filen vaere overset, og tjekket fejler.
 *
 * HVORFOR ikke Babel/TypeScript: jobbet key-coverage koerer uden npm ci, og
 * rodens package.json har ingen parser. Babel er brugt som facit (se #9513).
 */
export function maskSource(raw, { jsx = true } = {}) {
  const src = raw.split("");
  const code = raw.split("");
  const n = raw.length;
  let i = 0;
  let valueNext = true; // staar vi, hvor en vaerdi (ikke en operator) kan komme?
  let balanced = true;
  const stack = []; // "{" | "${" | "template" | "tag" | "text"
  const top = () => stack[stack.length - 1];
  const blank = (arr, a, b) => { for (let j = a; j < b && j < n; j += 1) if (raw[j] !== "\n") arr[j] = " "; };
  const comment = () => {
    const line = raw[i + 1] === "/";
    const at = raw.indexOf(line ? "\n" : "*/", i + 2);
    const end = at < 0 ? n : at + (line ? 0 : 2);
    blank(src, i, end);
    blank(code, i, end);
    i = end;
  };
  const isComment = () => raw[i] === "/" && (raw[i + 1] === "/" || raw[i + 1] === "*");
  // I et JSX-tag gaar en streng til naeste citationstegn; i JS stopper den ved linjeskift.
  const string = (inTag) => {
    const q = raw[i];
    let j = i + 1;
    while (j < n && raw[j] !== q) {
      if (!inTag && raw[j] === "\\") j += 1;
      else if (!inTag && raw[j] === "\n") { balanced = false; break; }
      j += 1;
    }
    blank(code, i + 1, j);
    i = raw[j] === q ? j + 1 : j;
  };
  const regexEnd = () => {
    let inClass = false;
    for (let j = i + 1; j < n && raw[j] !== "\n"; j += 1) {
      if (raw[j] === "\\") j += 1;
      else if (raw[j] === "[") inClass = true;
      else if (raw[j] === "]") inClass = false;
      else if (raw[j] === "/" && !inClass) return j;
    }
    return -1;
  };
  const openTag = () => {
    i += 1;
    while (i < n && /[\w$.:-]/.test(raw[i])) i += 1;
    stack.push("tag");
  };
  const startsTag = () => {
    if (!jsx || !/^<(?:>|[A-Za-z_$])/.test(raw.slice(i, i + 2))) return false;
    const head = raw.slice(i, i + 80);
    if (/^<[\w$]+\s*(?:,|extends\s)/.test(head)) return false; // <T,>() => og <T extends X>()
    const generic = /^<([\w$]+)>\s*\(/.exec(head); // typen <T>(x: T) => T har intet </T>
    return !generic || raw.includes(`</${generic[1]}`, i);
  };

  while (i < n) {
    const c = raw[i];
    const ctx = top();
    if (ctx === "template") {
      if (c === "\\") { blank(code, i, i + 2); i += 2; }
      else if (c === "`") { stack.pop(); i += 1; valueNext = false; }
      else if (c === "$" && raw[i + 1] === "{") { stack.push("${"); i += 2; valueNext = true; }
      else { blank(code, i, i + 1); i += 1; }
    } else if (ctx === "text") {
      if (c === "{") { stack.push("{"); i += 1; valueNext = true; }
      else if (c === "<" && raw[i + 1] === "/") {
        const end = raw.indexOf(">", i);
        i = end < 0 ? n : end + 1;
        stack.pop();
        valueNext = false;
      } else if (c === "<") openTag();
      else { blank(code, i, i + 1); i += 1; }
    } else if (ctx === "tag") {
      if (isComment()) comment();
      else if (c === '"' || c === "'") string(true);
      else if (c === "{") { stack.push("{"); i += 1; valueNext = true; }
      else if (c === "/" && raw[i + 1] === ">") { stack.pop(); i += 2; valueNext = false; }
      else if (c === ">") { stack[stack.length - 1] = "text"; i += 1; }
      else if (c === "<") openTag();
      else i += 1;
    } else if (isComment()) comment();
    else if (/\s/.test(c)) i += 1;
    else if (c === '"' || c === "'") { string(false); valueNext = false; }
    else if (c === "`") { stack.push("template"); i += 1; }
    else if (c === "{") { stack.push("{"); i += 1; valueNext = true; }
    else if (c === "}") {
      if (stack.length) stack.pop(); else balanced = false;
      i += 1;
      valueNext = false;
    } else if (/[\w$]/.test(c)) {
      const start = i;
      while (i < n && /[\w$]/.test(raw[i])) i += 1;
      valueNext = raw[start - 1] !== "." && VALUE_AFTER.has(raw.slice(start, i));
    } else if (c === "/" && valueNext && regexEnd() > 0) {
      const end = regexEnd();
      blank(code, i + 1, end);
      i = end + 1;
      valueNext = false;
    } else if (valueNext && startsTag()) openTag();
    else if ((c === "+" || c === "-") && raw[i + 1] === c) i += 2; // i++ / 2 og ++i: uaendret
    else if (c === "!" && !valueNext && raw[i + 1] !== "=") i += 1; // x! / 2 (TypeScript)
    else { valueNext = c !== ")" && c !== "]"; i += 1; }
  }
  return { src: src.join(""), code: code.join(""), balanced: balanced && stack.length === 0 };
}

const OPEN = { ")": "(", "]": "[", "}": "{" };

/** Alle klammepar i maskeret kode: [{ type, start, end }], end er den lukkende klamme. */
function bracketPairs(code) {
  const pairs = [];
  const stack = [];
  for (let i = 0; i < code.length; i += 1) {
    const c = code[i];
    if (c === "(" || c === "[" || c === "{") stack.push({ type: c, start: i });
    else if (OPEN[c] && stack.length && stack[stack.length - 1].type === OPEN[c]) pairs.push({ ...stack.pop(), end: i });
  }
  for (const p of stack) pairs.push({ ...p, end: code.length });
  return pairs;
}

/** Index lige efter klammen, der lukker den paa "openIdx". "code" er maskeret. */
function findCallEnd(code, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < code.length; i += 1) {
    const c = code[i];
    if (c === "(" || c === "[" || c === "{") depth += 1;
    else if (OPEN[c]) {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return code.length;
}

/**
 * Fuld escaping af et navn, der indsaettes i et RegExp (CodeQL
 * js/incomplete-sanitization, #405-#407, Refs #9079). Navnene er i dag altid
 * identifikatorer (evt. med `.t`), men det er kun sikkert, saa laenge ingen
 * kalder med andet: alle metategn og backslash escapes derfor.
 */
export function escapeRegExp(text) {
  return String(text).replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
}

/**
 * Omraader, hvor "name" er en funktionsparameter (`({ t }) => ...`, `function f(t) {}`).
 * Forsigtig: naevnes navnet i parameterlisten, taeller det som parameter.
 */
function paramScopes(code, pairs, name) {
  const scopes = [];
  const id = escapeRegExp(name);
  const mention = new RegExp(String.raw`(?<![\w$.])${id}(?![\w$(])`);
  const body = (start, at) => {
    const from = at + /^\s*/.exec(code.slice(at))[0].length;
    if (code[from] === "{") return scopes.push({ start, end: findCallEnd(code, from) - 1 });
    let depth = 0;
    let i = from;
    for (; i < code.length; i += 1) {
      const c = code[i];
      if (c === "(" || c === "[" || c === "{") depth += 1;
      else if (OPEN[c]) { depth -= 1; if (depth < 0) break; }
      else if (depth === 0 && (c === "," || c === ";")) break;
    }
    return scopes.push({ start, end: i });
  };
  for (const p of pairs) {
    if (p.type !== "(" || !mention.test(code.slice(p.start + 1, p.end))) continue;
    if (/\b(?:if|for|while|switch)\s*$/.test(code.slice(Math.max(0, p.start - 10), p.start))) continue;
    const after = /^\s*(?::[\w$.<>[\]|\s]*?)?(=>|\{)/.exec(code.slice(p.end + 1, p.end + 200));
    if (!after) continue;
    body(p.start, p.end + 1 + after[0].length - (after[1] === "{" ? 1 : 0));
  }
  for (const m of code.matchAll(new RegExp(String.raw`(?<![\w$.])${id}\s*=>`, "g"))) body(m.index, m.index + m[0].length);
  return scopes;
}

/**
 * Omraader for eksporterede saetninger paa topniveau: "export ..." samt erklaeringer,
 * der eksporteres for sig selv ("export { Row }", "export default memo(Row)").
 */
function exportedStatements(code, pairs) {
  let flat = ""; // kun topniveau: indholdet af yderste klammer blankes
  for (const p of [...pairs].sort((a, b) => a.start - b.start)) {
    if (p.start < flat.length) continue;
    flat += code.slice(flat.length, p.start + 1);
    flat += " ".repeat(Math.max(0, p.end - p.start - 1));
  }
  flat += code.slice(flat.length);
  const statements = [];
  for (const m of flat.matchAll(/\b(?:export|const|let|var|function|async|class)\b/g)) {
    // midt i en saetning ("= function", "export const") begynder ikke en ny
    if (/(?:[=(,:?&|<.]|=>|\b(?:export|default|async))\s*$/.test(flat.slice(Math.max(0, m.index - 40), m.index))) continue;
    if (statements.length) statements[statements.length - 1].end = m.index - 1;
    statements.push({ start: m.index, end: code.length });
  }
  const names = new Set();
  for (const m of code.matchAll(/\bexport\s*\{([^}]*)\}/g)) for (const part of m[1].split(",")) names.add(part.trim().split(/\s/)[0]);
  for (const m of code.matchAll(/\bexport\s+default\s+(?:[\w$.]+\s*\(\s*)*([\w$]+)\s*(?:[),;\n]|$)/g)) names.add(m[1]);
  return statements.filter((st) => {
    const head = code.slice(st.start, st.start + 200);
    return /^export\b/.test(head) || names.has(/^(?:const|let|var|(?:async\s+)?function|class)\s+([\w$]+)/.exec(head)?.[1]);
  });
}

const BRACKETS = /\([^()[\]{}]*\)|\[[^()[\]{}]*\]|\{[^()[\]{}]*\}/g;

/** Navnene paa hjaelperen, hvis parameterliste begynder paa "start" (tom = anonym). */
function helperNames(code, start) {
  let head = code.slice(Math.max(0, start - 600), start);
  for (let prev = null; prev !== head;) { prev = head; head = head.replace(BRACKETS, ""); }
  const names = new Set();
  const direct = /([\w$]+)\s*(?:<[^()]*>\s*)?(?:[:=]\s*(?:async\s*)?)?$/.exec(head)?.[1]; // row(, row: (, row = (
  if (direct && !/^(?:return|async|function|default)$/.test(direct)) names.add(direct);
  // const Row = memo(function Inner( : begge navne
  const statement = head.slice(head.lastIndexOf(";") + 1);
  const decls = [...statement.matchAll(/\b(?:const|let|var|function)\s+([\w$]+)/g)];
  for (let i = decls.length - 1; i >= 0; i -= 1) {
    names.add(decls[i][1]);
    if (!/[=(,]\s*(?:async\s*)?$/.test(statement.slice(0, decls[i].index))) break;
  }
  return names;
}

/** Navnet paa JSX-tagget, som "{" paa "at" er en attribut i, ellers null. */
function tagAt(code, at) {
  let depth = 0;
  for (let i = at - 1; i >= 0; i -= 1) {
    const c = code[i];
    if (OPEN[c]) depth += 1;
    else if (c === "(" || c === "[" || c === "{") { if (depth === 0) return null; depth -= 1; }
    else if (depth === 0 && (c === ">" || c === ";")) return null;
    else if (depth === 0 && c === "<") return /^<(?:[\w$]+\.)*([\w$]+)/.exec(code.slice(i, i + 80))?.[1] ?? null;
  }
  return null;
}

/**
 * Hvem faar vaerdien "name", der staar paa "at"? Navnet paa funktionen eller
 * komponenten, "*" hvis det ikke kan ses (fx "return tRaces"), null hvis den ikke gives
 * videre. keepName=false springer `tRaces={tRaces}` og `{ tRaces }` over: de kan ikke
 * forveksles med modtagerens t.
 */
function receiverOf(code, pairs, name, at, keepName) {
  const before = code.slice(Math.max(0, at - 80), at);
  const after = code.slice(at + name.length, at + name.length + 80);
  if (/[{,]\s*$/.test(before) && /^\s*:/.test(after)) return null; // noegle eller typet parameter
  if (/\b(?:const|let|var|function)\s+$/.test(before)) return null; // erklaeringen selv
  // `const tX = tRaces as Y;` er et alias; det har sin egen binding
  if (/\b(?:const|let|var)\s+[\w$]+\s*=\s*$/.test(before) && /^\s*(?:as\b[^;\n]*)?[;\n]/.test(after)) return null;
  const holders = pairs.filter((p) => p.start < at && p.end >= at).sort((a, b) => b.start - a.start);
  for (const [i, h] of holders.entries()) {
    const head = code.slice(Math.max(0, h.start - 80), h.start);
    if (h.type === "[") {
      if (i === 0) return null; // afhaengighedsliste i en hook
    } else if (h.type === "(") {
      if (/^\s*(?:=>|\{)/.test(code.slice(h.end + 1, h.end + 40))) return null; // parameterliste
      const callee = /([\w$]+)\s*(?:<[^()]*>\s*)?$/.exec(head)?.[1];
      if (callee && !/^(?:return|if|while|switch|for|await|typeof|case)$/.test(callee)) return callee;
    } else {
      if (/\b(?:const|let|var)\s*$/.test(head)) return null; // `const { t: tRaces } = ...`
      const tag = tagAt(code, h.start);
      const prop = /([\w$]+)\s*=\s*$/.exec(head)?.[1];
      if (tag) return !keepName && prop === name && code.slice(h.start + 1, h.end).trim() === name ? null : tag;
      if (!keepName && i === 0 && /[{,]\s*$/.test(code.slice(h.start, at)) && /^\s*[,}]/.test(after)) return null;
      if (!/[(,:[?&|.]\s*$/.test(head)) return "*"; // blok eller `x = { ... }`
    }
  }
  return "*";
}

/**
 * ns i kaldets EGNE options: `t("k", { ns: "races" })`. "start"/"end" afgraenser
 * argumenterne. Kun noegler direkte i et argument-objekt taeller, ikke i indlejrede
 * kald eller objekter. Returnerer navnet, null hvis ns er dynamisk eller
 * betinget, undefined hvis intet ns.
 */
function readNsOption(src, code, start, end) {
  const stack = [];
  let arg = 0;
  let argHead = ""; // foerste tegn i argumentet
  for (let i = start; i < end; i += 1) {
    const c = code[i];
    if (/\s/.test(c)) continue;
    if (!stack.length && c === ",") { arg += 1; argHead = ""; continue; }
    if (!argHead) argHead = c;
    if (c === "(" || c === "[" || c === "{") stack.push(c);
    else if (OPEN[c]) stack.pop();
    if (arg === 0 || stack.length !== 1 || stack[0] !== "{" || (c !== "{" && c !== ",")) continue;
    const hit = /^\s*(?:ns|"ns"|'ns')\s*([:,}])/.exec(src.slice(i + 1, end));
    if (!hit) continue;
    if (hit[1] !== ":" || argHead !== "{") return null;
    const lit = /^\s*(["'])([\w-]+)\1\s*[,}]/.exec(src.slice(i + 1 + hit[0].length, end));
    return lit ? lit[2] : null;
  }
  return undefined;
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
 * Returnerer { findings: [...], dynamic: [...], unresolved: [...], checked, balanced }.
 */
export function analyzeSource(rawSrc, resources, { jsx = true } = {}) {
  // Find kald i code (kun rigtig kode), laes deres tekst i src (samme positioner).
  const { src, code, balanced } = maskSource(rawSrc, { jsx });
  const pairs = bracketPairs(code);
  const lineOf = (idx) => src.slice(0, idx).split("\n").length;
  // En binding gaelder i den blok, den staar i (scope), som i JavaScript.
  const bindings = new Map(); // navn -> [{ namespaces, keyPrefix, prefixUnknown, at, scope }]
  const blockAt = (at) => {
    let best = { start: -1, end: code.length };
    for (const p of pairs) if (p.type === "{" && p.start < at && p.end >= at && p.start > best.start) best = p;
    return best;
  };
  const bind = (name, parsed, at) => {
    if (!bindings.has(name)) bindings.set(name, []);
    bindings.get(name).push({ ...parsed, at, scope: blockAt(at) });
  };
  const UNKNOWN = { namespaces: null, keyPrefix: null, prefixUnknown: true };
  const shadows = new Map(); // navn -> paramScopes
  const inside = (scope, at) => scope.start < at && at <= scope.end;
  /**
   * Bindingen for et kald. Har alle bindinger af navnet i filen samme namespace,
   * bruges det ogsaa i filens egne hjaelpere, der faar t som prop (se NB nedenfor).
   * Undtaget er hjaelpere, hvor t kan vaere en anden: i en eksporteret saetning (t fra
   * en anden fil), eller naar netop den hjaelper faar en t med et andet namespace
   * (`<Row t={tRaces}>`). Er der flere namespaces, gaelder den inderste blok, og et kald uden
   * egen binding eller med t som parameter er uafklaret (#9513): hellere talt som
   * utjekket end et falsk fund.
   */
  const idOf = (b) => JSON.stringify([b.namespaces?.[0], b.keyPrefix, b.prefixUnknown]);
  let exportedRanges = null;
  const inExported = (at) => (exportedRanges ??= exportedStatements(code, pairs)).some((st) => st.start <= at && at <= st.end);
  const valueRe = (name) => new RegExp("(?<![\\w$.])" + escapeRegExp(name) + "(?![\\w$]|\\s*[(=.])", "g");
  // Hjaelpere, der faar en t med et ANDET namespace end "name" (`<Row t={tRaces}>`,
  // `row(tRaces)`), ogsaa naar de faar den gennem en anden hjaelper. Kun dem er uafklarede.
  const foreignCache = new Map();
  const foreignHelpers = (name, id) => {
    if (foreignCache.has(name)) return foreignCache.get(name);
    const found = new Set();
    const base = name.split(".")[0];
    const asProp = new RegExp(`(?<![\\w$])${escapeRegExp(base)}\\s*=\\s*$`);
    const add = (value, keepName, scope = null) => {
      for (const m of code.matchAll(valueRe(value))) {
        if (scope && !inside(scope, m.index)) continue;
        const to = receiverOf(code, pairs, value, m.index, keepName);
        if (to) found.add(to);
        // `<Row t={wrap(tRaces)}>`: Row kan ogsaa faa den
        for (const h of pairs) {
          if (h.type !== "{" || h.start >= m.index || h.end < m.index || !asProp.test(code.slice(Math.max(0, h.start - 80), h.start))) continue;
          const tag = tagAt(code, h.start);
          if (tag) found.add(tag);
        }
      }
    };
    for (const [other, list] of bindings) if (other !== name && list.some((b) => idOf(b) !== id)) add(other, false);
    const open = found.size ? shadows.get(base).map((p) => ({ p, names: helperNames(code, p.start) })) : [];
    for (let size = -1; size !== found.size;) {
      size = found.size;
      for (const { p, names } of open) if ([...names].some((n) => found.has(n))) add(base, true, p);
    }
    foreignCache.set(name, found);
    return found;
  };
  const getsForeign = (param, name, id) => {
    const found = foreignHelpers(name, id);
    if (!found.size || found.has("*")) return found.size > 0;
    return [...helperNames(code, param.start)].some((n) => found.has(n));
  };
  const resolve = (name, at) => {
    const all = bindings.get(name);
    const single = new Set(all.map(idOf)).size === 1;
    const near = all.filter((b) => inside(b.scope, at)).reduce((a, b) => (a && a.scope.start >= b.scope.start ? a : b), null);
    const base = name.split(".")[0];
    if (!shadows.has(base)) shadows.set(base, paramScopes(code, pairs, base));
    const params = shadows.get(base).filter((p) => inside(p, at) && p.start > (near?.scope.start ?? -1));
    if (single) {
      const foreign = params.length > 0 && ((!near && inExported(at)) || getsForeign(params.reduce((a, b) => (b.start > a.start ? b : a)), name, idOf(all[0])));
      return foreign ? UNKNOWN : all[0];
    }
    return near && !params.length ? near : UNKNOWN;
  };
  const bindRe = /\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*useTranslation\s*\(/g;
  for (const m of code.matchAll(bindRe)) {
    const open = m.index + m[0].length - 1;
    const args = src.slice(open + 1, findCallEnd(code, open) - 1);
    const parsed = parseUseTranslationArgs(args);
    for (const part of m[1].split(",")) {
      const pm = /^\s*t\s*(?::\s*([A-Za-z_$][\w$]*))?\s*$/.exec(part);
      if (!pm) continue;
      bind(pm[1] ?? "t", parsed, m.index);
    }
  }
  const argsAt = (m) => {
    const open = m.index + m[0].length - 1;
    return parseUseTranslationArgs(src.slice(open + 1, findCallEnd(code, open) - 1));
  };
  // `const [t] = useTranslation(...)` / `const [t, i18n] = ...`
  for (const m of code.matchAll(/\b(?:const|let|var)\s*\[\s*([A-Za-z_$][\w$]*)[^\]]*\]\s*=\s*useTranslation\s*\(/g)) {
    bind(m[1], argsAt(m), m.index);
  }
  // `const tX = useTranslation("ns").t` og `const tr = useTranslation("ns")` (kaldt som tr.t(...))
  for (const m of code.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*useTranslation\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const end = findCallEnd(code, open);
    const parsed = argsAt(m);
    if (/^\s*\.\s*t\b/.test(src.slice(end))) bind(m[1], parsed, m.index);
    else bind(`${m[1]}.t`, parsed, m.index);
  }
  // Alias: `const t = translate as unknown as Translate;` arver translates binding.
  for (const m of code.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*(?:as\b[^;\n]*)?[;\n]/g)) {
    if (m[1] !== m[2] && bindings.has(m[2])) bind(m[1], resolve(m[2], m.index), m.index);
  }
  // Samme navn erklaeret paa en ANDEN maade i filen (en egen t-wrapper som
  // `const { t } = useIdeaText()`, `const t = makeT()`, `function t() {}`): i den blok
  // er namespacet ukendt.
  const declare = (name, at) => {
    if (bindings.has(name) && !bindings.get(name).some((b) => b.at === at)) bind(name, UNKNOWN, at);
  };
  for (const m of code.matchAll(/\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*(?!useTranslation\b)([A-Za-z_$][\w$.]*)/g)) {
    for (const part of m[1].split(",")) {
      const pm = /^\s*t\s*(?::\s*([A-Za-z_$][\w$]*))?\s*$/.exec(part);
      if (pm) declare(pm[1] ?? "t", m.index);
    }
  }
  for (const m of code.matchAll(/\b(?:(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=|function\s+([A-Za-z_$][\w$]*)\s*[(<])/g)) {
    declare(m[1] ?? m[2], m.index);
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
    const end = findCallEnd(code, open);
    const callText = src.slice(open + 1, end - 1);
    const arg = readFirstArg(src.slice(open + 1));
    if (arg.kind === "dynamic") {
      // Kun kald af kendte t-funktioner taeller som dynamiske noegler.
      if (isI18nT || bound || isMemberT) dynamic.push({ name, line: lineOf(m.index), text: arg.text });
      continue;
    }
    if (!arg.key) continue;
    // `{ ns: "races" }` i selve kaldet vinder over hookens namespace (i18next).
    const ov = arg.key.includes(":") ? undefined : readNsOption(src, code, open + 1, end - 1);
    if (ov === null && (isI18nT || bound)) {
      unresolved.push({ key: arg.key, line: lineOf(m.index) });
      continue;
    }
    if (isI18nT) {
      check(arg.key, [ov ?? DEFAULT_NS], callText, m.index, null);
    } else if (bound) {
      const use = resolve(name, m.index);
      if (arg.key.includes(":")) check(arg.key, null, callText, m.index, null);
      // Et ukendt keyPrefix goer noeglen ukendt, ogsaa med ns i kaldet.
      else if (use.prefixUnknown || (!use.namespaces && ov === undefined)) unresolved.push({ key: arg.key, line: lineOf(m.index) });
      // react-i18next (nsMode "default") slaar kun op i det FOERSTE namespace
      // fra useTranslation([...]); resten loades bare. Ingen fallbackNS i appen.
      else check(arg.key, ov === undefined ? [use.namespaces[0]] : [ov], callText, m.index, use.keyPrefix);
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
  for (const m of code.matchAll(/\bi18nKey\s*=\s*(?:\{\s*)?(?=["'])/g)) {
    const key = /^(["'])([^"'\n]+)\1/.exec(src.slice(m.index + m[0].length))?.[2];
    if (!key) continue;
    if (key.includes(":")) check(key, null, "", m.index, null);
    else unresolved.push({ key, line: lineOf(m.index) });
  }
  for (const m of code.matchAll(/\bi18nKey\s*=\s*\{\s*(?!["'])/g)) {
    dynamic.push({ name: "Trans", line: lineOf(m.index), text: src.slice(m.index, m.index + 60).split("\n")[0] });
  }

  return { findings, dynamic, unresolved, checked, balanced };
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
  const unbalanced = [];
  let checked = 0;
  const files = sourceFiles(srcDir);
  for (const full of files) {
    const file = toPosix(relative(ROOT, full));
    const res = analyzeSource(readFileSync(full, "utf8"), resources, { jsx: !/\.(?:ts|mjs)$/.test(full) });
    if (!res.balanced) unbalanced.push(file);
    checked += res.checked;
    for (const finding of res.findings) entries.push({ file, finding });
    for (const d of res.dynamic) dynamic.push({ file, ...d });
    for (const u of res.unresolved) unresolved.push({ file, ...u });
  }
  return { files: files.length, checked, entries, dynamic, unresolved, unbalanced };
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

export function main(argv = process.argv.slice(2), log = console.log, scanOptions = {}) {
  const allowed = new Set(["--update-baseline", "--list", "--json"]);
  const bad = argv.filter((a) => !allowed.has(a));
  if (bad.length) {
    log(`Ukendt argument: ${bad.join(" ")}\nBrug: node scripts/check-i18n-keys.mjs [--update-baseline] [--list] [--json]`);
    return 2;
  }
  const update = argv.includes("--update-baseline");
  const t0 = performance.now();
  const result = scan(scanOptions);
  const current = countFindings(result.entries);
  const stats = {
    files: result.files,
    staticChecked: result.checked,
    dynamic: result.dynamic.length,
    unresolved: result.unresolved.length,
  };
  const ms = Math.round(performance.now() - t0);

  if (argv.includes("--json")) {
    log(JSON.stringify({ stats, findings: result.entries, dynamic: result.dynamic, unresolved: result.unresolved, unreadable: result.unbalanced }, null, 2));
    return result.unbalanced.length ? 1 : 0;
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

  if (result.unbalanced.length) {
    log(`\n✗ ${result.unbalanced.length} fil(er) kunne ikke laeses sikkert, saa forkerte noegler kan vaere overset:`);
    for (const file of result.unbalanced) log(`  ${file}`);
    log("Er filen gyldig kode, er det en fejl i maskSource() i scripts/check-i18n-keys.mjs.");
    if (!added.length) return 1;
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
