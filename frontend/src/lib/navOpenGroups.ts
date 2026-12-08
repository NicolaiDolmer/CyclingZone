// #8816/#9153 · Menuens foldbare grupper bag kontakten sentence_case_8725.
//
// Ejer 4/12 (Discord, #9153): "Menuerne i navigationen skal som standard være
// lukket, ligesom tidligere", og Klubhus og Konto og hjælp skal kunne åbnes og
// lukkes. Derfor (afløser 26/11-reglen "aktiv gruppe altid åben, de andre huskes"):
//   - Alle grupper starter lukket ved hver indlæsning; intet huskes på enheden.
//   - Når spilleren kommer ind i en ny gruppe, foldes den ud (som i den gamle menu).
//   - Enhver gruppe kan lukkes, også den man står i.
//   - En lukket gruppe viser samlet, om der er nyt inde i den (tal eller prik),
//     så indbakkens tal og påmindelser ikke forsvinder bag en lukket overskrift.
//
// Ren logik, så den kan dækkes af node --test.

export type OpenGroups = Record<string, boolean>;

/** Er gruppen foldet ud? Kun spillerens eget valg (og autoåbningen) tæller. */
export function isGroupOpen(key: string, openGroups: OpenGroups): boolean {
  return Boolean(openGroups[key]);
}

/**
 * Folder den aktive gruppe ud, når spilleren er kommet ind i en ny gruppe.
 * Returnerer samme objekt, når intet ændres, så React ikke renderer forgæves.
 */
export function openActiveGroup(openGroups: OpenGroups, activeKey: string | null | undefined): OpenGroups {
  if (!activeKey || openGroups[activeKey]) return openGroups;
  return { ...openGroups, [activeKey]: true };
}

export type GroupSignalTone = "none" | "warning" | "urgent";

export interface GroupItemSignal {
  /** Badge-tallet for punktet (0 = intet tal). */
  count: number;
  /** Viser punktet en prik? */
  dot: boolean;
  /** Prikkens tone (påmindelsen er gul/rød, de andre guld = "none"). */
  tone: GroupSignalTone;
}

export interface GroupSignal {
  count: number;
  dot: boolean;
  tone: GroupSignalTone;
}

const TONE_RANK: Record<GroupSignalTone, number> = { none: 0, warning: 1, urgent: 2 };

/**
 * Samler punkternes tal og prikker til ét signal for en lukket gruppe: tallene
 * lægges sammen, en prik vises kun når der intet tal er, og den mest presserende
 * tone vinder (rød over gul over guld).
 */
export function summarizeGroupSignals(signals: GroupItemSignal[]): GroupSignal {
  let count = 0;
  let dot = false;
  let tone: GroupSignalTone = "none";
  for (const signal of signals) {
    if (signal.count > 0) count += signal.count;
    if (signal.dot) {
      dot = true;
      if (TONE_RANK[signal.tone] > TONE_RANK[tone]) tone = signal.tone;
    }
  }
  return { count, dot, tone };
}

/**
 * #9153 (telefon): bundbjælken (MobileQuickNav) har allerede Oversigt, Indbakke,
 * Auktioner, Ryttere og Mit hold. Skuffen gentager dem ikke, så Klubhus bliver
 * kortere på telefonen. Grupper der ender tomme, falder væk.
 */
export const MOBILE_QUICK_NAV_ROUTES = ["/dashboard", "/notifications", "/auctions", "/riders", "/team"] as const;

export function withoutQuickNavItems<I extends { to: string }, G extends NavGroupLike<I>>(groups: G[]): G[] {
  const skip = new Set<string>(MOBILE_QUICK_NAV_ROUTES);
  return groups
    .map((g) => ({ ...g, items: g.items.filter((item) => !skip.has(item.to)) }))
    .filter((g) => g.items.length > 0);
}

interface NavGroupLike<I extends { to: string }> { key: string; items: I[] }

const YOUTH_SQUAD_ROUTES = ["/squads/junior", "/squads/u23"];

/**
 * #9007 (ejer 3/12): bag kontakten har Planlægning ingen egen gruppe. Punktet
 * står i Klubhus lige under Juniorhold (eller under Mit hold, når ungdomsholdene
 * er slukket) og viser tælleren for udtagelser. Ren funktion: input ændres ikke.
 */
export function movePlanningIntoClubhouse<I extends { to: string }, G extends NavGroupLike<I>>(groups: G[]): G[] {
  const planning = groups.find((g) => g.key === "planlaegning");
  const clubhouse = groups.find((g) => g.key === "klubhus");
  if (!planning || !clubhouse) return groups;
  const items = [...clubhouse.items];
  const anchor = [...YOUTH_SQUAD_ROUTES, "/team"]
    .map((to) => items.findIndex((item) => item.to === to))
    .find((index) => index >= 0);
  const at = anchor === undefined ? items.length : anchor + 1;
  items.splice(at, 0, ...planning.items.map((item) => ({ ...item, badge: true })));
  return groups
    .filter((g) => g !== planning)
    .map((g) => (g === clubhouse ? { ...g, items } : g));
}
