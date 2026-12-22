// #7535 runde 3 · Mobil-arket (spec "Mobile"): paa en smal skaerm er loebslisten foerste skaerm, og et
// tryk paa et loeb aabner loebet som et bundark, der daekker ca. 90 % af skaermen. Arkets hoved har
// pile til forrige og naeste loeb; et vandret stryg paa hovedet goer det samme. Loebets navn staar i
// fuld laengde i hovedet (det brydes, det afkortes aldrig).
//
// Traek, fokus, Escape og rullelaas ejes af den faelles del (#8737 ui/overlay/Sheet.tsx). `onClose` er en
// anmodning: siden spoerger foerst ved ugemte aendringer, og arket glider op igen imens.
import type { ReactNode } from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { BottomSheet } from "../ui/overlay/Sheet.tsx";
import { Button, ChevronLeftIcon, ChevronRightIcon, XIcon } from "./primitives.ts";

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
              <Link to={`/races/${raceId}`} className="-mb-2 inline-flex min-h-11 items-center justify-center px-2 underline-offset-2 hover:underline">{title}</Link>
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
          <Button variant="ghost" size="sm" onClick={onClose} aria-label={t("sheet.close")} iconLeft={<XIcon size={16} aria-hidden="true" />} />
        </div>
      )}
    >
      {children}
    </BottomSheet>
  );
}
