// #9465: samtykke-, opdaterings- og installationsbjælken ligger over menuen, som
// over alle vinduer (#8737). De står på bundmenuens overkant, altså over menuens
// nederste del, så rulleområdet får bjælkens højde som ekstra plads i bunden.
import { useLayoutEffect, type RefObject } from "react";

export const BANNER_CLEARANCE_VAR = "--cz-phone-menu-banner";

export function useBannerClearance(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => {
      let height = 0;
      for (const banner of document.querySelectorAll(".z-toast")) {
        const box = banner.getBoundingClientRect();
        // Beskeder i toppen (overbud, kvitteringer) dækker ikke de nederste punkter.
        if (box.bottom > window.innerHeight / 2) height = Math.max(height, box.height);
      }
      el.style.setProperty(BANNER_CLEARANCE_VAR, `${Math.ceil(height)}px`);
    };
    measure();
    const observer = new MutationObserver(measure);
    observer.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [ref]);
}
