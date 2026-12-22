// #9447 (ejer 22/12, Fælles 5): den tomme ønskeliste viser de ryttere, der er på
// auktion lige nu. Spilleren følger med ét tryk på stjernen og bliver på siden.
// Er der ingen auktioner, eller fejler hentningen, vises `fallback` (den rolige
// linje), så siden aldrig påstår noget, den ikke ved.
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";
import { setFollowing, useSuggestedAuctions } from "../../data/watchlistSuggestionData.ts";
import { formatNumber } from "../../lib/intl";
import { getRiderAge } from "../../lib/riderAge";
import { reportActionFailure } from "../../lib/actionTelemetry.js";
import { useIsMobileViewport } from "../../hooks/useMediaQuery";
import WatchlistStarJsx from "../WatchlistStar";
import { Button, EmptyState, SkeletonLines } from "../ui";
import EmptyRiderList from "./EmptyRiderList.tsx";

const WatchlistStar = WatchlistStarJsx as unknown as ComponentType<{
  active: boolean;
  onToggle: () => void;
  className?: string;
}>;

const SHOWN_WIDE = 6;
const SHOWN_PHONE = 8;
const TICK_MS = 30_000;
const HOUR_MS = 3_600_000;

interface Props {
  userId: string;
  seasonYear: number | null | undefined;
  fallback: ReactNode;
  onShowWatchlist: () => void;
  onFollowedCount: (count: number) => void;
  onError: (title: string) => void;
}

export default function WatchlistSuggestions({
  userId,
  seasonYear,
  fallback,
  onShowWatchlist,
  onFollowedCount,
  onError,
}: Props) {
  const { t } = useTranslation(["watchlist", "auctions", "riders"]);
  const navigate = useNavigate();
  const isMobile = useIsMobileViewport();
  const result = useSuggestedAuctions(SHOWN_PHONE);
  const [followed, setFollowed] = useState<ReadonlySet<string>>(() => new Set());
  const [now, setNow] = useState(() => Date.now());
  // Skrivninger i gang: ét kald pr. rytter, og listen åbnes først, når de er færdige.
  const writing = useRef(new Set<string>());
  const [writingCount, setWritingCount] = useState(0);

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(tick);
  }, []);

  useEffect(() => { onFollowedCount(followed.size); }, [followed, onFollowedCount]);

  async function toggle(riderId: string) {
    if (writing.current.has(riderId)) return;
    writing.current.add(riderId);
    setWritingCount(writing.current.size);
    const on = !followed.has(riderId);
    const failure = await setFollowing(userId, riderId, on);
    writing.current.delete(riderId);
    setWritingCount(writing.current.size);
    if (failure) {
      onError(t("riders:watchlistToggleFailed"));
      reportActionFailure("rider_watchlist_toggle", {
        reason: failure,
        context: { riderId, op: on ? "insert" : "delete", surface: "watchlist_empty" },
      });
      return;
    }
    setFollowed((current) => {
      const next = new Set(current);
      if (on) next.add(riderId);
      else next.delete(riderId);
      return next;
    });
  }

  function timeLeft(end: string) {
    const msLeft = new Date(end).getTime() - now;
    if (msLeft <= 0) return <span className="text-xs text-cz-3">{t("auctions:timer.expired")}</span>;
    const totalH = Math.floor(msLeft / HOUR_MS);
    const d = Math.floor(totalH / 24);
    const m = Math.floor((msLeft % HOUR_MS) / 60_000);
    const text = d > 0 ? t("auctions:timer.daysHours", { d, h: totalH % 24 })
      : totalH > 0 ? t("auctions:timer.hoursMinutes", { h: totalH, m })
      : t("auctions:timer.minutesSeconds", { m, s: Math.floor((msLeft % 60_000) / 1000) });
    const tone = msLeft < HOUR_MS ? "text-cz-danger" : msLeft < 2 * HOUR_MS ? "text-cz-warning" : "text-cz-2";
    return <span className={`whitespace-nowrap font-data text-xs tabular-nums ${tone}`}>{text}</span>;
  }

  if (!result) return <SkeletonLines lines={6} />;
  // Udløbne auktioner falder ud af listen, mens siden står åben.
  const open = result.auctions.filter((auction) => new Date(auction.calculated_end).getTime() > now);
  const following = followed.size > 0;
  if (open.length === 0 && !following) return <>{fallback}</>;

  const shown = open.slice(0, isMobile ? SHOWN_PHONE : SHOWN_WIDE);
  const more = Math.max(0, result.total - (result.auctions.length - open.length) - shown.length);

  return (
    <EmptyState
      variant="line"
      className="overflow-hidden"
      title={following
        ? t("suggestions.following", { count: followed.size })
        : t(isMobile ? "suggestions.titleShort" : "suggestions.title")}
      description={t(isMobile ? "suggestions.bodyShort" : "suggestions.body")}
      action={
        <Button
          variant="secondary"
          size="sm"
          disabled={writingCount > 0}
          onClick={following ? onShowWatchlist : () => navigate("/riders")}
        >
          {following
            ? t("suggestions.showList")
            : t(isMobile ? "suggestions.searchAllShort" : "suggestions.searchAll")}
        </Button>
      }
    >
      <EmptyRiderList
        label={t("auctions:table.highestBid")}
        riderHeader={t("thRider")}
        ageHeader={t("thAge")}
        valueHeader={t("auctions:table.highestBid")}
        extraHeader={t("auctions:table.timeLeft")}
        actionHeader={{ wide: t("suggestions.follow"), phone: t("suggestions.follow") }}
        footer={more > 0 ? t("suggestions.more", { count: more }) : undefined}
        rows={shown.map((auction) => {
          const rider = auction.rider!;
          return {
            key: auction.id,
            rider,
            age: getRiderAge(rider.birthdate, seasonYear) ?? null,
            value: (
              <>
                {!auction.current_bidder_id && (
                  <span className="block text-3xs font-normal text-cz-3">{t("auctions:leader.none")}</span>
                )}
                {formatNumber(auction.current_price ?? 0)}
              </>
            ),
            extra: timeLeft(auction.calculated_end),
            action: (
              <WatchlistStar
                active={followed.has(rider.id)}
                onToggle={() => void toggle(rider.id)}
                className={`inline-flex items-center justify-center ${isMobile ? "h-11 w-11" : "-my-1 h-[26px] w-[26px]"}`}
              />
            ),
          };
        })}
      />
    </EmptyState>
  );
}
