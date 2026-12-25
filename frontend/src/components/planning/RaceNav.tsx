// #7535/#8419 · Loebets hoved paa telefonen: pile til forrige og naeste loeb, navnet i fuld laengde og pladsen i
// listen ("2 / 7"). Staar oeverst i mobil-arket og oeverst paa siden i visningen Loeb. Et vandret stryg goer det
// samme som pilene; i arket lukker et stryg nedad.
import { useRef, type ReactNode, type TouchEvent } from "react";
import { Link, useLocation } from "react-router";
import { useTranslation } from "react-i18next";
import { Button, ChevronLeftIcon, ChevronRightIcon } from "./primitives.ts";
import { planningLinkState } from "../../lib/planningBackLink.ts";

const SWIPE = 60; // pixels: et bevidst stryg, ikke et tryk der rykker sig lidt

export default function RaceNav({
  title,
  raceId,
  position,
  onPrev,
  onNext,
  onSwipeDown,
  handle,
  end,
  inSheet = false,
  className = "",
}: {
  title: string;
  /** Navnet linker til loebssiden (#9504); siden spoerger selv foerst ved ugemte aendringer. */
  raceId: string;
  /** "3 / 9": loebets plads i listen. */
  position: string | null;
  onPrev: (() => void) | null;
  onNext: (() => void) | null;
  onSwipeDown?: () => void;
  handle?: ReactNode;
  end?: ReactNode;
  /** I BottomSheet (#8737) ejer panelet hovedet og strygene, saa et stryg aldrig skifter loeb to gange. */
  inSheet?: boolean;
  className?: string;
}) {
  const { t } = useTranslation("planning");
  const { search } = useLocation();
  const touch = useRef<{ x: number; y: number } | null>(null);
  const onTouchStart = (e: TouchEvent) => {
    const p = e.touches[0];
    touch.current = p ? { x: p.clientX, y: p.clientY } : null;
  };
  const onTouchEnd = (e: TouchEvent) => {
    const start = touch.current;
    touch.current = null;
    const p = e.changedTouches[0];
    if (!start || !p) return;
    const dx = p.clientX - start.x;
    const dy = p.clientY - start.y;
    if (dy > SWIPE && Math.abs(dy) > Math.abs(dx)) onSwipeDown?.();
    else if (Math.abs(dx) > SWIPE && Math.abs(dx) > Math.abs(dy)) {
      if (dx < 0) onNext?.();
      else onPrev?.();
    }
  };

  const row = (
    <div className="flex items-center gap-1">
      <Button
        variant="ghost"
        size="sm"
        onClick={() => onPrev?.()}
        disabled={!onPrev}
        aria-label={t("sheet.prev")}
        iconLeft={<ChevronLeftIcon size={16} aria-hidden="true" />}
      />
      <div className="min-w-0 flex-1 text-center">
        <h2 className="break-words text-[15px] font-semibold leading-snug text-cz-1" data-testid="planning-sheet-title">
          <Link to={`/races/${raceId}`} state={planningLinkState(search, raceId)} className="-mb-2 inline-flex min-h-11 items-center justify-center px-2 underline decoration-cz-border-strong underline-offset-4 hover:decoration-current">{title}</Link>
        </h2>
        {position && <p className="font-data text-2xs tabular-nums text-cz-3">{position}</p>}
      </div>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => onNext?.()}
        disabled={!onNext}
        aria-label={t("sheet.next")}
        iconLeft={<ChevronRightIcon size={16} aria-hidden="true" />}
      />
      {end}
    </div>
  );
  if (inSheet) return row;
  return (
    <header className={className} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd} data-testid="planning-race-nav">
      {handle}
      {row}
    </header>
  );
}
