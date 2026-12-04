/**
 * Ejer-alarm-routing (#9031, ejer-beslutning 3/12).
 * =================================================
 * Discord pinger KUN ejeren, når spillerne rammes: spillet nede eller fejler
 * bredt, løb/resultater kører ikke, penge/køb fejler, data i fare. Alt andet
 * (CI, merge-tog, vækst-vagter, hygiejne-tjek, mail-rapporter m.m.) er en
 * "digest-alarm": den forsvinder ikke, men pinger ikke.
 *
 * Digest-vejen:
 *   - Scripts og workflows: en kommentar på digest-issuet (se DIGEST_ISSUE),
 *     som SessionStart-hooken `scripts/hooks/session-owner-alert-digest.sh`
 *     viser for Claude-sessionerne.
 *   - Backend (Railway har intet GitHub-token): en `[ops-digest]`-logline, som
 *     Railway-logvagten samler i sit daglige issue (railway-log-thresholds.json).
 *
 * Ren + supabase-fri (mirror opsWebhook.js), så tests og scripts kan importere den.
 */

/** Det faste issue, hvor digest-kommentarerne samles. */
export const DIGEST_ISSUE = 9056;

/** Skjult markør i hver digest-kommentar; hooken filtrerer på den. */
export const DIGEST_MARKER = "<!-- owner-alert-digest -->";

/** Skjult markør på et payload der MÅ pinge ejeren (spillerne rammes). */
const OWNER_ALERT = Symbol.for("cz.ownerAlert");

/**
 * Markerer et Discord-payload som alvorligt (spillerne rammes). Symbolet er
 * ikke serialiserbart, så det følger objektet gennem spread, men aldrig ud på
 * ledningen til Discord.
 * @template T
 * @param {T} payload
 * @returns {T}
 */
export function markOwnerAlert(payload) {
  if (payload && typeof payload === "object") payload[OWNER_ALERT] = true;
  return payload;
}

const DIGEST_INFO = Symbol.for("cz.digestInfo");

/** Markerer en rolig statusrapport (intet fund): logges uden at tælle som logvagt-fund. */
export function markDigestInfo(payload) {
  if (payload && typeof payload === "object") payload[DIGEST_INFO] = true;
  return payload;
}

/** @param {unknown} payload */
export function isOwnerAlert(payload) {
  return Boolean(payload && typeof payload === "object" && payload[OWNER_ALERT] === true);
}

function oneLine(value, max) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Titel + kort tekst fra et Discord-payload (embed eller content). */
export function summarizePayload(payload) {
  const embed = Array.isArray(payload?.embeds) ? payload.embeds[0] : null;
  const title = oneLine(embed?.title ?? payload?.content ?? "(uden titel)", 120);
  const detail = oneLine(embed?.description ?? "", 300);
  return { title, detail };
}

/** Logline for en digest-alarm i backend (tag `ops-digest` er i logvagtens tærskelfil). */
export function digestLogLine(payload) {
  const { title, detail } = summarizePayload(payload);
  // Rolige statusrapporter (markDigestInfo) bruger et tag på logvagtens ignore-liste, så de ikke bliver et dagligt fund.
  const tag = payload && payload[DIGEST_INFO] === true ? "ops-digest-info" : "ops-digest";
  return `[${tag}] ${title}${detail ? ` | ${detail}` : ""}`;
}

/**
 * Digest-modstykket til en webhook: logger i stedet for at sende til Discord.
 * Returnerer true, så kalderen opfatter alarmen som leveret (ingen outbox-retry).
 */
export function routeToDigest(payload, { logFn = console.warn } = {}) {
  logFn(digestLogLine(payload));
  return true;
}

/** REN: kommentartekst til digest-issuet. */
export function buildDigestComment({ source, title, detail = "", url = "", at = new Date() }) {
  const lines = [
    DIGEST_MARKER,
    `**${oneLine(source, 60)}** · ${at.toISOString().slice(0, 16).replace("T", " ")} UTC`,
    "",
    oneLine(title, 200),
  ];
  if (detail) lines.push("", oneLine(detail, 600));
  if (url) lines.push("", url);
  return lines.join("\n");
}

/**
 * Skriver en digest-alarm som kommentar på digest-issuet (GitHub Actions /
 * scripts med GITHUB_TOKEN). Kaster aldrig; returnerer true ved succes.
 */
export async function postOwnerDigest({ fetchFn = fetch, env = process.env, source, title, detail, url, now = new Date() }) {
  const token = String(env.GITHUB_TOKEN ?? env.GH_TOKEN ?? "").trim();
  const repository = String(env.GITHUB_REPOSITORY ?? "").trim();
  if (!token || !repository) return false;
  const issue = Number(env.OWNER_ALERT_DIGEST_ISSUE) > 0 ? Number(env.OWNER_ALERT_DIGEST_ISSUE) : DIGEST_ISSUE;
  const api = String(env.GITHUB_API_URL || "https://api.github.com").replace(/\/$/, "");
  try {
    const res = await fetchFn(`${api}/repos/${repository}/issues/${issue}/comments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "User-Agent": "cyclingzone-owner-alert-digest",
      },
      body: JSON.stringify({ body: buildDigestComment({ source, title, detail, url, at: now }) }),
      signal: AbortSignal.timeout(15_000),
    });
    return res.ok;
  } catch {
    // best-effort: en fejlet digest-kommentar må aldrig vælte den vagt, der kalder den.
    return false;
  }
}
