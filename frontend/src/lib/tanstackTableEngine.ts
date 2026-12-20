// #9074 G · Hvilken tabel-motor en side tegner med, og hvornår den vælges.
// Fælles for alle sider bag `tanstack_table_9074` (rytterdatabasen, Trup, ...):
// hooken useTanstackTableEngine bruger reglerne her.
//
// Kontakten `tanstack_table_9074` kommer fra /api/feature-flags efter siden er
// åbnet. Tre regler:
// 1. Sidste kendte svar huskes på enheden. Er det kendt, vælges motoren straks
//    (intet ekstra kald at vente på ved næste besøg).
// 2. Kendes det ikke, ventes der højst FLAG_WAIT_CAP_MS fra sidens start. Så
//    tegnes den nuværende tabel. Målt i prod 5/12 (40 kald uden login, ny
//    forbindelse hver gang): p50 540 ms, p95 821 ms. Loftet ligger ved p95.
// 3. Når rytterne står på skærmen, skifter motoren aldrig mere på den side.
//    Et senere svar huskes kun til næste besøg (det var netop det hop, G fjerner).

export const FLAG_WAIT_CAP_MS = 800;
// Én nøgle for kontakten, ikke pr. side: kontakten gælder alle sider på én gang.
export const ENGINE_CACHE_KEY = "cz-tanstack-table-9074";
// #9226 skrev rytterdatabasens svar under denne nøgle (live hos spillerne). Den
// læses aldrig mere og ryddes, når det nye svar skrives.
export const LEGACY_ENGINE_CACHE_KEY = "cz-riders-tanstack-engine";

type EngineStorage = Pick<Storage, "getItem" | "setItem"> & Partial<Pick<Storage, "removeItem">>;

export function defaultEngineStorage(): EngineStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    // catch-ok: blokeret localStorage (privat tilstand) = intet husket svar.
    return null;
  }
}

/** Sidste kendte svar: true/false, eller null hvis intet er husket. */
export function readCachedEngine(storage: EngineStorage | null): boolean | null {
  try {
    const raw = storage?.getItem(ENGINE_CACHE_KEY);
    return raw === "1" ? true : raw === "0" ? false : null;
  } catch {
    // catch-ok: ulæseligt lager = intet husket svar.
    return null;
  }
}

export function writeCachedEngine(storage: EngineStorage | null, on: boolean): void {
  try {
    storage?.setItem(ENGINE_CACHE_KEY, on ? "1" : "0");
  } catch {
    // catch-ok: fuldt eller blokeret lager; næste besøg venter så bare igen.
  }
  try {
    storage?.removeItem?.(LEGACY_ENGINE_CACHE_KEY);
  } catch {
    // catch-ok: blokeret lager; den gamle nøgle læses alligevel aldrig.
  }
}

/**
 * Motorvalget efter et nyt bud (flagsvar eller husket svar).
 * null = endnu ikke valgt (tabellen står i indlæsning).
 * Står rytterne allerede på skærmen, beholdes motoren.
 */
export function decideEngine(current: boolean | null, proposed: boolean, rowsShown: boolean): boolean | null {
  if (rowsShown && current !== null) return current;
  return proposed;
}

/** Loftet er nået uden svar: den nuværende tabel, medmindre en motor allerede er valgt. */
export function engineAfterCap(current: boolean | null): boolean {
  return current ?? false;
}

// ── #9329 · Hver tabels egen kontakt ─────────────────────────────────────────

const standardKey = (id: string): string => `cz-table-standard:${id}`;

/** Var den færdige tabel tændt for denne tabel ved sidste besøg? */
export function readStandardOn(storage: EngineStorage | null, id: string): boolean {
  try {
    return storage?.getItem(standardKey(id)) === "1";
  } catch {
    // catch-ok: ulæseligt lager = intet husket svar.
    return false;
  }
}

/** Kun "tændt" huskes; en slukket kontakt efterlader intet på enheden. */
export function writeStandardOn(storage: EngineStorage | null, id: string, on: boolean): void {
  try {
    if (on) storage?.setItem(standardKey(id), "1");
    else if (readStandardOn(storage, id)) storage?.removeItem?.(standardKey(id));
  } catch {
    // catch-ok: fuldt eller blokeret lager; næste besøg venter så bare igen.
  }
}
