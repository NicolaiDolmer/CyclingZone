#!/usr/bin/env node
// scripts/generate-feature-status.mjs
// ============================================================
// Genererer docs/FEATURE_STATUS.md ud fra docs/FEATURE_REGISTRY.yml (#4921).
//
// FEJLKLASSEN: FEATURE_STATUS.md var 33 KB prosa organiseret efter slices og
// PR-numre - et changelog forklaedt som status. Den drev, fordi ingen gate
// tjekkede den og fordi tilstand blev FORTALT i stedet for AFLEDT. Maalt 6/9
// stod fire lukkede epics som "deferred", et flag stod som gated false mens
// prod sagde on, og en afviklet feature stod som live.
//
// Loesningen er samme moenster som database/schema-snapshot.json +
// check-database-types-drift.mjs: én maskinlaesbar kilde, ét genereret
// dokument, og en CI-gate der fejler hvis de to divergerer.
//
// Brug:
//   node scripts/generate-feature-status.mjs           # skriv docs/FEATURE_STATUS.md
//   node scripts/generate-feature-status.mjs --check   # exit 1 hvis committet != genereret
//
// Ingen ny dependency: registret er et FLADT skema (liste af objekter med kun
// skalar-felter), saa parseren nedenfor daekker praecis den form. Roden har
// ingen YAML-parser, og #4551's dependency-disciplin gaelder ogsaa her.
//
// Refs #4921.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
export const REGISTRY_PATH = join(ROOT, "docs", "FEATURE_REGISTRY.yml");
export const OUTPUT_PATH = join(ROOT, "docs", "FEATURE_STATUS.md");

/** Kanonisk raekkefoelge. Ukendt area = fejl (skemaet er lukket, ikke frit). */
export const AREAS = [
  "race-engine",
  "race-day",
  "market",
  "squad",
  "training",
  "academy",
  "season",
  "economy",
  "club",
  "board",
  "social",
  "stats",
  "onboarding",
  "comms",
  "billing",
  "ops",
];

/**
 * Sorteringsraekkefoelge: mest live foerst, retired sidst.
 *
 * `dormant` (#4928) staar lige efter `beta`: bygget faerdigt og flag-styret,
 * men bevidst slukket - taettere paa "klar" end `building` ("nogen koder paa
 * det endnu"), som staar lige efter.
 */
export const STATES = ["live", "beta", "dormant", "building", "spec", "idea", "retired"];

const REQUIRED_FIELDS = ["id", "area", "title_en", "title_da", "state", "verified"];
// roadmap_*: spillerens roadmap-tekst (#6693); se scripts/feature-registry-roadmap-check.mjs.
// #7895: samme moenster som databasens roadmap_items_horizon_check.
const ROADMAP_HORIZON_RE = /^(this_week|next_week|unscheduled|season_[0-9]{1,2}|q[1-4]_20[0-9]{2}|y20[0-9]{2}|20[0-9]{2}-(0[1-9]|1[0-2]))$/;
const KNOWN_FIELDS = new Set([...REQUIRED_FIELDS, "flag", "ssot", "epic", "note", "roadmap_en", "roadmap_da", "roadmap_horizon", "decision", "decide_by"]);
// decision/decide_by: udloebsregel for ikke-live poster (#6701); se scripts/feature-registry-flag-expiry.mjs.
export const DECISIONS = ["taend", "goer-faerdigt", "fjern", "noedbremse", "ejer-beslutning"];

const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// Aegte kalenderdato (round-trip): 2026-13-40 og 2026-02-30 afvises (#6708).
function isCalendarDate(v) {
  if (typeof v !== "string" || !DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

// Samme loft som "FEATURE_STATUS.md" i scripts/check-agent-token-hygiene.ps1 (#4921).
// Holdes i sync i haanden - de to scripts er hhv. Node og pwsh og deler ikke fil.
// Aendrer du et tal her, aendr det samme sted der (og omvendt). #5430.
export const TOKEN_BUDGET_WARN = 2600;
export const TOKEN_BUDGET_FAIL = 3000;

/**
 * Samme approksimation som Get-ApproxTokens i check-agent-token-hygiene.ps1:
 * CRLF normaliseres til LF foer optaelling (core.autocrlf maa ikke paavirke
 * doemmelsen), og tokens ~= tegn / 4 rundet op.
 *
 * @param {string} markdown
 * @returns {number}
 */
export function approxTokens(markdown) {
  const normalized = markdown.replace(/\r\n/g, "\n");
  return Math.ceil(normalized.length / 4);
}

/**
 * Minimal parser for registrets flade skema.
 *
 * Bevidst IKKE en generel YAML-parser: den forstaar praecis
 *   features:
 *     - id: foo
 *       area: bar
 * og intet andet. Alt efter "key: " er vaerdien raat (trimmet) - vi stripper
 * IKKE trailing "#...", fordi noter lovligt indeholder issue-referencer som
 * "PR #4913". Kun linjer hvis foerste ikke-blanke tegn er "#" er kommentarer.
 *
 * @param {string} source rå YAML
 * @returns {Array<Record<string, string>>}
 */
export function parseRegistry(source) {
  const lines = source.split(/\r?\n/);
  const entries = [];
  let inFeatures = false;
  let current = null;

  const flush = () => {
    if (current) entries.push(current);
    current = null;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;

    if (!inFeatures) {
      if (trimmed === "features:") inFeatures = true;
      continue;
    }

    const itemMatch = raw.match(/^ {2}- ([a-z_]+):\s*(.*)$/);
    if (itemMatch) {
      flush();
      current = {};
      current[itemMatch[1]] = unquote(itemMatch[2]);
      continue;
    }

    const fieldMatch = raw.match(/^ {4}([a-z_]+):\s*(.*)$/);
    if (fieldMatch) {
      if (!current) {
        throw new Error(`FEATURE_REGISTRY.yml linje ${i + 1}: felt uden for en post`);
      }
      if (current[fieldMatch[1]] !== undefined) {
        throw new Error(`FEATURE_REGISTRY.yml linje ${i + 1}: feltet "${fieldMatch[1]}" er sat to gange`);
      }
      current[fieldMatch[1]] = unquote(fieldMatch[2]);
      continue;
    }

    throw new Error(`FEATURE_REGISTRY.yml linje ${i + 1}: uventet form (fladt skema forventet): ${raw}`);
  }
  flush();
  return entries;
}

function unquote(value) {
  const v = value.trim();
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    return v.slice(1, -1);
  }
  return v;
}

/**
 * @param {Array<Record<string, string>>} entries
 * @returns {string[]} fejlbeskeder, tom liste = gyldigt register
 */
export function validate(entries) {
  const errors = [];
  const seen = new Set();
  for (const e of entries) {
    const label = e.id || "(post uden id)";
    for (const field of REQUIRED_FIELDS) {
      if (!e[field]) errors.push(`${label}: mangler paakraevet felt "${field}"`);
    }
    for (const field of Object.keys(e)) {
      if (!KNOWN_FIELDS.has(field)) errors.push(`${label}: ukendt felt "${field}"`);
    }
    if (e.id && !ID_RE.test(e.id)) errors.push(`${label}: id skal vaere kebab-case`);
    if (e.id && seen.has(e.id)) errors.push(`${label}: id findes to gange`);
    if (e.id) seen.add(e.id);
    if (e.area && !AREAS.includes(e.area)) errors.push(`${label}: ukendt area "${e.area}"`);
    if (e.state && !STATES.includes(e.state)) errors.push(`${label}: ukendt state "${e.state}"`);
    if (e.verified && !DATE_RE.test(e.verified)) errors.push(`${label}: verified skal vaere YYYY-MM-DD`);
    if (e.epic && !/^\d+$/.test(e.epic)) errors.push(`${label}: epic skal vaere et issue-nummer uden #`);
    if (e.note && e.note.includes("|")) errors.push(`${label}: note maa ikke indeholde | (bryder tabellen)`);
    if (!e.roadmap_en !== !e.roadmap_da) errors.push(`${label}: roadmap_en og roadmap_da saettes sammen (#6693)`);
    if (e.roadmap_horizon && !ROADMAP_HORIZON_RE.test(e.roadmap_horizon)) errors.push(`${label}: roadmap_horizon skal vaere YYYY-MM, this_week, next_week, season_N, qN_YYYY, yYYYY eller unscheduled (#7895)`);
    if (e.roadmap_horizon && !e.roadmap_en) errors.push(`${label}: roadmap_horizon kraever roadmap_en/roadmap_da`);
    if (!e.decision !== !e.decide_by) errors.push(`${label}: decision og decide_by saettes sammen (#6701)`);
    if (e.decision && !DECISIONS.includes(e.decision)) errors.push(`${label}: decision skal vaere en af ${DECISIONS.join(", ")}`);
    if (e.decide_by && !isCalendarDate(e.decide_by)) errors.push(`${label}: decide_by skal vaere en aegte kalenderdato (YYYY-MM-DD)`);
    if (e.state === "dormant" && !e.note) {
      errors.push(`${label}: state dormant kraever en note om hvem/hvad der flipper den (#4928)`);
    }
  }
  if (entries.length === 0) errors.push("registret er tomt");
  return errors;
}

function cell(value) {
  return value && value.length > 0 ? value : "-";
}

function ssotCell(ssot) {
  if (!ssot) return "-";
  // FEATURE_STATUS.md ligger selv i docs/, saa docs/X.md linkes som X.md.
  const rel = ssot.startsWith("docs/") ? ssot.slice("docs/".length) : `../${ssot}`;
  // Linkteksten er filnavnet uden dato-praefiks og ".md": stien staar allerede i
  // href'en, og 70 raekker a "X.md" + lange spec-navne skubbede filen over
  // token-budgettet hver gang en ny feature kom til (bidt 19/9, #5398).
  const name = ssot.split("/").pop().replace(/^\d{4}-\d{2}-\d{2}-/, "").replace(/\.md$/, "");
  return `[${name}](${rel})`;
}

// Bart "#N", ikke et fuldt issue-link: 40+ links a 54 tegn kostede alene ~590
// tokens og skubbede den genererede fil over 3.000-tok-budgettet (#4921).
// Headeren fortaeller hvor numrene hoerer hjemme.
function epicCell(epic) {
  return epic ? `#${epic}` : "-";
}

/**
 * Kompakt liniefremstilling for en `live`-post: navn + id + dato, ingen
 * kolonner. Bevidst mindre detaljeret end tabelraekken - `live` er den
 * tilstand med flest poster (50/75 maalt 24/9), saa den er den eneste hvor
 * en fuld 7-kolonne-raekke pr. post reelt vaelter token-loftet naar
 * registret vokser (#5430). Flag/SSOT/epic/note for en live-feature staar
 * stadig i FEATURE_REGISTRY.yml - intet tabt, kun ikke gengivet her.
 *
 * @param {Record<string, string>} e
 * @returns {string}
 */
function liveEntry(e) {
  return `${e.title_en} (\`${e.id}\`) ${e.verified}`;
}

/**
 * Arkiv for gamle `live`-poster (#5319): en live-post hvis `verified` er mere
 * end LIVE_ARCHIVE_AFTER_DAYS dage aeldre end registrets nyeste `verified`,
 * vises kun med id. Live-poster vokser med hver feature der lander, og loftet
 * paa 3.000 tok afviste 29/10 en ny post selv med minimal note. Referencen er
 * registrets egen nyeste dato, ikke "i dag", saa output er deterministisk og
 * --check ikke driver med kalenderen. Titel/dato/flag staar stadig i registret.
 */
export const LIVE_ARCHIVE_AFTER_DAYS = 7; // 30 -> 14 (7/11), 14 -> 7 (17/12): nye poster ramte igen 3.000-loftet

function dayNumber(isoDate) {
  const t = Date.parse(`${isoDate}T00:00:00Z`);
  return Number.isFinite(t) ? Math.floor(t / 86_400_000) : null;
}

function isArchivedLive(e, referenceDay) {
  const day = dayNumber(e.verified);
  return referenceDay !== null && day !== null && referenceDay - day > LIVE_ARCHIVE_AFTER_DAYS;
}

/**
 * @param {Array<Record<string, string>>} entries
 * @returns {string} markdown
 */
export function render(entries) {
  const sorted = [...entries].sort((a, b) => {
    const areaDiff = AREAS.indexOf(a.area) - AREAS.indexOf(b.area);
    if (areaDiff !== 0) return areaDiff;
    const stateDiff = STATES.indexOf(a.state) - STATES.indexOf(b.state);
    if (stateDiff !== 0) return stateDiff;
    return a.id.localeCompare(b.id, "en");
  });

  const byState = new Map(STATES.map((s) => [s, 0]));
  for (const e of sorted) byState.set(e.state, byState.get(e.state) + 1);
  const summary = STATES.filter((s) => byState.get(s) > 0)
    .map((s) => `${s} ${byState.get(s)}`)
    .join(" · ");

  const out = [];
  out.push("# FEATURE STATUS");
  out.push("");
  out.push("> **GENERERET FIL - rediger den ALDRIG i haanden.**");
  out.push("> Kilde: [`docs/FEATURE_REGISTRY.yml`](FEATURE_REGISTRY.yml)");
  out.push("> Regenerér: `node scripts/generate-feature-status.mjs`");
  out.push("> Flag-gate mod prod: `node scripts/check-feature-registry-flags.mjs`");
  out.push("");
  out.push(`${sorted.length} poster: ${summary}. Tilstand afledes af kode og prod-flag, aldrig af prosa.`);
  out.push("");
  out.push("Epic-numre er issues i NicolaiDolmer/CyclingZone. Flag er noegler i prod `app_config`.");
  out.push("Live vises samlet (navn + dato) pr. omraade; fulde raekker (flag/SSOT/epic/note) er kun for ikke-live (#5430).");
  out.push(`Arkiv = live verificeret over ${LIVE_ARCHIVE_AFTER_DAYS} dage foer registrets nyeste dato, og retired: kun id (#5319).`);
  out.push("");

  const referenceDay = sorted.reduce((max, e) => {
    const day = dayNumber(e.verified);
    return day !== null && (max === null || day > max) ? day : max;
  }, null);

  let currentArea = null;
  let liveBuffer = [];
  let archiveBuffer = [];
  let nonLiveRows = [];

  const flushArea = () => {
    if (currentArea === null) return;
    if (liveBuffer.length > 0) {
      out.push(`**live:** ${liveBuffer.join(" · ")}`);
      out.push("");
    }
    if (archiveBuffer.length > 0) {
      out.push(`**arkiv:** ${archiveBuffer.join(" · ")}`);
      out.push("");
    }
    if (nonLiveRows.length > 0) {
      out.push("|Feature|State|Flag|SSOT|Epic|Verified|Note|");
      // Kort delimiter-raekke (gyldig GFM): ~6 tok pr. tabel under 3.000-loftet (#7003).
      out.push("|-|-|-|-|-|-|-|");
      out.push(...nonLiveRows);
      out.push("");
    }
  };

  for (let i = 0; i < sorted.length; i += 1) {
    const e = sorted[i];
    if (e.area !== currentArea) {
      flushArea();
      currentArea = e.area;
      liveBuffer = [];
      archiveBuffer = [];
      nonLiveRows = [];
      out.push(`## ${currentArea}`);
      out.push("");
    }
    // Afviklede poster er afsluttede: kun id i arkivet, ligesom gamle live-poster.
    // Titel, note og epic staar stadig i registret.
    if (e.state === "retired") {
      archiveBuffer.push(`\`${e.id}\``);
      continue;
    }
    if (e.state === "live") {
      if (isArchivedLive(e, referenceDay)) archiveBuffer.push(`\`${e.id}\``);
      else liveBuffer.push(liveEntry(e));
      continue;
    }
    const flag = e.flag ? `\`${e.flag}\`` : "-";
    nonLiveRows.push(
      `|${e.title_en} (\`${e.id}\`)|${e.state}|${flag}|${ssotCell(e.ssot)}|${epicCell(e.epic)}|${e.verified}|${cell(e.note)}|`,
    );
  }
  flushArea();

  return `${out.join("\n").trimEnd()}\n`;
}

export function generate() {
  const source = readFileSync(REGISTRY_PATH, "utf8");
  const entries = parseRegistry(source);
  const errors = validate(entries);
  if (errors.length > 0) {
    const message = ["FEATURE_REGISTRY.yml er ugyldig:", ...errors.map((e) => `  - ${e}`)].join("\n");
    throw new Error(message);
  }
  const markdown = render(entries);
  const tokens = approxTokens(markdown);
  if (tokens > TOKEN_BUDGET_FAIL) {
    throw new Error(
      `docs/FEATURE_STATUS.md ville blive ${tokens} approx tokens - over loftet paa ${TOKEN_BUDGET_FAIL} ` +
        `(scripts/check-agent-token-hygiene.ps1). Fix: kort noter i FEATURE_REGISTRY.yml, eller flyt afsluttede ` +
        `poster til retired/arkiv, foer du regenererer.`,
    );
  }
  return markdown;
}

function main() {
  const check = process.argv.includes("--check");
  let markdown;
  try {
    markdown = generate();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }

  const tokens = approxTokens(markdown);
  const budgetNote =
    tokens > TOKEN_BUDGET_WARN
      ? ` (WARN: ${tokens}/${TOKEN_BUDGET_FAIL} approx tokens - naermer sig loftet)`
      : ` (${tokens}/${TOKEN_BUDGET_FAIL} approx tokens)`;

  if (!check) {
    writeFileSync(OUTPUT_PATH, markdown, "utf8");
    console.log(`Skrev ${OUTPUT_PATH.replace(ROOT, "").replace(/^[\\/]/, "")}${budgetNote}`);
    return;
  }

  let committed;
  try {
    committed = readFileSync(OUTPUT_PATH, "utf8");
  } catch {
    console.error("docs/FEATURE_STATUS.md findes ikke. Koer: node scripts/generate-feature-status.mjs");
    process.exit(1);
  }
  // core.autocrlf kan give committet indhold CRLF i et Windows-checkout; gaten
  // skal doemme paa INDHOLD, ikke paa line endings (samme praemis som
  // check-agent-token-hygiene.ps1's normalisering).
  if (committed.replace(/\r\n/g, "\n") !== markdown.replace(/\r\n/g, "\n")) {
    console.error("docs/FEATURE_STATUS.md er IKKE i sync med docs/FEATURE_REGISTRY.yml.");
    console.error("Fix: node scripts/generate-feature-status.mjs && git add docs/FEATURE_STATUS.md");
    process.exit(1);
  }
  console.log("docs/FEATURE_STATUS.md er i sync med registret.");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
