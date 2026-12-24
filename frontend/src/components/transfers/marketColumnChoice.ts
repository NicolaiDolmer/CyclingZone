// #9329 · Markedets kolonner følger den eksisterende tabel, også ved første besøg.
import { ABILITY_KEYS } from "../../lib/abilities.js";
import { legacyVisibleList } from "../../lib/tableColumnChoice.ts";
import type { StandardColumn } from "../ui/dataTable/StandardDataTable.tsx";

export const legacyMarketHidden = legacyVisibleList("cz-market-visible-stats", ABILITY_KEYS);
export const MARKET_COLUMN_GROUPS = ["rider", "level", "economy", "abilities"] as const;

const abilities = new Set<string>(ABILITY_KEYS);
const leading = { select: "rank", nation: "nation", name: "name" } as const;

// Ejer 24/12: Sælger og Til salg er slået fra fra start, og Bedste rolle nu står i stedet. Et
// valg, spilleren har gemt før, viser det samme som hidtil (`wasHidden`).
const CHANGED_STANDARD: Record<string, { defaultHidden: boolean; wasHidden: boolean }> = {
  seller: { defaultHidden: true, wasHidden: false },
  listed: { defaultHidden: true, wasHidden: false },
  bestRole: { defaultHidden: false, wasHidden: true },
};

type MarketColumn = {
  key: string;
  header?: StandardColumn["header"];
  mobileLabel?: string;
  mobileOnly?: boolean;
  stickyEnd?: boolean;
};

// Kun de faste kolonner har slots. De øvrige beholder markedets rækkefølge
// i stedet for at flytte fx Rating foran Sælger og Alder.
export function standardMarketColumns(columns: readonly MarketColumn[]): StandardColumn[] {
  return columns.filter((column) => !column.mobileOnly).map((column) => {
    const { key } = column;
    const slot = leading[key as keyof typeof leading];
    const group = abilities.has(key) ? "abilities"
      : ["seller", "age", "listed"].includes(key) ? "rider"
      : ["rating", "bestRole", "potential"].includes(key) ? "level" : "economy";
    return {
      ...column,
      ...CHANGED_STANDARD[key],
      slot,
      locked: Boolean(slot || column.stickyEnd),
      group: slot || column.stickyEnd ? undefined : group,
      sheetLabel: column.mobileLabel ?? String(column.header),
      tight: abilities.has(key) ? "matrix" : true,
    };
  });
}
