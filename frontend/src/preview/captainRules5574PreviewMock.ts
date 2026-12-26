// #5574/#9895 · preview (`?captainRules=1`): taktikfanen og Hjælp som i et løb med "Hvis kaptajnen er sat"
// og kaptajnen i massespurten, så ejeren kan se dem, før kontakterne tændes. Kun preview-mocken, aldrig prod.
const STORAGE_KEY = "cz-preview-captain-rules-5574";

export function captainRulesPreviewActive(): boolean {
  try {
    if (typeof window === "undefined") return false;
    if (new URLSearchParams(window.location.search).get("captainRules") === "1") {
      window.sessionStorage.setItem(STORAGE_KEY, "1");
      return true;
    }
    return window.sessionStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false; // storage kan være blokeret; preview som i dag
  }
}
