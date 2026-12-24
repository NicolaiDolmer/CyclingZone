// #9447: de første opslag på transferlisten, der ikke er spillerens egne.
import type { EmptyListRider } from "./EmptyRiderList.tsx";

const SHOWN = 6;

export interface ListedRider {
  id: string;
  asking_price: number | null;
  seller?: { id?: string | null } | null;
  rider?: (EmptyListRider & { birthdate?: string | null }) | null;
}

export function otherListings<T extends ListedRider>(listings: T[], myTeamId: string | null | undefined): T[] {
  return listings.filter((l) => l.rider && l.seller?.id !== myTeamId).slice(0, SHOWN);
}
