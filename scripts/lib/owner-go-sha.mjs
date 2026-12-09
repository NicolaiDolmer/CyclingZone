// Ejer-go bundet til version (#9289 punkt 11, ejer-ja 8/12).
//
// Fejlklassen 8/12: ejeren gav "merge" paa #9305 (head b42127d), og bagefter
// skulle versionen aendres visuelt. Merge-koeen (scripts/merge-queue.ps1)
// kiggede kun paa klassifikationen som information, ikke paa om ejerens go
// daekkede det hoved, der faktisk blev merget.
//
// Regler (ren kerne, ingen netvaerk):
//  1. En spillervendt PR (klassifikator: ejer-go) kraever ejerens merge-markoer
//       <!-- merge-autotrain: ejer-merge sha=<sha> -->
//     fra repo-ejerens konto. Ingen markoer = ingen merge.
//  2. Markoeren gaelder HEAD, hvis sha'en er HEAD. Er HEAD flyttet siden, gaelder
//     den kun, hvis PR'ens egne spillervendte filer (frontend/src, locales,
//     help.json, PatchNotesPage) er uaendrede siden markoeren. Ellers er go'et
//     ugyldigt, og dirigenten skal vise ejeren et nyt foer/efter-billede.
//  3. En ny markoer efter en spillervendt aendring skal i samme kommentar linke
//     det nye foer/efter ("Nyt før/efter: <link>"), saa et nyt go aldrig skrives
//     uden at ejeren har set det nye billede.
//  4. Undtagelse (dirigent-review 8/12): et delta, der KUN roerer UI-filer uden
//     spillertekst og spillertal (fx en CSS-rettelse, dommeren kraevede), bevarer
//     go'et, naar en uafhaengig review-markoer daekker praecis det delta:
//       <!-- claude-review: clean|notes sha=<ny> --> + "<forrige>..<ny>" i samme kommentar.
//     Tekst (locales, help.json, patch notes, index.html) og tal kraever altid nyt billede.
//  5. Allowlist (dirigent-review 9/12): go'et baeres kun over et delta, der HELT er
//     tests, docs eller CI (isCarryable) eller review-daekket UI uden tekst og tal.
//     Enhver anden aendring (backend, migration, ops, spillervendt) fra markoeren til
//     HEAD goer go'et ugyldigt; ejeren skal give nyt go paa netop det hoved.
//  Filreglerne er klassifikatorens (merge-queue-classify.mjs), minus tests.
//  Kan aendringerne ikke afgoeres (fx force-push der fjernede det gamle commit),
//  er go'et ugyldigt (fail-closed).

import { isCiOrHooksFile, isDocsFile, isFrontendUiFile, isMigrationFile, isPlayerNumberFile, isPlayerTextFile, isReleaseOpsFile, isTestFile } from '../merge-queue-classify.mjs';

export const OWNER_MERGE_MARKER_GLOBAL_RE = /<!--\s*merge-autotrain:\s*ejer-merge\s+sha=([0-9a-f]{7,40})\s*-->/gi;
export const STALE_MARKER_PREFIX = 'owner-go-stale:';

// Samme filregler som klassifikatoren (ejer-go): UI, spillertekst og spillertal, minus tests.
export const isPlayerFacing = (p) => {
  const f = String(p ?? '');
  return Boolean(f) && !isTestFile(f) && (isFrontendUiFile(f) || isPlayerTextFile(f) || isPlayerNumberFile(f));
};
/**
 * Allowlist (dirigent-review 9/12): de eneste aendringer, et ejer-go baeres over uden
 * review: tests, docs og CI/hooks, men aldrig spillertekst (fx docs/TONE_OF_VOICE.md),
 * release/deploy/ops eller migrationer. Alt andet (backend, migrationer, UI ...) kraever
 * nyt go, undtagen review-daekket UI uden tekst og tal (regel 4).
 */
export const isCarryable = (p) => {
  const f = String(p ?? '');
  if (!f || isPlayerFacing(f) || isReleaseOpsFile(f) || isMigrationFile(f)) return false;
  return isTestFile(f) || isDocsFile(f) || isCiOrHooksFile(f);
};
/** UI uden spillertekst og spillertal: et review-daekket delta bevarer go'et (regel 4). */
export const isUiOnly = (p) => isFrontendUiFile(String(p ?? ''));

const lower = (s) => String(s ?? '').toLowerCase();
const sha7 = (s) => String(s ?? '').slice(0, 7);
const sameSha = (a, b) => {
  const x = lower(a);
  const y = lower(b);
  return x.length >= 7 && y.length >= 7 && (x.startsWith(y) || y.startsWith(x));
};

// Bevis for at ejeren saa den nye version: "Nyt før/efter: https://…" (eller et
// billede ![…](…)) paa samme linje, eller praecis delta-intervallet <forrige>..<ny>
// (ejeren saa diffen, fx ved ren tekst; praksis paa #9294).
const BEFORE_AFTER_RE = /f(?:ø|oe|o)r\s*\/\s*efter[^\n]*?(?:https?:\/\/\S+|!\[)/i;
const RANGE_RE = /\b([0-9a-f]{7,40})\.{2,3}([0-9a-f]{7,40})\b/gi;
export function hasBeforeAfterEvidence(body, prevSha, latestSha) {
  const text = String(body ?? '');
  if (BEFORE_AFTER_RE.test(text)) return true;
  if (!prevSha || !latestSha) return false;
  for (const m of text.matchAll(RANGE_RE)) {
    if (sameSha(m[1], prevSha) && sameSha(m[2], latestSha)) return true;
  }
  return false;
}

const REVIEW_MARKER_RE = /<!--\s*claude-review:\s*(clean|notes)\s+sha=([0-9a-f]{7,40})\s*-->/gi;
/**
 * Review-markoerer (clean/notes) med sha: [{sha, body}]. Kun fra repo-ejerens konto
 * (sessionerne skriver dem med den): repoet er offentligt, saa enhver kan kommentere.
 */
export function reviewMarkers(comments, ownerLogin) {
  const owner = lower(ownerLogin);
  const out = [];
  if (!owner) return out;
  for (const c of comments ?? []) {
    if (lower(c?.author?.login) !== owner) continue;
    for (const m of String(c?.body ?? '').matchAll(REVIEW_MARKER_RE)) out.push({ sha: m[2].toLowerCase(), body: String(c.body) });
  }
  return out;
}

/** Daekker en review-markoer praecis deltaet from..to? (markoer paa `to` + intervallet i samme kommentar) */
export function reviewCoversDelta(reviews, from, to) {
  return (reviews ?? []).some((r) => {
    if (!sameSha(r.sha, to)) return false;
    for (const m of String(r.body).matchAll(RANGE_RE)) {
      if (sameSha(m[1], from) && sameSha(m[2], to)) return true;
    }
    return false;
  });
}

/** Ejerens merge-markoerer i kronologisk raekkefoelge: [{sha, body, at}]. Andre konti ignoreres. */
export function ownerMarkers(comments, ownerLogin) {
  const owner = lower(ownerLogin);
  if (!owner) return [];
  const out = [];
  const sorted = [...(comments ?? [])].sort((a, b) => Date.parse(a?.createdAt ?? 0) - Date.parse(b?.createdAt ?? 0));
  for (const c of sorted) {
    if (lower(c?.author?.login) !== owner) continue;
    for (const m of String(c?.body ?? '').matchAll(OWNER_MERGE_MARKER_GLOBAL_RE)) {
      out.push({ sha: m[1].toLowerCase(), body: String(c.body), at: String(c.createdAt ?? '') });
    }
  }
  return out;
}

/**
 * @param {object} p
 * @param {string} p.headSha
 * @param {{sha:string, body:string}[]} p.markers  kronologisk
 * @param {(from:string, to:string) => string[] | null} p.playerFacingChanged
 *        Navnet er historisk: returnerer ALLE PR'ens egne filer, der er aendret fra `from`
 *        til `to` (ved omdoebning baade det gamle og det nye navn), ufiltreret; allowlisten
 *        (isCarryable / review-daekket UI) afgoer her, hvad go'et kan baeres over. null = ukendt.
 * @returns {{valid: boolean, code: string, reason: string, markerSha?: string, files?: string[]}}
 */
export function evaluateOwnerGo({ headSha, markers, playerFacingChanged, reviews = [] }) {
  const list = markers ?? [];
  if (!list.length) {
    return { valid: false, code: 'missing', reason: 'ingen ejer-merge-markoer; ejerens ordrette "merge" paa netop dette hoved mangler' };
  }
  const latest = list[list.length - 1];
  const out = (valid, code, reason, extra = {}) => ({ valid, code, reason, markerSha: latest.sha, ...extra });

  if (!sameSha(latest.sha, headSha)) {
    const files = playerFacingChanged(latest.sha, headSha);
    if (files === null) return out(false, 'unknown', `kan ikke se aendringerne fra ejer-go ${sha7(latest.sha)} til hoved ${sha7(headSha)} (fail-closed)`);
    const blocking = files.filter((f) => !isCarryable(f));
    if (blocking.length && blocking.every(isUiOnly) && reviewCoversDelta(reviews, latest.sha, headSha)) {
      return out(true, 'carried-reviewed', `ejer-go ${sha7(latest.sha)} gaelder stadig: deltaet til ${sha7(headSha)} er kun UI uden spillertekst (plus tests/docs/CI) og er reviewet`, { files: blocking });
    }
    if (blocking.length) {
      const what = blocking.some(isPlayerFacing) ? 'vis ejeren et nyt foer/efter-billede' : 'ejeren skal give nyt go paa netop dette hoved';
      return out(false, 'stale', `ejer-go gaelder ${sha7(latest.sha)}, men hoved ${sha7(headSha)} har aendret filer ud over tests/docs/CI; ${what}`, { files: blocking });
    }
  }

  // Regel 3: et nyt go efter en spillervendt aendring skal bære det nye foer/efter.
  const prev = [...list].reverse().find((m) => !sameSha(m.sha, latest.sha));
  if (prev && !hasBeforeAfterEvidence(latest.body, prev.sha, latest.sha)) {
    const changed = playerFacingChanged(prev.sha, latest.sha);
    // Foer/efter-bevis gaelder kun spillervendte filer; resten daekkes af selve det nye go paa latest.
    const files = changed === null ? null : changed.filter(isPlayerFacing);
    if (files === null) return out(false, 'unknown', `kan ikke se aendringerne mellem ejer-go ${sha7(prev.sha)} og ${sha7(latest.sha)} (fail-closed)`);
    if (files.length && !(files.every(isUiOnly) && reviewCoversDelta(reviews, prev.sha, latest.sha))) {
      return out(false, 'no-evidence', `nyt ejer-go ${sha7(latest.sha)} efter spillervendt aendring siden ${sha7(prev.sha)} mangler "Nyt foer/efter: <link>" (eller delta ${sha7(prev.sha)}..${sha7(latest.sha)}) i samme kommentar`, { files });
    }
  }

  if (sameSha(latest.sha, headSha)) return out(true, 'head', `ejer-go paa hovedet ${sha7(headSha)}`);
  return out(true, 'carried', `ejer-go ${sha7(latest.sha)} gaelder stadig: kun tests, docs eller CI aendret siden`);
}

/** Kommentar paa PR'en, naar et ejer-go er blevet ugyldigt (dansk, kort). */
export function staleCommentBody({ verdict, headSha }) {
  const files = (verdict.files ?? []).slice(0, 15).map((f) => `- \`${f}\``);
  return [
    `**Ejer-go gælder ikke længere:** ejerens "merge" var på \`${sha7(verdict.markerSha)}\`, men hoved \`${sha7(headSha)}\` har ændret filer ud over tests, docs og CI:`,
    ...files,
    ...(verdict.files?.length > 15 ? [`- … og ${verdict.files.length - 15} til`] : []),
    '',
    'Dirigenten viser ejeren et nyt før/efter-billede af netop dette hoved (ved kun UI uden spillertekst rækker en review-markør på deltaet <forrige>..<ny>). Først efter ejerens nye "merge" skrives en ny markør, og den skal linke billedet: `Nyt før/efter: <link>`.',
    '',
    '<sub>Automatisk (#9289 punkt 11). Merge-køen merger ikke PR\'en, før det er sket.</sub>',
    `<!-- ${STALE_MARKER_PREFIX} marker=${verdict.markerSha} head=${lower(headSha)} -->`,
  ].join('\n');
}

// En kommentar pr. ejer-markoer, ikke pr. push (dirigent-review 8/12).
export function alreadyWarned(comments, markerSha) {
  const needle = `${STALE_MARKER_PREFIX} marker=${lower(markerSha)} `;
  return (comments ?? []).some((c) => String(c?.body ?? '').includes(needle));
}
