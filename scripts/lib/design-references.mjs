// Referencekrav til design-, UI- og portraetspor (#9289 punkt 7, ejer-ja 8/12).
//
// Fejlklassen 8/12: portraetsporet (#5113) ramte forkert to gange paa een dag,
// fordi briefen manglede dagens smagsrunder og ejerens beslutning kl. 13:21.
// Sporet byggede ud fra det, det fik, og det var for lidt.
//
// Reglen (AGENTS.md "Referencer foer design-, UI- og portraetspor"): en opgave
// til et design-/UI-/portraetspor skal have en blok med alle eksisterende
// referencer, foer sporet starter:
//
//   Referencer:
//   - Smagsrunder: <OneDrive-handoff-mappe/runde>, eller "ingen (tjekket <hvor>)"
//   - Låste beslutninger: <issue-/kommentar-link>, eller "ingen (tjekket <hvor>)"
//   - Wireframe: <sti/link>, eller "ingen (tjekket <hvor>)"
//   - TASTE: docs/design/TASTE.md (+ evt. MOBILE_TASTE.md, PAGE_TEMPLATES.md)
//   - EJER-kommentarer: <link til seneste EJER-kommentar(er) paa issuet>, eller "ingen (tjekket #N)"
//
// Er opgaven ikke et designspor, selvom ordene staar der, skrives:
//   Referencer: ikke designspor (<grund>)
//
// Denne fil er den rene kontrol. Den bruges af PreToolUse-hooken
// scripts/hooks/require-design-references.mjs (start_session og Workflow) og
// af scripts/make-wave-brief.mjs (boelge-intake for Claude og Codex).

// Hvornaar er en opgave et designspor? (review 8/12: "UI", "layout", "visuel" og
// "design" staar ogsaa i rene backend-/test-/DB-opgaver.)
//  - STAERKE ord goer opgaven til et designspor, uanset hvor de staar.
//  - SVAGE ord taeller kun i TITLEN, og kun naar de ikke er negeret ("ingen UI")
//    eller er teknik ("teknisk design", "visual regression", "layout-skift" i test).
const STRONG_RE = /(?<![\p{L}\p{N}])(portr(?:æ|ae|a)t\w*|portrait\w*|wireframe\w*|mockup\w*|smagsrunde\w*|stilbillede\w*|redesign\w*|taste-?(?:regler|tjek|check)\w*|ui-(?:polish|design|redesign|look)\w*)(?![\p{L}\p{N}])/iu;
const WEAK_RE = /(?<![\p{L}\p{N}])(design\w*|ui|ux|layout\w*|visuel\w*|visual\w*|grafik\w*|illustration\w*|ikoner?|icons?|taste)(?![\p{L}\p{N}])/iu;
const NOT_DESIGN_CONTEXT_RE = /(?<![\p{L}])(?:(?:teknisk|technical|database|db|system|api|schema|test|tactical|taktisk)[- ]?design\w*|(?:ingen|ikke|uden|no|without|non)[- ](?:ui|ux|design|layout|visuel\w*|visual\w*)\w*|(?:visual|visuel)\w*[- ](?:regression|snapshot)\w*|(?:e2e|snapshot|playwright)\w*)/giu;

const TEST_TITLE_RE = /(?<![\p{L}])(?:e2e\w*|tests?|snapshot\w*|playwright|regression\w*|ci|lint\w*)(?![\p{L}])/iu;
const neutral = (s) => String(s ?? '').replace(NOT_DESIGN_CONTEXT_RE, ' ');

/** Er opgaven et design-, UI- eller portraetspor? `title` vejer tungere end resten. */
export function isDesignTask(text, title = '') {
  if (STRONG_RE.test(neutral(text)) || STRONG_RE.test(neutral(title))) return true;
  // En titel om tests/CI ("Ret e2e-test for layout-skift") er ikke et designspor.
  if (TEST_TITLE_RE.test(title)) return false;
  return WEAK_RE.test(neutral(title));
}

export const REQUIRED = Object.freeze([
  { key: 'smagsrunder', label: 'Smagsrunder', re: /^(?:smagsrunde(?:r)?|handoff|smagsrunder\/handoff)$/i },
  { key: 'beslutninger', label: 'Låste beslutninger', re: /^(?:l(?:å|aa|a)ste\s+beslutninger|locked\s+decisions)$/i },
  { key: 'wireframe', label: 'Wireframe', re: /^wireframes?$/i },
  { key: 'taste', label: 'TASTE', re: /^taste(?:-regler)?$/i, must: /TASTE\.md/i, mustHint: 'skal nævne docs/design/TASTE.md' },
  {
    key: 'ejer', label: 'EJER-kommentarer', re: /^(?:seneste\s+)?ejer[- ]?kommentar(?:er)?$/i,
    must: /issuecomment-\d+|#\d+\s*\(|^ingen\b/i, mustHint: 'skal linke til kommentaren (…#issuecomment-…) eller skrive "ingen (tjekket #N)"',
  },
]);

const OPT_OUT_RE = /^\s*[-*]?\s*referencer\s*:\s*ikke\s+designspor\s*\(([^)]{3,})\)/im;
const PLACEHOLDER_RE = /^(?:<[^>]*>|\.{2,}|…|todo|tbd|\?+|-+|x)$/i;

/** Linjer "label: vaerdi" (med eller uden listetegn/fed skrift). */
function labeledLines(text) {
  const out = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const m = /^\s*(?:[-*]\s+)?(?:\*\*)?([^:*]{2,40}?)(?:\*\*)?\s*:\s*(.*)$/.exec(raw);
    if (m) out.push({ label: m[1].trim(), value: m[2].trim() });
  }
  return out;
}

function valueProblem(value, req) {
  const v = value.replace(/\*\*/g, '').trim();
  if (!v || PLACEHOLDER_RE.test(v)) return 'er tom';
  if (/^ingen\b/i.test(v) && !/tjekket|checked/i.test(v)) return 'siger "ingen" uden "(tjekket <hvor>)"';
  if (/^ingen\b/i.test(v)) return null;
  if (req.must && !req.must.test(v)) return req.mustHint;
  return null;
}

/**
 * Kontroller en opgavetekst (`title` = sporets/sessionens titel, hvis den findes).
 * @returns {{design: boolean, ok: boolean, optOut?: string, missing: string[]}}
 */
export function checkDesignReferences(text, { title = '' } = {}) {
  const body = String(text ?? '');
  if (!isDesignTask(body, title)) return { design: false, ok: true, missing: [] };
  const opt = OPT_OUT_RE.exec(body);
  if (opt) return { design: true, ok: true, optOut: opt[1].trim(), missing: [] };
  const lines = labeledLines(body);
  const missing = [];
  for (const req of REQUIRED) {
    const hit = lines.find((l) => req.re.test(l.label));
    if (!hit) { missing.push(`${req.label}: mangler`); continue; }
    const problem = valueProblem(hit.value, req);
    if (problem) missing.push(`${req.label}: ${problem}`);
  }
  return { design: true, ok: missing.length === 0, missing };
}

/** Faelles fejlbesked (dansk) til hook og boelge-intake. */
export function formatMissing(where, missing) {
  return [
    `BLOKERET (#9289 punkt 7): ${where} ligner et design-, UI- eller portrætspor, men opgaven mangler referencer:`,
    ...missing.map((m) => `  - ${m}`),
    '',
    'Tilføj en blok i opgaven (AGENTS.md "Referencer før design-, UI- og portrætspor"):',
    '  Referencer:',
    '  - Smagsrunder: <OneDrive-handoff-mappe og dagens runder>',
    '  - Låste beslutninger: <links til låste beslutninger, inkl. dagens ejer-valg>',
    '  - Wireframe: <sti/link>',
    '  - TASTE: docs/design/TASTE.md (+ MOBILE_TASTE.md / PAGE_TEMPLATES.md hvis relevant)',
    '  - EJER-kommentarer: <link til seneste EJER-kommentar(er) på issuet>',
    'Findes en reference ikke: "ingen (tjekket <hvor>)". Er det ikke et designspor: "Referencer: ikke designspor (<grund>)".',
  ].join('\n');
}
