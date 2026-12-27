import type { StandardColumn } from "../components/ui/dataTable/StandardDataTable.tsx";
import type { StandardTableEngine } from "../components/ui/dataTable/EngineDataTable.tsx";
import { orderMobileColumns, readMobileColumnKeys, type MobileColumnLike } from "../components/ui/mobileTableColumns.ts";

export const AUCTION_LEGACY_VISIBLE_STATS_KEY = "cz-auctions-visible-stats-v3";

// Telefonen beholder hele DataTable, også dens filterlinje og lokale kolonnevalg.
// Begge motorer skal være slået fra, da EngineDataTable ellers kan vælge TanStack.
export function auctionTableEngine(engine: StandardTableEngine, isMobile: boolean): StandardTableEngine {
  return isMobile ? { ...engine, on: false, standard: false } : engine;
}

export const AUCTION_GROUPS = ["rider", "auction", "level", "economy", "abilities"] as const;
export const AUCTION_PHONE_DEFAULTS = ["age", "rating", "highestBid"];
// Exact pre-switch phone signature. The device stores the two swaps in tap
// order, while DataTable displays them in column order with age pinned.
export const LEGACY_AUCTION_PHONE: MobileColumnLike[] = [
  { key: "nation", mobileLead: true }, { key: "name", sticky: true },
  { key: "age", mobilePinned: true }, { key: "ratingPotential" },
  { key: "value" }, { key: "salary" }, { key: "bidTime" }, { key: "seller" },
  { key: "action", mobilePinned: true },
];

export function auctionPhoneOrder(selected = readMobileColumnKeys(LEGACY_AUCTION_PHONE, ["ratingPotential", "bidTime"], 2)) {
  return orderMobileColumns(LEGACY_AUCTION_PHONE, selected)
    .filter(c => c.key !== "action")
    .map(({ key }) => key === "ratingPotential" ? "rating" : key === "bidTime" ? "highestBid" : key);
}
// Ejer 26/12: alle evner vises fra start, som i dag. Før var det kun disse tre, så et valg, en
// spiller gemte dengang, læses stadig sådan (`wasHidden`).
const firstAbilities = new Set(["climbing", "tempo", "punch"]);

const columns = {
  nation: { slot: "nation", group: "rider", sortKey: "nationality_code" },
  name: { slot: "name", group: "rider" },
  watch: { slot: "watch", group: "rider", phoneColumn: false },
  // Ejer 23/12: alderen ses først, og mærkerne (FLASH, U25) lige efter potentialet, også i et smalt vindue.
  age: { slot: "age", place: "watch", group: "rider" },
  status: { place: "type", group: "rider" },
  // Equal slots keep the price and its status adjacent in the default order.
  highestBid: { slot: "status", group: "auction" },
  bidStatus: { slot: "status", group: "auction", phoneColumn: false },
  timeLeft: { group: "auction", phoneColumn: false },
  seller: { group: "auction" },
  bid: { group: "auction", locked: true },
  rating: { slot: "rating", group: "level" },
  best_role: { slot: "best_role", group: "level", phoneColumn: false },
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
      slot: "abilities", group: "abilities", phoneHeader: col.mobileLabel, wasHidden: !firstAbilities.has(col.key),
    }),
  }));
}
