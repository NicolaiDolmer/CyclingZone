// #6912 · preview (`?breakawayRules=1`): taktikfanen som i et løb, der kører med udbrudsreglerne, så
// ejeren kan se linjerne under holdets tre valg, før kontakten tændes. Kun preview-mocken, aldrig prod.
const STORAGE_KEY = "cz-preview-breakaway-rules-6912";

export function breakawayRulesPreviewActive(): boolean {
  try {
    if (typeof window === "undefined") return false;
    if (new URLSearchParams(window.location.search).get("breakawayRules") === "1") {
      window.sessionStorage.setItem(STORAGE_KEY, "1");
      return true;
    }
    return window.sessionStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false; // storage kan være blokeret; preview med dagens linjer
  }
}
