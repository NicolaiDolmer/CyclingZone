// De hele kolonner i den gamle tabel ved 1440 px, i tabellens rækkefølge.
// Nye kolonner skal tilvælges. Et gemt valg (også "vis alle") har forrang.
const defaults = new Set([
  "nation", "rider", "compare", "star", "rating", "team",
  "badges", "age", "type", "value", "salary",
]);

export function watchlistHiddenColumns(keys: readonly string[], saved?: ReadonlySet<string>) {
  return new Set(keys.filter(key => key !== "rider" && (saved ? saved.has(key) : !defaults.has(key))));
}
