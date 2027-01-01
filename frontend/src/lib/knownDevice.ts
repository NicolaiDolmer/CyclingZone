import { safeLocalStorage } from "./teamSetupProgress.ts";

const KEY = "cz-has-account";

/** Har nogen med et hold været logget ind på denne enhed? Så er login det rette første valg, ikke "opret konto". */
export function hasAccountOnDevice(storage: Pick<Storage, "getItem"> | null = safeLocalStorage()): boolean {
  try { return storage?.getItem(KEY) === "1"; } catch { return false; }
}

export function rememberAccountOnDevice(storage: Pick<Storage, "setItem"> | null = safeLocalStorage()): void {
  try { storage?.setItem(KEY, "1"); } catch { /* blokeret lager: login-siden viser opret konto som før */ }
}
