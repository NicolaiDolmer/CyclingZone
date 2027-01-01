// #9253 · Grupper som tabel: hvilke rækker og afsnit der vises, og i hvilken orden. Rene
// funktioner uden React. Teksterne kommer fra kaldet, så sorteringen følger det, der læses.
import type { Library } from "./programR5Model.ts";

export type PlanKind = "follows" | "own" | "fixed" | "assistant";
export type GroupsSortKey = "name" | "type" | "program";
export type SortDir = "asc" | "desc";

export interface GroupsTableRider {
  id: string;
  firstname: string;
  lastname: string;
  name: string;
  nation: string | null;
  type: string | null;
}

export interface GroupsTableRow extends GroupsTableRider {
  groupId: string | null;
  plan: PlanKind;
  programKey: string | null;
}

export interface GroupsTableSection {
  /** null = rytterne uden gruppe. */
  groupId: string | null;
  rows: GroupsTableRow[];
}

/**
 * Alle ryttere fordelt på deres gruppe. En rytter uden egen ugeplan og uden gruppe kører sit
 * faste valg, hvis han har et, ellers vælger assistenten (samme stige som motoren,
 * TRAINING_RULES §4). Rytterne uden gruppe står altid sidst.
 */
export function groupsTableSections(
  library: Pick<Library, "groups" | "ownOnly" | "noProgram">,
  riders: readonly GroupsTableRider[],
  hasFixedChoice: (riderId: string) => boolean,
): GroupsTableSection[] {
  const byId = new Map(riders.map((r) => [r.id, r]));
  const row = (id: string, groupId: string | null, plan: PlanKind, programKey: string | null): GroupsTableRow[] => {
    const rider = byId.get(id);
    return rider ? [{ ...rider, groupId, plan, programKey }] : [];
  };
  const sections: GroupsTableSection[] = library.groups.map((g) => ({
    groupId: g.id,
    rows: g.members.flatMap((m) => row(m.riderId, g.id, m.own ? "own" : "follows", m.ownProgramKey)),
  }));
  const free = [
    ...library.ownOnly.flatMap((r) => row(r.riderId, null, "own", r.programKey)),
    ...library.noProgram.flatMap((id) => row(id, null, hasFixedChoice(id) ? "fixed" : "assistant", null)),
  ];
  if (free.length > 0) sections.push({ groupId: null, rows: free });
  return sections;
}

export function sortGroupsRows(
  rows: readonly GroupsTableRow[],
  sort: GroupsSortKey,
  dir: SortDir,
  text: { type: (row: GroupsTableRow) => string; program: (row: GroupsTableRow) => string },
  lang: string,
): GroupsTableRow[] {
  const collator = new Intl.Collator(lang, { numeric: true, sensitivity: "base" });
  const byName = (a: GroupsTableRow, b: GroupsTableRow) =>
    collator.compare(a.lastname, b.lastname) || collator.compare(a.firstname, b.firstname);
  const factor = dir === "asc" ? 1 : -1;
  if (sort === "name") return [...rows].sort((a, b) => factor * byName(a, b));
  const value = text[sort];
  // Ens værdier står altid efter navn, uanset retning.
  return [...rows].sort((a, b) => factor * collator.compare(value(a), value(b)) || byName(a, b));
}
