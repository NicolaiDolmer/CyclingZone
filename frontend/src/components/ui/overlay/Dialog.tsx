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
// - WindowShell: samme vindue uden kittets udseende. ui/Modal.jsx bruger det
//   med sin egen flade (#8737).
//
// Titlen er dialogens navn (aria-labelledby via React Arias Heading). Kroppen
// ruller internt. `footer` holder knapperne; overlayets knapper er sekundære,
// undtagen bundarkets ene guld-knap (TASTE §5a).

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import {
  Button as AriaButton,
  Dialog as AriaDialog,
  DialogTrigger,
  Heading,
  Modal,
  ModalOverlay,
} from "react-aria-components";
import { focusFirstIn, registerDialogLayer } from "../../../hooks/useModalA11y.js";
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

interface CloseWatcherLike {
  onclose: ((event: Event) => void) | null;
  destroy(): void;
}
type CloseWatcherCtor = new () => CloseWatcherLike;

/** Åbne vinduer, nederst først. Kun det øverste har en CloseWatcher. */
const openStack: { close: () => void }[] = [];
let activeWatcher: CloseWatcherLike | null = null;

/**
 * Giv kun det øverste vindue en watcher. Stablede vinduer, der åbnes uden ny
 * brugeraktivering, kan ellers havne i samme CloseWatcher-gruppe, så ét Tilbage
 * lukker dem alle. Lukker det øverste, får vinduet under en ny watcher.
 */
function armTopWatcher() {
  activeWatcher?.destroy();
  activeWatcher = null;
  const top = openStack[openStack.length - 1];
  const Watcher = (window as unknown as { CloseWatcher?: CloseWatcherCtor }).CloseWatcher;
  if (!top || !Watcher) return;
  let watcher: CloseWatcherLike;
  try {
    watcher = new Watcher();
  } catch {
    return;
  }
  watcher.onclose = () => {
    if (activeWatcher === watcher) activeWatcher = null;
    watcher.destroy();
    top.close();
  };
  activeWatcher = watcher;
}

/**
 * Tilbage-gestus og tilbage-knap på telefonen lukker det øverste vindue via
 * browserens CloseWatcher, hvor browseren har den (blandt andet Chrome, Edge og
 * Samsung Internet). Historikken røres ikke, så Tilbage og Frem er de samme
 * efter åbn og luk. Browsere uden CloseWatcher går tilbage som i dag;
 * lukkeknappen, Escape og tryk på laget virker altid (modern-web-guidance:
 * tilbage-gestus er en progressiv forbedring).
 */
export function CloseOnPlatformBack({ close }: { close: () => void }) {
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  }, [close]);
  useEffect(() => {
    const entry = { close: () => closeRef.current() };
    openStack.push(entry);
    armTopWatcher();
    return () => {
      const i = openStack.indexOf(entry);
      if (i < 0) return;
      const wasTop = i === openStack.length - 1;
      openStack.splice(i, 1);
      if (wasTop) armTopWatcher();
    };
  }, []);
  return null;
}

/**
 * Et lag, der sagde nej til at lukke (ugemte ændringer), har brugt sin vagt. Uden en
 * ny ville næste tilbage forlade siden. Lagenes rækkefølge er uændret.
 */
export function rearmPlatformBack() {
  if (!activeWatcher) armTopWatcher();
}

/** Layout-fasen: mærket skal sidde der, før React Aria gør baggrunden inaktiv. */
export function KeepAboveWindowsUsable() {
  useLayoutEffect(() => keepAboveWindowsUsable(), []);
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
        <AriaDialog role={role} className="flex min-h-0 flex-1 flex-col outline-hidden">
          {({ close }) => (
            <>
              <CloseOnPlatformBack close={close} />
              <KeepAboveWindowsUsable />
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

// ── Vinduet uden kittets udseende (#8737) ────────────────────────────────────

/** z-toast ligger over vinduer (index.css), så beskeder og bannere dér skal stadig kunne bruges. */
const ABOVE_WINDOWS = ".z-toast, [data-cz-pwa-root]";

/**
 * React Aria gør alt uden for vinduet inaktivt, undtagen flader med dette mærke.
 * Sæt det på det, der ligger oven på vinduet, før baggrunden låses, og på det,
 * der kommer til, mens vinduet er åbent. Det nye skal ligge direkte under
 * <body> (ui/Portal): inde i appen arver det baggrundens inaktive tilstand.
 */
function keepAboveWindowsUsable(): () => void {
  const mark = (el: Element) => {
    const found = [...el.querySelectorAll(ABOVE_WINDOWS)];
    if (el.matches(ABOVE_WINDOWS)) found.push(el);
    for (const node of found) node.setAttribute("data-react-aria-top-layer", "");
  };
  mark(document.body);
  const observer = new MutationObserver((changes) => {
    for (const change of changes) {
      for (const node of change.addedNodes) if (node instanceof Element) mark(node);
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  return () => observer.disconnect();
}

type DialogLayer = ReturnType<typeof registerDialogLayer>;

/**
 * Fokus ind ved åbning og tilbage ved lukning, og Escape, når fokus er uden for
 * vinduet: faldet til `<body>` (fx fordi den fokuserede knap blev slået fra)
 * eller flyttet til et banner over vinduet.
 */
function WindowFocus({
  panelRef,
  layerRef,
  beforeOpen,
  onClose,
}: {
  panelRef: RefObject<HTMLElement | null>;
  layerRef: RefObject<DialogLayer | null>;
  beforeOpen: Element | null;
  onClose?: () => void;
}) {
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return undefined;
    // Har et felt i vinduet allerede fokus (autoFocus), bliver det der.
    const alreadyInside = panel.contains(document.activeElement);
    const returnTo = (alreadyInside ? beforeOpen : document.activeElement) as HTMLElement | null;
    if (!alreadyInside) focusFirstIn(panel);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target as Element;
      const lost = target === document.body || target === document.documentElement;
      if (!lost && !target.closest?.(ABOVE_WINDOWS)) return;
      if (!layerRef.current?.isTop()) return;
      event.preventDefault();
      closeRef.current?.();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      // Kører efter at React Aria har gjort baggrunden aktiv igen, og før
      // kalderens egne effekter, så fokus er på plads med det samme.
      returnTo?.focus?.();
    };
  }, [panelRef, layerRef, beforeOpen]);
  return null;
}

export interface WindowShellProps {
  /** Lukker ved Escape og tilbage-gestus. Udelad = vinduet kan ikke lukkes dér. */
  onClose?: () => void;
  /** Det faste lag, der placerer vinduet. */
  overlayClassName: string;
  /** Det mørke lag; et tryk lukker. */
  backdropClassName: string;
  /** Tegner vinduets flade. Alle props (med ref) skal på ét `<section>`. */
  renderPanel: (props: ComponentProps<"section">) => ReactElement;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  children?: ReactNode;
}

/**
 * React Aria-vinduet uden eget udseende: modal semantik, fokusfælde, inaktiv
 * baggrund, Escape, fokus tilbage og scroll-lås. Monteres kun, mens vinduet er
 * åbent, og kalderen ejer al markering.
 */
export function WindowShell({
  onClose,
  overlayClassName,
  backdropClassName,
  renderPanel,
  children,
  ...aria
}: WindowShellProps) {
  const panelRef = useRef<HTMLElement | null>(null);
  const layerRef = useRef<DialogLayer | null>(null);
  const [beforeOpen] = useState(() => (typeof document === "undefined" ? null : document.activeElement));
  const attach = useCallback((panel: HTMLElement | null) => {
    if (!panel) return undefined;
    panelRef.current = panel;
    const layer = registerDialogLayer(panel, { shared: true });
    layerRef.current = layer;
    const stopKeeping = keepAboveWindowsUsable();
    return () => {
      stopKeeping();
      layer.remove();
      layerRef.current = null;
      panelRef.current = null;
    };
  }, []);
  // Watcheren er brugt op efter ét Tilbage. Bliver vinduet stående (kalderen
  // afviser, mens den gemmer, eller et andet vindue ligger over), får det en ny.
  const [backRound, setBackRound] = useState(0);
  const closeFromPlatform = () => {
    setBackRound((round) => round + 1);
    if (layerRef.current?.isTop()) onClose?.();
  };
  return (
    <ModalOverlay
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose?.();
      }}
      isKeyboardDismissDisabled={!onClose}
      className={overlayClassName}
    >
      {/* `contents`: React Arias ekstra led må ikke ændre opstillingen. Det
          mørke lag ligger inde i det, ellers ville det selv blive inaktivt. */}
      <Modal className="contents">
        <div className={backdropClassName} aria-hidden="true" onClick={onClose} />
        <AriaDialog {...aria} ref={attach} className="outline-hidden" render={renderPanel}>
          <WindowFocus panelRef={panelRef} layerRef={layerRef} beforeOpen={beforeOpen} onClose={onClose} />
          {onClose && <CloseOnPlatformBack key={backRound} close={closeFromPlatform} />}
          {children}
        </AriaDialog>
      </Modal>
    </ModalOverlay>
  );
}
