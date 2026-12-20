import { useLayoutEffect, useRef } from "react";
import { joinTableFit } from "../ui/dataTable/tableFit.ts";

/**
 * #9447 (ejer 17/12): de to naturlige roller står på én linje, når tabellen har plads til
 * det. Ellers står den anden rolle under den første, så Kontrakt og knappen kan ses.
 * Det måles, fordi behovet følger sprog, navne og beløb og ikke kun skærmens bredde.
 *
 * Svaret står som `data-roles="stacked"` på boksen, og cellerne følger med i ren CSS.
 * Er tabellen stadig for bred bagefter (lange ord på es, fr og nl), sættes også
 * `data-wrap="tight"`: så må rollerne og kontrakten bryde mellem ordene. Det er et trin for
 * sig, fordi browseren klemmer alle kolonner, der må bryde, så snart én tekst må bryde.
 * Rækker det stadig ikke, sættes `data-sums="split"`: så må enheden i sumlinjen (år, CZ$)
 * falde ned under tallet, men tallet brydes aldrig (ejer 18/12). Tal og enhed står ellers
 * på én linje.
 * Der begyndes altid forfra uden den, og alt sker, før browseren tegner. Trinnet deler
 * observer og gennemløb med sumlinjen (tableFit.ts), så de to ikke skubber til hinanden.
 */
export function useRolesFit<T extends HTMLElement = HTMLDivElement>(enabled: boolean, shape: string) {
  const ref = useRef<T | null>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    const table = box?.querySelector("table");
    const frame = table?.parentElement;
    if (!box || !table || !frame) return undefined;
    const reset = () => {
      delete box.dataset.roles;
      delete box.dataset.wrap;
      delete box.dataset.sums;
    };
    reset();
    if (!enabled) return undefined;
    const widthOf = (el: Element) => el.getBoundingClientRect().width;
    const tooWide = () => widthOf(table) > frame.clientWidth + 1;
    // Et trin i tabellens fælles tilpasning (tableFit.ts): det beslutter før sumlinjen, og
    // én observer for hele tabellen, så de to aldrig ser hinandens nulstilling som en ny bredde.
    return joinTableFit(table, frame, {
      order: 10,
      reset,
      apply: () => {
        if (tooWide()) box.dataset.roles = "stacked";
        if (box.dataset.roles && tooWide()) box.dataset.wrap = "tight";
        if (box.dataset.wrap && tooWide()) box.dataset.sums = "split";
      },
      watched: () => [table, ...(table.tHead?.rows[0]?.cells ?? [])],
    });
  }, [enabled, shape]);
  return ref;
}
