// #9447 (ejer 22/12, Fælles 5): under "Sendte tilbud" uden tilbud vises andre
// holds ryttere på transferlisten, så spilleren kan åbne en og byde med det samme.
// Alle tekster genbruges fra markedstabellen.
import { useTranslation } from "react-i18next";
import { formatNumber } from "../../lib/intl";
import { getRiderAge } from "../../lib/riderAge";
import EmptyRiderList, { type EmptyListRider } from "./EmptyRiderList.tsx";
import type { ListedRider } from "./otherListings.ts";

interface Props {
  listings: ListedRider[];
  seasonYear: number | null | undefined;
}

export default function ListedRiders({ listings, seasonYear }: Props) {
  const { t } = useTranslation("transfers");
  return (
    <EmptyRiderList
      label={t("modes.market")}
      riderHeader={t("marketRow.rider")}
      ageHeader={t("marketRow.age")}
      valueHeader={t("marketRow.price")}
      rows={listings.map((listing) => ({
        key: listing.id,
        rider: listing.rider as EmptyListRider,
        age: getRiderAge(listing.rider?.birthdate, seasonYear) ?? null,
        value: formatNumber(listing.asking_price ?? 0),
      }))}
    />
  );
}
