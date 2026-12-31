// #8389 / #9392: databaseklienten til ÉN sidevisning.
//
// En side som Træning kalder mange færdige læsere. Hver læser er rigtig for sig, men sammen
// sender de samme opslag flere gange og venter på hinanden. Denne klient ændrer kun VEJEN til
// rækkerne, aldrig reglerne:
//
//  1. Samme læsning sendes én gang pr. sidevisning, og hver kalder får sin egen kopi. En fejl
//     huskes aldrig, så næste kalder spørger databasen igen. (Som sharedReadsClient, #7801.)
//  2. Kontakterne (app_config, én nøgle ad gangen) samles i ét opslag. Det sendes ved hver
//     sidevisning, så en kontakt er lige så frisk som før: FRESH_FLAG_KEYS i featureStage.js
//     læses stadig fra databasen hver gang. Fejler det samlede opslag, spørges der på nøglen
//     selv, præcis som uden klienten, så en fejl aldrig kan blive til "slukket" af sig selv.
//  3. warm() starter en læser tidligt og smider svaret væk. Spørger siden bagefter om det
//     samme, ligger svaret klar. Spørger den om noget andet, sendes det som altid.
//  4. Højst MAX_CONCURRENT_READS opslag er i gang ad gangen. Resten venter i den rækkefølge, de
//     kom, så ét besøg aldrig rammer databasen med alt på én gang.
//
// Kun til læsende ruter. Skrivninger går altid direkte igennem, og det samme gør en
// databasefunktion (rpc), medmindre siden har nævnt den i `rpcs`, fordi den kun læser.
// Intet lever ud over kaldet, bortset fra navnene på de kontakter, siden plejer at spørge om.

import { flagCacheClears } from "./featureStage.js";
import { CACHE_OWNER_CLIENT } from "./privateConfig.ts";
import { SUPABASE_PAGE_SIZE } from "./supabasePagination.js";

const MUTATIONS = new Set(["insert", "update", "upsert", "delete"]);
/** Loft over huskede kontaktnavne pr. side, så adressen til det samlede opslag forbliver kort. */
export const MAX_BATCHED_KEYS = 80;
/** Loft over opslag i gang på samme tid i ÉN sidevisning (ikke på tværs af spillere). */
export const MAX_CONCURRENT_READS = 12;

/** @type {Map<string, Set<string>>} side → kontakter, siden har spurgt om før (kun navne, aldrig værdier) */
const knownKeysByPage = new Map();

/** Kun til prøver: glem hvilke kontakter siderne plejer at læse. */
export function forgetKnownConfigKeys() {
  knownKeysByPage.clear();
}

const keyPart = (_key, value) => {
  if (value === undefined) return { undef: true };
  if (value instanceof Set) return { set: [...value] };
  if (value instanceof Map) return { map: [...value] };
  return value;
};

/** `in (a, b)` og `in (b, a)` er samme spørgsmål: rækkefølgen i listen må ikke give et nyt opslag. */
function normalizeStep([method, args]) {
  if (method !== "in" || !Array.isArray(args[1])) return [method, args];
  return [method, [args[0], [...args[1]].sort()]];
}

/** Kører højst `max` opgaver ad gangen. En færdig opgave (også en fejlet) giver pladsen direkte videre. */
function limitConcurrency(max) {
  let active = 0;
  const waiting = [];
  return async (task) => {
    if (active < max) active += 1;
    else await new Promise((resolve) => { waiting.push(resolve); });
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next(); else active -= 1;
    }
  };
}

const copyAnswer = (res) => (!res || res.data == null ? res : { ...res, data: structuredClone(res.data) });

/** Navnet på kontakten, hvis læsningen er præcis `select("value").eq("key", navn).maybeSingle()`. */
function singleConfigKey(source, steps) {
  if (source !== "app_config" || steps.length !== 3) return null;
  const [select, eq, single] = steps;
  if (select[0] !== "select" || select[1].length !== 1 || select[1][0] !== "value") return null;
  if (eq[0] !== "eq" || eq[1][0] !== "key" || typeof eq[1][1] !== "string") return null;
  return single[0] === "maybeSingle" ? eq[1][1] : null;
}

/**
 * @param {any} supabase
 * @param {{ page: string, rpcs?: string[], batchConfig?: boolean }} opts  `page` = navnet, kontaktlisten huskes under;
 *   `rpcs` = databasefunktioner, der kun læser og derfor må deles i sidevisningen
 */
export function pageReadsClient(supabase, { page, rpcs = [], batchConfig = true }) {
  const readOnlyRpcs = new Set(rpcs);
  /** @type {Map<string, Promise<any>>} */
  const answered = new Map();
  let configBatch = null;
  let batchClears = -1;

  // `source` er en tabel eller { rpc, args } for en læsende databasefunktion.
  const inTurn = limitConcurrency(MAX_CONCURRENT_READS);
  const send = (source, steps) => inTurn(() => {
    const start = typeof source === "string" ? supabase.from(source) : supabase.rpc(source.rpc, ...source.args);
    return steps.reduce((query, [method, args]) => query[method](...args), start);
  });

  /** Sidens kendte kontakter i ét opslag, eller null når der ikke er nogen endnu eller det fejler. */
  function loadConfigBatch() {
    // Er en kontakt ændret, mens siden hentes, må det gamle samlede svar ikke lægges i kontakthukommelsen.
    if (configBatch && batchClears === flagCacheClears()) return configBatch;
    batchClears = flagCacheClears();
    const keys = [...(knownKeysByPage.get(page) ?? [])].sort();
    configBatch = !keys.length ? Promise.resolve(null) : send("app_config", [
      ["select", ["key, value"]], ["in", ["key", keys]],
    ]).then((res) => {
      if (!res || res.error || !Array.isArray(res.data)) return null;
      return { asked: new Set(keys), rows: new Map(res.data.map((row) => [row.key, row])) };
    }, () => null);
    return configBatch;
  }

  async function readConfig(key, steps) {
    const batch = await loadConfigBatch();
    if (batch?.asked.has(key)) {
      const row = batch.rows.get(key);
      return { data: row ? { value: row.value } : null, error: null, count: null, status: 200, statusText: "OK" };
    }
    let known = knownKeysByPage.get(page);
    if (!known) knownKeysByPage.set(page, known = new Set());
    if (known.size < MAX_BATCHED_KEYS) known.add(key);
    return send("app_config", steps);
  }

  function run(source, steps) {
    if (steps.some(([method]) => MUTATIONS.has(method))) return send(source, steps);
    if (!batchConfig && source === "app_config") return send(source, steps);
    const configKey = singleConfigKey(source, steps);
    const cacheKey = JSON.stringify([source, steps.map(normalizeStep), configKey == null ? 0 : flagCacheClears()], keyPart);
    if (!answered.has(cacheKey)) {
      const shared = configKey == null ? send(source, steps) : readConfig(configKey, steps);
      answered.set(cacheKey, shared);
      // Også en læsning, der stadig er undervejs, deles; en fejl glemmes med det samme.
      shared.then((res) => { if (!res || res.error) answered.delete(cacheKey); }, () => answered.delete(cacheKey));
    }
    return answered.get(cacheKey).then(copyAnswer);
  }

  const from = (source) => {
    const steps = [];
    const query = new Proxy({}, {
      get(_target, prop) {
        if (prop === "then" || prop === "catch" || prop === "finally") return (...args) => run(source, steps)[prop](...args);
        if (typeof prop === "symbol") return undefined;
        return (...args) => { steps.push([prop, args]); return query; };
      },
    });
    return query;
  };

  return new Proxy(supabase, {
    get(target, prop) {
      if (prop === "from") return from;
      // De private indstillinger huskes hos den rigtige klient (60 s), ikke hos sidevisningen.
      if (prop === CACHE_OWNER_CLIENT) return target[CACHE_OWNER_CLIENT] ?? target;
      if (prop === "rpc") return (name, ...args) => (readOnlyRpcs.has(name) ? from({ rpc: name, args }) : target.rpc(name, ...args));
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Start et nødvendigt opslag nu, og læs svaret (eller kast fejlen) på dets hidtidige plads. */
export function startPageRead(load) {
  const pending = Promise.resolve().then(load);
  void pending.catch(() => {
    // best-effort: ruten får selv fejlen, når den afventer svaret. En tidligere læsning kan
    // fejle først, og så må denne ikke stå som en ubehandlet fejl.
  });
  return pending;
}

/**
 * Første side af et sideinddelt opslag, præcis som fetchAllRows sender den. Kun til opvarmning:
 * er der flere sider, henter læseren selv resten.
 */
export async function firstPage(query) {
  const { data } = await query.range(0, SUPABASE_PAGE_SIZE - 1);
  return data ?? [];
}

/**
 * Start en læser tidligt; svaret bruges ikke her, men ligger klar i sidens klient. En fejl er
 * ligegyldig: læseren kaldes igen på sin rigtige plads, og dér gælder dens egen fejlregel.
 * @param {() => any} load
 */
export function warm(load) {
  Promise.resolve().then(load).catch(() => {
    // best-effort: kun opvarmning. Den rigtige læsning sker (og melder fejl) på sin egen plads.
  });
}
