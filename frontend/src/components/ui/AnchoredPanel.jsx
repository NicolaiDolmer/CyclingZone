import { useLayoutEffect, useRef } from "react";
import { fitPanelShift, panelMaxWidth } from "./overlayPlacement.ts";

// #9159: holder et åbent, ankret panel (popover, dropdown, rækkemenu) helt inde
// på skærmen. Panelet placeres stadig af sine egne CSS-klasser (fx
// `absolute right-0 mt-2`), og hook'en skubber det kun vandret med CSS
// `translate`, når det ellers ville ramme skærmkanten. Ankeret er panelets
// positionerede forælder (wrapperen med `relative` om knappen).
//
// `translate` lægges oven i en evt. `transform`-animation (cz-menu-panel), så
// åbne-animationen bevares. Målingen trækker animationens skalering fra ved at
// bruge offsetWidth (layout-bredden) i stedet for den skalerede bredde.
export function useViewportFit(ref, open = true) {
  useLayoutEffect(() => {
    if (!open) return undefined;
    const el = ref.current;
    if (!el) return undefined;
    const apply = () => {
      el.style.translate = "";
      el.style.maxWidth = "";
      // Kun et panel, der er bredere end skærmen, får et loft. Et mindre
      // `max-w-*` fra kalderens klasser må ikke overskrives.
      const cap = panelMaxWidth(window.innerWidth);
      if (el.offsetWidth > cap) el.style.maxWidth = `${cap}px`;
      const r = el.getBoundingClientRect();
      const width = el.offsetWidth || r.width;
      const left = r.left + r.width / 2 - width / 2;
      const anchorEl = el.offsetParent;
      const anchor = anchorEl && anchorEl !== document.body ? anchorEl.getBoundingClientRect() : null;
      const dx = fitPanelShift(
        { left, right: left + width, top: r.top, bottom: r.bottom, width, height: r.height },
        anchor,
        { width: window.innerWidth, height: window.innerHeight },
      );
      el.style.translate = dx ? `${Math.round(dx)}px 0` : "";
    };
    apply();
    window.addEventListener("resize", apply);
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(apply) : null;
    ro?.observe(el);
    return () => {
      window.removeEventListener("resize", apply);
      ro?.disconnect();
      el.style.translate = "";
      el.style.maxWidth = "";
    };
  }, [ref, open]);
}

// Drop-in for `<div className="absolute ... mt-2">` i et ankret panel. Renderes
// kun, mens panelet er åbent, så hook'en kører ved hver åbning.
/** @param {{ ref?: any, children?: any } & Record<string, any>} props */
export default function AnchoredPanel({ ref: externalRef, children, ...rest }) {
  const innerRef = useRef(null);
  useViewportFit(innerRef, true);
  const setRef = (node) => {
    innerRef.current = node;
    if (typeof externalRef === "function") externalRef(node);
    else if (externalRef) externalRef.current = node;
  };
  return <div ref={setRef} data-anchored-panel="" {...rest}>{children}</div>;
}
