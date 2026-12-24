// #9447: "Tid tilbage" på den tomme ønskeliste. Samme ur som på Auktioner
// (TimeLeft i pages/AuctionsPage.jsx): tikker hvert sekund, rød under 1 time, gul
// under 2, og ringen de sidste 10 sekunder. tests/e2e/9447-empty-states.spec.ts
// sammenligner de to ure, så de ikke kan vise hver sit.
import { useEffect, useState, type ComponentType } from "react";
import { useTranslation } from "react-i18next";
import CountdownRingJsx from "../CountdownRing.jsx";

const CountdownRing = CountdownRingJsx as unknown as ComponentType<{ closesAt: string }>;

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const RING_MS = 10 * SECOND_MS;

export default function AuctionTimeLeft({ end }: { end: string }) {
  const { t, i18n } = useTranslation("auctions");
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), SECOND_MS);
    return () => clearInterval(tick);
  }, []);

  const msLeft = new Date(end).getTime() - now;
  if (msLeft <= 0) return <span className="text-xs text-cz-3">{t("timer.expired")}</span>;
  if (msLeft <= RING_MS) return <CountdownRing closesAt={end} />;
  const totalH = Math.floor(msLeft / HOUR_MS);
  const d = Math.floor(totalH / 24);
  const m = Math.floor((msLeft % HOUR_MS) / MINUTE_MS);
  const s = Math.floor((msLeft % MINUTE_MS) / SECOND_MS);
  const text = d > 0 ? t("timer.daysHours", { d, h: totalH % 24 })
    : totalH > 0 ? t("timer.hoursMinutes", { h: totalH, m })
    : m > 0 ? t("timer.minutesSeconds", { m, s })
    : t("timer.seconds", { s });
  const tone = msLeft < HOUR_MS ? "text-cz-danger" : msLeft < 2 * HOUR_MS ? "text-cz-warning" : "text-cz-2";
  const endsAt = new Date(end).toLocaleTimeString(i18n.language || "en", { hour: "2-digit", minute: "2-digit", timeZoneName: "short" });
  return <span className={`whitespace-nowrap font-data text-xs tabular-nums ${tone}`} title={endsAt}>{text}</span>;
}
