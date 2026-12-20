import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { InfoIcon, XIcon } from "./ui/icons";
import { PREVIOUS_DATE_SETTLING_EVENT } from "../lib/previousDateSettling.ts";

// #9435 (ejer 18/12: "Én besked øverst"). Et gem mellem 24.00 og holdets lukning af
// gårsdagen afvises (409 previous_date_settling); apiFetch melder det, og denne stribe
// forklarer det øverst i <main>, uanset hvilken flade der gemte. Samme flade og placering
// som driftsbanneret i severity info (RaceControlBanner, RacePauseInfoBar): hairline, ingen
// skygge. Den går væk af sig selv efter et minut eller med krydset, og kommer igen ved næste
// afviste gem. Ingen tidsløfte i teksten: holdet kan gemme, når optællingen er færdig.
export const NOTICE_VISIBLE_MS = 60_000;

export default function PreviousDateSettlingNotice() {
  const { t } = useTranslation("banners");
  const [shownAt, setShownAt] = useState<number | null>(null);

  useEffect(() => {
    const show = () => setShownAt(Date.now());
    window.addEventListener(PREVIOUS_DATE_SETTLING_EVENT, show);
    return () => window.removeEventListener(PREVIOUS_DATE_SETTLING_EVENT, show);
  }, []);

  useEffect(() => {
    if (shownAt == null) return undefined;
    const timer = window.setTimeout(() => setShownAt(null), NOTICE_VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [shownAt]);

  if (shownAt == null) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-start gap-3 border-b border-cz-info/30 bg-cz-info-bg px-4 py-2.5 text-cz-info md:px-8"
    >
      <InfoIcon size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
      <p className="min-w-0 flex-1 text-sm leading-snug">{t("previousDateSettling.text")}</p>
      <button
        type="button"
        onClick={() => setShownAt(null)}
        aria-label={t("previousDateSettling.dismissAriaLabel")}
        className="shrink-0 opacity-70 transition-opacity hover:opacity-100"
      >
        <XIcon size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
