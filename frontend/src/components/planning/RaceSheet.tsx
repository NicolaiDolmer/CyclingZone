// #7535 runde 3 · Mobil-arket (spec "Mobile"): paa en smal skaerm er loebslisten foerste skaerm, og et
// tryk paa et loeb aabner loebet som et bundark, der daekker ca. 90 % af skaermen. Arkets hoved har
// pile til forrige og naeste loeb; et vandret stryg paa hovedet goer det samme, og et stryg nedad
// lukker arket. Loebets navn staar i fuld laengde i hovedet (det brydes, det afkortes aldrig).
//
// Arket er en dialog (fokus fanges, Escape lukker) i appens egen modal-hoejde; useModalA11y ejer
// rullelaasen paa siden bagved (én laas, saa siden altid kan rulle igen efter lukning).
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button, XIcon, useModalA11y, Portal } from "./primitives.ts";
import RaceNav from "./RaceNav.tsx";
import { BottomSheet } from "../ui/overlay/Sheet.tsx";
import { usePhoneNavAtOpen } from "../../lib/usePhoneNavAtOpen.ts";

interface RaceSheetProps {
  title: string;
  /** Navnet linker til loebssiden (#9504); siden spoerger selv foerst ved ugemte aendringer. */
  raceId: string;
  /** "3 / 9": loebets plads i listen. */
  position: string | null;
  onPrev: (() => void) | null;
  onNext: (() => void) | null;
  onClose: () => void;
  children: ReactNode;
}

/** #8737: følger fingeren bag phone_nav_9465; slukket er arket som før. */
export default function RaceSheet(props: RaceSheetProps) {
  return usePhoneNavAtOpen() ? <RaceSheetFollowingFinger {...props} /> : <RaceSheetFixed {...props} />;
}

function RaceSheetFixed({
  title,
  raceId,
  position,
  onPrev,
  onNext,
  onClose,
  children,
}: RaceSheetProps) {
  const { t } = useTranslation("planning");
  const dialogRef = useModalA11y(onClose, true);

  return (
    <Portal>
      <div className="fixed inset-0 z-modal" data-testid="planning-race-sheet">
        <button type="button" aria-label={t("sheet.close")} className="absolute inset-0 h-full w-full bg-black/40" onClick={onClose} />
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-label={title}
          className="absolute inset-x-0 bottom-0 flex h-[90dvh] flex-col rounded-t-cz border-t border-cz-border bg-cz-body pb-[env(safe-area-inset-bottom)]"
        >
          <RaceNav
            title={title}
            raceId={raceId}
            position={position}
            onPrev={onPrev}
            onNext={onNext}
            onSwipeDown={onClose}
            className="shrink-0 border-b border-cz-border bg-cz-card px-2 pb-2 pt-1.5"
            handle={<div aria-hidden="true" className="mx-auto mb-1.5 h-1 w-10 rounded-full bg-cz-3/40" />}
            end={<Button variant="ghost" size="sm" onClick={closeFrom(onClose)} aria-label={t("sheet.close")} iconLeft={<XIcon size={16} aria-hidden="true" />} />}
          />
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">{children}</div>
        </div>
      </div>
    </Portal>
  );
}

/** Safari giver ikke en knap fokus ved tryk, og så kan spørgsmålet om ugemte ændringer ikke sende tastaturet tilbage hertil. */
const closeFrom = (onClose: () => void) => (event: { currentTarget: HTMLElement }) => {
  event.currentTarget.focus({ preventScroll: true });
  onClose();
};

// Træk, fokus, Escape og rullelås ejes af den fælles del. `onClose` er en anmodning: siden spørger først
// ved ugemte ændringer, og arket glider op igen imens.
function RaceSheetFollowingFinger({ title, raceId, position, onPrev, onNext, onClose, children }: RaceSheetProps) {
  const { t } = useTranslation("planning");
  return (
    <BottomSheet
      label={title}
      size="tall"
      onClose={onClose}
      onPrev={onPrev}
      onNext={onNext}
      testId="planning-race-sheet"
      header={(
        <RaceNav
          inSheet
          title={title}
          raceId={raceId}
          position={position}
          onPrev={onPrev}
          onNext={onNext}
          end={<Button variant="ghost" size="sm" onClick={closeFrom(onClose)} aria-label={t("sheet.close")} iconLeft={<XIcon size={16} aria-hidden="true" />} />}
        />
      )}
    >
      {children}
    </BottomSheet>
  );
}
