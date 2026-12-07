// Per-type email preferences (#2725). Pure logic, no @supabase/supabase-js
// import, so unit-tests run without env/websocket coupling (same separation
// as discordDmPrefs.js, which this file mirrors 1:1).
//
// Semantics: prefs store only opt-OUTS. An absent key means the email type is
// enabled (default-on). The master key "all" is the one-click unsubscribe
// switch — {"all": false} mutes every loop email type regardless of the
// per-type keys.

// The retention-loop email types (#2725) plus the one-off win-back campaign
// (#2760, its own type so a manager can mute win-back specifically without
// touching welcome/day1/race_digest). Matches emailTemplates.js's exported
// TEMPLATE_TYPES.
export const EMAIL_PREF_TYPES = Object.freeze(["welcome", "day1", "race_digest", "winback"]);

const EMAIL_PREF_TYPE_SET = new Set(EMAIL_PREF_TYPES);

/**
 * True unless the player has explicitly muted this email type (or all email).
 * Fails open: absent prefs object, absent key, or an unknown type all return
 * true — a send is only suppressed when "all" or the matching type key is
 * exactly `false`.
 */
export function isEmailTypeEnabled(prefs, type) {
  if (prefs?.all === false) return false;
  if (!EMAIL_PREF_TYPE_SET.has(type)) return true;
  return prefs?.[type] !== false;
}

/**
 * Sanitize an incoming prefs patch (API boundary, if one is ever added).
 * Keeps only known keys ("all" + the three type keys) with strict boolean
 * values; reports unknown keys so the caller can reject the request. No
 * string/number coercion.
 */
export function sanitizeEmailPrefs(input) {
  if (!input || typeof input !== "object") return { prefs: {}, unknownKeys: [] };
  const prefs = {};
  const unknownKeys = [];
  for (const [key, value] of Object.entries(input)) {
    if (key !== "all" && !EMAIL_PREF_TYPE_SET.has(key)) {
      unknownKeys.push(key);
      continue;
    }
    if (typeof value === "boolean") prefs[key] = value;
  }
  return { prefs, unknownKeys };
}

/**
 * #9238 · Merge a settings-page patch into the stored prefs. Stores only
 * opt-outs (absent = enabled). If the player had muted all email ("all":
 * false) and now turns one type back on, "all" is dropped and every OTHER type
 * is written as an explicit false, so nothing else turns on without them
 * choosing it.
 */
export function mergeEmailPrefs(current, patch) {
  const base = current && typeof current === "object" ? { ...current } : {};
  const next = { ...base };
  const turningOn = Object.entries(patch ?? {}).some(([key, value]) => key !== "all" && value === true);
  if (base.all === false && turningOn) {
    delete next.all;
    for (const type of EMAIL_PREF_TYPES) next[type] = false;
  }
  for (const [key, value] of Object.entries(patch ?? {})) next[key] = value;
  for (const key of Object.keys(next)) {
    if (next[key] === true) delete next[key];
  }
  return next;
}

/** #9238 · Per-type on/off as the settings page shows it. */
export function resolveEmailPrefs(prefs) {
  const out = {};
  for (const type of EMAIL_PREF_TYPES) out[type] = isEmailTypeEnabled(prefs, type);
  return out;
}
