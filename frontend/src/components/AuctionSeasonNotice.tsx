import { useTranslation } from "react-i18next";
import type { AuctionSeasonChange, RetireeAuctionLimit } from "../lib/auctionSeasonChange.ts";
import { gameDayAndTime } from "../lib/auctionSeasonChange.ts";

const BOX = "w-full rounded-cz border border-cz-border bg-cz-subtle px-3 py-2 text-xs leading-snug text-cz-2";

/** #8875: why nobody can bid while the season changes. Stands where the bid field was. */
export function AuctionPauseNotice({ change, className = "" }: { change: AuctionSeasonChange; className?: string }) {
  const { t } = useTranslation("auctions");
  return (
    <p role="status" data-testid="auction-pause" className={`${BOX} ${className}`}>
      {change.season ? t("seasonChange.paused", { season: change.season }) : t("seasonChange.pausedNoSeason")}
    </p>
  );
}

/** #8875: a rider who retires at the season change must be sold before it, or not at all. */
export function RetireeAuctionNotice({ limit, className = "" }: { limit: RetireeAuctionLimit; className?: string }) {
  const { t, i18n } = useTranslation("auctions");
  return (
    <p data-testid="auction-retiree" className={`${BOX} ${className}`}>
      {limit.possible
        ? t("seasonChange.retireeBefore", gameDayAndTime(limit.mustEndBefore, i18n.language))
        : t("seasonChange.retireeTooLate")}
    </p>
  );
}
