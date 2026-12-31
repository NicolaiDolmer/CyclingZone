import { lazy } from "react";
import { getErrorText, importWithoutReload, isChunkLoadError, trackChunkRetry } from "./chunkErrors.js";
import { startNetworkWait } from "./networkWait.ts";

// Wraps React.lazy så stale-chunk-fejl efter et deploy bliver recoverable.
//
// Problemet (#881): når en bruger har en gammel index.html i cachen og lazy-loader
// et route-chunk hvis hash er roteret væk af et nyt deploy, fejler import(). React.lazy
// efterlades i en tilstand hvor dens interne `_result` er undefined, og under render
// kaster den en opak "Cannot read properties of undefined (reading 'default')" /
// "e._result is undefined". Den streng matcher IKKE isChunkLoadError() → error-boundary
// klassificerer den som render_error → ingen auto-reload, dårlig UX, og Sentry-støj.
//
// Fix: fang import-fejlen i factory'en. Ét stille retry (dækker transiente netværks-blips
// / mid-deploy races); ved vedvarende fejl kast en *genkendelig* ChunkLoadError, så
// SentryBoundary + vite:preloadError-reload-stien engagerer korrekt.
//
// #4595: fejlen der når loaderen skal være browserens EGEN — den er den eneste
// der bærer URL'en på det chunk der fejlede. Det sikres i chunkErrors.js ved at
// `onPreloadError` IKKE kalder preventDefault: så kaster Vites helper, og
// import() rejecter med den rigtige fejl i stedet for at resolve `undefined`.
//
// Derfor kan et tomt modul her kun betyde ét: modulet loadede, men manglede
// reelt sin default-export. Se validateModule nedenfor.
function validateModule(module) {
  if (module?.default != null) return module;

  // Navnet holdes som ChunkLoadError, så recovery-stien stadig engagerer.
  const error = new Error(
    "Failed to fetch dynamically imported module: resolved to an invalid module without a default export",
  );
  error.name = "ChunkLoadError";
  return Promise.reject(error);
}

// #4595: URL'en på det chunk der fejlede. Vite/browserne lægger den i selve
// fejlteksten ("Failed to fetch dynamically imported module: https://.../X-hash.js"),
// hvilket er den præcise URL vi skal rense cachen for. Findes den ikke (React.lazy's
// interne "_result"-varianter bærer ingen URL), falder vi tilbage til dokumentets
// modul-URL'er.
export function chunkUrlFromError(error) {
  const match = getErrorText(error).match(/https?:\/\/[^\s"')]+?\.m?js(?:\?[^\s"')]*)?/i);
  return match ? match[0] : null;
}

export function moduleUrlsFromDocument(doc) {
  if (!doc || typeof doc.querySelectorAll !== "function") return [];
  const nodes = doc.querySelectorAll('link[rel="modulepreload"][href], script[type="module"][src]');
  const urls = [];
  for (const node of nodes) {
    const url = node.href || node.src;
    if (url && !urls.includes(url)) urls.push(url);
  }
  return urls;
}

// Uden et dokument er der ingen browser-cache at rense — og ingen grund til at
// lade en unit-test ramme netværket. `fetch` bindes: en løs reference kaldt
// uden `this` giver "Illegal invocation" i Chromium.
function resolveFetch(options, doc = options.doc ?? (typeof document === "undefined" ? null : document)) {
  return options.fetchFn ?? (doc && typeof fetch === "function" ? fetch.bind(globalThis) : null);
}

// Renser browser-cachen FØR vi beder om et reload (#4595).
//
// Hvorfor det er nødvendigt: en 404 fra edgen midt i et deploy bliver stemplet
// `max-age=31536000, immutable` af /assets/(.*)-header-reglen, fordi Vercels
// headers matcher på sti og ikke på status. En immutable-cachet respons
// revalideres IKKE af location.reload() — reload'en henter samme 404 fra disken
// (målt: responseStatus 404, deliveryType "cache", transferSize 0), og siden
// bliver ved med at være sort. `cache: "reload"` er den eneste vej udenom:
// den springer cachen over på vej ud OG overskriver posten med det nye svar.
//
// Best-effort: hver fetch swallower sin egen fejl, og hele operationen har en
// timeout, så en død forbindelse ikke udskyder recovery-stien.
//
// `onResponse` kaldes for hvert kald der får et SVAR, uanset status. Får ingen af
// dem svar, er det nettet der mangler, ikke filen (se loadWithRetry).
export async function purgeStaleChunkFromCache(error, options = {}) {
  const doc = options.doc ?? (typeof document === "undefined" ? null : document);
  const fetchFn = resolveFetch(options, doc);
  const timeoutMs = options.timeoutMs ?? 3000;
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  if (typeof fetchFn !== "function") return [];

  // Fejlteksten først: den peger på præcis det chunk der fejlede. Findes ingen
  // URL i den (React.lazy's interne "_result"-varianter bærer ingen), renser vi
  // dokumentets egne modul-URL'er — det bredere, men altid korrekte fallback.
  const direct = chunkUrlFromError(error);
  const urls = direct ? [direct] : moduleUrlsFromDocument(doc);
  if (urls.length === 0) return [];

  const refetch = Promise.all(
    urls.map(async (url) => {
      try {
        await fetchFn(url, { cache: "reload", credentials: "same-origin" });
        options.onResponse?.();
      } catch {
        // best-effort: en fejlende refetch må ikke blokere reload-stien. Selve
        // reload'et er stadig den bedste chance vi har.
      }
    }),
  );
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle));
  let timer;
  try {
    await Promise.race([
      refetch,
      new Promise((resolve) => {
        timer = setTimer(resolve, timeoutMs);
      }),
    ]);
  } finally {
    // Uden dette holder timeren event-loopet i live efter racet er afgjort.
    clearTimer(timer);
  }
  return urls;
}

// #4595: rens en evt. cachet 404 ud af browser-cachen FØR fejlen bobler op til
// reload-stien. Uden dette reloader vi ind i præcis samme cachede 404.
// Returnerer true, når der blev spurgt, men intet svarede: nettet er væk.
async function purgeAndDetectOffline(error, options) {
  let responses = 0;
  try {
    const urls = await purgeStaleChunkFromCache(error, { ...options, onResponse: () => { responses += 1; } });
    return urls.length > 0 && responses === 0;
  } catch {
    // best-effort: recovery må aldrig maskere den oprindelige chunk-fejl.
    return false;
  }
}

function chunkReloadError(cause) {
  const wrapped = new Error(
    `Failed to fetch dynamically imported module (chunk reload needed): ${cause?.message || cause}`,
  );
  wrapped.name = "ChunkLoadError";
  wrapped.cause = cause;
  return wrapped;
}

export async function loadWithRetry(importFn, options = {}) {
  const load = async () => validateModule(await importFn());
  let firstError;
  try {
    return await load();
  } catch (err) {
    if (!isChunkLoadError(err)) throw err;
    firstError = err;
  }
  // Vites hjælper har allerede meldt fejlen, og chunkErrors.js har bestilt en
  // genindlæsning. Den skal kun ske, hvis de nye forsøg her også fejler.
  // En del, siden kan undvære, har allerede meldt sine fejl fra (importWithoutReload).
  const retry = options.optional ? null : trackChunkRetry();
  const failed = (error) => {
    retry?.claim(error);
    return error;
  };
  failed(firstError);
  try {
    const module = await retryLoad(load, options, failed);
    retry?.settle(true);
    return module;
  } catch (error) {
    retry?.settle(false);
    throw error;
  }
}

async function retryLoad(load, options, failed) {
  let failure;
  try {
    // Transient? Ét retry. Hjælper ikke hvis chunk-hash'en permanent er væk,
    // men det redder en kortvarigt fejlet CSS-preload: Vite glemmer den fejlede
    // hentning og prøver igen. Ved vedvarende fejl kaster vi nedenfor en
    // genkendelig fejl der trigger reload (frisk index.html).
    return await load();
  } catch (retryErr) {
    failure = failed(retryErr);
  }
  // CYCLINGZONE-56: telefonen mangler nettet et øjeblik. Vent på det og hent
  // filen igen, mens siden viser sin normale indlæsning. Svarer serveren — også
  // med 404 efter et deploy — venter vi ikke, og fejlen går straks videre.
  // Målt i Chromium og WebKit: import() henter et fejlet modul igen. En browser
  // der alligevel husker fejlen, ender i den normale genindlæsning herunder.
  const wait = startNetworkWait({ ...options, fetchFn: resolveFetch(options) });
  try {
    let offline = await purgeAndDetectOffline(failure, options);
    // Ryger nettet igen, før filen er hentet, ventes der videre på samme ur.
    while (offline && (await wait.waitForNetwork())) {
      try {
        return await load();
      } catch (onlineErr) {
        failure = failed(onlineErr);
        offline = await purgeAndDetectOffline(failure, options);
      }
    }
  } finally {
    wait.stop();
  }
  throw chunkReloadError(failure);
}

/** @param {() => Promise<any>} importFn */
export function loadOptionalWithRetry(importFn, options = {}) {
  return loadWithRetry(() => importWithoutReload(importFn), { ...options, optional: true });
}

/**
 * Til en del, siden kan undvære, og som spilleren aldrig ser, fx statistik (#10001).
 * Den får samme nye forsøg som `lazyWithRetry`, men fejler de også, genindlæses siden
 * ikke. Den skal ligge bag en tavs boundary (AnalyticsBoundary), som fanger fejlen.
 * @param {() => Promise<any>} importFn
 */
export function lazyOptional(importFn) {
  return lazy(() => loadOptionalWithRetry(importFn));
}

// #9181 (LCP): `preload()` starter hentningen af chunken nu, uden at rendere.
// En ready-gate (I18nReadyGate) bruger den, så sidens chunk hentes samtidig med
// sidens tekster i stedet for bagefter. Fejl ignoreres her: den rigtige
// indlæsning (lazy) ejer stadig retry, cache-rensning og fejlvisning.
export function lazyWithRetry(importFn) {
  const component = lazy(() => loadWithRetry(importFn));
  return Object.assign(component, {
    preload() {
      // #8009: fejlen gives videre som værdi (ikke rejection), så en hentning
      // på forhånd kan skelne sin egen fejl fra andres.
      // Spilleren har ikke bedt om filen endnu, så fejlen genindlæser ikke siden
      // (#10001). Skal filen bruges, henter loadWithRetry den igen og redder siden dér.
      return importWithoutReload(importFn).catch((preloadError) => ({ preloadError }));
    },
  });
}
