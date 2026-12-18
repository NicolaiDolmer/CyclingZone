// #6584 · Play-appen viser intet om køb af CZ Pro (ejer 16/12).
//
// Marketing-sitet fortæller om Pro og linker til Founder og handelsbetingelser. Forsiden
// håndteres af frontend/middleware.ts, men undersiderne (/how-it-works,
// /pro-cycling-manager-alternative og de danske udgaver) hentes direkte herfra. Åbner et link
// udefra appen på en af dem, sender dette script appen videre til spillets egen forside med
// mærket på, før noget tegnes. Nettet er uændret: uden mærket gør scriptet intet.
//
// Genkendelsen er den samme som frontend/src/pwa/playApp.ts (detectPlayApp): ?app=play,
// referrer android-app://org.cyclingzone.app eller mærket i fanens sessionStorage eller window.name.
// lib/playApp.test.ts holder de to enige. Det er ingen sikkerhedsgrænse, kun visning.

/** Hvor appen skal hen, eller null for nettet. Selvstændig: køres som inline-script. */
export function leaveMarketingForPlayApp(
  loc: { search: string; pathname: string; replace?: (url: string) => void },
  referrer: string,
  store: { getItem(key: string): string | null; setItem(key: string, value: string): void } | null,
  root?: { style: { visibility: string } } | null,
  tab?: { name: string } | null
): string | null {
  let found = false;
  try {
    found =
      new URLSearchParams(loc.search).get("app") === "play" ||
      /^android-app:\/\/org\.cyclingzone\.app(\/|$)/.test(referrer);
  } catch {
    /* Ukendt adresse: kun det gemte mærke tæller. */
  }
  try {
    if (found) store?.setItem("cz_play_app", "1");
    else found = store?.getItem("cz_play_app") === "1";
  } catch {
    /* Blokeret lager: fanens navn nedenfor holder mærket. */
  }
  try {
    if (tab) {
      const marked = /(^|;)cz_play_app=1(;|$)/.test(tab.name);
      if (found && !marked) tab.name = tab.name ? `${tab.name};cz_play_app=1` : "cz_play_app=1";
      else if (!found) found = marked;
    }
  } catch {
    /* Intet fanenavn. */
  }
  if (!found) return null;
  const target = (/^\/da(\/|$)/.test(loc.pathname) ? "/da" : "/") + "?app=play";
  if (root) root.style.visibility = "hidden";
  loc.replace?.(target);
  return target;
}

/** Inline-scriptet, som begge root-layouts lægger forrest i <body>. */
export const PLAY_APP_LEAVE_SCRIPT = `(${leaveMarketingForPlayApp.toString()})(location,document.referrer,(function(){try{return sessionStorage}catch(e){return null}})(),document.documentElement,window);`;
