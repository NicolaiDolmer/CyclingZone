// #2701/#3066: delt UI-mirror af backends bud-plads-gate (getAuctionBidRoomBlock
// i backend/lib/auctionRules.js). Udtrukket fra AuctionsPage så samme forklaring
// (og samme auctions:bidGate.*-tekst) vises uanset hvilket flow spilleren byder
// fra — AuctionsPage-tabellen/kortet OG rytterprofilens bud-panel (#3066: kun
// AuctionsPage havde denne spærre; profilen lod bud der er GARANTERET afvist
// af serveren sendes uden forklaring).
//
// #5568: akademi-delen nævner den ungdomstrup rytteren lander i (U23 eller
// junior) og DENS loft, i stedet for et fladt akademital. `squad`/`max` kommer
// fra computeBidRoom (auctionBidRoom.js); mangler de, bruges den generiske tekst.

const BOTH_FULL_KEY = { u23: "auctions:bidGate.bothFullU23", junior: "auctions:bidGate.bothFullJunior" };

/** @param {{ reason?: string, squad?: string | null, max?: number | null, t: (key: string, opts?: object) => string, twoLines?: boolean }} props */
export function BidRoomBlockNotice({ reason, squad = null, max = null, t, twoLines = false }) {
  const key = reason === "both_full"
    ? (BOTH_FULL_KEY[squad] ?? "auctions:bidGate.bothFull")
    : "auctions:bidGate.seniorFull";
  return (
    <div className={twoLines
      // #9329: i den fælles tabel brydes beskeden, så den ikke skubber andre kolonner ud.
      ? "text-cz-warning bg-cz-warning-bg rounded-cz max-w-48 px-1.5 py-0.5 text-2xs in-data-[table-text=small]:text-3xs leading-tight text-balance whitespace-normal"
      : "text-2xs text-cz-warning bg-cz-warning-bg rounded-cz px-2 py-1 leading-snug"}>
      {t(key, { max })}
    </div>
  );
}
