// #9081: hvilken vej skal samtykket synkes ved login? Serveren (posthogServer.ts,
// journeyMilestones.ts) kender kun users.consent_preferences. Den maa aldrig
// sende et event, som klienten ikke selv ville sende. Derfor skal en lokal
// afvisning altid ende i DB, ogsaa naar DB allerede har en aeldre accept (fx en
// afvisning hvor DB-skrivningen fejlede, eller en accept fra en anden enhed foer
// afvisningen her).
//
//   "use-remote": DB-vaerdien gaelder og skrives ned lokalt (som foer).
//   "push-local": den lokale vaerdi skrives til DB (en lokal afvisning, der er
//                 nyere end DB-vaerdien, uanset om DB siger ja eller et aeldre nej).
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

function isStrictlyNewer(a: string | null | undefined, b: string | null | undefined): boolean {
  return isNewer(a, b) && !isNewer(b, a);
}

export function resolveConsentSync(local: ConsentShape, remote: ConsentShape): ConsentSyncAction {
  if (!remote) return local ? "push-local" : "none";
  if (!local) return "use-remote";
  if (local.analytics === false) {
    // En lokal afvisning, der er nyere end (eller lige saa ny som) en accept i DB,
    // maa ikke overskrives: den skubbes op, saa serveren ogsaa respekterer den.
    if (remote.analytics === true && isNewer(local.updated_at, remote.updated_at)) return "push-local";
    // #9020 (kontrol 5): heller ikke et AELDRE nej maa erstatte den seneste
    // afvisning. Ellers faar den lokale afvisning DB'ens gamle tidsstempel, og
    // et ja, der er nyere end det men aeldre end tilbagetraekningen, vinder ved
    // naeste synk. Kun strengt nyere, saa en ens vaerdi ikke skubbes i ring.
    if (remote.analytics === false && isStrictlyNewer(local.updated_at, remote.updated_at)) return "push-local";
  }
  return "use-remote";
}
