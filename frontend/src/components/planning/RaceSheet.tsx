// #7535 runde 3 · Mobil-arket (spec "Mobile"): paa en smal skaerm er loebslisten foerste skaerm, og et
// tryk paa et loeb aabner loebet som et bundark, der daekker ca. 90 % af skaermen. Arkets hoved har
// pile til forrige og naeste loeb; et vandret stryg paa hovedet goer det samme. Loebets navn staar i
// fuld laengde i hovedet (det brydes, det afkortes aldrig).
//
// Traek, fokus, Escape og rullelaas ejes af den faelles del (#8737 ui/overlay/Sheet.tsx). `onClose` er en
// anmodning: siden spoerger foerst ved ugemte aendringer, og arket glider op igen imens.
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { BottomSheet } from "../ui/overlay/Sheet.tsx";
import { Button, XIcon } from "./primitives.ts";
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
          end={<Button variant="ghost" size="sm" onClick={onClose} aria-label={t("sheet.close")} iconLeft={<XIcon size={16} aria-hidden="true" />} />}
        />
      )}
    >
      {children}
    </BottomSheet>
  );
}
