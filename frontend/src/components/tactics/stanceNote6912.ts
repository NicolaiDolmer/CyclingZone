// #6912 (ejer 23/12, forslag B) · Linjen under hvert af holdets tre valg i "Jagter vi udbruddet?".
// På en bjergetape i et løb, der kører med udbrudsreglerne, siger den, hvad holdet gør, og hvad det
// koster. Alle andre steder er svaret null, og dagens linje står. Serveren afgør, om løbet kører med
// reglerne (breakaway_hold_6912), så siden aldrig lover noget, løbet ikke gør.

/** Samme etaper som motorens regler (BREAKAWAY_HOLD_6912_TUNING.profiles). */
const MOUNTAIN: readonly unknown[] = ["mountain", "high_mountain"];

export function mountainStanceNote6912({ stance, profileType, isOneDay, breakawayRules, leaderName }: {
  stance: string;
  profileType: unknown;
  isOneDay: boolean;
  breakawayRules: boolean;
  leaderName: string | null;
}): { key: string; params?: { name: string } } | null {
  if (!breakawayRules || !MOUNTAIN.includes(profileType)) return null;
  // Et endagsløb har intet klassement, så dér står dagens linje under "Vurder undervejs".
  if (stance === "neutral") return isOneDay ? null : leaderName ? { key: "team.mountainNeutral", params: { name: leaderName } } : { key: "team.mountainNeutralNoLeader" };
  // Uden en kaptajn siger dagens linje, at der mangler en. Det står ikke andre steder på fanen.
  if (!leaderName) return null;
  if (stance === "chase") return { key: "team.mountainChase" };
  return stance === "let_go" ? { key: "team.mountainLetGo", params: { name: leaderName } } : null;
}
