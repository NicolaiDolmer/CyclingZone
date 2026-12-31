// #9329 · Mit holds kolonner på den fælles tabel (TABLE_STANDARD §8). Siden ejer cellerne;
// her står kun, HVAD hver kolonne er, så rækkefølgen, kolonnevælgeren og de faste
// kolonner følger standarden. Slukket kontakt bruger ikke denne fil.
import type { StandardColumn } from "../ui/dataTable/StandardDataTable.tsx";
import type { StandardSlot } from "../ui/dataTable/standardColumns.ts";

export interface SquadPageColumn {
  key: string;
  header?: StandardColumn["header"];
  mobileLabel?: string;
  [extra: string]: any;
}

// Omdømme og rækkehandlingen har ingen plads i standarden: Omdømme står efter Status, og
// handlingen står fast i højre kant.
const SLOTS: Record<string, StandardSlot | undefined> = {
  nation: "nation",
  name: "name",
  rating: "rating",
  best_role: "best_role",
  potential: "potential",
  prognosis: "potential", // #8523: Prognose står lige efter Potentiale
  type: "type",
  age: "age",
  value: "value",
  salary: "salary",
  contract: "contract",
  badges: "status",
  popularity: undefined,
  action: undefined,
};

/** Evner er genvejen til alle 15 evner på én skærm: flag, navn, Rating og de to roller bliver stående. */
export const SQUAD_ABILITIES_VIEW_HIDDEN: readonly string[] = [
  "potential", "prognosis", "age", "value", "salary", "contract", "badges", "popularity", "action",
];

/** Sidens kolonner (Overblik og evnerne) som den fælles tabels. En ukendt nøgle er en evne. */
export function standardSquadColumns(columns: readonly SquadPageColumn[], abilityName: (key: string) => string): StandardColumn[] {
  return columns.map((column) => {
    const { key } = column;
    if (!(key in SLOTS)) return { ...column, slot: "abilities", group: "abilities", sheetLabel: abilityName(key) };
    const action = key === "action";
    const slot = SLOTS[key];
    // Tæt luft som på markedet, så Kontrakt ses uden vandret rul ved 1440 px (ejer 17/12).
    // Omdømme står lige før evnerne og skal have 8 px til dem.
    const tight = key === "popularity" ? "beforeMatrix" as const : !action && slot !== "nation" && slot !== "name";
    return { ...column, slot, tight, sheetLabel: column.mobileLabel ?? String(column.header), stickyEnd: action, locked: action };
  });
}
