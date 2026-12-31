// #6912 + #7884 (KUN kontakterne, slukket): hvem har angrebet fra et valgt sted og er ikke hentet af feltet endnu?
//
// En gruppes navn er ikke nok. Gruppen kan faa et nyt navn efter toppen, andre kan komme med i den, og naar feltet
// henter angriberen, kan det beholde navnet. Derfor huskes rytteren. Foerste gang hans angreb ses, er det i gang. Sidder
// han i feltets gruppe, er det slut og begynder aldrig igen: der er ét forsoeg pr. etape (ejer 12/11). Er favoritterne
// koert fra hinanden, kan hans egen gruppe taelle som feltets. Derfor skal der vaere en med, som hverken selv angriber
// eller sad i dagens udbrud. Om han er foran lige nu, afgoer den, der spoerger, ud fra hullerne.
//
// REN: ingen IO, ingen tilfaeldighed, intet input aendres.

import type { RaceGroup } from "../types.ts";
import { compareIds } from "../../../compareIds.ts";
import { longAttacker7884 } from "./longAttack7884.ts";
import { groupOf } from "./lateCatch6912.ts";

/** Rytteren og hans angreb. Udeladt = han har ikke angrebet. */
export type LongAttacks6912 = Readonly<Record<string, "open" | "over">>;

/** Rytterne med et angreb i gang. */
export const openAttacks6912 = (attacks: LongAttacks6912 | undefined): string[] =>
  Object.keys(attacks ?? {}).filter((id) => attacks![id] === "open").sort(compareIds);

/**
 * Angrebene, som de staar nu. `entry` er grupperne, da stykket begyndte: var en kendt angriber i feltet dér, blev han
 * hentet, selv om han er koert fra det igen siden. `fieldOf` spoerges kun, naar der er et angreb. `breakRiders` har siddet i
 * dagens udbrud. Intet nyt = samme objekt.
 */
export function trackAttacks6912(known: LongAttacks6912 | undefined, groups: readonly RaceGroup[], entry: readonly RaceGroup[] | undefined, fieldOf: () => RaceGroup | null, breakRiders: ReadonlySet<string> = new Set()): LongAttacks6912 | undefined {
  const launched = [...(entry ?? []), ...groups].flatMap((g) => { const id = longAttacker7884(g.id); return id !== null && known?.[id] === undefined ? [id] : []; });
  const running = openAttacks6912(known);
  if (launched.length === 0 && running.length === 0) return known;
  const field = fieldOf();
  if (!field) return known;
  const fromField = (id: string) => !launched.includes(id) && !running.includes(id) && !breakRiders.has(id);
  const caughtIn = (list: readonly RaceGroup[], id: string) => {
    const own = list.find((g) => g.rider_ids.includes(id));
    return own !== undefined && own.id === groupOf(list, field.rider_ids)?.id && own.rider_ids.some(fromField);
  };
  const next: Record<string, "open" | "over"> = { ...known };
  for (const id of launched) next[id] = caughtIn(groups, id) ? "over" : "open";
  for (const id of running) if (caughtIn(groups, id) || (entry !== undefined && caughtIn(entry, id))) next[id] = "over";
  return launched.length === 0 && running.every((id) => next[id] === "open") ? known : next;
}
