// Email templates for the transactional retention loop (#2725): welcome (D0),
// day1 nudge (D1), race_digest (come-back mail, #4650). Localized on
// users.language (#2853 DA follow-up, 2026-09-03): 'da' renders the Danish
// copy below, anything else (including missing/unset) renders English. The
// caller (emailWelcomeSweep.js / emailDay1Sweep.js / emailRaceDigestSweep.js)
// reads users.language and passes it through as `language`; this module never
// queries the database itself.
//
// #2853 v2 (owner tone session 2026-09-02): EN copy + layout locked verbatim
// in docs/drafts/mailtekster-2853-v2-dolmer-2026-09-02.md — DO NOT reword
// without going back to the owner. The DA copy below is a follow-up
// translation of that same locked text (see the doc's "DA-oversaettelse"
// section added in this PR), faithful to the EN structure and placeholders,
// not a separate copy pass. Hybrid layout (owner pick: band+footer from "A",
// numbered-step rows from "B"): a navy (#1B2A4A) band with the brand wordmark
// as a small hosted PNG (#2853 follow-up 2026-09-08, replacing the system-font
// "CYCLING ZONE" text that stood here) and a short gold
// eyebrow, a white body, one gold primary CTA button, a shared Discord
// outline CTA + line, and the signature "Dolmer, Cycling Zone" (unchanged in
// both languages, it is a name) — all rendered once by wrapHtml/wrapText so
// every template only supplies its own paragraphs + primary CTA.
//
// Tone: personal solo-dev voice ("Dolmer", not "the Cycling Zone team"), no
// marketing fluff, no em-dashes, no emoji, no "free forever", no invented
// features/numbers — every fact in a template is either static (URL, product
// name) or passed in by the caller from real data (team name, race results).
// Every template ends with an unsubscribe link line, required by CAN-SPAM/
// GDPR/CASL for every commercial/bulk email.

import { WORDMARK_FILENAME } from "./emailWordmarkAsset.js";

export const TEMPLATE_TYPES = Object.freeze(["welcome", "day1", "race_digest", "winback"]);

const DASHBOARD_URL = "https://cyclingzone.org/dashboard";
const RESULTS_URL = "https://cyclingzone.org/resultater";
const DISCORD_URL = "https://discord.gg/ykysBrWUyC";

const NAVY = "#1B2A4A";
const GOLD = "#C9A227";
const PAGE_BG = "#f4f4f4";
const CARD_BG = "#ffffff";
const TEXT = "#1a1a1a";
const TEXT_SUB = "#5a5a5a";
const TEXT_MUTED = "#767676";
// House radius (docs/design/TASTE.md, docs/design/PAGE_TEMPLATES.md): 5px on
// every button and card corner, in the app and here.
const RADIUS = "5px";

// The wordmark in the navy band (#2853, layout lock's "wordmark som lille
// PNG"). It is a 2x raster of frontend/public/brand/wordmark-ondark.svg built
// by scripts/build-email-wordmark.mjs, hosted from the same origin as the
// site. A PNG and not the SVG we already host because Gmail, Outlook.com and
// the Outlook apps all refuse SVG in <img>. The file is transparent, not a
// baked-in navy plate: Outlook on Windows dark mode repaints the band behind
// the image to slate grey, and a baked-in navy square then showed up as a
// visible dark box on top of the lighter band (owner report 8/9). The band's
// own navy lives on the surrounding <td bgcolor>, not the image, so a
// transparent mark always sits on whatever colour that td ends up painted.
// The filename carries the PNG's own content hash (WORDMARK_FILENAME, written
// by the build script) because a stable URL is not enough: when 8/9's
// transparency fix shipped, prod served the new bytes but Outlook's image
// proxy kept showing the old plate — /brand/* is sent with a week-long
// Cache-Control. A hashed name makes every version its own immutable URL, so
// a new mark can never be masked by a cached old one, and mails already in an
// inbox keep resolving the image they were sent with.
const WORDMARK_URL = `https://cyclingzone.org/brand/${WORDMARK_FILENAME}`;
const WORDMARK_WIDTH = 92;
const WORDMARK_HEIGHT = 22;

// Only "da" renders Danish; everything else (undefined, "en", an unknown
// locale) falls back to English — same default-to-EN rule the frontend's
// i18n LanguageProvider uses for users.language.
function normalizeLanguage(language) {
  return language === "da" ? "da" : "en";
}

// Shared strings rendered once by wrapHtml/wrapText for every template
// (Discord line + button, unsubscribe footer, CTA button labels). Per-
// template subject/body copy lives in each build*Email function below.
const COPY = {
  en: {
    greeting: "Hi,",
    discordLine: "Something broken or confusing? Come say hi on Discord, I read everything.",
    discordButton: "Join the Discord",
    unsubLine: "You are receiving this because you have a Cycling Zone account.",
    unsubLinkText: "Unsubscribe from these emails",
    dashboardButton: "Open your dashboard",
    resultsButton: "See all results",
    fallbackTeamName: "your team",
    fallbackTeamNameCap: "Your team",
  },
  da: {
    greeting: "Hej,",
    discordLine: "Er noget i stykker eller uklart? Kom forbi Discord, jeg læser alt.",
    discordButton: "Deltag i Discord",
    unsubLine: "Du modtager denne mail fordi du har en Cycling Zone-konto.",
    unsubLinkText: "Afmeld disse mails",
    dashboardButton: "Åbn dit dashboard",
    resultsButton: "Se alle resultater",
    fallbackTeamName: "dit hold",
    fallbackTeamNameCap: "Dit hold",
  },
};

function copyFor(language) {
  return COPY[normalizeLanguage(language)];
}

// #2853: tag every CTA link with the SAME utm_source/utm_medium/utm_campaign
// parameter names the existing traffic_events/signup_attribution channel
// pipeline already reads (#4320 — see backend/lib/trafficChannel.js's
// resolveChannel + frontend/src/lib/attribution.js's UTM_KEYS). utm_source
// is always "email" (the channel), utm_medium/utm_campaign are the loop
// type (welcome/day1/race_digest) so each mail's clicks are distinguishable
// in the existing channel funnel without inventing a new tracking mechanism.
// The Discord CTA is deliberately NOT tagged — it leaves the funnel this
// pipeline measures.
function withEmailUtm(url, type) {
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}utm_source=email&utm_medium=${encodeURIComponent(type)}&utm_campaign=${encodeURIComponent(type)}`;
}

// Escapes the five HTML-significant characters. The double- and single-quote
// replacements are required because escapeHtml output is interpolated into
// double-quoted attribute values (e.g. href="..."), where an unescaped quote
// would let a value break out of the attribute (CodeQL js/incomplete-html-
// attribute-sanitization). &#39; is used for the apostrophe because the older
// &apos; entity is not reliably supported by all mail clients.
function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Dark-mode lock (#2853, owner saw the Outlook.com/hotmail dark render 8/9).
// Two clients repaint a light email on their own:
//
//   1. Outlook.com and the Outlook mobile apps rewrite the message, and while
//      doing so they copy every <style> rule and prefix the copy with
//      [data-ogsc] (elements whose colour they changed) or [data-ogsb]
//      (background changed). Re-stating our colours behind those two prefixes
//      is the only hook that survives their rewrite — inline styles alone are
//      exactly what they overwrite, which is why navy came out slate grey and
//      gold came out olive.
//   2. Apple Mail honours the color-scheme/supported-color-schemes meta tags
//      and leaves a light-only mail alone; the prefers-color-scheme block is
//      the belt to that braces, for clients that read the media query but not
//      the meta tags.
//
// Both lists are generated from the same table so a colour can never drift
// between them. Every element that carries a colour also carries the matching
// cz-* class; the inline style stays as the baseline for clients that strip
// <style> entirely (Gmail's non-Gmail-account app), and bgcolor="" is the
// third layer for the ones that also drop background shorthand.
// Each entry is [selectors, declarations]. Selectors are a list, not a comma
// string, because the [data-ogsc]/[data-ogsb] prefix has to be distributed
// over EVERY selector in a group — prefixing only the first would leave the
// rest applying unconditionally.
const COLOR_LOCKS = [
  [[".cz-page"], `background-color:${PAGE_BG} !important;`],
  [[".cz-card"], `background-color:${CARD_BG} !important;`],
  [[".cz-band"], `background-color:${NAVY} !important;`],
  [[".cz-eyebrow"], `color:${GOLD} !important;`],
  [[".cz-body"], `background-color:${CARD_BG} !important;color:${TEXT} !important;`],
  // The per-template paragraphs and result lists carry no class of their own
  // (their copy is locked, their markup is not this module's to decorate), so
  // they are locked by descendant selector. The two exceptions below are given
  // a two-class selector on purpose: .cz-body .cz-sub beats .cz-body p, so the
  // grey step subtext and the grey footer keep their own greys.
  [[".cz-text", ".cz-body p", ".cz-body li"], `color:${TEXT} !important;`],
  [[".cz-sub", ".cz-body .cz-sub"], `color:${TEXT_SUB} !important;`],
  [[".cz-muted", ".cz-body .cz-muted", ".cz-body .cz-muted a"], `color:${TEXT_MUTED} !important;`],
  [[".cz-btn"], `background-color:${GOLD} !important;color:${NAVY} !important;`],
  [[".cz-btn-label"], `color:${NAVY} !important;`],
  [
    [".cz-btn-outline"],
    `background-color:${CARD_BG} !important;border-color:${NAVY} !important;color:${NAVY} !important;`,
  ],
  [[".cz-btn-outline-label"], `color:${NAVY} !important;`],
  [[".cz-step-num"], `background-color:${NAVY} !important;`],
  [[".cz-step-num-text"], `color:${CARD_BG} !important;`],
];

const COLOR_LOCK_CSS = [
  `:root{color-scheme:light;supported-color-schemes:light;}`,
  COLOR_LOCKS.map(
    ([selectors, declarations]) =>
      `${selectors.map((selector) => `[data-ogsc] ${selector},[data-ogsb] ${selector}`).join(",")}{${declarations}}`
  ).join(""),
  `@media (prefers-color-scheme:dark){${COLOR_LOCKS.map(
    ([selectors, declarations]) => `${selectors.join(",")}{${declarations}}`
  ).join("")}}`,
].join("");

// A gold, dark-text button — the ONE primary CTA per mail (house design rule:
// one gold primary action per view, mirrored here for email since
// docs/design/TASTE.md's "one gold primary button" applies to player-facing
// surfaces generally, not just app pages). The label colour is stated twice,
// on the <a> and on an inner <span>, because Outlook.com's dark mode recolours
// link text on the anchor and leaves a nested span alone — without the span
// the label came out white on gold instead of navy on gold.
function primaryButtonHtml(url, label) {
  return `<a class="cz-btn" href="${escapeHtml(url)}" style="display:inline-block;padding:12px 28px;background:${GOLD};background-color:${GOLD};border-radius:${RADIUS};color:${NAVY};font-weight:700;text-decoration:none;font-size:14px;"><span class="cz-btn-label" style="color:${NAVY};text-decoration:none;">${escapeHtml(label)}</span></a>`;
}

// The shared secondary CTA (Discord): navy outline on white, same 5px radius,
// same doubled label colour for the same reason as the primary button.
function outlineButtonHtml(url, label) {
  return `<a class="cz-btn-outline" href="${escapeHtml(url)}" style="display:inline-block;padding:9px 20px;background:${CARD_BG};background-color:${CARD_BG};border:1px solid ${NAVY};border-radius:${RADIUS};color:${NAVY};font-weight:600;text-decoration:none;font-size:13px;"><span class="cz-btn-outline-label" style="color:${NAVY};text-decoration:none;">${escapeHtml(label)}</span></a>`;
}

// Shared layout (#2853 v2, docs/drafts/mailtekster-2853-v2-dolmer-2026-09-02.md):
// max ~600px column, table-based, system font stack, minimal inline CSS (no
// external stylesheet, no web fonts — renders consistently across mail
// clients that strip <style> blocks). bodyHtml is template-specific (its own
// paragraphs + primary CTA button, and — welcome only — the numbered-step
// rows); the navy band, the Discord CTA line, the "Dolmer, Cycling Zone"
// signature and the unsubscribe footer are identical across all three
// templates and live here, once, localized via COPY[language].
//
// #6300: three optional, campaign-specific overrides. unsubLine/unsubLinkText
// replace the shared account-based footer for a mail sent on consent
// (s5-launch), and preheader adds the hidden inbox-preview line. Left out, the
// output is byte-identical to before, so no other mail type changes.
//
// #8396: the S6 campaign adds a few more, all optional and all off by default
// so every other mail type stays byte-identical: a <title>, dir (set on <html>
// and, with lang, on the body's first table, since some clients strip <html>),
// larger body and footer text, extra colour-lock CSS and a sender line.
function wrapHtml({
  eyebrow,
  eyebrowUppercase = true,
  bodyHtml,
  unsubscribeUrl,
  language,
  unsubLine,
  unsubLinkText,
  preheader,
  includeDiscord = true,
  title,
  dir,
  bodyFontSize = 15,
  footerFontSize = 12,
  extraCss = "",
  companyLine,
}) {
  const lang = normalizeLanguage(language);
  const copy = copyFor(lang);
  const footerLine = unsubLine ?? copy.unsubLine;
  const footerLinkText = unsubLinkText ?? copy.unsubLinkText;
  return `<!doctype html>
<html lang="${lang}"${dir ? ` dir="${dir}"` : ""} style="color-scheme:light;supported-color-schemes:light;">
  <head>
    <meta charset="utf-8">${title ? `
    <title>${escapeHtml(title)}</title>` : ""}
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="color-scheme" content="light">
    <meta name="supported-color-schemes" content="light">
    <style>${COLOR_LOCK_CSS}${extraCss}</style>
  </head>
  <body class="cz-page" bgcolor="${PAGE_BG}" style="margin:0;padding:0;background:${PAGE_BG};background-color:${PAGE_BG};color-scheme:light;supported-color-schemes:light;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">${preheaderHtml(preheader)}
    <table role="presentation"${dir ? ` lang="${lang}" dir="${dir}"` : ""} class="cz-page" bgcolor="${PAGE_BG}" width="100%" cellpadding="0" cellspacing="0" style="background:${PAGE_BG};background-color:${PAGE_BG};padding:24px 0;">
      <tr>
        <td align="center">
          <table role="presentation" class="cz-card" bgcolor="${CARD_BG}" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:${CARD_BG};background-color:${CARD_BG};">
            <tr>
              <td class="cz-band" bgcolor="${NAVY}" style="background:${NAVY};background-color:${NAVY};padding:20px 24px;">
                <table role="presentation" class="cz-band" bgcolor="${NAVY}" width="100%" cellpadding="0" cellspacing="0" style="background:${NAVY};background-color:${NAVY};">
                  <tr>
                    <td valign="middle" style="line-height:0;font-size:0;"><img src="${WORDMARK_URL}" alt="Cycling Zone" width="${WORDMARK_WIDTH}" height="${WORDMARK_HEIGHT}" style="display:block;border:0;outline:none;text-decoration:none;width:${WORDMARK_WIDTH}px;height:${WORDMARK_HEIGHT}px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;font-weight:700;letter-spacing:1px;line-height:${WORDMARK_HEIGHT}px;color:#ffffff;text-transform:uppercase;"></td>
                    <td align="right" valign="middle" class="cz-eyebrow" style="font-size:${eyebrowUppercase ? "11px" : "13px"};font-weight:700;letter-spacing:${eyebrowUppercase ? "1px" : "0"};color:${GOLD};${eyebrowUppercase ? "text-transform:uppercase;" : ""}">${escapeHtml(eyebrow)}</td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td class="cz-body" bgcolor="${CARD_BG}" style="background:${CARD_BG};background-color:${CARD_BG};padding:32px 24px;color:${TEXT};font-size:${bodyFontSize}px;line-height:1.55;">
                ${bodyHtml}${includeDiscord ? `
                <p class="cz-text" style="margin:32px 0 12px;color:${TEXT};">${escapeHtml(copy.discordLine)}</p>
                <p style="margin:0 0 32px;">${outlineButtonHtml(DISCORD_URL, copy.discordButton)}</p>` : ""}
                <p class="cz-text" style="margin:0;font-weight:700;color:${TEXT};">Dolmer, Cycling Zone</p>
                <p class="cz-muted" style="margin:24px 0 0;font-size:${footerFontSize}px;color:${TEXT_MUTED};">
                  ${escapeHtml(footerLine)}
                  <a class="cz-muted" href="${escapeHtml(unsubscribeUrl)}" style="color:${TEXT_MUTED};">${escapeHtml(footerLinkText)}</a>.
                </p>${companyLine ? `
                <p class="cz-muted" style="margin:8px 0 0;font-size:${footerFontSize}px;color:${TEXT_MUTED};">${escapeHtml(companyLine)}</p>` : ""}
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

function wrapText({ bodyText, unsubscribeUrl, language, unsubLine, unsubLinkText, includeDiscord = true, companyLine }) {
  const copy = copyFor(language);
  return [
    bodyText,
    ...(includeDiscord ? [copy.discordLine, `${copy.discordButton}: ${DISCORD_URL}`] : []),
    "Dolmer, Cycling Zone",
    `${unsubLine ?? copy.unsubLine} ${unsubLinkText ?? copy.unsubLinkText}: ${unsubscribeUrl}`,
    ...(companyLine ? [companyLine] : []),
  ].join("\n\n");
}

// Hidden preheader (#6300): the line inbox lists show next to the subject.
// display:none hides it in the body, mso-hide:all does the same for desktop
// Outlook, and the zero size/opacity/overflow covers clients that ignore
// display:none. Without a preheader this returns "", so the HTML of every
// template that does not pass one is unchanged.
function preheaderHtml(preheader) {
  if (!preheader) return "";
  return `
    <div class="cz-preheader" style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;color:${PAGE_BG};">${escapeHtml(preheader)}</div>`;
}

// Welcome-only numbered steps, rendered as table rows (owner pick: rows, not
// an <ol>) — a navy circle number, a bold title, a grey subtext line.
function welcomeStepsHtml(steps) {
  const rows = steps
    .map(
      (step, index) => `
      <tr>
        <td width="36" valign="top" style="padding:0 12px 16px 0;">
          <table role="presentation" class="cz-step-num" bgcolor="${NAVY}" cellpadding="0" cellspacing="0" width="28" style="background:${NAVY};background-color:${NAVY};border-radius:50%;">
            <tr><td align="center" style="width:28px;height:28px;font-size:13px;font-weight:700;"><span class="cz-step-num-text" style="color:${CARD_BG};">${index + 1}</span></td></tr>
          </table>
        </td>
        <td valign="top" style="padding:0 0 16px;">
          <p class="cz-text" style="margin:0;font-weight:700;color:${TEXT};">${escapeHtml(step.title)}</p>
          <p class="cz-sub" style="margin:2px 0 0;color:${TEXT_SUB};font-size:13px;">${escapeHtml(step.sub)}</p>
        </td>
      </tr>`
    )
    .join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px;">${rows}</table>`;
}

const WELCOME_STEPS = {
  en: [
    { title: "Bid on a rider you like", sub: "You learn the market by losing an auction or two." },
    { title: "Sign a young rider", sub: "Your academy already has riders waiting. You can sign one today." },
    { title: "Training and lineup", sub: "Set the week's training, and pick who starts your next race." },
  ],
  da: [
    { title: "Byd på en rytter du kan lide", sub: "Du lærer markedet at kende ved at tabe en auktion eller to." },
    { title: "Skriv en ung rytter under kontrakt", sub: "Dit akademi har allerede ryttere klar. Du kan skrive en under kontrakt i dag." },
    { title: "Træning og opstilling", sub: "Sæt ugens træning, og vælg hvem der starter dit næste løb." },
  ],
};

/**
 * D0 welcome email, sent shortly after signup.
 * @param {{teamName: string, unsubscribeUrl: string, language?: string}} args
 */
export function buildWelcomeEmail({ teamName, unsubscribeUrl, language }) {
  const lang = normalizeLanguage(language);
  const copy = copyFor(lang);
  const name = escapeHtml(teamName) || copy.fallbackTeamName;
  const plainName = teamName || copy.fallbackTeamName;
  const subject = lang === "da" ? "Dit hold er på startlinjen" : "Your team is on the start line";
  const eyebrow = lang === "da" ? "STARTLINJE" : "START LINE";
  const dashboardUrl = withEmailUtm(DASHBOARD_URL, "welcome");
  const steps = WELCOME_STEPS[lang];

  const intro =
    lang === "da"
      ? `Velkommen til Cycling Zone, og tak fordi du oprettede ${name}. Kom og gå som du vil, sæsonen kører uanset. Dit hold deltager i løb automatisk. Du behøver ikke gøre noget for det, men dine ryttere kører bedre, når du gør.`
      : `Welcome to Cycling Zone, and thanks for creating ${name}. Come and go as you like, the season runs regardless. Your team takes part in races automatically. You do not have to do anything for that, but your riders ride better when you do.`;
  const introPlain =
    lang === "da"
      ? `Velkommen til Cycling Zone, og tak fordi du oprettede ${plainName}. Kom og gå som du vil, sæsonen kører uanset. Dit hold deltager i løb automatisk. Du behøver ikke gøre noget for det, men dine ryttere kører bedre, når du gør.`
      : `Welcome to Cycling Zone, and thanks for creating ${plainName}. Come and go as you like, the season runs regardless. Your team takes part in races automatically. You do not have to do anything for that, but your riders ride better when you do.`;

  const bodyHtml = `
    <p style="margin:0 0 16px;">${copy.greeting}</p>
    <p style="margin:0 0 16px;">${intro}</p>
    ${welcomeStepsHtml(steps)}
    <p style="margin:0 0 8px;">${primaryButtonHtml(dashboardUrl, copy.dashboardButton)}</p>
  `.trim();

  const stepsText = steps
    .map((step, index) => `${index + 1}. ${step.title}\n   ${step.sub}`)
    .join("\n");

  const bodyText = [copy.greeting, introPlain, stepsText, `${copy.dashboardButton}: ${dashboardUrl}`].join("\n\n");

  return {
    subject,
    html: wrapHtml({ eyebrow, bodyHtml, unsubscribeUrl, language: lang }),
    text: wrapText({ bodyText, unsubscribeUrl, language: lang }),
  };
}

// The next season's start date as it reads inside a sentence (#8681):
// "Monday, January 4" / "mandag 4. januar". seasons.start_date is a calendar
// date with no clock, so it is read and formatted in UTC, the same way the
// dashboard's pause row reads next_season_start (frontend/src/lib/
// firstRaceCardModel.js). The date is a parameter formatted by Intl, never
// written into the copy (docs/TONE_OF_VOICE.md). Missing or unreadable: null,
// and the caller renders the variant without a date.
function formatSeasonStartDate(value, lang) {
  if (!value) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return new Intl.DateTimeFormat(lang === "da" ? "da" : "en", {
    timeZone: "UTC",
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(new Date(ms));
}

/**
 * D1 nudge email, sent 20-30h after signup for accounts that have not come back.
 *
 * Two truthful variants gated on hasResults (review fix, PR #2728):
 * production data shows only ~1/3 of new teams have race_results within
 * 24h, so claiming results exist for everyone would be an invented claim for
 * the other ~2/3 — the caller (emailDay1Sweep.js) checks race_results per
 * team and passes the real answer in.
 *
 * #2853 v2: the CTA is a single "Open your dashboard" link in both variants,
 * per the locked copy in docs/drafts/mailtekster-2853-v2-dolmer-2026-09-02.md
 * — the #3310/#3912 per-race/per-stage deep link this template used to build
 * from an optional latestRaceId/latestStageNumber is dropped along with it
 * (emailDay1Sweep.js no longer looks those columns up either).
 *
 * #8681: a third truthful variant for a season pause, where no race is on the
 * team's calendar. The no-results copy above says "your first race is on the
 * calendar", which is an invented claim for a team created between two
 * seasons. The caller decides seasonPause (emailDay1Sweep.js, the same rule
 * the dashboard's first-race card uses) and passes the next season's start
 * date when one is known. Copy owner-approved 4/12 (issue #8681), verbatim.
 * hasResults wins over seasonPause: a team with results gets the results mail.
 * @param {{teamName: string, hasResults: boolean, seasonPause?: boolean, nextSeasonStart?: string|null, unsubscribeUrl: string, language?: string}} args
 */
export function buildDay1Email({ teamName, hasResults, seasonPause = false, nextSeasonStart = null, unsubscribeUrl, language }) {
  const lang = normalizeLanguage(language);
  const copy = copyFor(lang);
  const name = escapeHtml(teamName) || copy.fallbackTeamNameCap;
  const plainName = teamName || copy.fallbackTeamNameCap;
  const dashboardUrl = withEmailUtm(DASHBOARD_URL, "day1");
  const eyebrow = lang === "da" ? "DAG 1" : "DAY 1";

  if (hasResults) {
    const subject = lang === "da" ? "Dag 1: dine ryttere har allerede kørt" : "Day 1: your riders have already raced";
    const line =
      lang === "da"
        ? `${name} kørte mens du var væk. Resultaterne er klar. Se hvem der klarede sig godt og hvem der ikke gjorde det, og tjek de auktioner der lukker i dag, før en anden tager den rytter du ville have.`
        : `${name} raced while you were away. The results are up. Have a look at who did well and who did not, and check the auctions closing today before someone else takes the rider you wanted.`;
    const linePlain =
      lang === "da"
        ? `${plainName} kørte mens du var væk. Resultaterne er klar. Se hvem der klarede sig godt og hvem der ikke gjorde det, og tjek de auktioner der lukker i dag, før en anden tager den rytter du ville have.`
        : `${plainName} raced while you were away. The results are up. Have a look at who did well and who did not, and check the auctions closing today before someone else takes the rider you wanted.`;

    const bodyHtml = `
      <p style="margin:0 0 16px;">${copy.greeting}</p>
      <p style="margin:0 0 16px;">${line}</p>
      <p style="margin:0 0 8px;">${primaryButtonHtml(dashboardUrl, copy.dashboardButton)}</p>
    `.trim();

    const bodyText = [copy.greeting, linePlain, `${copy.dashboardButton}: ${dashboardUrl}`].join("\n\n");

    return {
      subject,
      html: wrapHtml({ eyebrow, bodyHtml, unsubscribeUrl, language: lang }),
      text: wrapText({ bodyText, unsubscribeUrl, language: lang }),
    };
  }

  if (seasonPause) {
    const date = formatSeasonStartDate(nextSeasonStart, lang);
    // Unknown date (no upcoming season row, or no start date on it): the
    // second sentence loses its date clause and the subject loses its date.
    const subject = date
      ? lang === "da" ? `Dag 1: næste sæson starter ${date}` : `Day 1: the next season starts on ${date}`
      : lang === "da" ? "Dag 1: næste sæson starter" : "Day 1: the next season starts";
    const pauseLine = (teamLabel) => {
      if (lang === "da") {
        const firstRace = date
          ? `Næste sæson starter ${date}, og dit første løb dukker op på dit dashboard, så snart det er sat i kalenderen.`
          : "Dit første løb dukker op på dit dashboard, så snart det er sat i kalenderen.";
        return `${teamLabel} er klar. ${firstRace} Indtil da træner dine ryttere hver dag, og det tæller med i den nye sæson. I dag: tjek de auktioner, der lukker i aften, og byg den trup, du vil starte med.`;
      }
      const firstRace = date
        ? `The next season starts on ${date}, and your first race shows up on your dashboard as soon as it is on the calendar.`
        : "Your first race shows up on your dashboard as soon as it is on the calendar.";
      return `${teamLabel} is ready. ${firstRace} Until then your riders train every day, and it counts toward the new season. Today: check the auctions closing tonight and build the squad you want to start with.`;
    };

    const bodyHtml = `
      <p style="margin:0 0 16px;">${copy.greeting}</p>
      <p style="margin:0 0 16px;">${pauseLine(name)}</p>
      <p style="margin:0 0 8px;">${primaryButtonHtml(dashboardUrl, copy.dashboardButton)}</p>
    `.trim();

    const bodyText = [copy.greeting, pauseLine(plainName), `${copy.dashboardButton}: ${dashboardUrl}`].join("\n\n");

    return {
      subject,
      html: wrapHtml({ eyebrow, bodyHtml, unsubscribeUrl, language: lang }),
      text: wrapText({ bodyText, unsubscribeUrl, language: lang }),
    };
  }

  const subject = lang === "da" ? "Dag 1: dit første løb er på kalenderen" : "Day 1: your first race is on the calendar";
  const line =
    lang === "da"
      ? `${name}s første løb er på kalenderen og kører af sig selv. I dag: tjek de auktioner der lukker i aften, og vælg selv din opstilling til det første løb. Gør du ingenting, fylder assistenten hullerne, men dine egne valg er bedre.`
      : `${name}'s first race is on the calendar and runs by itself. Today: check the auctions closing tonight, and pick your own lineup for the first race. If you do nothing, the assistant fills the gaps, but your own picks are better.`;
  const linePlain =
    lang === "da"
      ? `${plainName}s første løb er på kalenderen og kører af sig selv. I dag: tjek de auktioner der lukker i aften, og vælg selv din opstilling til det første løb. Gør du ingenting, fylder assistenten hullerne, men dine egne valg er bedre.`
      : `${plainName}'s first race is on the calendar and runs by itself. Today: check the auctions closing tonight, and pick your own lineup for the first race. If you do nothing, the assistant fills the gaps, but your own picks are better.`;

  const bodyHtml = `
    <p style="margin:0 0 16px;">${copy.greeting}</p>
    <p style="margin:0 0 16px;">${line}</p>
    <p style="margin:0 0 8px;">${primaryButtonHtml(dashboardUrl, copy.dashboardButton)}</p>
  `.trim();

  const bodyText = [copy.greeting, linePlain, `${copy.dashboardButton}: ${dashboardUrl}`].join("\n\n");

  return {
    subject,
    html: wrapHtml({ eyebrow, bodyHtml, unsubscribeUrl, language: lang }),
    text: wrapText({ bodyText, unsubscribeUrl, language: lang }),
  };
}

/**
 * Race-digest "you were away" email (#4650). No longer a daily report — the
 * caller (emailRaceDigestSweep.js) only reaches this template for a manager
 * who has been absent 3+ days and has at least one result since their last
 * visit. `results` is already reduced to the manager's best (lowest rank)
 * placement per race since that visit — never invented, every line comes
 * straight from a race_results row the caller fetched.
 *
 * #2853 v2: the #3399 narrative-headline/"best moment" lead-in this template
 * used to render is dropped — the locked copy in
 * docs/drafts/mailtekster-2853-v2-dolmer-2026-09-02.md goes straight from the
 * greeting to the result lines, no room left for a headline paragraph.
 * @param {{teamName: string, results: Array<{riderName: string, rank: number|null, raceName: string}>, unsubscribeUrl: string, language?: string}} args
 */
export function buildRaceDigestEmail({ teamName, results, unsubscribeUrl, language }) {
  const lang = normalizeLanguage(language);
  const copy = copyFor(lang);
  const name = escapeHtml(teamName) || copy.fallbackTeamNameCap;
  const plainName = teamName || copy.fallbackTeamNameCap;
  const subject = lang === "da" ? `${plainName} kørte mens du var væk` : `${plainName} raced while you were away`;
  const rows = Array.isArray(results) ? results.filter((r) => r && r.riderName && r.raceName) : [];
  const resultsUrl = withEmailUtm(RESULTS_URL, "race_digest");

  // #4654 (Danish rank wording): "placering" is the term backend/lib's own
  // race-result notifications already use for this exact shape (see
  // frontend/public/locales/da/backendMessages.json's "Din bedste: {rider},
  // placering {position}." string) — reused here instead of inventing a new
  // Danish word ("plads") for the same concept.
  const noResultsLine =
    lang === "da" ? "Dit holds resultater siden dit sidste besøg er klar." : "Your team's results since your last visit are ready.";
  const introLine =
    lang === "da" ? `${name} kørte mens du var væk. Bedste resultater siden dit sidste besøg:` : `${name} raced while you were away. Best results since your last visit:`;
  const introLinePlain =
    lang === "da"
      ? `${plainName} kørte mens du var væk. Bedste resultater siden dit sidste besøg:`
      : `${plainName} raced while you were away. Best results since your last visit:`;

  const linesHtml = rows.length
    ? `<ul style="margin:0 0 24px;padding-left:20px;">${rows
        .map((r) => {
          const rider = escapeHtml(r.riderName);
          const race = escapeHtml(r.raceName);
          const line =
            r.rank != null
              ? lang === "da"
                ? `${rider}: placering ${escapeHtml(r.rank)} i ${race}`
                : `${rider}: rank ${escapeHtml(r.rank)} in ${race}`
              : lang === "da"
                ? `${rider}: resultater i ${race}`
                : `${rider}: results in ${race}`;
          return `<li style="margin-bottom:6px;">${line}</li>`;
        })
        .join("")}</ul>`
    : `<p style="margin:0 0 24px;">${noResultsLine}</p>`;

  const linesText = rows.length
    ? rows
        .map((r) =>
          r.rank != null
            ? lang === "da"
              ? `${r.riderName}: placering ${r.rank} i ${r.raceName}`
              : `${r.riderName}: rank ${r.rank} in ${r.raceName}`
            : lang === "da"
              ? `${r.riderName}: resultater i ${r.raceName}`
              : `${r.riderName}: results in ${r.raceName}`
        )
        .join("\n")
    : noResultsLine;

  const bodyHtml = `
    <p style="margin:0 0 16px;">${copy.greeting}</p>
    <p style="margin:0 0 16px;">${introLine}</p>
    ${linesHtml}
    <p style="margin:0 0 8px;">${primaryButtonHtml(resultsUrl, copy.resultsButton)}</p>
  `.trim();

  const bodyText = [copy.greeting, introLinePlain, linesText, `${copy.resultsButton}: ${resultsUrl}`].join("\n\n");

  return {
    subject,
    html: wrapHtml({ eyebrow: lang === "da" ? "VELKOMMEN TILBAGE" : "WELCOME BACK", bodyHtml, unsubscribeUrl, language: lang }),
    text: wrapText({ bodyText, unsubscribeUrl, language: lang }),
  };
}

// Win-back CTA label ("Go to your team" / "Gaa til dit hold") is deliberately
// its own constant, not added to the shared COPY.dashboardButton other
// templates use for the same URL -- welcome/day1/race_digest keep "Open your
// dashboard" verbatim; only this template's button reads differently per the
// owner-approved draft.
// "4" -> "4th", "11" -> "11th", "22" -> "22nd" for the win-back rank clause.
function englishOrdinal(n) {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  return `${n}${{ 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th"}`;
}

const WINBACK_CTA = {
  en: "Go to your team",
  da: "Gå til dit hold",
};

// EN/DA "what changed" bullets, owner-approved verbatim 22/9 (#2760,
// docs/drafts/2026-09-22-winback-mail.md) -- do not reword without going
// back to the owner, same rule as the #2853 locked copy above. Board and
// training are phrased "arrives/rebuilt for season 4" so the line stays true
// whether or not their feature flags are on by the time this sends (ejer
// 22/9): the sentence describes what season 4 brings, not today's flag
// state. Each entry is [bold lead-in, rest of the sentence] so the HTML can
// wrap the lead-in in <strong> while the plain-text part reads as one
// sentence.
const WINBACK_NEWS = {
  en: [
    [
      "Training has been rebuilt for season 4.",
      "Three new hard sessions, a training score from 1 to 99 on every rider, and your riders train per race day instead of per calendar day, so a busy week and a quiet week finally feel different.",
    ],
    ["A real board arrives with season 4.", "Your board hands you mandates and holds proper meetings. Ignore them at your own risk."],
    [
      "The academy got Graduation Day.",
      "Your talents turn 23 and you decide who moves up, who is sold and who is released. U23 and junior squads are next.",
    ],
    ["Rider values get fixed properly.", "Value follows the rating you see on the card, so training you can see becomes value you can see."],
    [
      "Same chances to develop, whatever your division.",
      "In season 4 every division has the same number of training days, so your riders develop as fast in division 4 as in division 1.",
    ],
    ["A new race engine arrives with season 4.", "Races are run in segments, so breaks, climbs and finales play out where they should."],
  ],
  da: [
    [
      "Træningen er bygget om til sæson 4.",
      "Tre nye hårde pas, en træningsscore fra 1 til 99 på hver rytter, og dine ryttere træner pr. løbsdag i stedet for pr. kalenderdag, så en travl uge og en stille uge endelig føles forskelligt.",
    ],
    ["En rigtig bestyrelse kommer med sæson 4.", "Din bestyrelse giver dig mandater og holder rigtige møder. Ignorér dem på eget ansvar."],
    [
      "Akademiet har fået Graduation Day.",
      "Dine talenter fylder 23, og du bestemmer hvem der rykker op, sælges eller frigives. U23- og juniortrupper er det næste.",
    ],
    ["Rytterværdierne bliver rettet ordentligt.", "Værdien følger den rating du ser på kortet, så træning du kan se bliver værdi du kan se."],
    [
      "Samme muligheder for udvikling, uanset division.",
      "I sæson 4 har alle divisioner lige mange træningsdage, så dine ryttere udvikler sig lige så hurtigt i division 4 som i division 1.",
    ],
    ["En ny løbsmotor kommer med sæson 4.", "Løbene køres i segmenter, så udbrud, stigninger og finaler afgøres der hvor de skal."],
  ],
};

// The win-back opening sentence (#2760, locked 22/9), shared with the #5814
// season-signup reminder, which opens with exactly the same line. Two
// renderings: `escaped: true` for the HTML body (escaped team name + pool
// label), `escaped: false` for the plaintext part (raw values), the same
// split buildDay1Email/buildRaceDigestEmail use above. The rank/pool clause
// is dropped entirely (not left blank) when the manager has no active-season
// standing, per the draft's placeholder note.
function winbackOpeningLine({ lang, name, plainName, hasRank, rankInDivision, poolLabel, escaped }) {
  const teamWord = escaped ? name : plainName;
  const base =
    lang === "da"
      ? `${teamWord} er stadig dit, præcis som du forlod det. Holdet kørte videre mens du var væk`
      : `${teamWord} is still yours, exactly as you left it. It kept racing while you were away`;
  if (!hasRank) return `${base}.`;
  const pool = escaped ? escapeHtml(poolLabel) : poolLabel;
  return lang === "da" ? `${base} og ligger lige nu som nr. ${rankInDivision} i ${pool}.` : `${base} and currently sits ${englishOrdinal(rankInDivision)} in ${pool}.`;
}

/**
 * One-off #2760 win-back email, sent at most once ever per manager by
 * scripts/winback-send.mjs to a manager absent WINBACK_DORMANCY_DAYS+
 * (backend/lib/winbackSegment.js) who has explicitly opted into
 * consent_preferences.email_marketing (audit section 1.3 -- this is
 * marketing, not a transactional/service message).
 *
 * COPY LOCKED -- owner-approved verbatim 22/9 (#2760,
 * docs/drafts/2026-09-22-winback-mail.md): same paragraphs, same order, same
 * bullets, in the owner's jeg/du voice, no em-dash. Do not reword without
 * going back to the owner. daysSinceLastSeen is accepted (callers keep
 * passing it unchanged) but no longer rendered -- the draft's status line
 * reads the same for every manager regardless of how long they have been
 * away, replacing the old "N days ago" / "never logged back in" variants.
 * rankInDivision/poolLabel are still optional (a manager who never reached
 * an active-season standing has neither) -- the sentence degrades
 * gracefully instead of printing a blank/undefined.
 * @param {{teamName: string, daysSinceLastSeen: number|null, rankInDivision: number|null, poolLabel: string|null, unsubscribeUrl: string, language?: string}} args
 */
export function buildWinbackEmail({ teamName, daysSinceLastSeen: _daysSinceLastSeen, rankInDivision, poolLabel, unsubscribeUrl, language }) {
  const lang = normalizeLanguage(language);
  const copy = copyFor(lang);
  const name = escapeHtml(teamName) || copy.fallbackTeamName;
  const plainName = teamName || copy.fallbackTeamName;
  const dashboardUrl = withEmailUtm(DASHBOARD_URL, "winback");
  const eyebrow = lang === "da" ? "SÆSON 4" : "SEASON 4";
  const hasRank = rankInDivision != null && poolLabel;
  const ctaLabel = WINBACK_CTA[lang];
  const news = WINBACK_NEWS[lang];

  const subject = lang === "da" ? "Vi har savnet dig. Sæson 4 starter 28. september." : "We missed you. Season 4 starts 28 September.";

  const openingLine = winbackOpeningLine({ lang, name, plainName, hasRank, rankInDivision, poolLabel, escaped: true });
  const openingLinePlain = winbackOpeningLine({ lang, name, plainName, hasRank, rankInDivision, poolLabel, escaped: false });

  const introLine = lang === "da" ? "Der er sket meget siden sidst, og mere lander med sæson 4:" : "A lot has happened since you were last here, and more lands with season 4:";

  const newsListHtml = `<ul style="margin:0 0 24px;padding-left:20px;">${news
    .map(([lead, rest]) => `<li style="margin-bottom:10px;"><strong>${escapeHtml(lead)}</strong> ${escapeHtml(rest)}</li>`)
    .join("")}</ul>`;
  const newsListText = news.map(([lead, rest]) => `${lead} ${rest}`).join("\n\n");

  const closingLine =
    lang === "da"
      ? "Sæson 4 starter 28. september. Hold der bliver væk parkeres uden for divisionerne ved skiftet, så vil du med igen, er det denne uge."
      : "Season 4 starts 28 September. Teams that stay away are parked outside the divisions at the switch, so if you want back in, this is the week.";

  const bodyHtml = `
    <p style="margin:0 0 16px;">${copy.greeting}</p>
    <p style="margin:0 0 16px;">${openingLine}</p>
    <p style="margin:0 0 16px;">${introLine}</p>
    ${newsListHtml}
    <p style="margin:0 0 16px;">${closingLine}</p>
    <p style="margin:0 0 8px;">${primaryButtonHtml(dashboardUrl, ctaLabel)}</p>
  `.trim();

  const bodyText = [
    copy.greeting,
    openingLinePlain,
    introLine,
    newsListText,
    closingLine,
    `${ctaLabel}: ${dashboardUrl}`,
  ].join("\n\n");

  return {
    subject,
    html: wrapHtml({ eyebrow, bodyHtml, unsubscribeUrl, language: lang }),
    text: wrapText({ bodyText, unsubscribeUrl, language: lang }),
  };
}

// ─── s5-launch win-back campaign (#6554) ────────────────────────────────────
// Named win-back campaign (winbackSegment.js WINBACK_CAMPAIGNS), sent by
// scripts/winback-send.mjs --campaign s5-launch. DRAFT copy from Codex 13/10
// (signature "Dolmer" via wrapHtml/wrapText); final owner review 21/10 before
// any send, same rule as the 22/9 text: reword only with the owner.
// #6300: preheader and footer are the owner-approved texts from the 21/10
// appendix. The footer names the consent the campaign is sent on (season
// updates), not the shared "you have an account" line.
const S5_LAUNCH_COPY = {
  en: {
    subject: "A new season in Cycling Zone",
    eyebrow: "SEASON 5",
    paragraphs: [
      "I’m getting ready for Season 5 in Cycling Zone. The season change is on 25 October, and I’d like to invite you to take another look.",
      "If you miss building a team and following your riders, log in to see your team and decide what you’d like to do next. You can play without a subscription.",
      "If something was confusing or frustrating when you left, I’d also like to understand what happened. A specific example from your last visit would help me more than guessing which feature to build next.",
    ],
    cta: "Open Cycling Zone",
    preheader: "Take another look ahead of the 25 October season change.",
    unsubLine: "You’re receiving this because you opted in to emails about season updates.",
    unsubLinkText: "Unsubscribe",
  },
  da: {
    subject: "En ny sæson i Cycling Zone",
    eyebrow: "SÆSON 5",
    paragraphs: [
      "Jeg gør klar til sæson 5 i Cycling Zone. Sæsonskiftet er 25. oktober, og jeg vil gerne invitere dig til at kigge ind igen.",
      "Hvis du savner at bygge et hold og følge dine ryttere, så log ind, se dit hold og vælg, hvad du har lyst til at gøre næste gang. Du kan spille uden abonnement.",
      "Hvis noget var forvirrende eller frustrerende, da du stoppede, vil jeg også gerne forstå, hvad der skete. Et konkret eksempel fra dit sidste besøg hjælper mig mere end at gætte på, hvilken funktion jeg skal bygge som den næste.",
    ],
    cta: "Åbn Cycling Zone",
    preheader: "Kig ind igen før sæsonskiftet 25. oktober.",
    unsubLine: "Du får denne mail, fordi du har sagt ja til e-mails om sæsonopdateringer.",
    unsubLinkText: "Afmeld e-mails",
  },
};

// GROWTH_STACK §3: the campaign link uses medium=email, not the loop-type
// medium withEmailUtm writes for the account mails (#6300).
const S5_LAUNCH_URL = `${DASHBOARD_URL}?utm_source=email&utm_medium=email&utm_campaign=s5-launch`;

// Preheader approved by the owner 22/10 after an inbox mock with and without
// it (#6300), so a real send carries it. Set to false to send without it;
// that is the one line. withPreheader: false overrides it per call.
const S5_PREHEADER_APPROVED = true;

export function buildS5LaunchEmail({ unsubscribeUrl, language, withPreheader = S5_PREHEADER_APPROVED }) {
  const lang = normalizeLanguage(language);
  const copy = copyFor(lang);
  const s5 = S5_LAUNCH_COPY[lang] || S5_LAUNCH_COPY.en;
  const dashboardUrl = S5_LAUNCH_URL;

  const bodyHtml = `
    <p style="margin:0 0 16px;">${copy.greeting}</p>
    ${s5.paragraphs.map((p) => `<p style="margin:0 0 16px;">${escapeHtml(p)}</p>`).join("\n    ")}
    <p style="margin:0 0 8px;">${primaryButtonHtml(dashboardUrl, s5.cta)}</p>
  `.trim();

  const bodyText = [copy.greeting, ...s5.paragraphs, `${s5.cta}: ${dashboardUrl}`].join("\n\n");

  return {
    subject: s5.subject,
    html: wrapHtml({
      eyebrow: s5.eyebrow,
      bodyHtml,
      unsubscribeUrl,
      language: lang,
      unsubLine: s5.unsubLine,
      unsubLinkText: s5.unsubLinkText,
      preheader: withPreheader ? s5.preheader : undefined,
    }),
    text: wrapText({ bodyText, unsubscribeUrl, language: lang, unsubLine: s5.unsubLine, unsubLinkText: s5.unsubLinkText }),
  };
}


// ─── Season 6 campaign drafts (#8584, #8396) ────────────────────────────────
// Two dated mails: "before-start" (Thursday 26/11) and "started" (Sunday
// 29/11). Each has three audiences by last visit: active (under two weeks),
// dormant (two to eight weeks) and away (over eight weeks), so every reader
// gets an opening that matches where they are. Only features that are on for
// every player are named. DRAFT for owner approval: this builder has no entry
// in the mail loop, the win-back sender or Resend.
//
// Best practice per the resend email-best-practices guide: a hero image of the
// new screens with real alt text (it reads on a navy cell when images are
// off), one gold primary button with a deep link, a hidden preheader, two
// subject variants under 50 characters, a <title>, lang and dir on <html> and
// on the body's first table, 16px text, a 48px tall button, sender details
// and the signed unsubscribe link in the footer, plus a plain-text version.
// The one-click List-Unsubscribe header is added by the sender
// (emailService.js), not by the template.

export const S6_EDITIONS = Object.freeze(["before-start", "started"]);
export const S6_AUDIENCES = Object.freeze(["active", "dormant", "away"]);
export const S6_SUBJECT_VARIANTS = Object.freeze(["a", "b"]);

const S6_ASSET_BASE = "https://cyclingzone.org/email/s6";
// The hero PNG is a 2x raster; the mail shows it at the body column's width.
const S6_HERO_WIDTH = 552;
// #8396 ejer 27/11: v3 is a taller annotated composite; the height differs per language.
const S6_HERO_HEIGHT = { da: 878, en: 865 };
const S6_BODY_FONT_SIZE = 16;
const S6_FOOTER_FONT_SIZE = 14;

// The audience a player belongs to, from whole days since the last visit. The
// limits are the campaign's own definition (owner 23/11): two and eight weeks.
export function s6AudienceForDaysAway(daysSinceLastSeen) {
  // No known visit reads as away: the opening then explains the most.
  if (daysSinceLastSeen === null || daysSinceLastSeen === undefined || daysSinceLastSeen === "") return "away";
  const days = Number(daysSinceLastSeen);
  if (!Number.isFinite(days) || days < 0) return "away";
  if (days < 14) return "active";
  if (days <= 56) return "dormant";
  return "away";
}

const S6_COPY = {
  en: {
    eyebrow: "Season 6",
    greeting: (team) => (team ? `Hi ${team},` : "Hi,"),
    heroAlt:
      "Three screens from Cycling Zone: the Training page with the coming week, the new planning page, and the race page with the race film.",
    roadmapIntro: "I'd like to know what you want me to build next.",
    roadmap: "Vote on the roadmap",
    awayNote: "Your team and riders are still there, and you log in the same way as before.",
    unsubLine: "You're receiving this because you opted in to emails about season updates.",
    unsubLinkText: "Unsubscribe",
    companyLine: "Cycling Zone is run by Dolmer Digital, CVR 46524861, Denmark.",
    beforeStart: {
      // #8396 ejer 26/11: subject variant a differs per audience.
      subjects: {
        a: {
          active: "Season 6 starts Saturday. Your team needs training",
          dormant: "The caps are gone in Season 6",
          away: "Cycling Zone has changed. Season 6 starts Saturday",
        },
        b: "Set your training before Season 6",
      },
      preheader: "A new development system without caps. Set your training before the first race on Monday.",
      heading: "Season 6 starts Saturday, with new training and development",
      // #8396 ejer 26/11: the division for Season 6 is only known after the
      // switch (promotion and relegation), so mail 1 names no division.
      teamLine: null,
      newsHeading: "What you can do now",
      openings: {
        active: "Season 5 ends on Saturday. Before Season 6 starts, here is what's new in the game.",
        dormant: "A lot has happened in the game. Here is what's new, all ready for Season 6.",
        away: "The game has changed a lot, and a new season is the best time to start. Here is what's new.",
      },
      news: [
        ["No more caps.", "Abilities no longer stop at a fixed ceiling. What your riders train and race is what they become."],
        ["Plan training a week ahead.", "The Today tab shows the next seven days, race days included, and the forecast follows the lineup you pick."],
        ["You decide what a race day costs.", "Order each day's passes with Week blocks, or build a Rotation that waits while a rider races, rests or is injured."],
        ["Watch the work pay off.", "Press Train now and see the XP count up rider by rider. Abilities that rise are marked as it happens."],
        ["An academy worth opening.", "Juniors, U23 riders and talents get their own page, and you can pick an age focus for the weekly intake."],
        ["A new planning page and race film.", "Week, race list and month calendar sit together in Planning. After a stage, the race film shows where it was decided."],
      ],
      deadline: "The first race is on Monday 30 November. Set your training and your team before then.",
      cta: "Get your team ready for Season 6",
    },
    started: {
      // #8396 ejer 30/11: the season began before mail 1 went out. One mail:
      // the training page first, no caps early, the planning page as a card.
      subjects: {
        a: {
          active: "Season 6 is underway",
          dormant: "Season 6 has started, and your team is still there",
          away: "A lot has happened in Cycling Zone",
        },
        b: "No cap on rider abilities in Season 6",
      },
      preheader: "New training, no cap on abilities and a new planning page.",
      heading: "Season 6 is underway",
      teamLine: null,
      openings: {
        active: "I've reworked training and development. Your riders no longer have a cap on their abilities.",
        dormant: "It's been a while since you last logged in. I've reworked training and development. Your riders no longer have a cap on their abilities.",
        away: "It's been a long time since you last logged in, and a lot has happened in the game. I've reworked training and development. Your riders no longer have a cap on their abilities.",
      },
      imageIntro: "This is the new training page:",
      trainingAlt: "The training page in Cycling Zone: the next seven days with the race days, the Train now button and the riders with form and fatigue.",
      newsHeading: "What you can do now",
      news: [
        ["", "You can see the next seven days and which of them have races, so you know who races and who trains."],
        ["", "When you train, you see XP count up rider by rider, and the abilities that go up are marked."],
      ],
      cta: "Set your team's training",
      planningTitle: "New planning page",
      planningBody: "On the new planning page you can see the climbs and cobbles in a race before you pick your team. Here is Vlaamse Doortocht, one of this week's races:",
      planningAlt: "Route profile of Vlaamse Doortocht in the new planning page, coloured by gradient, with cobbled sectors and categorised climbs.",
      planningLink: "Open planning",
      moreBefore: "The academy has its own page now. The rest is in the",
      moreLink: "patch notes",
      discordBefore: "If something bugs you or you have an idea, write to me on",
      thanks: "Thanks for playing.",
    },
  },
  da: {
    eyebrow: "Sæson 6",
    greeting: (team) => (team ? `Hej ${team},` : "Hej,"),
    heroAlt:
      "Tre skærmbilleder fra Cycling Zone: træningssiden med den kommende uge, den nye planlægningsside og løbssiden med løbsfilmen.",
    roadmapIntro: "Jeg vil gerne høre, hvad du synes, jeg skal bygge som det næste.",
    roadmap: "Stem på roadmappet",
    awayNote: "Dit hold og dine ryttere er der stadig, og du logger ind som før.",
    unsubLine: "Du får denne mail, fordi du har sagt ja til e-mails om sæsonopdateringer.",
    unsubLinkText: "Afmeld e-mails",
    companyLine: "Cycling Zone drives af Dolmer Digital, CVR 46524861, Danmark.",
    beforeStart: {
      // #8396 ejer 26/11: emnelinje a er forskellig pr. gruppe.
      subjects: {
        a: {
          active: "Sæson 6 starter lørdag. Dit hold mangler træning",
          dormant: "Lofterne er væk i sæson 6",
          away: "Spillet har ændret sig. Sæson 6 starter lørdag",
        },
        b: "Sæt træningen før sæson 6",
      },
      preheader: "Nyt udviklingssystem uden lofter. Sæt træningen inden første løb mandag.",
      heading: "Sæson 6 starter lørdag med ny træning og udvikling",
      // #8396 ejer 26/11: divisionen i sæson 6 kendes først efter skiftet
      // (op- og nedrykning), så mail 1 nævner ingen division.
      teamLine: null,
      newsHeading: "Det kan du nu",
      openings: {
        active: "Sæson 5 slutter lørdag. Inden sæson 6 starter, kan du se, hvad der er nyt i spillet.",
        dormant: "Der er sket meget i spillet. Her er det nye, klar til sæson 6.",
        away: "Spillet har ændret sig meget, og en ny sæson er det bedste tidspunkt at starte. Her er det nye.",
      },
      news: [
        ["Lofterne er væk.", "Evnerne stopper ikke længere ved et fast loft. Det, dine ryttere træner og kører, er det, de bliver til."],
        ["Planlæg træningen en uge frem.", "Fanen I dag viser de næste syv dage med løbsdagene, og prognosen følger den udtagelse, du laver."],
        ["Du bestemmer, hvad en løbsdag koster.", "Sæt dagens pas i rækkefølge med Ugeblokke, eller lav en Rotation, der venter, mens en rytter kører løb, hviler eller er skadet."],
        ["Se arbejdet give pote.", "Tryk Træn nu, og se XP tælle op rytter for rytter. De evner, der stiger, bliver markeret undervejs."],
        ["Et akademi, der er værd at åbne.", "Juniorer, U23-ryttere og talenter har fået deres egen side, og du kan vælge aldersfokus for ugens optag."],
        ["Ny planlægningsside og løbsfilm.", "Uge, løbsliste og månedskalender står samlet i Planlægning. Efter en etape viser løbsfilmen, hvor den blev afgjort."],
      ],
      deadline: "Første løb køres mandag den 30. november. Sæt træning og hold inden da.",
      cta: "Gør holdet klar til sæson 6",
    },
    started: {
      // #8396 ejer 30/11: sæsonen startede før mail 1 gik ud. Én mail:
      // træningssiden først, ingen lofter tidligt, planlægningssiden som kort.
      subjects: {
        a: {
          active: "Sæson 6 er i gang",
          dormant: "Sæson 6 er startet, og dit hold er der stadig",
          away: "Der er sket meget i Cycling Zone",
        },
        b: "Intet loft over rytternes evner i sæson 6",
      },
      preheader: "Ny træning, intet loft over evnerne og en ny planlægningsside.",
      heading: "Sæson 6 er i gang",
      teamLine: null,
      openings: {
        active: "Jeg har lavet træning og udvikling om. Der er ikke længere et loft over dine rytteres evner.",
        dormant: "Det er et stykke tid siden, du sidst var inde. Jeg har lavet træning og udvikling om. Der er ikke længere et loft over dine rytteres evner.",
        away: "Det er længe siden, du sidst var inde, og der er sket meget i spillet. Jeg har lavet træning og udvikling om. Der er ikke længere et loft over dine rytteres evner.",
      },
      imageIntro: "Sådan ser den nye træningsside ud:",
      trainingAlt: "Træningssiden i Cycling Zone: de næste syv dage med løbsdagene, knappen Træn nu og rytterne med form og træthed.",
      newsHeading: "Det kan du nu",
      news: [
        ["", "Du kan se de næste syv dage, og hvornår der er løb, så du ved, hvem der skal køre, og hvem der skal træne."],
        ["", "Når du træner, kan du se XP tælle op rytter for rytter, og de evner, der stiger, bliver markeret."],
      ],
      cta: "Sæt træningen for dit hold",
      planningTitle: "Ny planlægningsside",
      planningBody: "På den nye planlægningsside kan du se stigninger og brosten i et løb, før du udtager holdet. Her er Vlaamse Doortocht, et af denne uges løb:",
      planningAlt: "Ruteprofilen for Vlaamse Doortocht på den nye planlægningsside, farvet efter stigning, med brostensafsnit og kategoriserede stigninger.",
      planningLink: "Åbn planlægningen",
      moreBefore: "Akademiet har fået sin egen side. Resten står i",
      moreLink: "patch notes",
      discordBefore: "Driller noget, eller har du en idé, så skriv til mig på",
      thanks: "Tak fordi du er med.",
    },
  },
};

// Each mail's primary action, as a deep link into the app. Login sends the
// player back to the same path afterwards.
const S6_CTA_PATH = {
  "before-start": "/dashboard",
  started: "/training",
};

// utm_source/utm_medium/utm_campaign are the names the channel pipeline reads
// (see withEmailUtm). utm_content carries audience and subject variant, so
// clicks can be split per group and per A/B arm.
function s6CampaignUrl(destination, edition, audience, variant) {
  const url = new URL(destination, DASHBOARD_URL);
  url.searchParams.set("utm_source", "email");
  url.searchParams.set("utm_medium", "email");
  url.searchParams.set("utm_campaign", "s6-" + edition);
  url.searchParams.set("utm_content", `${audience}-${variant}`);
  return url.href;
}

// A larger take on primaryButtonHtml for this campaign: 16px label and enough
// padding for a tap target of at least 44px. Same classes, so the dark-mode
// colour lock applies unchanged.
function s6ButtonHtml(url, label) {
  return `<a class="cz-btn" href="${escapeHtml(url)}" style="display:inline-block;padding:14px 28px;background:${GOLD};background-color:${GOLD};border-radius:${RADIUS};color:${NAVY};font-weight:700;text-decoration:none;font-size:16px;line-height:20px;mso-padding-alt:0;"><span class="cz-btn-label" style="color:${NAVY};text-decoration:none;">${escapeHtml(label)}</span></a>`;
}

// The hero sits on a navy cell: with images off, the alt text is set in light
// type on that navy, so the top of the mail still reads as a caption.
function s6HeroHtml(lang, alt) {
  // #8396: versionerede filnavne, saa mailproxyer ikke viser et gammelt cachet billede (EMAIL_STACK §5.7).
  const src = `${S6_ASSET_BASE}/s6-hero-${lang}-v3.png`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px;">
      <tr>
        <td class="cz-band" bgcolor="${NAVY}" style="background:${NAVY};background-color:${NAVY};border-radius:${RADIUS};line-height:0;font-size:0;">
          <img class="cz-hero" src="${src}" alt="${escapeHtml(alt)}" width="${S6_HERO_WIDTH}" height="${S6_HERO_HEIGHT[lang] ?? S6_HERO_HEIGHT.en}" style="display:block;width:100%;max-width:${S6_HERO_WIDTH}px;height:auto;border:0;outline:none;text-decoration:none;border-radius:${RADIUS};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.5;color:#ffffff;">
        </td>
      </tr>
    </table>`;
}

// #8396 ejer 30/11: skærmbilleder fra spillet i "started". Kilderne er 2x-rastre
// beskåret fra ejerens hold (træning) og planlægningssiden (ruteprofil).
const S6_TRAINING_HEIGHT = 390; // 784x554 kilde vist i 552 bredde
const S6_PROFILE_WIDTH = 518; // inde i kortet med 16px luft
const S6_PROFILE_HEIGHT = 242; // 752x352 kilde vist i 518 bredde

function s6ImageHtml(src, alt, height, margin, width = S6_HERO_WIDTH) {
  return `<img class="cz-hero" src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" width="${width}" height="${height}" style="display:block;width:100%;max-width:${width}px;height:auto;margin:${margin};border:1px solid #e5e0d5;border-radius:${RADIUS};outline:none;text-decoration:none;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.5;color:${TEXT};">`;
}

const S6_EXTRA_CSS = [
  `.cz-body h1{color:${TEXT} !important;}`,
  `@media (prefers-color-scheme:dark){.cz-body h1{color:${TEXT} !important;}}`,
  `[data-ogsc] .cz-body h1{color:${TEXT} !important;}`,
].join("");

function cleanText(value) {
  const text = String(value ?? "").trim();
  return text.length > 0 ? text : null;
}

// Draft for owner approval. Returns both subject variants plus the chosen one,
// the preheader, HTML and plain text. teamName and divisionName are optional;
// without them the greeting and the team line fall back to neutral wording.
export function buildS6SeasonEmail({
  edition,
  audience,
  language,
  unsubscribeUrl,
  teamName,
  divisionName,
  subjectVariant = "a",
}) {
  if (!S6_EDITIONS.includes(edition)) throw new RangeError("Unknown S6 email edition");
  if (!S6_AUDIENCES.includes(audience)) throw new RangeError("Unknown S6 email audience");
  if (!S6_SUBJECT_VARIANTS.includes(subjectVariant)) throw new RangeError("Unknown S6 subject variant");

  const lang = normalizeLanguage(language);
  const copy = S6_COPY[lang];
  const started = edition === "started";
  const version = started ? copy.started : copy.beforeStart;
  const team = cleanText(teamName);
  const division = cleanText(divisionName);

  const ctaUrl = s6CampaignUrl(S6_CTA_PATH[edition], edition, audience, subjectVariant);
  const roadmapUrl = s6CampaignUrl("/roadmap?tab=vote", edition, audience, subjectVariant);
  const greeting = copy.greeting(team);
  const teamLine = version.teamLine ? version.teamLine(team, division) : null;
  const opening = version.openings[audience];

  const listHtml = `<ul style="margin:0 0 24px;padding-left:24px;">${version.news
    .map(([title, body]) => `<li style="margin:0 0 8px;">${title ? `<strong>${escapeHtml(title)}</strong> ` : ""}${escapeHtml(body)}</li>`)
    .join("")}</ul>`;
  // #8396 ejer 30/11: "started" har punkter uden fed overskrift (ingen slogans).
  const listText = version.news.map(([title, body]) => `- ${title ? `${title} ` : ""}${body}`);

  // #8396 ejer 30/11: "started" er den ene mail efter sæsonstart. Træningssiden
  // fra kant til kant øverst, to nyheder, én knap til træningen, planlægnings-
  // siden som kort med ruteprofilen, derefter patch notes, Discord og roadmap.
  if (started) {
    const planningUrl = s6CampaignUrl("/planning/workbench", edition, audience, subjectVariant);
    const patchNotesUrl = s6CampaignUrl("/patch-notes", edition, audience, subjectVariant);
    const link = (url, label) => `<a href="${escapeHtml(url)}" style="color:inherit;">${escapeHtml(label)}</a>`;
    const startedHtml = `
    <h1 class="cz-text" style="margin:0 0 20px;font-size:24px;line-height:1.25;font-weight:700;color:${TEXT};">${escapeHtml(version.heading)}</h1>
    <p style="margin:0 0 16px;">${escapeHtml(greeting)}</p>
    <p style="margin:0 0 16px;">${escapeHtml(opening)}</p>${audience === "away" ? `
    <p style="margin:0 0 16px;">${escapeHtml(copy.awayNote)}</p>` : ""}
    <p style="margin:0 0 12px;">${escapeHtml(version.imageIntro)}</p>
    ${s6ImageHtml(`${S6_ASSET_BASE}/s6-traening-v1.png`, version.trainingAlt, S6_TRAINING_HEIGHT, "0 0 24px")}
    <h2 class="cz-text" style="margin:0 0 12px;font-size:18px;line-height:1.3;font-weight:700;color:${TEXT};">${escapeHtml(version.newsHeading)}</h2>
    ${listHtml}
    <p style="margin:0 0 28px;">${s6ButtonHtml(ctaUrl, version.cta)}</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px;border:1px solid #e5e0d5;border-radius:${RADIUS};">
      <tr><td style="padding:16px;">
        <p style="margin:0 0 4px;"><strong>${escapeHtml(version.planningTitle)}</strong></p>
        <p style="margin:0 0 12px;">${escapeHtml(version.planningBody)}</p>
        ${s6ImageHtml(`${S6_ASSET_BASE}/s6-ruteprofil-v1.png`, version.planningAlt, S6_PROFILE_HEIGHT, "0 0 12px", S6_PROFILE_WIDTH)}
        <p style="margin:0;">${link(planningUrl, version.planningLink)}</p>
      </td></tr>
    </table>
    <p style="margin:0 0 16px;">${escapeHtml(version.moreBefore)} ${link(patchNotesUrl, version.moreLink)}.</p>
    <p style="margin:0 0 16px;">${escapeHtml(version.discordBefore)} ${link(DISCORD_URL, "Discord")}. ${escapeHtml(copy.roadmapIntro)} ${link(roadmapUrl, copy.roadmap)}.</p>
    <p style="margin:0 0 24px;">${escapeHtml(version.thanks)}</p>
  `.trim();
    const startedText = [
      version.heading,
      greeting,
      opening,
      ...(audience === "away" ? [copy.awayNote] : []),
      version.newsHeading,
      listText.join("\n"),
      `${version.cta}: ${ctaUrl}`,
      `${version.planningTitle}. ${version.planningBody} ${version.planningLink}: ${planningUrl}`,
      `${version.moreBefore} ${version.moreLink}: ${patchNotesUrl}`,
      `${version.discordBefore} Discord: ${DISCORD_URL}`,
      `${copy.roadmapIntro} ${copy.roadmap}: ${roadmapUrl}`,
      version.thanks,
    ].join("\n\n");
    return finishS6Email({ copy, version, audience, edition, subjectVariant, unsubscribeUrl, lang, bodyHtml: startedHtml, bodyText: startedText });
  }

  const bodyHtml = `
    ${s6HeroHtml(lang, copy.heroAlt)}
    <h1 class="cz-text" style="margin:0 0 20px;font-size:24px;line-height:1.25;font-weight:700;color:${TEXT};">${escapeHtml(version.heading)}</h1>
    <p style="margin:0 0 16px;">${escapeHtml(greeting)}</p>
    ${teamLine ? `<p style="margin:0 0 16px;"><strong>${escapeHtml(teamLine)}</strong></p>` : ""}
    <p style="margin:0 0 16px;">${escapeHtml(opening)}</p>${version.newsHeading ? `
    <h2 class="cz-text" style="margin:0 0 12px;font-size:18px;line-height:1.3;font-weight:700;color:${TEXT};">${escapeHtml(version.newsHeading)}</h2>` : ""}
    ${listHtml}${version.deadline ? `
    <p style="margin:0 0 16px;"><strong>${escapeHtml(version.deadline)}</strong></p>` : ""}
    <p style="margin:0 0 24px;">${s6ButtonHtml(ctaUrl, version.cta)}</p>${audience === "away" ? `
    <p style="margin:0 0 16px;">${escapeHtml(copy.awayNote)}</p>` : ""}
    <p style="margin:0 0 24px;">${escapeHtml(copy.roadmapIntro)} <a href="${escapeHtml(roadmapUrl)}" style="color:inherit;">${escapeHtml(copy.roadmap)}</a>.</p>
  `.trim();

  const bodyText = [
    version.heading,
    greeting,
    ...(teamLine ? [teamLine] : []),
    opening,
    ...(version.newsHeading ? [version.newsHeading] : []),
    listText.join("\n"),
    ...(version.deadline ? [version.deadline] : []),
    `${version.cta}: ${ctaUrl}`,
    ...(audience === "away" ? [copy.awayNote] : []),
    `${copy.roadmapIntro} ${copy.roadmap}: ${roadmapUrl}`,
  ].join("\n\n");

  return finishS6Email({ copy, version, audience, edition, subjectVariant, unsubscribeUrl, lang, bodyHtml, bodyText });
}

// Subject, preheader, footer and wrapping are the same for both editions.
function finishS6Email({ copy, version, audience, edition, subjectVariant, unsubscribeUrl, lang, bodyHtml, bodyText }) {
  const pickSubject = (entry) => (typeof entry === "string" ? entry : entry[audience]);
  const subject = pickSubject(version.subjects[subjectVariant]);
  const footer = {
    language: lang,
    unsubscribeUrl: s6CampaignUrl(unsubscribeUrl, edition, audience, subjectVariant),
    unsubLine: copy.unsubLine,
    unsubLinkText: copy.unsubLinkText,
    includeDiscord: false,
    companyLine: copy.companyLine,
  };

  return {
    subject,
    subjectVariants: Object.fromEntries(Object.entries(version.subjects).map(([k, v]) => [k, pickSubject(v)])),
    preheader: version.preheader,
    html: wrapHtml({
      ...footer,
      eyebrow: copy.eyebrow,
      eyebrowUppercase: false, // #8725 ejer 26/11: ingen små versaler
      preheader: version.preheader,
      bodyHtml,
      title: subject,
      dir: "ltr",
      bodyFontSize: S6_BODY_FONT_SIZE,
      footerFontSize: S6_FOOTER_FONT_SIZE,
      extraCss: S6_EXTRA_CSS,
    }),
    text: wrapText({ ...footer, bodyText }),
  };
}

// ─── season_signup_reminder (#5814) ─────────────────────────────────────────
// One-off reminder, sent by scripts/season-signup-reminder-send.mjs on the
// last day of season 3 to managers whose team the season switch would park
// (backend/lib/seasonSignupReminder.js). Copy lives in
// docs/drafts/2026-09-27-season-signup-reminder-mail.md, owner's jeg/du
// voice, no em-dash. It shares the win-back layout, eyebrow and opening line,
// but NOT the win-back bullets verbatim: the 22/9 text is locked and partly
// out of date (U23/junior squads are open now, the new race engine is not on
// yet), so this mail carries its own list. Bullets 1, 2 and 5 are still the
// win-back entries by reference, so the two mails can never drift on them.

const SEASON_SIGNUP_REMINDER_CTA = {
  en: "Keep my spot",
  da: "Behold min plads",
};

const SEASON_SIGNUP_REMINDER_NEWS = {
  en: [
    WINBACK_NEWS.en[0],
    WINBACK_NEWS.en[1],
    [
      "Your U23 and junior squads are open.",
      "Your talents get their own U23 and junior teams with their own races in season 4, and on Graduation Day you decide who moves up, who is sold and who is released.",
    ],
    ["Rider values have been recalculated.", "Value now follows the rating you see on the card, so training you can see becomes value you can see."],
    WINBACK_NEWS.en[4],
    [
      "A new race engine is on its way.",
      "Races are run in segments, so breaks, climbs and finales play out where they should. I switch it on when it is ready.",
    ],
  ],
  da: [
    WINBACK_NEWS.da[0],
    WINBACK_NEWS.da[1],
    [
      "Dine U23- og juniorhold er åbne.",
      "Dine talenter får egne U23- og juniorhold med egne løb i sæson 4, og på Graduation Day bestemmer du, hvem der rykker op, sælges eller frigives.",
    ],
    ["Rytterværdierne er regnet om.", "Værdien følger nu den rating du ser på kortet, så træning du kan se bliver værdi du kan se."],
    WINBACK_NEWS.da[4],
    [
      "En ny løbsmotor er på vej.",
      "Løbene køres i segmenter, så udbrud, stigninger og finaler afgøres der hvor de skal. Jeg tænder den, når den er klar.",
    ],
  ],
};

/**
 * #5814 season-signup reminder: one tap on "Sign up for next season" before
 * the season switch keeps the team in its division. Same inputs as
 * buildWinbackEmail minus daysSinceLastSeen (the copy never renders it).
 * @param {{teamName: string, rankInDivision: number|null, poolLabel: string|null, unsubscribeUrl: string, language?: string}} args
 */
export function buildSeasonSignupReminderEmail({ teamName, rankInDivision, poolLabel, unsubscribeUrl, language }) {
  const lang = normalizeLanguage(language);
  const copy = copyFor(lang);
  const name = escapeHtml(teamName) || copy.fallbackTeamName;
  const plainName = teamName || copy.fallbackTeamName;
  const dashboardUrl = withEmailUtm(DASHBOARD_URL, "signup_reminder");
  const eyebrow = lang === "da" ? "SÆSON 4" : "SEASON 4";
  const hasRank = rankInDivision != null && poolLabel;
  const ctaLabel = SEASON_SIGNUP_REMINDER_CTA[lang];
  const news = SEASON_SIGNUP_REMINDER_NEWS[lang];

  const subject = lang === "da" ? "Sæson 4 starter mandag. Ét tryk holder din plads." : "Season 4 starts Monday. One tap keeps your spot.";

  const openingLine = winbackOpeningLine({ lang, name, plainName, hasRank, rankInDivision, poolLabel, escaped: true });
  const openingLinePlain = winbackOpeningLine({ lang, name, plainName, hasRank, rankInDivision, poolLabel, escaped: false });

  const introLine = lang === "da" ? "Der er sket meget siden sidst, og mere lander med sæson 4:" : "A lot has happened since you were last here, and more lands with season 4:";

  const newsListHtml = `<ul style="margin:0 0 24px;padding-left:20px;">${news
    .map(([lead, rest]) => `<li style="margin-bottom:10px;"><strong>${escapeHtml(lead)}</strong> ${escapeHtml(rest)}</li>`)
    .join("")}</ul>`;
  const newsListText = news.map(([lead, rest]) => `${lead} ${rest}`).join("\n\n");

  const closingLine =
    lang === "da"
      ? "Sæson 3 slutter søndag aften, og sæson 4 starter 28. september. Hold, der har været væk i 30 dage, parkeres uden for divisionerne ved skiftet. Ét tryk holder din plads: log ind og tryk Tilmeld dig næste sæson på dit dashboard før kl. 19 søndag 27. september. Når du det ikke, slettes intet, og ét tryk henter dig tilbage senere."
      : "Season 3 ends Sunday evening, and season 4 starts 28 September. Teams that have been away for 30 days are parked outside the divisions at the switch. One tap keeps your spot: log in and press Sign up for next season on your dashboard before 19:00 Danish time on Sunday 27 September. If you miss it, nothing is deleted, and one tap brings you back later.";

  const bodyHtml = `
    <p style="margin:0 0 16px;">${copy.greeting}</p>
    <p style="margin:0 0 16px;">${openingLine}</p>
    <p style="margin:0 0 16px;">${introLine}</p>
    ${newsListHtml}
    <p style="margin:0 0 16px;">${escapeHtml(closingLine)}</p>
    <p style="margin:0 0 8px;">${primaryButtonHtml(dashboardUrl, ctaLabel)}</p>
  `.trim();

  const bodyText = [
    copy.greeting,
    openingLinePlain,
    introLine,
    newsListText,
    closingLine,
    `${ctaLabel}: ${dashboardUrl}`,
  ].join("\n\n");

  return {
    subject,
    html: wrapHtml({ eyebrow, bodyHtml, unsubscribeUrl, language: lang }),
    text: wrapText({ bodyText, unsubscribeUrl, language: lang }),
  };
}

export function buildLoopEmail(type, data) {
  if (type === "welcome") return buildWelcomeEmail(data);
  if (type === "day1") return buildDay1Email(data);
  if (type === "race_digest") return buildRaceDigestEmail(data);
  if (type === "winback") return buildWinbackEmail(data);
  throw new Error(`buildLoopEmail: unknown type "${type}"`);
}
