// #9081: hvilken vej skal samtykket synkes ved login? Serveren (posthogServer.ts,
// journeyMilestones.ts) kender kun users.consent_preferences. Den maa aldrig
// sende et event, som klienten ikke selv ville sende. Derfor skal en lokal
// afvisning altid ende i DB, ogsaa naar DB allerede har en aeldre accept (fx en
// afvisning hvor DB-skrivningen fejlede, eller en accept fra en anden enhed foer
// afvisningen her).
//
//   "use-remote": DB-vaerdien gaelder og skrives ned lokalt (som foer).
//   "push-local": den lokale vaerdi skrives til DB.
//   "none": intet at synke.

export type ConsentShape = { analytics?: boolean; updated_at?: string | null } | null | undefined;
export type ConsentSyncAction = "use-remote" | "push-local" | "none";

function isNewer(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a) return false;
  if (!b) return true;
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (!Number.isFinite(ta)) return false;
  if (!Number.isFinite(tb)) return true;
  return ta >= tb;
}

export function resolveConsentSync(local: ConsentShape, remote: ConsentShape): ConsentSyncAction {
  if (!remote) return local ? "push-local" : "none";
  if (!local) return "use-remote";
  // En lokal afvisning, der er nyere end (eller lige saa ny som) en accept i DB,
  // maa ikke overskrives: den skubbes op, saa serveren ogsaa respekterer den.
  if (local.analytics === false && remote.analytics === true && isNewer(local.updated_at, remote.updated_at)) {
    return "push-local";
  }
  return "use-remote";
}
