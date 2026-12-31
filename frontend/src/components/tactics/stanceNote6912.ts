// #6912: Serveren afgør, om løbet kører med udbrudsreglerne.
const MOUNTAIN: readonly unknown[] = ["mountain", "high_mountain"];
const ROAD: readonly unknown[] = ["flat", "rolling", "hilly", "medium_mountain", ...MOUNTAIN, "cobbles", "gravel", "classic"];

export function mountainStanceNote6912({ stance, profileType, isOneDay, breakawayRules, leaderName }: {
  stance: string;
  profileType: unknown;
  isOneDay: boolean;
  breakawayRules: boolean;
  leaderName: string | null;
}): { key: string; params?: { name: string } } | null {
  if (!breakawayRules || !(isOneDay ? MOUNTAIN : ROAD).includes(profileType)) return null;
  // Et endagsløb har intet klassement, så dér står dagens linje under "Vurder undervejs".
  if (stance === "neutral") return isOneDay ? null : leaderName ? { key: "team.mountainNeutral", params: { name: leaderName } } : { key: "team.mountainNeutralNoLeader" };
  // Uden en kaptajn siger dagens linje, at der mangler en. Det står ikke andre steder på fanen.
  if (!leaderName) return null;
  if (stance === "chase") return { key: isOneDay ? "team.mountainChaseOneDay" : "team.mountainChase" };
  return stance === "let_go" ? { key: "team.mountainLetGo", params: { name: leaderName } } : null;
}
