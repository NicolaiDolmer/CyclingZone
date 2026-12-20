/* Cycling Zone service worker (#6584, spor 1).
 *
 * KONTRAKT: denne worker serverer ALDRIG app-kode. Ingen app-HTML, ingen JS, ingen
 * CSS og intet API-svar kommer nogensinde fra en SW-cache. Det er hele den
 * sikre opdateringsstrategi, og den er valgt med vilje frem for "precache
 * app-skallen" (Workbox-standarden):
 *
 *   - En precachet app-skal ER en gammel app. Efter et deploy ville spilleren
 *     koere forrige frontend mod en backend der allerede er migreret, indtil
 *     den nye worker aktiverer. Det er praecis den fejlklasse lag 1-3 i
 *     chunk-forsvaret findes for at undgaa (#4595, #5033, #5159).
 *   - Opdateringer af selve APPEN ejes derfor af det eksisterende lag:
 *     version.json + releaseWatch.js + "New version ready"-banneret
 *     (ReleaseUpdateBanner). Den worker her konkurrerer ikke med det; den
 *     goer intet der kunne holde en gammel version i live.
 *   - Hashede assets (/assets/*) gaar uroert gennem browserens HTTP-cache,
 *     som allerede er `immutable` (scripts/check-cdn-cache-headers.mjs).
 *     chunk-selfheal.js' `cache: "reload"`-refetch rammer dermed stadig
 *     netvaerket, fordi workeren ikke svarer paa appens subresources.
 *
 * Hvad den goer:
 *   1. Navigationer: netvaerk foerst (med navigation preload, saa workerens
 *      opstart ikke koster tid). Fejler netvaerket, vises en aerlig offline-
 *      side i stedet for browserens dinosaur. Den side viser ingen tal.
 *   2. Versionerede caches: kun offline-siden og dens logo caches, under et navn med
 *      SW_VERSION. activate sletter alt andet med vores praefiks.
 *   3. Ny worker-version: aktiverer med det samme (skipWaiting + claim).
 *      Det er sikkert NETOP fordi workeren ikke serverer app-kode: en ny
 *      worker aendrer kun offline-siden og navigationsruten, aldrig hvilken
 *      app-version spilleren koerer.
 *
 * Push (spor 2, #6590): push- og notificationclick-handlerne nederst. De viser
 * kun den tekst backenden sendte og caches intet; kontrakten ovenfor gaelder.
 *
 * Bump SW_VERSION naar offline-siden eller fetch-logikken aendres.
 */
"use strict";

const SW_VERSION = "2026-11-25.1";
const CACHE_PREFIX = "cz-sw-";
const OFFLINE_CACHE = `${CACHE_PREFIX}offline-${SW_VERSION}`;
// Kun en cache-noegle: ingen rute hedder dette, workeren slaar den selv op.
const OFFLINE_URL = "/__cz-offline";

// Copy efter docs/TONE_OF_VOICE.md: jeg-stemme, sentence case, ingen em-dash.
// EN foerst; DA naar browserens sprog er dansk. Ingen tal paa siden med vilje:
// bud, penge og resultater maa aldrig vises forældede uden markering.
const OFFLINE_COPY = {
  en: {
    lang: "en",
    title: "You're offline",
    body: "Bids, money and results need a live connection, so I don't show old numbers here. The page reloads by itself when you're back online.",
    action: "Try again",
  },
  da: {
    lang: "da",
    title: "Du er offline",
    body: "Bud, penge og resultater kræver forbindelse, så jeg viser ikke gamle tal her. Siden genindlæser selv, når du er online igen.",
    action: "Prøv igen",
  },
};

function offlineHtml(copy) {
  // Farver = tokens fra src/index.css (--bg-body, --text-1, --text-2, hairline).
  // Selvstaendig side: ingen fonte, ingen scripts udefra, ingen app-kode.
  return `<!doctype html>
<html lang="${copy.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="theme-color" content="#0e0f15">
<title>${copy.title} · Cycling Zone</title>
<style>
  :root { color-scheme: light dark; --bg: #f4f2ec; --card: #fcfbf7; --t1: #14161e; --t2: #55576a; --line: rgba(20,22,30,.12); }
  @media (prefers-color-scheme: dark) { :root { --bg: #0e0f15; --card: #161824; --t1: #f2f1ec; --t2: #a3a5b5; --line: rgba(242,241,236,.12); } }
  html, body { margin: 0; background: var(--bg); color: var(--t1); font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  main { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 16px; box-sizing: border-box; }
  .card { max-width: 420px; width: 100%; background: var(--card); border: 1px solid var(--line); border-radius: 5px; padding: 20px; box-sizing: border-box; }
  img { display: block; width: 32px; height: 32px; margin-bottom: 12px; }
  h1 { margin: 0 0 6px; font-size: 20px; font-weight: 700; }
  p { margin: 0 0 16px; color: var(--t2); }
  button { font: inherit; font-size: 13px; font-weight: 600; padding: 6px 12px; border-radius: 5px; border: 1px solid var(--line); background: transparent; color: var(--t1); cursor: pointer; }
  @media (max-width: 640px), (pointer: coarse) { button { min-height: 44px; min-width: 44px; } }
</style>
</head>
<body>
<main>
  <div class="card" role="status" aria-live="polite">
    <img src="/favicon.svg" alt="">
    <h1>${copy.title}</h1>
    <p>${copy.body}</p>
    <button type="button" onclick="location.reload()">${copy.action}</button>
  </div>
</main>
<script>
(() => {
  const MIN_DELAY = 5000;
  const MAX_DELAY = 60000;
  const PROBE_TIMEOUT = 8000;
  const RELOAD_KEY = "cz-offline-recovery-last-reload";
  let delay = MIN_DELAY;
  let retryAt = performance.now() + Math.max(MIN_DELAY, reloadCooldown());
  let retryTimer;
  let activeProbe;
  let pageHidden = false;
  let stopped = false;

  function reloadCooldown() {
    try {
      const saved = sessionStorage.getItem(RELOAD_KEY);
      if (saved === null) return 0;
      const lastReload = Number(saved);
      return Number.isFinite(lastReload)
        ? Math.max(0, Math.min(MAX_DELAY, lastReload + MAX_DELAY - Date.now()))
        : 0;
    } catch {
      return 0;
    }
  }

  function canProbe() {
    return !stopped && !pageHidden && document.visibilityState === "visible";
  }

  function schedule(wait) {
    clearTimeout(retryTimer);
    if (canProbe()) retryTimer = setTimeout(probe, wait);
  }

  function suspend() {
    clearTimeout(retryTimer);
    const pending = activeProbe;
    activeProbe = undefined;
    pending?.abort();
  }

  function onVisibility() {
    if (canProbe()) probe();
    else suspend();
  }

  function onPageHide() {
    pageHidden = true;
    suspend();
  }

  function onPageShow() {
    pageHidden = false;
    probe();
  }

  function stop() {
    stopped = true;
    suspend();
    removeEventListener("online", probe);
    removeEventListener("pageshow", onPageShow);
    removeEventListener("pagehide", onPageHide);
    document.removeEventListener("visibilitychange", onVisibility);
  }

  async function probe() {
    if (!canProbe() || activeProbe) return;
    const wait = retryAt - performance.now();
    if (wait > 0) {
      schedule(wait);
      return;
    }

    clearTimeout(retryTimer);
    const controller = new AbortController();
    activeProbe = controller;
    const timeout = setTimeout(() => controller.abort(), PROBE_TIMEOUT);
    let recovered = false;
    try {
      // HEAD checks the original route without downloading or caching a document.
      const response = await fetch(location.href.split("#")[0], {
        method: "HEAD", mode: "same-origin", cache: "no-store", signal: controller.signal,
      });
      recovered = response.ok;
    } catch {
      // Transport failures and timeouts use the same backoff as HTTP errors.
    } finally {
      clearTimeout(timeout);
    }
    if (activeProbe !== controller) return;
    activeProbe = undefined;
    if (!canProbe()) return;
    if (recovered) {
      try {
        // A successful HEAD followed by a failed navigation can return a new
        // offline document. Keep that document from immediately reloading.
        sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
      } catch {
        // The initial delay remains available if tab storage is blocked.
      }
      stop();
      location.reload();
      return;
    }

    retryAt = performance.now() + delay;
    schedule(delay);
    delay = Math.min(delay * 2, MAX_DELAY);
  }

  addEventListener("online", probe);
  addEventListener("pageshow", onPageShow);
  addEventListener("pagehide", onPageHide);
  document.addEventListener("visibilitychange", onVisibility);
  schedule(retryAt - performance.now());
})();
</script>
</body>
</html>`;
}

function pickCopy(request) {
  const accept = (request && request.headers && request.headers.get("accept-language")) || "";
  return /^da\b/i.test(accept.trim()) ? OFFLINE_COPY.da : OFFLINE_COPY.en;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(OFFLINE_CACHE);
      // Begge sprog caches; favicon'et er det eneste aktiv offline-siden bruger.
      await cache.put(`${OFFLINE_URL}?lang=en`, new Response(offlineHtml(OFFLINE_COPY.en), { headers: { "Content-Type": "text/html; charset=utf-8" } }));
      await cache.put(`${OFFLINE_URL}?lang=da`, new Response(offlineHtml(OFFLINE_COPY.da), { headers: { "Content-Type": "text/html; charset=utf-8" } }));
      try {
        await cache.add(new Request("/favicon.svg", { cache: "reload" }));
      } catch {
        // Uden favicon er offline-siden stadig fuldt brugbar.
      }
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== OFFLINE_CACHE).map((key) => caches.delete(key)),
      );
      if (self.registration.navigationPreload) {
        try {
          await self.registration.navigationPreload.enable();
        } catch {
          // Ikke kritisk: navigationer gaar saa bare via fetch() nedenfor.
        }
      }
      await self.clients.claim();
    })(),
  );
});

async function offlineResponse(request) {
  const copy = pickCopy(request);
  const cache = await caches.open(OFFLINE_CACHE);
  const cached = await cache.match(`${OFFLINE_URL}?lang=${copy.lang}`);
  if (cached) return cached;
  return new Response(offlineHtml(copy), { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } });
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;

  // Offline-sidens ene billede: frisk fra netvaerket, ellers den kendte logo-cache.
  // Ingen andre billeder, bundles eller spildata faar en cache-rute.
  if (request.destination === "image" && url.pathname === "/favicon.svg" && !url.search) {
    event.respondWith((async () => {
      try {
        return await fetch(request);
      } catch {
        const cache = await caches.open(OFFLINE_CACHE);
        return (await cache.match("/favicon.svg")) || Response.error();
      }
    })());
    return;
  }
  // Alt andet end navigationer (assets, API, Supabase, analytics) gaar direkte
  // til browserens normale netvaerk/HTTP-cache, uden en worker-response.
  if (request.mode !== "navigate") return;

  event.respondWith(
    (async () => {
      try {
        const preloaded = await event.preloadResponse;
        if (preloaded) return preloaded;
      } catch {
        // Preload er kun en genvej; en fejl maa ikke springe netvaerksforsoeget over.
      }
      try {
        return await fetch(request);
      } catch {
        return offlineResponse(request);
      }
    })(),
  );
});

// ── Push (#6590) ────────────────────────────────────────────────────────────
// Payload (backend/lib/pushService.js): { title, body, tag, url, badge, renotify, actions? }.
// Samme tag pr. kategori (frister: pr. type): en ny besked erstatter den gamle i
// stedet for at stable sig. renotify=false = opdater teksten uden lyd eller
// vibration (#8784, frister inden for 10 min). Kun stier paa vores eget domaene aabnes.
// actions = højst to knapper med hver sin sti (#8784). De aabner kun spillet; et bud
// afgives aldrig herfra. Telefoner uden knapper aabner `url` ved tryk paa beskeden.
// badge = tallet paa app-ikonet ("Skal handles"); null = lad tallet staa.
function safePath(url) {
  try {
    const parsed = new URL(url || "/notifications", self.location.origin);
    return parsed.origin === self.location.origin ? parsed.pathname + parsed.search : "/notifications";
  } catch {
    return "/notifications";
  }
}

function readActions(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((a) => a && typeof a.action === "string" && a.action && typeof a.title === "string" && a.title)
    .slice(0, 2);
}

self.addEventListener("push", (event) => {
  let data;
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  if (!data || typeof data !== "object") data = {};
  const title = typeof data.title === "string" && data.title ? data.title : "Cycling Zone";
  const actions = readActions(data.actions);
  const tasks = [
    self.registration.showNotification(title, {
      body: typeof data.body === "string" ? data.body : "",
      tag: typeof data.tag === "string" ? data.tag : "cz",
      renotify: data.renotify !== false,
      icon: "/icons/icon-192.png",
      badge: "/icons/monochrome-512.png",
      ...(actions.length ? { actions: actions.map(({ action, title: label }) => ({ action, title: label })) } : {}),
      data: { url: safePath(data.url), actionUrls: Object.fromEntries(actions.map((a) => [a.action, safePath(a.url || data.url)])) },
    }),
  ];
  if (typeof data.badge === "number" && "setAppBadge" in self.navigator) {
    tasks.push((data.badge > 0 ? self.navigator.setAppBadge(data.badge) : self.navigator.clearAppBadge()).catch(() => {}));
  }
  event.waitUntil(Promise.all(tasks));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = event.notification.data || {};
  const path = safePath((event.action && target.actionUrls && target.actionUrls[event.action]) || target.url);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows) {
        if (new URL(client.url).origin !== self.location.origin) continue;
        await client.focus().catch(() => {});
        if ("navigate" in client) await client.navigate(path).catch(() => {});
        return;
      }
      await self.clients.openWindow(path);
    })(),
  );
});
