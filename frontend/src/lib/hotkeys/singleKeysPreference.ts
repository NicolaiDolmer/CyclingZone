// #6915 · WCAG 2.1.4: genveje på én tast (`?`, `/`, `G` + bogstav) skal kunne
// slås fra af spilleren. Valget huskes på enheden. Uden lager (privat vindue,
// blokeret) er enkelttasterne slået til, som standard i spillet.

export const SINGLE_KEYS_STORAGE_KEY = "cz_shortcuts_single_keys";

type ReadStore = Pick<Storage, "getItem">;
type WriteStore = Pick<Storage, "setItem">;

function defaultStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** Er genveje på én tast slået til? Kun et gemt "off" slår dem fra. */
export function readSingleKeysEnabled(storage?: ReadStore | null): boolean {
  try {
    const store = storage === undefined ? defaultStorage() : storage;
    return store?.getItem(SINGLE_KEYS_STORAGE_KEY) !== "off";
  } catch {
    return true;
  }
}

export function writeSingleKeysEnabled(on: boolean, storage?: WriteStore | null): void {
  try {
    const store = storage === undefined ? defaultStorage() : storage;
    store?.setItem(SINGLE_KEYS_STORAGE_KEY, on ? "on" : "off");
  } catch {
    // Uden lager gælder valget kun, til siden lukkes.
  }
}
