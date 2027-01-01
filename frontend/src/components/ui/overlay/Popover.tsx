// #9073 punkt 2 · Popover på React Aria: et opslag eller et lille panel ved en
// knap uden at forlade siden (fx filtre, et opslagskort). React Aria placerer
// den ved knappen, vender den ved skærmkanten, lukker på Escape og ved tryk
// udenfor og sender fokus tilbage til knappen. Indholdet ligger i en
// navngiven dialog, så skærmlæsere hører, hvad der åbnede.

import type { ReactElement, ReactNode } from "react";
import { Dialog as AriaDialog, DialogTrigger, Popover as AriaPopover } from "react-aria-components";
import { popoverClass } from "./overlayStyles.ts";

type Placement = "bottom" | "bottom start" | "bottom end" | "top" | "top start" | "top end" | "start" | "end";

interface PopoverBaseProps {
  /** Knappen, der åbner panelet: en React Aria <Button>. */
  trigger: ReactElement;
  children: ReactNode | ((opts: { close: () => void }) => ReactNode);
  placement?: Placement;
  /** "card" = 384 px opslagskort (TASTE §5a), "auto" = så bredt som indholdet. */
  width?: "card" | "auto";
  defaultOpen?: boolean;
  /** Lad lange lister rulle inden for React Arias beregnede højde. */
  scrollable?: boolean;
}

/**
 * Panelet skal have et navn: enten id på dets synlige overskrift (foretrækkes)
 * eller en aria-label, når der ingen overskrift er. Typen tillader ikke ingen af dem.
 */
export type PopoverProps = PopoverBaseProps &
  (
    | { "aria-labelledby": string; "aria-label"?: never }
    | { "aria-label": string; "aria-labelledby"?: never }
  );

export default function Popover({
  trigger,
  children,
  placement = "bottom start",
  width = "card",
  defaultOpen,
  scrollable = false,
  ...labels
}: PopoverProps) {
  return (
    <DialogTrigger defaultOpen={defaultOpen}>
      {trigger}
      <AriaPopover placement={placement} offset={8} className={popoverClass({ width }) + (scrollable ? " overflow-y-auto overscroll-contain" : "")}>
        <AriaDialog {...labels} className="outline-hidden">
          {({ close }) => (typeof children === "function" ? children({ close }) : children)}
        </AriaDialog>
      </AriaPopover>
    </DialogTrigger>
  );
}
