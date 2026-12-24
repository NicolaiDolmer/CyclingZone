import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { useConsent } from "../lib/consent.jsx";
import { useBottomSlot } from "../lib/bottomSlot.ts";
import Button from "./ui/Button.jsx";
import { XIcon } from "./ui/icons/index.jsx";
import Portal from "./ui/Portal.jsx";

// Kategorierne er datadrevne; labels/beskrivelser resolves via i18n (#1170 —
// banneret var 100 % hardcodet dansk og vises for alle nye brugere, også EN).
const CATEGORIES = [
  { key: "necessary", locked: true },
  { key: "analytics" },
  { key: "marketing" },
  { key: "email_marketing" },
];

// Samme udseende på de to links under knapperne; 44 px at ramme (P16).
const LINK = "inline-flex min-h-11 items-center text-xs font-medium text-cz-2 underline underline-offset-2 hover:text-cz-1";

export default function CookieBanner() {
  const { t, i18n } = useTranslation("banners");
  const { bannerOpen, closeBanner, consent, saveConsent, acceptAll, rejectAll, hasResponded } = useConsent();
  const [mounted, setMounted] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState(() => ({
    analytics: consent.analytics,
    marketing: consent.marketing,
    email_marketing: consent.email_marketing,
  }));

  useEffect(() => {
    if (!bannerOpen) return;
    setDraft({
      analytics: consent.analytics,
      marketing: consent.marketing,
      email_marketing: consent.email_marketing,
    });
    setExpanded(false);
  }, [bannerOpen, consent.analytics, consent.marketing, consent.email_marketing]);

  // Render intet før efter mount: den offentlige landing prerendres (SSR), hvor
  // localStorage-consent er ukendt — et banner i server-HTML ville give et
  // hydration-mismatch for tilbagevendende brugere (de har consent → intet banner).
  // Banneret er en fixed overlay, så det giver ingen CLS når det dukker op et tick
  // efter mount.
  useEffect(() => {
    setMounted(true);
  }, []);

  // #5440: samtykke ejer bundkanten i den delte bund-slot (højeste prioritet),
  // så release-banneret og NPS-baren viger mens banneret står. Kun telefonens åbne
  // menu slår det (#9465); valgene i `draft` overlever, for banneret er monteret.
  const slotGranted = useBottomSlot("consent", mounted && bannerOpen);

  // #9824: et felt med tastaturfokus må aldrig stå helt gemt bag banneret (WCAG 2.4.11).
  const visible = mounted && bannerOpen && slotGranted;
  const barRef = useRef(null);
  useEffect(() => {
    const bar = barRef.current;
    if (!visible || !bar || typeof ResizeObserver === "undefined") return undefined;
    // Rulleluften holder feltet fri; luften i bunden giver plads at rulle på, også på en kort side.
    const root = document.documentElement.style;
    const body = document.body.style;
    const before = [root.scrollPaddingBottom, body.paddingBottom];
    const observer = new ResizeObserver(() => {
      const room = `${Math.ceil(window.innerHeight - bar.getBoundingClientRect().top)}px`;
      root.scrollPaddingBottom = room;
      body.paddingBottom = room;
    });
    observer.observe(bar);
    return () => {
      observer.disconnect();
      [root.scrollPaddingBottom, body.paddingBottom] = before;
    };
  }, [visible]);

  if (!mounted || !bannerOpen || !slotGranted) return null;

  // Dual-page-mønster (jf. WaitlistConsentText): EN har sin egen privacy-side.
  const privacyPath = i18n.language?.startsWith("da") ? "/privatlivspolitik" : "/privacy-policy";

  function toggle(key) {
    setDraft(prev => ({ ...prev, [key]: !prev[key] }));
  }

  return (
    <Portal>
    <div
      ref={barRef}
      role="dialog"
      aria-modal="false"
      aria-labelledby="cookie-banner-title"
      className="fixed inset-x-0 bottom-(--cz-mobile-nav-offset,0px) z-toast px-3 pb-3 sm:px-6 sm:pb-6"
    >
      <div className="mx-auto max-w-3xl rounded-cz border border-cz-border bg-cz-card px-4 pb-1 pt-3 sm:px-5 sm:pt-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="cookie-banner-title" className="text-sm font-semibold text-cz-1 sm:text-base">
              {t("consent.title")}
            </h2>
            <p className="mt-0.5 text-xs text-cz-2 sm:text-sm">{t("consent.intro")}</p>
          </div>
          {hasResponded && (
            <button
              type="button"
              onClick={closeBanner}
              aria-label={t("consent.closeAriaLabel")}
              className="-me-3 -mt-2 inline-flex h-11 w-11 shrink-0 items-center justify-center text-cz-3 hover:text-cz-1"
            >
              <XIcon size={18} aria-hidden="true" />
            </button>
          )}
        </div>

        {expanded && (
          <ul className="mt-3 max-h-[calc(100dvh-20rem)] space-y-3 overflow-y-auto overscroll-contain border-t border-cz-border pt-3">
            {CATEGORIES.map(cat => {
              const value = cat.locked ? true : draft[cat.key];
              return (
                <li key={cat.key} className="flex items-start gap-3">
                  <label className="relative inline-flex items-center cursor-pointer mt-1 shrink-0">
                    <input
                      type="checkbox"
                      checked={value}
                      disabled={cat.locked}
                      onChange={() => !cat.locked && toggle(cat.key)}
                      className="sr-only peer"
                    />
                    <span
                      className={
                        // #6768: samme moenster som ui/Toggle (kontrol-tokens, >= 3:1).
                        "w-10 h-6 rounded-full border transition-colors " +
                        (cat.locked
                          ? "border-cz-border-strong bg-cz-accent opacity-60"
                          : value
                          ? "border-cz-border-strong bg-cz-accent"
                          : "border-cz-border-strong bg-cz-toggle-off")
                      }
                    />
                    <span
                      className={
                        "absolute left-0.5 top-0.5 w-5 h-5 rounded-full transition-transform " +
                        (value ? "translate-x-4 bg-cz-on-accent" : "bg-cz-toggle-thumb")
                      }
                    />
                  </label>
                  <div className="flex-1">
                    <div className="text-cz-1 text-sm font-semibold">
                      {t(`consent.categories.${cat.key}.label`)}
                      {cat.locked && <span className="ms-2 text-cz-3 text-xs font-normal">{t("consent.alwaysOn")}</span>}
                    </div>
                    <div className="text-cz-3 text-xs">{t(`consent.categories.${cat.key}.desc`)}</div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {/* Ja og nej er to ens knapper ved siden af hinanden, uden guld (#9824). */}
        <div className="mt-2.5 grid grid-cols-2 gap-2 sm:flex">
          {expanded && (
            <Button variant="secondary" className="col-span-2 min-h-11" onClick={() => saveConsent(draft)}>
              {t("consent.save")}
            </Button>
          )}
          <Button variant="secondary" className="min-h-11 px-2! sm:min-w-44" onClick={rejectAll}>{t("consent.rejectAll")}</Button>
          <Button variant="secondary" className="min-h-11 px-2! sm:min-w-44" onClick={acceptAll}>{t("consent.acceptAll")}</Button>
        </div>
        <div className="flex flex-wrap items-center gap-x-5">
          {!expanded && (
            <button type="button" className={LINK} onClick={() => setExpanded(true)}>{t("consent.customize")}</button>
          )}
          <Link to={privacyPath} className={LINK}>{t("consent.privacyLink")}</Link>
        </div>
      </div>
    </div>
    </Portal>
  );
}
