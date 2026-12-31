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
const LINK = "inline-flex min-h-11 items-center text-sm font-medium text-cz-2 underline underline-offset-2 hover:text-cz-1";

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
  const barRef = useRef(/** @type {HTMLDivElement | null} */ (null));

  // Lukker et tryk telefonens menu, kommer banneret tilbage samme sted. Et dobbelttryk på et
  // menupunkt må ikke ramme et ja, så knapperne, der giver samtykke, svarer først efter et øjeblik. Første gang gælder det ikke.
  const shownBefore = useRef(false);
  const returnedAt = useRef(-Infinity);
  useEffect(() => {
    if (!visible) return;
    if (shownBefore.current) returnedAt.current = performance.now();
    shownBefore.current = true;
  }, [visible]);
  const deliberate = (answer) => () => {
    if (performance.now() - returnedAt.current > 400) answer();
  };
  useEffect(() => {
    const bar = barRef.current;
    if (!visible || !bar || typeof ResizeObserver === "undefined") return undefined;
    // Rulleluften holder feltet fri; luften i bunden giver plads at rulle på, også på en kort side.
    // Bundmenuen flytter banneret uden at ændre dets højde, så dens højde regnes med i CSS.
    const root = document.documentElement;
    const body = document.body.style;
    const addRoom = () => { body.paddingBottom = root.style.scrollPaddingBottom; };
    const observer = new ResizeObserver(() => {
      root.style.scrollPaddingBottom = `calc(${Math.ceil(bar.offsetHeight)}px + var(--cz-mobile-nav-offset, 0px))`;
      // Med mus ville luften give en kort side en rullebjælke, så alt rykker sidelæns. Dér venter den på fokus.
      const scrolls = root.scrollHeight > window.innerHeight;
      if (scrolls || body.paddingBottom || window.matchMedia("(pointer: coarse)").matches) addRoom();
    });
    const freeFocused = (event) => {
      const el = event.target;
      const box = el.getBoundingClientRect();
      const card = (bar.firstElementChild ?? bar).getBoundingClientRect();
      // Kun et helt skjult felt. Et halvt dækket kan klikkes, og ruller siden midt i et klik, går klikket tabt.
      const hidden = box.top >= card.top && box.top < card.bottom && box.right > card.left && box.left < card.right;
      if (bar.contains(el) || !hidden) return;
      addRoom();
      el.scrollIntoView({ block: "nearest" });
    };
    observer.observe(bar);
    observer.observe(document.body); // En side kan vokse, efter banneret er kommet frem.
    document.addEventListener("focusin", freeFocused);
    return () => {
      observer.disconnect();
      document.removeEventListener("focusin", freeFocused);
    };
  }, [visible]);
  // Luften bliver stående, mens telefonens menu dækker banneret, så siden bagved ikke hopper.
  useEffect(() => {
    if (!bannerOpen) return undefined;
    return () => {
      document.documentElement.style.scrollPaddingBottom = "";
      document.body.style.paddingBottom = "";
    };
  }, [bannerOpen]);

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
      <div className="mx-auto flex max-h-[calc(100dvh-var(--cz-mobile-nav-offset,0px)-2.25rem)] max-w-3xl flex-col overflow-y-auto rounded-cz border border-cz-border bg-cz-card px-4 pb-1 pt-3 sm:px-5 sm:py-4">
        <div className="flex shrink-0 items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="cookie-banner-title" className="text-base font-semibold text-cz-1 sm:text-lg">
              {t("consent.title")}
            </h2>
            <p className="mt-0.5 text-sm text-cz-2">{t("consent.intro")}</p>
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
          <ul className="-mx-1.5 mt-3 min-h-24 space-y-3 px-1.5 overflow-y-auto overscroll-contain border-t border-cz-border pt-3">
            {CATEGORIES.map(cat => {
              const value = cat.locked ? true : draft[cat.key];
              return (
                <li key={cat.key} className="flex items-start gap-3">
                  <label className="relative inline-flex items-center cursor-pointer mt-1 shrink-0">
                    <input
                      type="checkbox"
                      aria-label={t(`consent.categories.${cat.key}.label`)}
                      checked={value}
                      disabled={cat.locked}
                      onChange={() => !cat.locked && toggle(cat.key)}
                      className="sr-only peer"
                    />
                    <span
                      className={
                        // #6768: samme moenster som ui/Toggle (kontrol-tokens, >= 3:1).
                        "w-10 h-6 rounded-full border transition-colors peer-focus-visible:outline-solid peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-cz-accent-t " +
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

        {/* Egen linje: de andre valg må ikke flytte sig, når Tilpas åbner, ellers rammer et dobbeltklik "Accepter alle". */}
        {expanded && (
          <Button variant="secondary" className="mt-2.5 min-h-11 shrink-0 sm:self-start" onClick={deliberate(() => saveConsent(draft))}>
            {t("consent.save")}
          </Button>
        )}

        {/* Ja og nej er to ens knapper ved siden af hinanden, uden guld (#9824). */}
        <div className={`${expanded ? "mt-2" : "mt-2.5"} shrink-0 sm:flex sm:flex-wrap sm:items-center sm:gap-x-4`}>
        <div className="grid grid-cols-2 gap-2">
          <Button variant="secondary" className="min-h-11 px-2! sm:min-w-44" onClick={rejectAll}>{t("consent.rejectAll")}</Button>
          <Button variant="secondary" className="min-h-11 px-2! sm:min-w-44" onClick={deliberate(acceptAll)}>{t("consent.acceptAll")}</Button>
        </div>
        <div className="flex flex-wrap items-center gap-x-5 sm:gap-x-4">
          {/* Linket bliver stående, så fokus ikke tabes, og et dobbelttryk ikke rammer linket ved siden af. */}
          <button type="button" className={LINK} aria-expanded={expanded} onClick={() => setExpanded((open) => !open)}>{t("consent.customize")}</button>
          <Link to={privacyPath} className={LINK}>{t("consent.privacyLink")}</Link>
        </div>
        </div>
      </div>
    </div>
    </Portal>
  );
}
