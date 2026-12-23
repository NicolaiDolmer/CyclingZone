// #3697 · Route-niveau ready-gate for lazy-loadede i18n-namespaces.
//
// Baggrund: alle namespaces var inlinet i language-chunken (186-192 KB gzipped
// alene) fordi `useSuspense: false` betyder at en flade der mounter FØR
// HttpBackend har hentet sit namespace renderer rå nøgler ("board:dna.title")
// — bug-klassen fra #412/#470. Konsekvensen var at ALT nyt brugervendt copy
// vejede i den initiale bundle, også copy til flader de fleste spillere aldrig
// åbner. Det er rod-årsagen bag 26 hævninger af bundle-budgettet.
//
// Fixet: namespaces hvis eneste forbrugere ligger bag en lazy route hentes nu
// via HttpBackend fra /locales/{lng}/{ns}.json — filerne shippes ALLEREDE
// statisk i dist/locales/, så det er ren fjernelse af JS-vægt, ikke ny payload.
// Denne gate holder raw-key-flashen væk: fladen mountes først når namespacet
// er hentet for både aktivt sprog og en-fallback.
//
// Brug (App.jsx / hub-sider):
//   <I18nReadyGate ns="board"><BoardPage /></I18nReadyGate>
//   <I18nReadyGate ns={["notifications", "backendMessages"]}><NotificationsPage /></I18nReadyGate>
//
// #9181 (LCP): `children`-elementet er skabt men IKKE renderet mens gaten
// venter, så en lazy sides chunk blev før hentet EFTER namespacet, og to
// indlejrede gates hentede deres namespaces efter hinanden. Notifikationer og
// træning er blandt de mest besøgte sider, så kæden (tekster -> flere tekster
// -> sidens kode -> sidens data) lå direkte i deres LCP. Nu:
//   1. flere namespaces gives som én liste (`ns={[...]}`) og hentes samtidig;
//      indlejr ikke gates;
//   2. mens gaten venter, starter den barnets chunk (`preload()` fra
//      lazyWithRetry), så koden hentes samtidig med teksterne.
//
// Forward-guard: scripts/i18n-check-namespace-inline.mjs kræver at hvert
// namespace i INLINE_EXEMPT har mindst én ready-gate i src/.

import { useEffect } from "react";
import { useTranslation } from "react-i18next";
// Direkte sti (#8737): via ui/index.js kom Modal og dermed React Aria med i første indlæsning.
import PageLoader from "./ui/PageLoader.jsx";
import { preloadLazyChild } from "../lib/preloadLazyChild";

export default function I18nReadyGate({ ns, fallback = /** @type {import("react").ReactNode} */ (null), children }) {
  const { ready } = useTranslation(ns);
  useEffect(() => {
    if (!ready) preloadLazyChild(children);
  }, [ready, children]);
  if (!ready) return fallback ?? <PageLoader />;
  return children;
}
