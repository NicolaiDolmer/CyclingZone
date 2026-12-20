import type { StandardColumn } from "../components/ui/dataTable/StandardDataTable.tsx";

export const AUCTION_LEGACY_VISIBLE_STATS_KEY = "cz-auctions-visible-stats-v3";
export const AUCTION_GROUPS = ["rider", "auction", "level", "economy", "abilities"] as const;

const columns = {
  nation: { slot: "nation", group: "rider", sortKey: "nationality_code" },
  name: { slot: "name", group: "rider" },
  watch: { slot: "watch", group: "rider", phoneColumn: false },
  age: { slot: "age", group: "rider" },
  status: { group: "rider" },
  // Equal slots keep the price and its status adjacent in the default order.
  highestBid: { slot: "status", group: "auction" },
  bidStatus: { slot: "status", group: "auction", phoneColumn: false },
  timeLeft: { group: "auction" },
  seller: { group: "auction" },
  bid: { group: "auction", locked: true },
  rating: { slot: "rating", group: "level" },
  potential: { slot: "potential", group: "level" },
  value: { slot: "value", group: "economy" },
  salary: { slot: "salary", group: "economy" },
} satisfies Record<string, Partial<StandardColumn>>;

/** The legacy table combines phone cells. The standard table chooses the form itself. */
export function standardAuctionColumns(source: StandardColumn[]): StandardColumn[] {
  return source.filter((col) => !col.mobileOnly).map((col) => ({
    ...col,
    sheetLabel: col.mobileLabel ?? col.header,
    ...(columns[col.key as keyof typeof columns] ?? { slot: "abilities", group: "abilities", phoneHeader: col.mobileLabel }),
  }));
}
