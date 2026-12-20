// #6584 · Kører spillet inde i Play-appen? Det ENE sted, der afgør det.
//
// Ejer 16/12: i Play-appen vises intet om køb af CZ Pro. En spiller med Pro ser kun, at Pro er
// aktivt. Nettet OG spillet gemt på startskærmen er uændret, og de to ligner appen på alt andet
// (samme display-mode, samme browser), så appen skal kendes på sit eget mærke:
//   1. `?app=play`, som android-twa/twa-manifest.json sætter på startUrl og alle genveje.
//   2. `document.referrer` = android-app://org.cyclingzone.app, når appen åbnes fra et link.
//
// Mærket gemmes i FANENS hukommelse (sessionStorage), aldrig i localStorage: appen deler
// localStorage med Chrome, så et mærke dér ville også skjule Pro på nettet. Er sessionStorage
// blokeret, holder fanens window.name mærket (kontrol 18/12): det overlever en genindlæsning
// i samme fane og deles heller ikke med Chrome.
//
// Det er IKKE en sikkerhedsgrænse. Alle kan sætte eller fjerne mærket; det styrer kun visning.
//
// Modulet importeres også af vite-plugins/play-app.ts og middleware.ts: ingen React og ingen
// afhængigheder her (React-hooket bor i usePlayApp.ts).

export const PLAY_APP_PACKAGE = "org.cyclingzone.app";
export const PLAY_APP_PARAM = "app";
export const PLAY_APP_VALUE = "play";
export const PLAY_APP_STORAGE_KEY = "cz_play_app";
/** Sendes med et købskald, så serveren kan afvise det (backend/lib/playAppPurchase.ts). */
export const PLAY_APP_HEADER = "X-CZ-Client";
export const PLAY_APP_HEADER_VALUE = "play-app";
/** <style>-elementet, der skjuler købslinks i server-HTML'en, til appen selv har tegnet siden. */
export const PLAY_APP_PREPAINT_ID = "cz-play-app-prepaint";

/** Sider, der handler om køb. I appen sender de videre til dashboardet. */
export const PURCHASE_PATHS = ["/pro", "/pro/success", "/founder-supporter", "/terms", "/handelsbetingelser"] as const;

/** Er adressen en side om køb? Skråstreg til sidst og store bogstaver tæller ikke. */
export function isPurchasePath(path: string): boolean {
  return (PURCHASE_PATHS as readonly string[]).includes(path.replace(/\/+$/, "").toLowerCase());
}

/**
 * Selve genkendelsen. Selvstændig med vilje (ingen ydre navne): den køres både her og som
 * inline-script i <head>, så mærket er gemt, før noget tegnes.
 */
export function detectPlayApp(): boolean {
  let found = false;
  try {
    found =
      new URLSearchParams(location.search).get("app") === "play" ||
      /^android-app:\/\/org\.cyclingzone\.app(\/|$)/.test(document.referrer);
  } catch {
    /* Ukendt adresse eller referrer: kun det gemte mærke tæller. */
  }
  try {
    if (found) sessionStorage.setItem("cz_play_app", "1");
    else found = sessionStorage.getItem("cz_play_app") === "1";
  } catch {
    /* Blokeret lager: fanens navn nedenfor holder mærket. */
  }
  try {
    const marked = /(^|;)cz_play_app=1(;|$)/.test(window.name);
    if (found && !marked) window.name = window.name ? `${window.name};cz_play_app=1` : "cz_play_app=1";
    else if (!found) found = marked;
  } catch {
    /* Intet fanenavn: isPlayApp() husker svaret, så længe siden ikke genindlæses. */
  }
  return found;
}

/**
 * Køres i <head>, før server-HTML'en kan tegnes: en købsside sender videre med det samme, og
 * købslinks i den færdige HTML (forside, login) skjules, til appen har tegnet siden selv.
 */
function guardBeforePaint(isPlay: boolean, purchasePaths: string[], styleId: string): void {
  if (!isPlay) return;
  const path = location.pathname.replace(/\/+$/, "").toLowerCase();
  if (purchasePaths.indexOf(path) !== -1) {
    document.documentElement.style.visibility = "hidden";
    // Mærket følger med: er lageret blokeret, er adressen det eneste, næste side kan kende appen på.
    location.replace("/dashboard?app=play");
    return;
  }
  const style = document.createElement("style");
  style.id = styleId;
  style.textContent = `${purchasePaths.map((p) => `a[href$="${p}"]`).join(",")}{display:none!important}`;
  document.head.appendChild(style);
}

/** Inline-scriptet til <head>. Bruges af vite-plugins/play-app.ts og middleware.ts. */
export function playAppGuardScript(): string {
  return `(${guardBeforePaint.toString()})((${detectPlayApp.toString()})(),${JSON.stringify(PURCHASE_PATHS)},${JSON.stringify(PLAY_APP_PREPAINT_ID)});`;
}

/**
 * Marketing-forsiden fortæller om CZ Pro og bygges i et andet projekt. Appen bliver derfor på
 * samme adresse med mærket på, og så svarer middleware.ts med spillets egen forside uden Pro.
 */
function leaveMarketingLanding(isPlay: boolean): void {
  if (!isPlay) return;
  const query = new URLSearchParams(location.search);
  query.set("app", "play");
  document.documentElement.style.visibility = "hidden";
  location.replace(`${location.pathname}?${query}${location.hash}`);
}

/** Inline-scriptet til marketing-forsidens <head>. Bruges kun af middleware.ts. */
export function playAppMarketingScript(): string {
  return `(${leaveMarketingLanding.toString()})((${detectPlayApp.toString()})());`;
}

/** Fjern head-stilen igen, så den aldrig rammer links i spillernes egne opslag. */
export function endPlayAppPrepaint(): void {
  if (typeof document !== "undefined") document.getElementById(PLAY_APP_PREPAINT_ID)?.remove();
}

// Afgjort ved import, altså før første render, og holdt fast: et sideskift fjerner ?app=play fra
// adressen, og et blokeret lager må ikke få Pro til at dukke op midt i et besøg.
let playApp = typeof window === "undefined" ? false : detectPlayApp();

export function isPlayApp(): boolean {
  return playApp;
}

/** Header til et købskald. Tom uden for appen, så nettets kald er uændret. */
export function playAppHeaders(): Record<string, string> {
  return playApp ? { [PLAY_APP_HEADER]: PLAY_APP_HEADER_VALUE } : {};
}

/** Kun til tests. */
export function setPlayAppForTests(value: boolean): void {
  playApp = value;
}
