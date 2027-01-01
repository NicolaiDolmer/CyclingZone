import type { ReactNode } from "react";

// #9447: på berøring har en vælger 16 px skrift, så iPhone ikke zoomer ind. Hvor der kun er plads
// til dagens mindre skrift, tegnes det valgte oven på feltet, og feltets egen tekst er usynlig.
// Feltet skal have `appearance-none` (ellers forsvinder browserens pil med teksten).
export const UNDER_SMALL_TEXT = "pointer-coarse:text-transparent pointer-coarse:[&_option]:text-cz-1 pointer-coarse:[&_optgroup]:text-cz-1";

/** Står i en `relative` ramme sammen med feltet. `className` giver samme luft, skrift og farve som feltet. */
export default function SmallSelectText({ className = "", children }: { className?: string; children: ReactNode }) {
  return (
    <span aria-hidden="true" data-small-select-text="" className={`pointer-events-none absolute inset-0 hidden items-center text-xs pointer-coarse:flex forced-colors:hidden! ${className}`}>
      <span className="truncate">{children}</span>
    </span>
  );
}
