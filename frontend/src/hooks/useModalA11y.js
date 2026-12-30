// #1073 · Delt modal-a11y: focus-trap + Escape-luk + focus-restore + scroll-lock.
// Kodebasen havde ingen genbrugelig dialog-primitiv (kun per-komponent role/aria),
// så board-modalerne var helt utilgængelige for tastatur/skærmlæser. Denne hook
// samler adfærden ét sted; kalderen sætter selv role="dialog"/aria-modal/
// aria-labelledby på panelet og hænger den returnerede ref på samme element.
//
// Brug:
//   const dialogRef = useModalA11y(onClose);              // mountes kun når åben
//   const wizardRef = useModalA11y(closable ? close : null, Boolean(open)); // inline modal
//   <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="...">
//
// #8737: ui/Modal.jsx bygger på React Aria (ui/overlay/Dialog.tsx) og bruger
// ikke hooken. De to deler én stak herunder, så kun det øverste vindue reagerer
// på Escape og Tab, også når et håndbygget vindue ligger oven på et fælles.
import { useEffect, useLayoutEffect, useRef } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "textarea:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

const isOpenCombobox = (el) =>
  el?.getAttribute?.("role") === "combobox" && el.getAttribute("aria-expanded") === "true";

// React Arias mærke for flader, der skal kunne bruges oven på et åbent vindue.
const TOP_LAYER = "data-react-aria-top-layer";

const layers = [];

// Det yderste element under <body>, altså hele portalen. Et vindue inde i selve
// appen får intet mærke: det ville gøre hele siden bag vinduet aktiv igen.
function portalRoot(node) {
  let el = node;
  while (el.parentElement && el.parentElement !== document.body) el = el.parentElement;
  return el.parentElement === document.body && el.id !== "root" ? el : null;
}

// Det senest åbnede vindue, medmindre et andet ligger inde i det (et vindue og
// dets indhold, der mountes på én gang, registreres indefra og ud).
function topLayer() {
  let top = layers[layers.length - 1];
  for (let i = layers.length - 2; i >= 0; i--) {
    if (top.node !== layers[i].node && top.node.contains(layers[i].node)) top = layers[i];
  }
  return top;
}

/**
 * Meld et åbent vindue ind i stakken. Kaldes i layout-fasen, før React Aria
 * gør baggrunden inaktiv.
 * @param {Element} node vinduets panel
 * @param {{ shared?: boolean, close?: () => void }} [options] shared = det fælles React Aria-vindue;
 *   close = sådan beder et lag nedenunder dette om at lukke (telefonens tilbage)
 */
export function registerDialogLayer(node, { shared = false, close = undefined } = {}) {
  const layer = { node, shared, close };
  const raised = !shared && layers.some((l) => l.shared) ? portalRoot(node) : null;
  if (raised) {
    raised.setAttribute(TOP_LAYER, "");
    raised.inert = false;
  }
  layers.push(layer);
  return {
    isTop: () => topLayer() === layer,
    /** Ligger et andet lag øverst, bedes det om at lukke. false = dette er det øverste. */
    closeAbove() {
      const top = topLayer();
      if (top === layer) return false;
      top.close?.();
      return true;
    },
    remove() {
      const i = layers.indexOf(layer);
      if (i >= 0) layers.splice(i, 1);
      raised?.removeAttribute(TOP_LAYER);
    },
  };
}

/** Fokus på første interaktive element, ellers på panelet selv. */
export function focusFirstIn(node) {
  (focusableIn(node)[0] || node).focus?.();
}

function focusableIn(node) {
  return Array.from(node.querySelectorAll(FOCUSABLE_SELECTOR))
    .filter((el) => el.offsetParent !== null || el === node);
}

// onClose: kaldes ved Escape (null = ikke luk-bar, men focus-trap er stadig aktiv).
// active: om modalen er åben (default true for komponenter der kun mountes når åbne).
export function useModalA11y(onClose, active = true) {
  const containerRef = useRef(null);
  const layerRef = useRef(/** @type {ReturnType<typeof registerDialogLayer> | null} */ (null));
  const onCloseRef = useRef(onClose);
  // Hold den seneste onClose uden at gen-køre focus-trap-effekten (som kun afhænger
  // af `active`). Ref-opdatering sker i en effect for ikke at røre ref under render.
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useLayoutEffect(() => {
    const node = containerRef.current;
    if (!active || !node || typeof document === "undefined") return undefined;
    const layer = registerDialogLayer(node, { close: () => onCloseRef.current?.() });
    layerRef.current = layer;
    return () => {
      layer.remove();
      layerRef.current = null;
    };
  }, [active]);

  useEffect(() => {
    const node = containerRef.current;
    if (!active || !node || typeof document === "undefined") return undefined;

    const previouslyFocused = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    // Sæt fokus ind i dialogen (første interaktive element, ellers panelet selv).
    focusFirstIn(node);

    const handleKeyDown = (e) => {
      // Ligger et andet vindue øverst, er tasten dets.
      if (layerRef.current && !layerRef.current.isTop()) return;
      if (e.key === "Escape") {
        // #9447: en åben søgbar liste i dialogen lukker først sig selv.
        if (isOpenCombobox(e.target)) return;
        // preventDefault: ellers lukker browserens CloseWatcher også vinduet nedenunder.
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current?.();
        return;
      }
      if (e.key !== "Tab") return;
      const items = focusableIn(node);
      if (items.length === 0) {
        e.preventDefault();
        node.focus?.();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const activeEl = document.activeElement;
      if (e.shiftKey && (activeEl === first || activeEl === node)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && activeEl === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
      document.body.style.overflow = previousOverflow;
      previouslyFocused?.focus?.();
    };
  }, [active]);

  return containerRef;
}
