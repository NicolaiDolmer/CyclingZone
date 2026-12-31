import { ABILITY_KEYS } from "../lib/generated/abilityRegistry.js";

// Hele den gamle tabel, også kolonnerne til højre for første skærmudsnit.
// Nye kolonner skal tilvælges. Et gemt valg (også "vis alle") har forrang.
const defaults = new Set([
  "nation", "rider", "compare", "star", "rating", "best_role", "team",
  "badges", "age", "type", "value", "salary", "potential", ...ABILITY_KEYS, "note", "action",
]);

export function watchlistHiddenColumns(keys: readonly string[], saved?: ReadonlySet<string>) {
  return new Set(keys.filter(key => key !== "rider" && (saved ? saved.has(key) : !defaults.has(key))));
}
