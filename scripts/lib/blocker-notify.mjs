// Blokerer-notifikation (#9289 punkt 5, ejer-ja 8/12).
//
// Fejlklassen 8/12: to Codex-spor ventede i timevis paa PR #9309, der allerede
// var merget. Ventetiden stod kun som prosa ("afventer #9309") i sporenes
// issues, og ingen fortalte sporene, at blokeringen var vaek.
//
// Denne fil er den rene kerne (ingen netvaerk): find "venter paa #N"-omtaler i
// en tekst, og afgoer om et spor skal have besked. CLI'en
// (scripts/blocker-notify.mjs) henter data via gh og skriver kommentarerne.

export const MARKER_PREFIX = 'blocker-notify: target=';
export const marker = (target) => `<!-- ${MARKER_PREFIX}${target} -->`;
const MARKER_RE = /<!--\s*blocker-notify:\s*target=(\d+)\s*-->/g;

// Ordene der betyder "dette spor venter paa". Dansk med og uden aeoeaa, engelsk.
const WAIT_WORDS = [
  'afventer',
  'venter\\s+p(?:å|aa|a)',
  'venter\\s+indtil',
  'blokeret\\s+af',
  'blokeres\\s+af',
  'afh(?:æ|ae)nger\\s+af',
  'blocked\\s+(?:by|on)',
  'waiting\\s+(?:on|for)',
  'depends\\s+on',
];
const WAIT_RE = new RegExp(`(?:^|[^\\p{L}])(?:${WAIT_WORDS.join('|')})(?![\\p{L}])`, 'giu');

// Efter vente-ordet laeses et kort vindue (til saetningens slutning, maks 120 tegn).
const WINDOW_MAX = 120;
const NEGATION_RE = /^\s*(?:ikke|ej|not|no\s+longer|længere\s+ikke)(?![\p{L}])/iu;
const NEGATION_BEFORE_RE = /(?:ikke|ej|not|no\s+longer)\s*$/i;
const LEAD_STOP_RE = /[,(]|(?:^|[^\p{L}])(?:se|see|jf|cf)(?![\p{L}])/iu;
const LIST_GAP_RE = /^\s*(?:,\s*)?(?:(?:og|and|eller|or|samt|&|\+)\s+)?(?:(?:pr|issue)\s+)?$/i;
const REF_RE =/(?:#|\/(?:pull|issues)\/)(\d{1,7})\b/g;
// Markdown-link "[PR 9309](https://.../pull/9309)" foldes til URL'en (#9343):
// linkteksten har ofte intet "#", og URL'en baerer nummeret.
const MD_LINK_RE = /\[([^\]\n]*)\]\((https?:\/\/[^)\s]+)\)/g;

/**
 * Alle issue-/PR-numre en tekst siger, at den venter paa.
 * "afventer #9309", "venter på at PR #9309 merges", "blocked by #1, #2".
 * Citater ("> ...") og kodeblokke springes over: de gengiver andres ord.
 * @returns {number[]} unikke numre i forekomst-raekkefoelge
 */
export function waitingTargets(text) {
  const clean = stripQuotesAndCode(String(text ?? '')).replace(MD_LINK_RE, '$2');
  const found = [];
  for (const m of clean.matchAll(WAIT_RE)) {
    const start = m.index + m[0].length;
    let window = clean.slice(start, start + WINDOW_MAX);
    const stop = window.search(/[.;!?](?=\s|$)|\n|\s{2,}/);
    if (stop >= 0) window = window.slice(0, stop);
    // "afventer ikke længere #N" / "no longer waiting on #N" er det modsatte.
    if (NEGATION_RE.test(window) || NEGATION_BEFORE_RE.test(clean.slice(Math.max(0, m.index - 16), m.index + 1))) continue;
    // Kun det, sporet venter paa: foerste nummer uden komma/parentes/"se" foran, og
    // derefter kun numre i en liste ("#1, #2 og #3"). "Afventer review, se #44" og
    // "afventer #9309 (se også #42)" giver altsaa ikke #44/#42 (dirigent-review 8/12).
    let prevEnd = null;
    for (const r of window.matchAll(REF_RE)) {
      const gap = window.slice(prevEnd ?? 0, r.index).replace(/https?:\/\/\S*$/i, '');
      // "afventer (#9309)": en '(' lige foran foerste nummer stopper ikke (#9343);
      // "(se også #42)" stopper stadig, fordi "se" staar mellem '(' og nummeret.
      const ok = prevEnd === null ? !LEAD_STOP_RE.test(gap.replace(/\($/, '')) : LIST_GAP_RE.test(gap);
      if (!ok) break;
      const n = Number(r[1]);
      if (Number.isSafeInteger(n) && n > 0 && !found.includes(n)) found.push(n);
      prevEnd = r.index + r[0].length;
    }
  }
  return found;
}

function stripQuotesAndCode(text) {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .split('\n')
    .filter((line) => !/^\s*>/.test(line))
    .join('\n');
}

/** Numre spor allerede har faaet besked om (idempotens). */
export function notifiedTargets(comments) {
  const out = new Set();
  for (const c of comments ?? []) {
    for (const m of String(c?.body ?? '').matchAll(MARKER_RE)) out.add(Number(m[1]));
  }
  return out;
}

// Dirigent-/samle-issues naevner mange PR'er og vil faa en kommentar ved hver merge
// (dirigent-review 8/12). Saet en af disse labels for at udelukke dem.
export const SKIP_LABELS = Object.freeze(['dirigent', 'blocker-notify:skip']);
export const hasSkipLabel = (issue) =>
  (issue?.labels ?? []).some((l) => SKIP_LABELS.includes(String(typeof l === 'string' ? l : l?.name ?? '').toLowerCase()));

export const isBot = (c) =>
  String(c?.user?.type ?? '').toLowerCase() === 'bot' || /\[bot\]$/i.test(String(c?.user?.login ?? ''));

/**
 * Seneste omtale (body eller kommentar) hvor `source` siger, den venter paa `target`.
 * @returns {{at: string, excerpt: string} | null}
 */
export function latestWaitingMention(source, target) {
  const items = [
    { body: source?.body, created_at: source?.created_at },
    ...(source?.comments ?? []).filter((c) => !isBot(c) && !notifiedTargets([c]).size),
  ];
  let latest = null;
  for (const it of items) {
    if (!waitingTargets(it.body).includes(target)) continue;
    if (!latest || Date.parse(it.created_at) >= Date.parse(latest.at)) {
      latest = { at: String(it.created_at ?? ''), excerpt: excerptAround(it.body, target) };
    }
  }
  return latest;
}

/** Tidspunkt for seneste ikke-bot-tekst (body eller kommentar), der overhovedet naevner `target`. */
export function latestReferenceAt(source, target) {
  const items = [
    { body: source?.body, created_at: source?.created_at },
    ...(source?.comments ?? []).filter((c) => !isBot(c) && !notifiedTargets([c]).size),
  ];
  let latest = null;
  for (const it of items) {
    const refs = [...stripQuotesAndCode(String(it.body ?? '')).matchAll(REF_RE)].map((r) => Number(r[1]));
    if (!refs.includes(Number(target))) continue;
    const t = Date.parse(it.created_at);
    if (Number.isFinite(t) && (latest === null || t > latest)) latest = t;
  }
  return latest;
}

function excerptAround(text, target) {
  const clean = stripQuotesAndCode(String(text ?? '')).replace(/\s+/g, ' ');
  const i = clean.indexOf(`#${target}`);
  const from = Math.max(0, i - 60);
  const s = clean.slice(from, i + String(target).length + 40).trim();
  // @login i et citat maa ikke pinge personen igen (offentligt repo).
  return (from > 0 ? '…' : '') + s.replace(/"/g, "'").replace(/@(?=[\w-])/g, '@\u200b') + '…';
}

/**
 * Skal `source` have besked om, at `target` er lukket/merget?
 * Begge tilstande: kilden er aaben, uden dirigent-label, siger den venter paa
 *   target, har ikke faaet besked, omtalen er hoejst `maxMentionAgeMs` (3 dage)
 *   gammel, og omtalen er den SENESTE ikke-bot-tekst om target (skrev nogen
 *   bagefter "#N er merget", er det handlet; dirigent-review 8/12).
 * mode 'merged': kaldet straks efter merge/lukning.
 * mode 'sweep': fangst af spor der venter forgaeves. Derudover skal ventetiden
 *   vaere over `minWaitMs` (default 1 t) siden target lukkede eller omtalen kom
 *   (det seneste af de to), og ingen ikke-bot har skrevet paa kilden siden da
 *   (saa har nogen allerede handlet), og omtalen er hoejst `maxMentionAgeMs` gammel.
 * @returns {{notify: boolean, reason: string, mention?: object}}
 */
export function shouldNotify({ source, target, mode = 'merged', now = new Date(), minWaitMs = 60 * 60 * 1000, maxMentionAgeMs = 3 * 864e5 }) {
  if (!source || source.state !== 'open') return { notify: false, reason: 'kilden er ikke aaben' };
  if (!target?.closed_at) return { notify: false, reason: 'target er ikke lukket' };
  if (Number(source.number) === Number(target.number)) return { notify: false, reason: 'samme nummer' };
  if (hasSkipLabel(source)) return { notify: false, reason: 'dirigent-issue (label)' };
  if (notifiedTargets(source.comments).has(Number(target.number))) return { notify: false, reason: 'allerede besked' };
  const mention = latestWaitingMention(source, Number(target.number));
  if (!mention) return { notify: false, reason: 'ingen vente-omtale' };
  // Gamle omtaler (fx i en beslutningsdagbog) er historik, ikke et spor der venter nu.
  if (!(now.getTime() - Date.parse(mention.at) <= maxMentionAgeMs)) return { notify: false, reason: 'omtalen er for gammel' };
  if (latestReferenceAt(source, Number(target.number)) > Date.parse(mention.at)) {
    return { notify: false, reason: 'en senere kommentar om target er ikke en vente-omtale' };
  }
  if (mode === 'merged') return { notify: true, reason: 'venter paa netop lukket target', mention };
  const since = Math.max(Date.parse(target.closed_at), Date.parse(mention.at));
  if (!Number.isFinite(since)) return { notify: false, reason: 'ukendt tidspunkt' };
  if (now.getTime() - since < minWaitMs) return { notify: false, reason: 'under ventegraensen' };
  const acted = (source.comments ?? []).some((c) => !isBot(c) && Date.parse(c.created_at) > since);
  if (acted) return { notify: false, reason: 'nogen har skrevet siden' };
  return { notify: true, reason: 'venter forgaeves', mention, waitedMs: now.getTime() - since };
}

const fmtCph = (iso) =>
  new Intl.DateTimeFormat('da-DK', {
    timeZone: 'Europe/Copenhagen', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(new Date(iso));

/** Kommentaren til det ventende spor (dansk, kort). */
export function notifyBody({ target, mention, mode }) {
  const what = target.merged_at ? 'blev merget' : target.state_reason === 'not_planned' ? 'blev lukket (ikke planlagt)' : target.pull_request ? 'blev lukket uden merge' : 'blev lukket';
  const when = fmtCph(target.merged_at || target.closed_at);
  // "Løst" kun naar target faktisk blev gennemfoert (merget PR / issue lukket som udfoert).
  // duplicate/not_planned/null er ikke "løst"; kun et issue lukket som udfoert.
  const resolved = Boolean(target.merged_at) || (!target.pull_request && target.state_reason === 'completed');
  const lead = mode === 'sweep' ? '**Venter forgæves:**' : resolved ? '**Blokering løst:**' : '**Blokeringen er lukket, ikke løst:**';
  const next = target.pull_request && !target.merged_at
    ? 'Afklar, hvad sporet nu venter på, og skriv det her.'
    : 'Fortsæt sporet, eller skriv her, hvad det stadig venter på.';
  return [
    `${lead} #${target.number} ${what} ${when} (dansk tid). Dette spor skrev, at det ventede på den: "${mention.excerpt}"`,
    '',
    next,
    '',
    `<sub>Automatisk besked fra blocker-notify (#9289 punkt 5).</sub>`,
    marker(target.number),
  ].join('\n');
}
