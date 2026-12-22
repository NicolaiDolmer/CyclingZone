/**
 * #1346 — afled UI-gate-state fra season-transition-readiness.
 * Payload kommer fra GET /api/admin/season-transition/preview (felt:
 * readiness) og fra 409-svar på POST /api/admin/season-transition.
 * Server-gaten er den egentlige guard; mangler readiness (gammel
 * backend-deploy) degraderer UI'et gracefully til ikke-blokeret.
 */

export const TRANSITION_CHECK_LABELS = {
  // #2361: skal stå øverst i den viste rækkefølge (samme rækkefølge som
  // backend-checks-objektet) — springer man season-end over, er det den
  // vigtigste og mest irreversible fejl at fange FØR transition.
  season_end_completed: "Season-end kørt (op/nedrykning + bonusser)",
  no_deferred_transfers: "Ingen udskudte transfers",
  squad_enforcement_completed: "Trupper inden for grænserne",
  no_active_auctions: "Ingen auktioner, der skal slutte før skiftet",
  all_races_completed: "Alle løb afviklet",
  // #7282: advarsel (ikke spærre), fra readiness.warnings.
  season_break: "Ingen dage uden løb før næste sæson",
};

export function summarizeTransitionReadiness(readiness) {
  if (!readiness || typeof readiness !== "object" || !readiness.checks) {
    return { known: false, blocked: false, rows: [], failed: [] };
  }
  const rows = Object.entries(readiness.checks).map(([key, check]) => ({
    key,
    label: TRANSITION_CHECK_LABELS[key] || key,
    ok: Boolean(check?.ok),
    critical: Boolean(check?.critical),
    detail: check?.detail ?? null,
  }));
  for (const warning of Array.isArray(readiness.warnings) ? readiness.warnings : []) {
    rows.push({ key: warning.key, label: TRANSITION_CHECK_LABELS[warning.key] || warning.key, ok: false, critical: false, detail: warning.detail ?? null });
  }
  const failed = rows.filter((r) => r.critical && !r.ok);
  return { known: true, blocked: failed.length > 0, rows, failed };
}
