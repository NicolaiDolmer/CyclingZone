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

export default function RaceSheet({
  title,
  raceId,
  position,
  onPrev,
  onNext,
  onClose,
  children,
}: {
  title: string;
  /** Navnet linker til loebssiden (#9504); siden spoerger selv foerst ved ugemte aendringer. */
  raceId: string;
  /** "3 / 9": loebets plads i listen. */
  position: string | null;
  onPrev: (() => void) | null;
  onNext: (() => void) | null;
  onClose: () => void;
  children: ReactNode;
}) {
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
            end={<Button variant="ghost" size="sm" onClick={onClose} aria-label={t("sheet.close")} iconLeft={<XIcon size={16} aria-hidden="true" />} />}
          />
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">{children}</div>
        </div>
      </div>
    </Portal>
  );
}
