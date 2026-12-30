import { isFromAnotherPage, isPageGone } from "./pageOwner.ts";
import { isReloadAllowed, onReloadAllowed } from "./reloadGate.js";

// Moenstre der KUN kan stamme fra en fejlet modul-/chunk-load. Sikre nok til
// beslutninger hvor en falsk positiv koster noget — se isUnambiguousChunkLoadError.
const UNAMBIGUOUS_CHUNK_ERROR_PATTERNS = [
  /failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /importing a module script failed/i,
  /loading chunk \d+ failed/i,
  /chunkloaderror/i,
  /module script.*mime type/i,
  /expected a javascript module script/i,
  // #4595: Vites preload-helper kaster denne naar en <link rel="stylesheet">
  // for et async-chunk ikke kan hentes ("Unable to preload CSS for <url>").
  // Den kan kun komme derfra. Uden moensteret ville en fejlet CSS-preload
  // blive klassificeret som render_error og give fuldskaerms-fallbacken, i
  // stedet for det ene stille retry der faktisk redder den (Vites `seen`-map
  // springer dep'en over anden gang, saa modulet loader).
  /unable to preload css for/i,
];

// React.lazy's INTERNE fejl efter en fejlet dynamic import (#881/#906). De er den
// dominerende signatur i praksis, men de samme strenge kan komme fra almindelig
// kode der laeser .default paa undefined. De hoerer derfor kun til i recovery,
// hvor prisen for en falsk positiv er ét unoedigt reload — ikke i klassifikation,
// hvor prisen er et aegte crash begravet i chunk-bunken (#4545).
//   Firefox/Safari: "e._result is undefined" / "evaluating 'e._result.default'".
//   V8/Chromium (Chrome/Edge): "Cannot read properties of undefined (reading 'default')"
//   — den dominerende, U-genkendte signatur i Sentry (#906, CYCLINGZONE-D).
const AMBIGUOUS_CHUNK_ERROR_PATTERNS = [
  /_result is undefined/i,
  /_result\.default/i,
  /cannot read properties of undefined \(reading 'default'\)/i,
];

const CHUNK_ERROR_PATTERNS = [
  ...UNAMBIGUOUS_CHUNK_ERROR_PATTERNS,
  ...AMBIGUOUS_CHUNK_ERROR_PATTERNS,
];

export function getErrorText(error) {
  if (!error) return "";
  const parts = [
    error.name,
    error.message,
    error.stack,
    error.cause?.message,
  ].filter(Boolean);
  return parts.join("\n");
}

export function isChunkLoadError(error) {
  const text = getErrorText(error);
  return CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(text));
}

// Snaevrere end isChunkLoadError: kun moenstre der ikke kan vaere andet end en
// fejlet modul-load. Brug denne naar en falsk positiv er dyr — fx til at gruppere
// og daempe events i Sentry, hvor et fejlklassificeret crash forsvinder ned i en
// arkiveret chunk-gruppe i stedet for at blive set (#4545).
export function isUnambiguousChunkLoadError(error) {
  const text = getErrorText(error);
  return UNAMBIGUOUS_CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(text));
}

export function getChunkReloadKey(release = "unknown") {
  return `cz:chunk-reload-attempted:${release || "unknown"}`;
}

// ---------------------------------------------------------------------------
// Fælles recovery-budget (#5159, Codex-fund M3)
// ---------------------------------------------------------------------------
//
// Før dette havde de tre reparationslag hver sit budget: boot-vagten et
// 60-sekunders vindue (`cz_chunk_selfheal_at` i public/chunk-selfheal.js),
// den globale fejlhandler her ét reload pr. KILDE-release, og release-watcheren
// ét reload pr. MÅL-release. Tre budgetter der ikke kender hinanden kan lægge
// deres reloads oven i hinanden i ét og samme reparationsforløb.
//
// Nu deler alle tre ét tælleværk i sessionStorage. Boot-vagten er ren, tidlig
// JS uden adgang til dette modul, så koordineringen sker gennem storage-
// nøglerne: siden #5440 (punkt 2) bogfører vagten SELV sit reload i
// RECOVERY_BUDGET_KEY før det sker, med samme format og samme fail-closed-regler
// som readBudget herunder (værdierne er kopieret ind i public/chunk-selfheal.js,
// og chunkSelfHeal.test.js fejler hvis de driver). Før skete bogføringen først
// ved app-boot, så en fane der aldrig bootede kun var begrænset af vagtens
// 60-sekunders-nøgle. `accountBootGuardReload` står tilbage for en ældre, cachet
// udgave af vagten; markør-nøglen forhindrer at samme reload tælles to gange.
//
// Vinduet er rullende og ikke hele fanens levetid: et loop sker inden for
// sekunder til minutter, mens en fane der står åben i dage stadig skal kunne
// tage en opdatering i morgen. Er budgettet brugt, forsvinder opdateringen ikke
// — den bliver til banneret med den manuelle "Update"-knap, som IKKE bruger af
// budgettet, fordi den er spillerens eget klik.
export const RECOVERY_BUDGET_KEY = "cz:recovery-budget";
export const RECOVERY_BUDGET_MAX = 3;
export const RECOVERY_BUDGET_WINDOW_MS = 60 * 60 * 1000;

// Boot-vagtens egen nøgle (public/chunk-selfheal.js) plus markøren der siger at
// netop dét reload allerede er bogført. Siden #5440 skriver vagten markøren selv
// (samme tidsstempel som sin egen nøgle), når den bogfører i budgettet.
export const BOOT_GUARD_KEY = "cz_chunk_selfheal_at";
export const BOOT_GUARD_ACCOUNTED_KEY = "cz:recovery-budget-bootguard-at";

/**
 * Selve OPSLAGET `window.sessionStorage` kaster i browsere hvor site-data er
 * slået fra — ikke kun kaldene på objektet. Alle lag skal gennem denne accessor,
 * også de tidligste (main.jsx før initSentry), ellers dør boot på en property-
 * læsning (#5159 / M3).
 * @returns {Storage|null} null betyder fail-closed hele vejen ned.
 */
export function safeSessionStorage(win = typeof window === "undefined" ? undefined : window) {
  try {
    return win?.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function readBudget(storage, now) {
  let raw;
  try {
    raw = storage?.getItem(RECOVERY_BUDGET_KEY);
  } catch {
    return null;
  }
  // Kun en FRAVAERENDE noegle er et ubrugt budget (CodeRabbit #5551). En tom
  // streng er en post nogen har skrevet, og den er ulaeselig: fail-closed nedenfor.
  if (raw === null || raw === undefined) return { used: 0, windowStart: now };
  try {
    const parsed = JSON.parse(raw);
    // FAIL-CLOSED paa en ugyldig post (CodeRabbit 11/9). Foer blev baade
    // ugyldig JSON og et ulaeseligt `used`/`windowStart` laest som "budgettet er
    // ubrugt" — praecis omvendt af hvad budgettet er til for. En reload-loop der
    // naaede at skrive skrald i noeglen, ville dermed faa tre friske forsoeg
    // hver gang. Posten kan kun blive skrald hvis nogen har skrevet noget vi
    // ikke selv skrev, og saa er "vi ved det ikke" det eneste aerlige svar.
    // Konsekvensen er afgraenset: noeglen bor i sessionStorage, saa det gaelder
    // netop denne fane, og lazyWithRetry + den brandede fallback staar tilbage.
    if (!parsed || typeof parsed !== "object") return null;
    if (!Number.isFinite(parsed.used) || !Number.isFinite(parsed.windowStart)) return null;
    const { used, windowStart } = parsed;
    if (used < 0 || windowStart > now) return null;
    // Rullende vindue: et udløbet budget starter forfra.
    if (now - windowStart > RECOVERY_BUDGET_WINDOW_MS) return { used: 0, windowStart: now };
    return { used, windowStart };
  } catch {
    return null;
  }
}

/**
 * Er der plads til ét automatisk reload mere? Fail-closed: uden brugbar storage
 * kan vi ikke bevise at vi ikke allerede har reloadet, og så gør vi det ikke.
 * lazyWithRetry + den brandede fallback er sikkerhedsnettet i stedet.
 */
export function hasRecoveryBudget(storage, { max = RECOVERY_BUDGET_MAX, now = Date.now() } = {}) {
  if (!storage) return false;
  const budget = readBudget(storage, now);
  if (!budget) return false;
  return budget.used < max;
}

/**
 * Bogfør ét brugt automatisk reload. Kaldes FØRST når reloadet faktisk sker, og
 * efter lagets egen loop-guard er brændt — så et forsøg der blev afvist af en
 * anden grund ikke koster budget.
 * @param {Pick<Storage, "getItem" | "setItem">|null} storage
 * @param {string} source hvilket lag brugte det ("chunk-error", "release-watch", "boot-guard")
 */
export function spendRecoverySlot(storage, source = "unknown", { now = Date.now(), max = RECOVERY_BUDGET_MAX } = {}) {
  if (!storage) return false;
  const budget = readBudget(storage, now);
  if (!budget) return false;
  // Bogfoeringen er det autoritative tjek, ikke `hasRecoveryBudget` (CodeRabbit
  // 11/9). Kalderne peeker foerst, men mellem peek og bogfoering kan et ANDET
  // lag naa at bruge den sidste plads — i release-watcheren ligger den kausale
  // navigations-probes `await` praecis i det vindue. Uden denne graense kunne
  // de to lag tilsammen skrive `used: 4` og reloade forbi loftet.
  if (budget.used >= max) return false;
  try {
    storage.setItem(
      RECOVERY_BUDGET_KEY,
      JSON.stringify({ used: budget.used + 1, windowStart: budget.windowStart, last: source }),
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Bogfør boot-vagtens reload i det fælles budget, HVIS vagten ikke allerede selv
 * har gjort det. Den nuværende vagt bogfører selv og skriver markøren (#5440);
 * denne vej dækker en ældre, cachet udgave af public/chunk-selfheal.js der kun
 * efterlod sit tidsstempel.
 *
 * Kun ét tidsstempel bogføres én gang (markør-nøglen), og kun hvis det er
 * friskt — en nøgle fra i går er ikke "lige sket". Samme friskheds-vindue som
 * selvhelings-rapporteringen i main.jsx.
 *
 * @returns {boolean} true hvis der faktisk blev bogført et reload nu.
 */
export function accountBootGuardReload(storage, { now = Date.now(), freshnessMs = 5 * 60 * 1000 } = {}) {
  if (!storage) return false;
  let healedAt;
  let accountedAt;
  try {
    healedAt = Number(storage.getItem(BOOT_GUARD_KEY)) || 0;
    accountedAt = Number(storage.getItem(BOOT_GUARD_ACCOUNTED_KEY)) || 0;
  } catch {
    return false;
  }
  if (!healedAt) return false;
  if (healedAt === accountedAt) return false;
  if (now - healedAt > freshnessMs) return false;
  try {
    storage.setItem(BOOT_GUARD_ACCOUNTED_KEY, String(healedAt));
  } catch {
    return false;
  }
  return spendRecoverySlot(storage, "boot-guard", { now });
}

export function shouldAttemptChunkReload({ error, release, storage } = {}) {
  if (!isChunkLoadError(error) || !storage) return false;
  // #5159 (M3): samme fælles budget som den globale handler og release-watcheren.
  // Peek FØR loop-guard-nøglen brændes — ellers koster et forsøg der alligevel
  // ikke må køre det ene reload denne release har.
  if (!hasRecoveryBudget(storage)) return false;
  const key = getChunkReloadKey(release);
  try {
    if (storage.getItem(key) === "1") return false;
    storage.setItem(key, "1");
  } catch {
    return false;
  }
  // Samme regel som den globale handler: ingen bogfoering, intet reload.
  return spendRecoverySlot(storage, "boundary");
}

// Kausal navigations-guard (#3602) — delt af BEGGE recovery-stier (denne fil og
// error-boundary'en i lib/sentry.jsx).
//
// Problemet: når browseren begynder at navigere væk fra dokumentet, aborterer
// den dokumentets igangværende chunk-loads — og WebKit melder den abort med
// PRÆCIS samme fejlstreng som en ægte stale chunk ("Importing a module script
// failed"). Begge recovery-stier troede derfor på en stale chunk og reloadede et
// dokument der allerede var på vej ud. Reload'en kaprede den ægte navigation:
// "Navigation to /academy is interrupted by another navigation to /dashboard".
//
// Guarden var før TEMPORAL: et fast 250 ms-vindue plus et pagehide-flag, altså et
// gæt på hvor lang tid en document-commit tager. Målt med kunstigt forsinket
// commit: abort ved t+0, boundary-reload t+39 ms, deferred reload t+250 ms,
// commit (pagehide) først t+1463 ms. På en hurtig maskine holder gættet; på
// CI-runneren gør det ikke.
//
// Guarden er nu KAUSAL. En navigation-in-flight afviser også NYE fetches — målt i
// WebKit: `fetch(location.href)` afvises med TypeError "Load failed" efter ~16 ms,
// mens den i et dokument der bliver liggende svarer 200. Vi spørger derfor
// dokumentet direkte "kan du stadig hente noget?" lige før vi reloader.
//
// Fail-closed: kan vi ikke bekræfte det (afvist, timeout, ingen fetch), reloader
// vi IKKE. Prisen ved et forkert reload er en kapret navigation — eller en
// browser-fejlside hvis netværket er nede. Prisen ved et sprunget reload er den
// brandede fallback med sin manuelle "Genindlæs siden"-knap. Den er billigere.
/** @param {{ fetchFn?: any, url?: string, timeoutMs?: number, timers?: { set?: any, clear?: any } }} [opts] */
export async function documentIsStillLoadable({ fetchFn, url, timeoutMs = 3000, timers } = {}) {
  if (typeof fetchFn !== "function" || !url) return false;
  const setTimer = timers?.set ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = timers?.clear ?? ((handle) => clearTimeout(handle));
  let handle;
  try {
    return await Promise.race([
      // no-store: tvinger et rigtigt netværkskald. En cache-hit ville kunne
      // resolve selv under en igangværende navigation → falsk "i live".
      //
      // ENHVER resolved response tæller — også 404/502. Spørgsmålet vi stiller
      // er "kan dette dokument stadig hente noget?", ikke "er serveren rask".
      // Et svar, uanset status, beviser at ingen navigation har revet
      // request-stien væk, og det er præcis det reload'en skal vide. At gate på
      // res.ok ville blande et sundhedstjek ind og kunne undertrykke legitim
      // recovery på hosts hvor netop denne URL svarer anderledes end chunks.
      Promise.resolve()
        .then(() => fetchFn(url, { cache: "no-store" }))
        .then(() => true, () => false),
      new Promise((resolve) => { handle = setTimer(() => resolve(false), timeoutMs); }),
    ]);
  } finally {
    clearTimer(handle);
  }
}

// ---------------------------------------------------------------------------
// Lag 2 gennem PORTEN (#5159, review-fund 1)
// ---------------------------------------------------------------------------
//
// B1 handlede oprindeligt kun om lag 3 (release-watcheren). Men de to reaktive
// stier — den globale preload-/rejection-handler herunder og error-boundary'ens
// auto-recovery i lib/sentry.jsx — kaldte `reload()` UDEN at spørge porten. Det
// er præcis den sti der fyrer lige efter et deploy (`vite:preloadError`, eller
// et afvist dynamic import), altså i det samme minut hvor en spiller kan sidde
// med en ugemt holdudtagelse. En automatisk genindlæsning dér koster det samme
// arbejde som den release-watcheren havde lært at lade være med at tage.
//
// Beslutningen er nu ÉN funktion, delt af begge stier, så de ikke kan komme til
// at drive fra hinanden igen:
//
//   1. den kausale navigations-probe (#3602) — reloader vi et dokument der er
//      på vej væk, kaprer vi spillerens egen navigation,
//   2. PORTEN (reloadGate.js) — er der ugemt arbejde, en åben dialog, en
//      igangværende skrivning eller en kørende afspilning, sker der INTET
//      automatisk. Vi abonnerer i stedet på det sikre punkt og lader den
//      manuelle udvej stå imens,
//   3. lagets egen loop-guard + det fælles recovery-budget (M3).
//
// Vi gemmer aldrig spillerens kladde for ham, og vi kasserer den heller ikke:
// reparationen venter.

/** @type {{source: string}|null} sidste udskudte recovery, fastholdt til sene lyttere. */
let deferredNotice = null;
/** @type {Set<(notice: {source: string}) => void>} */
const deferredListeners = new Set();

/**
 * Abonnér på "et automatisk recovery-reload blev udskudt fordi porten var
 * lukket". Banneret (den manuelle udvej) hænger på dette.
 *
 * Lytteren kaldes MED DET SAMME hvis der allerede ligger et udskudt reload:
 * handlerne installeres i main.jsx før React overhovedet har monteret, så et
 * preload-error i boot-vinduet ville ellers være usynligt for banneret.
 *
 * @param {(notice: {source: string}) => void} listener
 * @returns {() => void} afmeld
 */
export function onRecoveryDeferred(listener) {
  if (typeof listener !== "function") return () => {};
  deferredListeners.add(listener);
  if (deferredNotice) {
    try {
      listener(deferredNotice);
    } catch {
      // en UI-fejl må aldrig vælte recovery-stien
    }
  }
  return () => deferredListeners.delete(listener);
}

function notifyRecoveryDeferred(source = "unknown") {
  deferredNotice = { source: String(source) };
  for (const listener of [...deferredListeners]) {
    try {
      listener(deferredNotice);
    } catch {
      // en fejl i én lytter må ikke stoppe de andre
    }
  }
}

/**
 * Den fælles beslutning bag ÉT automatisk recovery-reload. Begge reaktive lag
 * kalder denne, så porten, proben og budgettet aldrig kan gælde det ene lag og
 * ikke det andet.
 *
 * @param {object} opts
 * @param {() => Promise<boolean>} opts.probe den kausale navigations-guard.
 * @param {() => boolean} opts.claim lagets egen loop-guard + budget-bogføring.
 *   Returnerer false når laget ikke har flere automatiske forsøg.
 * @param {() => void} opts.reload selve genindlæsningen.
 * @param {string} [opts.source] hvilket lag der spørger (til banner-signalet).
 * @param {() => boolean} [opts.isCancelled] sand når forsøget er blevet
 *   irrelevant (dokumentet er på vej ud, eller vi har allerede reloadet).
 * @param {() => boolean} [opts.isAllowed] porten (#5159).
 * @param {(listener: () => void) => () => void} [opts.subscribeAllowed] kalder
 *   lytteren, når porten åbner. Handlerne kører selv et nyt forsøg herfra.
 * @param {(source: string) => void} [opts.notifyDeferred] banner-signalet.
 * @param {() => boolean} [opts.pageGone] sand når `window` nu hører til en anden
 *   side. En forladt sides kode må hverken genindlæse den nye eller bruge af budgettet.
 * @returns {Promise<"reloaded"|"deferred"|"exhausted"|"cancelled">}
 */
export async function attemptRecoveryReload({
  probe,
  claim,
  reload,
  source = "unknown",
  isCancelled = () => false,
  isAllowed = isReloadAllowed,
  subscribeAllowed = onReloadAllowed,
  notifyDeferred = notifyRecoveryDeferred,
  pageGone = isPageGone,
} = {}) {
  if (isCancelled() || pageGone()) return "cancelled";
  const alive = await probe?.();
  if (!alive || isCancelled() || pageGone()) return "cancelled";
  if (!isAllowed()) {
    // Porten er lukket: INTET automatisk reload. Abonnementet og signalet
    // sættes SYNKRONT efter tjekket, så der ikke er et vindue hvor den sidste
    // blokering kan slippes uden at nogen hører det.
    let unsubscribe;
    unsubscribe = subscribeAllowed(() => {
      unsubscribe?.();
      unsubscribe = undefined;
      if (isCancelled()) return;
      Promise.resolve(
        attemptRecoveryReload({
          probe, claim, reload, source, isCancelled, isAllowed, subscribeAllowed, notifyDeferred, pageGone,
        }),
      ).catch(() => {});
    });
    notifyDeferred(source);
    return "deferred";
  }
  if (!claim?.()) return "exhausted";
  reload?.();
  return "reloaded";
}

/** KUN til tests: nulstiller det udskudte signal mellem scenarier. */
export function __resetRecoveryDeferredForTests() {
  deferredNotice = null;
  deferredListeners.clear();
}

// Længste ventetid på et nyt forsøg, der er i gang. Længere end hele ventetiden på
// nettet i loadWithRetry (NETWORK_WAIT_MS + cache-rensning). Selve hentningen har
// intet loft, så en meget langsom fil kan også nå hertil. Så genindlæses siden som
// ved enhver anden fejl, medmindre filen når frem, før det sker.
export const CHUNK_RETRY_WAIT_MS = 15000;

/** @typedef {{ status: "retrying" | "recovered" | "failed", settled: Promise<void> }} ChunkRetry */
/** @type {WeakMap<object, ChunkRetry[]>} */
const chunkRetries = new WeakMap();

/**
 * loadWithRetry melder her, at den selv prøver igen efter netop DENNE fejl.
 * Genindlæsningen nedenfor venter så på udfaldet: lykkes det, er der intet at
 * reparere. To importer med samme CSS-fil får samme fejlobjekt fra Vite, men hver
 * sit event. Derfor dækker én melding kun ét event, aldrig den anden import.
 */
export function trackChunkRetry() {
  let resolve = () => {};
  /** @type {ChunkRetry} */
  const retry = { status: "retrying", settled: new Promise((done) => { resolve = () => done(); }) };
  return {
    /** @param {unknown} error */
    claim(error) {
      if (!error || typeof error !== "object") return;
      chunkRetries.set(error, [...(chunkRetries.get(error) ?? []), retry]);
    },
    /** @param {boolean} recovered */
    settle(recovered) {
      retry.status = recovered ? "recovered" : "failed";
      resolve();
    },
  };
}

/**
 * Til en import, siden ikke har brug for (#10001): fejler den, genindlæses siden
 * ikke. Meldingen dækker kun netop denne imports fejl. Har en anden import brug
 * for samme fil, har den sit eget event, og siden bliver reddet som før.
 * Den, der kalder, får stadig fejlen og skal selv fange den; ellers genindlæses siden.
 * @template T
 * @param {() => Promise<T>} load
 * @returns {Promise<T>}
 */
export async function importWithoutReload(load) {
  try {
    return await load();
  } catch (error) {
    const settled = trackChunkRetry();
    settled.claim(error);
    settled.settle(true);
    throw error;
  }
}

// Globalt net for stale-chunk-fejl der aldrig når React's error-boundary (#906).
// To kilder:
//   1. `vite:preloadError` — Vite's helper dispatcher dette når en modulepreload
//      eller dynamic-import fejler. Vi lader Vite kaste videre, så den ægte fejl
//      (med chunk-URL'en) når loaderen — se onPreloadError nedenfor.
//   2. `unhandledrejection` — dynamic imports der IKKE ligger bag React.lazy
//      (fx import("@e965/xlsx") i RacesPage, import("@microsoft/clarity")) kan
//      reject uden for render-stien → de når aldrig boundary'en.
//
// Begge deler den samme per-release sessionStorage-nøgle som error-boundary'en,
// så der sker MAKS ét reload pr. release på tværs af alle tre stier (loop-guard).
//
// Reload'en er UDSKUDT (delayMs) og navigations-guarded, ikke synkron. Tre lag,
// i den rækkefølge de fanger:
//   1. delayMs — lader et hurtigt teardown nå at fyre pagehide først.
//   2. pagehide-flaget — dækker vinduet mellem commit og destruction.
//      (Bevidst pagehide og IKKE beforeunload: en beforeunload-listener kan gøre
//      siden ineligible til bfcache.)
//   3. documentIsStillLoadable() — den KAUSALE guard (#3602), som dækker det
//      vindue lag 1+2 ikke kunne: navigationen er startet, men endnu ikke
//      committet, så pagehide er ikke fyret og delayMs er udløbet. Det var
//      præcis det vindue der gjorde mobile-webkit rød i CI.
// Ved en ÆGTE stale chunk navigerer ingen andre: canary'en svarer 200 og
// reload'en fyrer, blot delayMs + én round-trip senere.
//
// Returnerer en cleanup-funktion (afregistrerer listeners) — primært for tests.
/**
 * @param {{
 *   target?: (Pick<EventTarget, "addEventListener" | "removeEventListener"> & { fetch?: typeof fetch, location?: { href: string } }) | null,
 *   release?: string,
 *   storage?: Pick<Storage, "getItem" | "setItem"> | null,
 *   reload?: () => void,
 *   delayMs?: number,
 *   schedule?: (fn: () => void, ms: number) => unknown,
 *   fetchFn?: (url: string, init?: RequestInit) => Promise<unknown>,
 *   url?: string,
 *   probeTimeoutMs?: number,
 * }} [options]
 */
export function installChunkReloadHandlers({ target, release, storage, reload, delayMs = 250, schedule, fetchFn, url, probeTimeoutMs } = {}) {
  if (!target?.addEventListener) return () => {};

  const key = getChunkReloadKey(release);
  const scheduleFn = schedule ?? ((fn, ms) => setTimeout(fn, ms));
  const probeFetch = fetchFn ?? (typeof target.fetch === "function" ? target.fetch.bind(target) : undefined);
  const probeUrl = () => url ?? target.location?.href;
  // Per-load-guard ud over storage-nøglen: dækker private browsing hvor
  // sessionStorage kaster, så vi aldrig reloader to gange i samme page-load.
  let reloadedThisLoad = false;
  let unloading = false;
  let inFlight = false;
  // #5159 (review-fund 1): porten var lukket, og vi venter nu på det sikre
  // punkt. Et nyt preload-error må ikke lægge endnu et abonnement oveni.
  let waitingForGate = false;
  // Cleanup skal også slukke et ventende port-abonnement — ellers ville en
  // afmonteret handler stadig kunne reloade når porten åbner (og en test ville
  // lække sin tilstand ind i den næste).
  let disposed = false;

  // Lagets egen loop-guard + det fælles budget. Kaldes KUN når proben og porten
  // begge har sagt ja, så et forsøg der alligevel ikke må køre aldrig stjæler
  // det ene reload denne release har.
  const claimSlot = () => {
    // #5159 (M3): FAIL-CLOSED. Før faldt denne sti tilbage til `reloadedThisLoad`
    // når sessionStorage manglede eller kastede — men det flag dør med
    // dokumentet. Målt i en ren model: tre dokumentstarter uden storage, ét
    // preload-error pr. start, gav TRE reloads. Uden bevis for at vi ikke
    // allerede har reloadet, reloader vi ikke; lazyWithRetry og den brandede
    // fallback med sin manuelle knap er sikkerhedsnettet.
    if (!storage) return false;
    // Budget-tjekket FØR loop-guard-nøglen brændes.
    if (!hasRecoveryBudget(storage)) return false;
    try {
      if (storage.getItem(key) === "1") return false;
      storage.setItem(key, "1");
    } catch {
      return false;
    }
    // Lykkedes bogfoeringen ikke (skrivningen fejlede, eller et andet lag tog den
    // sidste plads imens), saa reloader vi ikke. Et ubogfoert reload er et
    // reload uden loft.
    return spendRecoverySlot(storage, "chunk-error");
  };

  // De fejl, der stadig kræver en genindlæsning: `null` er en fejl uden eget nyt
  // forsøg. Når alle forsøg er lykkedes, er genindlæsningen overflødig, også hvis
  // den allerede venter på nettjekket eller på, at spilleren har gemt.
  /** @type {Array<ChunkRetry | null>} */
  let wanted = [];
  const isNeeded = () => wanted.some((retry) => retry?.status !== "recovered");
  // Fejlede et nyt forsøg endeligt, mens siden blev forladt, gemmes det hertil.
  // Går spilleren tilbage til den samme side, mangler filen stadig.
  /** @type {Set<ChunkRetry>} */
  const afterReturn = new Set();
  let exhausted = false;

  const attempt = () => attemptRecoveryReload({
    // Kausal guard FØR vi brænder loop-guard-nøglen: en afbrudt navigation må
    // ikke stjæle det ene reload en senere, ægte stale chunk har brug for.
    probe: () => documentIsStillLoadable({
      fetchFn: probeFetch,
      url: probeUrl(),
      ...(probeTimeoutMs === undefined ? {} : { timeoutMs: probeTimeoutMs }),
    }),
    claim: claimSlot,
    reload: () => {
      reloadedThisLoad = true;
      reload?.();
    },
    source: "chunk-error",
    isCancelled: () => reloadedThisLoad || unloading || disposed || !isNeeded(),
    // Porten åbner: kør hele forsøget igen herfra, så vi selv ser udfaldet.
    subscribeAllowed: () => {
      waitingForGate = true;
      let unsubscribe;
      unsubscribe = onReloadAllowed(() => {
        unsubscribe?.();
        waitingForGate = false;
        void run();
      });
      return unsubscribe;
    },
  });

  /** @param {ChunkRetry | null} retry */
  const keepForReturn = (retry) => {
    if (retry?.status === "failed") afterReturn.add(retry);
  };

  // Ét forsøg ad gangen. Kommer der en ny fejl, mens nettjekket kører, og siger
  // tjekket nej, får den nye fejl sit eget tjek bagefter.
  const run = async () => {
    if (inFlight || waitingForGate) return;
    inFlight = true;
    try {
      let before;
      let outcome;
      do {
        before = wanted.length;
        outcome = await attempt();
      } while (
        // Porten nåede at åbne igen, før vi var færdige her.
        (outcome === "deferred" && !waitingForGate)
        || (outcome === "cancelled" && wanted.length > before && !unloading && !disposed)
      );
      // Porten var lukket. Der sker intet nu; abonnementet ovenfor vækker os når
      // den sidste blokering slippes, og banneret er udvejen imens.
      if (outcome === "exhausted") exhausted = true;
      if (outcome === "cancelled" && unloading) wanted.forEach(keepForReturn);
      if (outcome !== "deferred") wanted = [];
    } catch {
      // En fejl i recovery-stien må ikke blive en unhandledrejection, som vores
      // egen handler så ser igen.
      wanted = [];
    } finally {
      inFlight = false;
    }
  };

  /** @param {ChunkRetry | null} retry */
  const reloadNow = (retry) => {
    if (reloadedThisLoad || disposed) return undefined;
    if (unloading) return keepForReturn(retry);
    wanted.push(retry);
    return run();
  };

  // Hver fejl har sit eget ur, så en fil der venter på sit nye forsøg, hverken
  // forsinker eller afbestiller en anden fils genindlæsning.
  const reloadUnlessRetried = (retry) => {
    if (retry?.status === "recovered") return undefined;
    if (retry?.status !== "retrying") return reloadNow(retry ?? null);
    retry.settled.then(() => {
      if (retry.status === "failed") reloadNow(retry);
    });
    // Svarer forsøget aldrig, venter redningen højst så længe. Siger nettjekket nej
    // netop dér, prøves der igen, til forsøget svarer, eller redningen er brugt op.
    const stopWaiting = () => {
      if (retry.status !== "retrying" || reloadedThisLoad || disposed || exhausted) return;
      if (!unloading && !waitingForGate) reloadNow(retry);
      scheduleFn(stopWaiting, CHUNK_RETRY_WAIT_MS);
    };
    scheduleFn(stopWaiting, CHUNK_RETRY_WAIT_MS);
    return undefined;
  };

  // Hvor mange events der er set for hvert fejlobjekt: event nummer n hører til
  // melding nummer n. Er der flere events end meldinger, er resten uden nyt forsøg.
  const seen = new WeakMap();
  const reloadOncePerRelease = (error) => {
    // Tælles altid, også mens siden forlades. Ellers kunne meldingen for denne fejl
    // blive hængende og dække en senere fejl, som siden skal reddes fra.
    let index = 0;
    if (error && typeof error === "object") {
      index = seen.get(error) ?? 0;
      seen.set(error, index + 1);
    }
    if (reloadedThisLoad || unloading) return;
    scheduleFn(() => reloadUnlessRetried(chunkRetries.get(error)?.[index]), delayMs);
  };

  const onPagehide = () => { unloading = true; };
  // bfcache-restore: siden lever videre efter pagehide → gør recovery mulig igen.
  const onPageshow = () => {
    unloading = false;
    const kept = [...afterReturn];
    afterReturn.clear();
    kept.forEach(reloadNow);
  };

  // #4595 — rod-årsagen til CYCLINGZONE-56 (954 events / 50 spillere på 7 dage).
  //
  // Her stod `event.preventDefault()`. Konsekvensen var IKKE at "vi styrer
  // recovery" — den var at Vites `handlePreloadError` ikke kastede, at
  // `baseModule().catch(handlePreloadError)` dermed returnerede `undefined`, og
  // at hele `__vitePreload(...)`-promisen RESOLVEDE med `undefined`. Så nåede
  // `lazyWithRetry.validateModule()` frem til et tomt modul og mintede sin egen
  // syntetiske fejl ("resolved to an invalid module without a default export")
  // — uden URL. Retry'et ramte samme sti, og cache-purgen havde intet chunk at
  // rense, fordi den ægte fejl (med URL) blev smidt væk sammen med kastet.
  //
  // Derfor: lad Vite kaste. Så bobler den rigtige fejl — med chunk-URL'en — op
  // ad den sti den hører til (rejection → loadWithRetry → purge → boundary /
  // unhandledrejection-handleren nedenfor). Recovery-reloadet er uændret: det
  // kaldes her uanset, præcis som før.
  //
  // Handleren må derfor ALDRIG kalde preventDefault() på dette event, og der er
  // ikke brug for at gemme `event.payload`: når Vite kaster, ER payload'en den
  // fejl loaderen fanger. Derfor kan loaderens nye forsøg genkendes på den.
  //
  // Undtagelsen er en fejl fra den side, spilleren lige har forladt: i Safari
  // lander den her, og denne side mangler ikke noget (#10001).
  const onPreloadError = (event) => {
    if (isFromAnotherPage(event)) return;
    reloadOncePerRelease(event?.payload);
  };

  const onUnhandledRejection = (event) => {
    // KUN chunk-fejl — ellers ville vi skjule ægte uhåndterede rejections.
    if (!isChunkLoadError(event?.reason)) return;
    event?.preventDefault?.();
    reloadOncePerRelease(event.reason);
  };

  target.addEventListener("vite:preloadError", onPreloadError);
  target.addEventListener("unhandledrejection", onUnhandledRejection);
  target.addEventListener("pagehide", onPagehide);
  target.addEventListener("pageshow", onPageshow);

  return () => {
    disposed = true;
    target.removeEventListener("vite:preloadError", onPreloadError);
    target.removeEventListener("unhandledrejection", onUnhandledRejection);
    target.removeEventListener("pagehide", onPagehide);
    target.removeEventListener("pageshow", onPageshow);
  };
}
