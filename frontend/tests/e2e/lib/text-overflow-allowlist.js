// Undtagelser til tekst-vagten (#5383). EEN fil, smalle poster, begrundelse og
// udloebsdato paa hver enkelt.
//
// Listen har to dele, fordi de daekker to forskellige slags gaeld:
//
//   TEXT_OVERFLOW_ALLOWLIST   EET sted paa EEN side. Bruges naar en konkret
//                             flade er kendt i stykker og rettelsen ligger
//                             uden for den PR der indfoerte vagten.
//   KNOWN_CONTRAST_DEBT       EET farvepar i design-tokens. Kontrast er ikke et
//                             side-problem: `--text-3` paa kortbaggrunden er
//                             det samme fund paa 11 sider og 1.300 elementer,
//                             og rettelsen er EEN token-vaerdi. Derfor doemmes
//                             kontrast pr. FARVEPAR: de kendte par staar her
//                             med maalt ratio og foreslaaet ny vaerdi, og et
//                             par der IKKE staar her fejler. Vagten er dermed
//                             stadig en aegte forward-guard — den kan bare ikke
//                             kraeve at hele paletten rettes i samme PR.
//
// ── Reglerne for at laegge noget her ───────────────────────────────────────
//
//   1. En post daekker EET sted eller EET farvepar. Ingen wildcards.
//   2. `reason` skal kunne laeses af et menneske om et halvt aar: hvorfor er
//      det her IKKE en fejl, eller hvorfor er det udskudt og til hvad.
//   3. `until` er en dato. Naar den er passeret, FEJLER vagten paa selve
//      posten. Det er hele pointen med at undtagelsen er tidsbegraenset: en
//      udskudt rettelse skal komme tilbage og banke paa, ikke falde i glemslen.
//   4. En side-post der ikke matcher noget fund laengere er ogsaa en fejl. Er
//      fladen rettet, skal posten vaek — ellers lyver listen om hvad der
//      mangler.
//
// Felter i TEXT_OVERFLOW_ALLOWLIST:
//   page       navnet fra PAGES i 5383-text-overflow-guard.spec.js
//   rule       "clipped" | "outside-container" | "unreadable" | "raw-i18n-key",
//              eller en liste af dem naar EET layout-problem kan raabe paa mere
//              end een regel afhaengigt af sprogets ordlaengde
//   match      streng (delstreng) eller RegExp, proevet mod
//              `${selector} | ${text} | ${detail}`
//   langs      valgfri liste, fx ["da"]
//   viewports  valgfri liste, fx ["mobil"]
//   reason     paakraevet
//   until      paakraevet, ISO-dato

export const TEXT_OVERFLOW_ALLOWLIST = [
  // #6030: de to /training-poster (den gamle D-047-mobilgren) er slettet
  // sammen med grenen; training_mobile_table er on for alle (1/10).
];

// Kendt kontrast-gaeld pr. FARVEPAR. `pair` skal matche maalerens egen
// formulering praecist: "tekst #xxxxxx paa #yyyyyy".
export const KNOWN_CONTRAST_DEBT = [
  // De syv poster fra #5383 er slettet 1/1 2027, da de udloeb. Farverne er rettet
  // (#6681, #8433), og ingen af farveparrene findes laengere paa siderne.
];

const REQUIRED_FIELDS = ["page", "rule", "match", "reason", "until"];
const REQUIRED_DEBT_FIELDS = ["pair", "ratio", "token", "fix", "pages", "reason", "until"];

function expiryProblem(entry, where, today) {
  const until = new Date(`${entry.until}T23:59:59`);
  if (Number.isNaN(until.getTime())) return `${where}: "until" er ikke en dato`;
  if (until < today) {
    return `${where}: undtagelsen udloeb ${entry.until}. Ret fladen, eller forny posten med en ny begrundelse.`;
  }
  return null;
}

/** Fejlene i selve listen — kaldes af vagten foer den doemmer sider. */
export function allowlistProblems(
  entries = TEXT_OVERFLOW_ALLOWLIST,
  debt = KNOWN_CONTRAST_DEBT,
  today = new Date(),
) {
  const problems = [];

  entries.forEach((entry, index) => {
    const where = `post #${index + 1} (${entry.page ?? "uden side"} / ${entry.rule ?? "uden regel"})`;
    for (const field of REQUIRED_FIELDS) {
      if (entry[field] === undefined || entry[field] === null || entry[field] === "") {
        problems.push(`${where}: mangler "${field}"`);
      }
    }
    if (typeof entry.reason === "string" && entry.reason.trim().length < 40) {
      problems.push(`${where}: "reason" er for kort til at forklare noget`);
    }
    const source = entry.match instanceof RegExp ? entry.match.source : String(entry.match ?? "");
    if (source.length < 4 || source === ".*" || source === ".") {
      problems.push(`${where}: "match" er for bred — undtagelser skal ramme EET sted`);
    }
    const expired = expiryProblem(entry, where, today);
    if (expired) problems.push(expired);
  });

  debt.forEach((entry, index) => {
    const where = `kontrast-gaeld #${index + 1} (${entry.pair ?? "uden farvepar"})`;
    for (const field of REQUIRED_DEBT_FIELDS) {
      if (entry[field] === undefined || entry[field] === null || entry[field] === "") {
        problems.push(`${where}: mangler "${field}"`);
      }
    }
    if (!/^tekst #[0-9a-f]{6} paa #[0-9a-f]{6}$/.test(String(entry.pair ?? ""))) {
      problems.push(`${where}: "pair" skal vaere praecis 'tekst #xxxxxx paa #yyyyyy'`);
    }
    if (typeof entry.reason === "string" && entry.reason.trim().length < 40) {
      problems.push(`${where}: "reason" er for kort til at forklare noget`);
    }
    const expired = expiryProblem(entry, where, today);
    if (expired) problems.push(expired);
  });

  return problems;
}

/**
 * @param {{rule: string, selector: string, text: string, detail: string}} finding
 * @param {{page: string, lang: string, viewport: string}} context
 * @returns {number} indeks paa den post der daekker fundet, ellers -1.
 *          Kontrast-gaeld returnerer -1 for indekset men daekker stadig fundet,
 *          derfor `isCovered` nedenfor.
 */
export function matchesAllowlist(finding, context, entries = TEXT_OVERFLOW_ALLOWLIST) {
  const haystack = `${finding.selector} | ${finding.text} | ${finding.detail}`;
  return entries.findIndex((entry) => {
    if (entry.page !== context.page) return false;
    const rules = Array.isArray(entry.rule) ? entry.rule : [entry.rule];
    if (!rules.includes(finding.rule)) return false;
    if (entry.langs && !entry.langs.includes(context.lang)) return false;
    if (entry.viewports && !entry.viewports.includes(context.viewport)) return false;
    return entry.match instanceof RegExp ? entry.match.test(haystack) : haystack.includes(entry.match);
  });
}

/** Er fundet et kendt farvepar fra kontrast-gaelden? */
export function isKnownContrastDebt(finding, debt = KNOWN_CONTRAST_DEBT) {
  if (!finding.detail.includes("kontrast")) return false;
  return debt.some((entry) => finding.detail.includes(entry.pair));
}
