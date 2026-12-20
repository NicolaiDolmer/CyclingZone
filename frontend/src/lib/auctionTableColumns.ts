import type { StandardColumn } from "../components/ui/dataTable/StandardDataTable.tsx";

export const AUCTION_LEGACY_VISIBLE_STATS_KEY = "cz-auctions-visible-stats-v3";
export const AUCTION_GROUPS = ["rider", "auction", "level", "economy", "abilities"] as const;
export const AUCTION_PHONE_DEFAULTS = ["age", "rating", "highestBid"];
const defaultAbilities = new Set(["climbing", "tempo", "punch"]);

const columns = {
  nation: { slot: "nation", group: "rider", sortKey: "nationality_code" },
  name: { slot: "name", group: "rider" },
  watch: { slot: "watch", group: "rider", phoneColumn: false },
  age: { slot: "age", group: "rider" },
  status: { group: "rider" },
  // Equal slots keep the price and its status adjacent in the default order.
  highestBid: { slot: "status", group: "auction" },
  bidStatus: { slot: "status", group: "auction", phoneColumn: false },
  timeLeft: { group: "auction", phoneColumn: false },
  seller: { group: "auction" },
  bid: { group: "auction", locked: true },
  rating: { slot: "rating", group: "level" },
  potential: { slot: "potential", group: "level", phoneColumn: false },
  value: { slot: "value", group: "economy" },
  salary: { slot: "salary", group: "economy" },
} satisfies Record<string, Partial<StandardColumn>>;

/** In phone form rating includes potential and the bid includes the countdown. */
export function standardAuctionColumns(source: StandardColumn[]): StandardColumn[] {
  return source.filter((col) => !col.mobileOnly).map((col) => ({
    tight: true,
    ...col,
    sheetLabel: col.mobileLabel ?? col.header,
    ...(columns[col.key as keyof typeof columns] ?? {
      slot: "abilities", group: "abilities", phoneHeader: col.mobileLabel, defaultHidden: !defaultAbilities.has(col.key),
    }),
  }));
}
