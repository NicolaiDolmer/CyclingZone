// #8386 · Arket fra bunden på telefonen (ejer 17/11): holdets plan, "Chase the break?" og
// rytterens ark. Rytterens ark har pile til forrige/næste rytter (et vandret stryg på hovedet
// gør det samme), så arket aldrig skal lukkes for at nå den næste.
// Træk, fokus, Escape, højde og bundstreg ejes af den fælles del (#8737 ui/overlay/Sheet.tsx).
import type { ReactNode } from "react";
import { XIcon as XIconJs, ChevronLeftIcon as ChevronLeftIconJs, ChevronRightIcon as ChevronRightIconJs } from "../../ui/index.js";
import { BottomSheet } from "../../ui/overlay/Sheet.tsx";

type IconProps = { size?: number; className?: string; "aria-hidden"?: boolean | "true" };
const XIcon = XIconJs as unknown as (props: IconProps) => ReactNode;
const ChevronLeftIcon = ChevronLeftIconJs as unknown as (props: IconProps) => ReactNode;
const ChevronRightIcon = ChevronRightIconJs as unknown as (props: IconProps) => ReactNode;

const ICON_BUTTON = "inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-cz border border-cz-border bg-cz-card text-cz-1 hover:bg-cz-subtle disabled:cursor-not-allowed disabled:opacity-40";

export interface PhoneSheetProps {
  /** Dialogens tilgængelige navn. */
  label: string;
  /** Hovedets indhold (titel, "Rider 3 of 8"). */
  heading: ReactNode;
  onClose: () => void;
  closeLabel: string;
  /** Forrige/næste (rytterens ark); udelades for holdets ark. */
  nav?: { onPrev: (() => void) | null; onNext: (() => void) | null; prevLabel: string; nextLabel: string } | null;
  /** Fast linje i arkets bund (gem). */
  footer?: ReactNode;
  testId?: string;
  children: ReactNode;
}

export default function PhoneSheet({ label, heading, onClose, closeLabel, nav = null, footer = null, testId, children }: PhoneSheetProps) {
  return (
    <BottomSheet
      label={label}
      onClose={onClose}
      onPrev={nav?.onPrev}
      onNext={nav?.onNext}
      footer={footer}
      testId={testId}
      header={(
        <div className="flex items-center gap-2">
          {nav && (
            <button type="button" className={ICON_BUTTON} aria-label={nav.prevLabel} disabled={!nav.onPrev} onClick={() => nav.onPrev?.()}>
              <ChevronLeftIcon size={16} aria-hidden="true" />
            </button>
          )}
          <div className="min-w-0 flex-1 text-center">{heading}</div>
          {nav && (
            <button type="button" className={ICON_BUTTON} aria-label={nav.nextLabel} disabled={!nav.onNext} onClick={() => nav.onNext?.()}>
              <ChevronRightIcon size={16} aria-hidden="true" />
            </button>
          )}
          <button type="button" className={`${ICON_BUTTON} border-transparent bg-transparent`} aria-label={closeLabel} onClick={onClose}>
            <XIcon size={16} aria-hidden="true" />
          </button>
        </div>
      )}
    >
      {children}
    </BottomSheet>
  );
}
