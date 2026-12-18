// #9329 · Auktioners kolonner i tabelstandarden (TASTE P25, TABLE_STANDARD §2).
//
// Ren model for kolonnearket: hvilke kolonner der findes, hvilken gruppe de står
// i, og hvilke der er låst. Siden (AuctionsPage.jsx) bygger selve cellerne; her
// står kun det, der kan testes uden en browser.
import type { SheetColumn } from "../components/ui/dataTable/tanstackTableModel.ts";

/** Det gamle valg på enheden: en liste over SYNLIGE evner (useStatsToggle). */
export const AUCTION_LEGACY_VISIBLE_STATS_KEY = "cz-auctions-visible-stats-v3";
/** Kontoens nøgle for de skjulte kolonner (lib/userUiPrefs.ts). */
export const AUCTION_HIDDEN_COLUMNS_PREF = "table_hidden_columns_auctions" as const;

/** Navnet og sidens rækkehandling kan ikke slås fra (P25 punkt 5). */
export const AUCTION_LOCKED_COLUMNS = ["name", "bid"] as const;

type GroupKey = "rider" | "auction" | "level" | "economy" | "abilities";
const FIXED: ReadonlyArray<{ key: string; group: GroupKey }> = [
  { key: "name", group: "rider" },
  { key: "age", group: "rider" },
  { key: "status", group: "rider" },
  { key: "highestBid", group: "auction" },
  { key: "timeLeft", group: "auction" },
  { key: "seller", group: "auction" },
  { key: "bid", group: "auction" },
  { key: "rating", group: "level" },
  { key: "potential", group: "level" },
  { key: "value", group: "economy" },
  { key: "salary", group: "economy" },
];

const isLocked = (key: string) => (AUCTION_LOCKED_COLUMNS as readonly string[]).includes(key);

/** De nøgler spilleren kan slå fra: alle computerens kolonner uden de låste. */
export function auctionChoiceKeys(abilityKeys: readonly string[]): string[] {
  return [...FIXED.map((c) => c.key).filter((key) => !isLocked(key)), ...abilityKeys];
}

export interface AuctionSheetLabels {
  name: string;
  age: string;
  status: string;
  highestBid: string;
  timeLeft: string;
  seller: string;
  bid: string;
  rating: string;
  potential: string;
  value: string;
  salary: string;
  ability: (key: string) => string;
}

/** Kolonnearkets rækker i grupper: Rytter, Auktion, Niveau, Økonomi, Evner. */
export function auctionSheetColumns(abilityKeys: readonly string[], labels: AuctionSheetLabels): SheetColumn[] {
  return [
    ...FIXED.map(({ key, group }) => ({
      key,
      label: labels[key as Exclude<keyof AuctionSheetLabels, "ability">],
      group,
      locked: isLocked(key),
    })),
    ...abilityKeys.map((key) => ({ key, label: labels.ability(key), group: "abilities", locked: false })),
  ];
}

/** De evner der vises, i evnernes faste orden. */
export function visibleAbilityKeys(abilityKeys: readonly string[], hidden: ReadonlySet<string>): string[] {
  return abilityKeys.filter((key) => !hidden.has(key));
}
