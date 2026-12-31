import { useCallback, useRef, useState } from "react";

/**
 * Er elementet mindst `rem` bredt? Samme mål som en container query (`@container` + `@4xl` = 56rem), så det JS
 * vælger, og det CSS viser, altid skifter på samme pixel. Brug den, når indhold skal stå ét af to steder i DOM'en.
 * Første måling sker, før siden males, så intet hopper.
 */
export function useWideContainer(rem: number): [(el: HTMLElement | null) => void, boolean] {
  const [wide, setWide] = useState(false);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!el) return;
    const limit = rem * parseFloat(getComputedStyle(document.documentElement).fontSize);
    setWide(el.getBoundingClientRect().width >= limit);
    if (typeof ResizeObserver === "undefined") return;
    observer.current = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= limit));
    observer.current.observe(el);
  }, [rem]);
  return [ref, wide];
}
