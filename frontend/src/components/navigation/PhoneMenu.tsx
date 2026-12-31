// #9465 · Henter telefonens menu og holder en fejl i menuen inde i menuen. Uden
// denne grænse gik en fejlet hentning til SentryBoundary, og hele siden blev til
// fejlskærmen. Bundmenuen og siden kan stadig bruges, og "Prøv igen" henter på ny.

import { Suspense, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { useTranslation } from "react-i18next";
import Button from "../ui/Button.jsx";
import ErrorState from "../ui/ErrorState.jsx";
import { LocalBoundary } from "../../lib/sentry.jsx";
import { lazyWithRetry } from "../../lib/lazyWithRetry.js";
import { useBottomSlot } from "../../lib/bottomSlot.ts";
import { MOBILE_NAV_OFFSET_VAR } from "../../lib/mobileNavOffset.ts";
import { useCloseOnDesktop } from "./closeOnDesktop.ts";
import type { PhoneMenuSheetProps } from "./PhoneMenuSheet.tsx";

const loadSheet = () => lazyWithRetry(() => import("./PhoneMenuSheet.tsx"));
// React.lazy husker en fejl for altid, så efter en fejl skal der en ny til.
let currentSheet = loadSheet();

/** Henter menuen på forhånd, så første tryk åbner den uden ventetid. */
export const preloadPhoneMenu = () => currentSheet.preload();

function PhoneMenuError({ onRetry, onClose }: { onRetry: () => void; onClose: () => void }) {
  const { t } = useTranslation(["errors", "common"]);
  const { key } = useLocation();
  const openedAt = useRef(key);
  // Beskeden står, hvor bjælkerne står, så de viger for den som for menuen selv.
  useBottomSlot("menu", true);
  useCloseOnDesktop(onClose);
  // Et tryk i bundmenuen går videre; beskeden bliver ikke hængende på næste side.
  useEffect(() => { if (key !== openedAt.current) onClose(); }, [key, onClose]);
  return (
    <div className="fixed inset-x-3 z-overlay md:hidden" style={{ bottom: `calc(var(${MOBILE_NAV_OFFSET_VAR}, 0px) + 0.75rem)` }}>
      <ErrorState
        title={t("errors:dataState.title")}
        description={t("errors:dataState.network")}
        action={
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button variant="secondary" className="min-h-11" onClick={onRetry}>{t("errors:dataState.retry")}</Button>
            <Button variant="ghost" className="min-h-11" onClick={onClose}>{t("common:actions.close")}</Button>
          </div>
        }
      />
    </div>
  );
}

export default function PhoneMenu(props: PhoneMenuSheetProps) {
  const [Sheet, setSheet] = useState(() => currentSheet);
  return (
    <LocalBoundary
      scope="phone-menu"
      onError={() => { currentSheet = loadSheet(); }}
      onReset={() => setSheet(() => currentSheet)}
      fallback={({ resetError }: { resetError: () => void }) => <PhoneMenuError onRetry={resetError} onClose={props.onClose} />}
    >
      <Suspense fallback={null}>
        <Sheet {...props} />
      </Suspense>
    </LocalBoundary>
  );
}
