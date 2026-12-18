import { useLayoutEffect, useRef } from "react";

/**
 * #9447 (ejer 17/12): de to naturlige roller står på én linje, når tabellen har plads til
 * det. Ellers står den anden rolle under den første, så Kontrakt og knappen kan ses.
 * Det måles, fordi behovet følger sprog, navne og beløb og ikke kun skærmens bredde.
 *
 * Svaret står som `data-roles="stacked"` på boksen, og cellerne følger med i ren CSS.
 * Er tabellen stadig for bred bagefter (lange ord på es, fr og nl), sættes også
 * `data-wrap="tight"`: så må rollerne og kontrakten bryde mellem ordene. Det er et trin for
 * sig, fordi browseren klemmer alle kolonner, der må bryde, så snart én tekst må bryde.
 * Der begyndes altid forfra uden den, og alt sker, før browseren tegner.
 */
export function useRolesFit<T extends HTMLElement = HTMLDivElement>(enabled: boolean, shape: string) {
  const ref = useRef<T | null>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    const table = box?.querySelector("table");
    const frame = table?.parentElement;
    if (!box || !table || !frame) return undefined;
    delete box.dataset.roles;
    delete box.dataset.wrap;
    if (!enabled) return undefined;
    const widthOf = (el: Element) => el.getBoundingClientRect().width;
    const watched = [frame, table, ...(table.tHead?.rows[0]?.cells ?? [])];
    const sizes = () => [frame.clientWidth, ...watched.map(widthOf)].join();
    const tooWide = () => widthOf(table) > frame.clientWidth + 1;
    const fit = () => {
      delete box.dataset.roles;
      delete box.dataset.wrap;
      if (tooWide()) box.dataset.roles = "stacked";
      if (box.dataset.roles && tooWide()) box.dataset.wrap = "tight";
      return sizes();
    };
    let fitted = fit();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => {
      if (sizes() !== fitted) fitted = fit();
    });
    for (const el of watched) observer.observe(el);
    return () => observer.disconnect();
  }, [enabled, shape]);
  return ref;
}
