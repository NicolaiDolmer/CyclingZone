// #9073 punkt 2 · Dialog og Sheet på React Aria (ejer 17/12: React Aria er
// det ene fundament for vinduer). React Aria giver modal semantik, fokus-fælde,
// inaktiv baggrund, Escape, fokus tilbage til knappen og scroll-lås på siden
// bagved. Tilbage-knap og tilbage-gestus lukker via et historikpunkt. Laget og panelet har `overscroll-behavior: contain` (TASTE §3a).
//
// - Dialog: midterstillet vindue på alle skærme.
// - Sheet: bundark på telefon (fuld bredde, højst 85 % højde, sikkert område),
//   midterstillet vindue fra 640 px (TASTE P18, MOBILE_TASTE "Bundark").
//
// Begge styres enten af en knap (`trigger`) eller af `isOpen`/`onOpenChange`.
// Titlen er dialogens navn (aria-labelledby via React Arias Heading). Kroppen
// ruller internt. `footer` holder knapperne; overlayets knapper er sekundære,
// undtagen bundarkets ene guld-knap (TASTE §5a).

import { useCallback, useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Button as AriaButton,
  Dialog as AriaDialog,
  DialogTrigger,
  Heading,
  Modal,
  ModalOverlay,
} from "react-aria-components";
import { XIcon } from "../icons/index.jsx";
import {
  closeButtonClass,
  dialogPanelClass,
  modalOverlayClass,
  sheetPanelClass,
  type DialogSize,
} from "./overlayStyles.ts";

export interface DialogProps {
  /** Synlig titel; bliver dialogens navn. */
  title: ReactNode;
  /** Én sætning under titlen (valgfri). */
  description?: ReactNode;
  children: ReactNode | ((opts: { close: () => void }) => ReactNode);
  footer?: ReactNode | ((opts: { close: () => void }) => ReactNode);
  /** Knappen, der åbner dialogen (React Aria <Button>). Udelad ved styret brug. */
  trigger?: ReactElement;
  isOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  defaultOpen?: boolean;
  size?: DialogSize;
  /** Tryk på laget lukker (standard). Sæt false i bekræftelser med penge eller ryttere. */
  isDismissable?: boolean;
  /** "alertdialog" til bekræftelser, der kræver et svar. */
  role?: "dialog" | "alertdialog";
}

/**
 * Kroppen kan nås med tastaturet, når den ruller (TASTE: rulleområdet er en
 * navngiven region med tabindex 0; axe `scrollable-region-focusable`). Ruller
 * den ikke, er der intet ekstra tab-stop.
 */
function useScrollableBody() {
  const [scrollable, setScrollable] = useState(false);
  const ref = useCallback((el: HTMLDivElement | null) => {
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => setScrollable(el.scrollHeight > el.clientHeight + 1);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    for (const child of Array.from(el.children)) ro.observe(child);
    return () => ro.disconnect();
  }, []);
  return { ref, scrollable };
}

const HISTORY_KEY = "czOverlay";
let nextToken = 0;
/** Et tilbage-skridt, vi selv har sat i gang; nye vinduer venter på det. */
let pendingBack: Promise<void> | null = null;

function topToken(): unknown {
  return (window.history.state as Record<string, unknown> | null)?.[HISTORY_KEY];
}

/** Fjern vores historikpunkt, hvis det stadig ligger øverst (et link kan have navigeret videre). */
function removeEntry(token: string) {
  if (topToken() !== token) return;
  pendingBack = new Promise<void>((resolve) => {
    const done = () => {
      window.removeEventListener("popstate", done);
      clearTimeout(timer);
      pendingBack = null;
      resolve();
    };
    const timer = setTimeout(done, 500);
    window.addEventListener("popstate", done);
    window.history.back();
  });
}

/**
 * Tilbage-knap og tilbage-gestus (Android) lukker vinduet i stedet for at
 * forlade siden. Ved åbning lægges et historikpunkt med samme adresse og et
 * mærke; tilbage fjerner punktet, og vinduet lukker. Lukker spilleren på anden
 * vis (knap, Escape, tryk på laget), fjernes punktet igen, så historikken er som
 * før. Åbnes et vindue, mens et punkt er ved at blive fjernet, venter det, så de
 * to ikke krydser hinanden. Virker i alle browsere, også uden CloseWatcher
 * (Firefox, Samsung Internet). Router-tilstanden i history.state bevares, så
 * React Router ser samme side.
 */
function CloseOnHistoryBack({ close }: { close: () => void }) {
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  }, [close]);
  useEffect(() => {
    const token = `overlay-${++nextToken}`;
    let cancelled = false;
    let pushed = false;
    let closedByBack = false;
    const onPop = (event: PopStateEvent) => {
      const state = event.state as Record<string, unknown> | null;
      if (state?.[HISTORY_KEY] === token) return;
      closedByBack = true;
      closeRef.current();
    };
    const push = () => {
      if (cancelled) return;
      const base = (window.history.state ?? {}) as Record<string, unknown>;
      window.history.pushState({ ...base, [HISTORY_KEY]: token }, "", window.location.href);
      window.addEventListener("popstate", onPop);
      pushed = true;
    };
    if (pendingBack) void pendingBack.then(push);
    else push();
    return () => {
      cancelled = true;
      if (!pushed) return;
      window.removeEventListener("popstate", onPop);
      if (!closedByBack) removeEntry(token);
    };
  }, []);
  return null;
}

function Surface({
  sheet,
  title,
  description,
  children,
  footer,
  size,
  isDismissable = true,
  role = "dialog",
  isOpen,
  onOpenChange,
  defaultOpen,
}: DialogProps & { sheet: boolean }) {
  const { t } = useTranslation("common");
  const body = useScrollableBody();
  const controlled = isOpen !== undefined ? { isOpen, onOpenChange } : defaultOpen ? { defaultOpen, onOpenChange } : {};
  return (
    <ModalOverlay {...controlled} isDismissable={isDismissable} className={modalOverlayClass({ sheet })}>
      <Modal className={sheet ? sheetPanelClass({ size }) : dialogPanelClass({ size })}>
        <AriaDialog role={role} className="flex min-h-0 flex-1 flex-col outline-none">
          {({ close }) => (
            <>
              <CloseOnHistoryBack close={close} />
              {sheet && <div aria-hidden="true" className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-cz-pill bg-cz-3/40 sm:hidden" />}
              <div className="flex shrink-0 items-start gap-3 border-b border-cz-border px-5 py-4">
                <div className="min-w-0 flex-1">
                  <Heading slot="title" className="text-base font-semibold text-cz-1">{title}</Heading>
                  {description && <p className="mt-1 text-sm text-cz-2">{description}</p>}
                </div>
                <AriaButton onPress={close} aria-label={t("actions.close")} className={closeButtonClass()}>
                  <XIcon size={18} aria-hidden="true" />
                </AriaButton>
              </div>
              <div
                ref={body.ref}
                tabIndex={body.scrollable ? 0 : undefined}
                role={body.scrollable ? "region" : undefined}
                aria-label={body.scrollable ? t("a11y.scrollableContent") : undefined}
                className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4 text-sm text-cz-1"
              >
                {typeof children === "function" ? children({ close }) : children}
              </div>
              {footer && (
                <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-cz-border px-5 py-3">
                  {typeof footer === "function" ? footer({ close }) : footer}
                </div>
              )}
            </>
          )}
        </AriaDialog>
      </Modal>
    </ModalOverlay>
  );
}

function withTrigger(props: DialogProps, sheet: boolean) {
  if (!props.trigger) return <Surface {...props} sheet={sheet} />;
  const { trigger, isOpen, onOpenChange, defaultOpen, ...rest } = props;
  return (
    <DialogTrigger isOpen={isOpen} onOpenChange={onOpenChange} defaultOpen={defaultOpen}>
      {trigger}
      <Surface {...rest} sheet={sheet} />
    </DialogTrigger>
  );
}

/** Midterstillet vindue. */
export function Dialog(props: DialogProps) {
  return withTrigger(props, false);
}

/** Bundark på telefon, vindue på computer. */
export function Sheet(props: DialogProps) {
  return withTrigger(props, true);
}
